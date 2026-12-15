package runtime

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

var (
	ErrWorkspaceGenerationSuperseded = errors.New("workspace generation was superseded")
	ErrWorkspaceGenerationRequired   = errors.New("workspace generation is required")
)

type workspaceGenerationLock struct {
	sync.Mutex
	confirmedPath       string
	confirmedGeneration int64
}

// WithWorkspaceGeneration serializes the generation comparison and node mutation.
// The highest generation survives workload deletion and a node process restart.
func (m *Manager) WithWorkspaceGeneration(ctx context.Context, orgID, id string, generation *int64, mutate func() error) error {
	return m.withWorkspaceGeneration(ctx, orgID, id, generation, syncWorkspaceGenerationPath, mutate)
}

func (m *Manager) withWorkspaceGeneration(
	ctx context.Context, orgID, id string, generation *int64, syncPath func(string) error, mutate func() error,
) error {
	validID := idPattern.MatchString(id)
	if generation != nil && (!validID || strings.TrimSpace(orgID) == "" || len(orgID) > 128 || *generation < 0) {
		return fmt.Errorf("%w: a valid workspace ID, orgId and generation are required", ErrInvalid)
	}
	if !validID {
		// Legacy creates may omit their ID and let the runtime assign it.
		return mutate()
	}
	lockKey := sha256.Sum256([]byte(id))
	lock := &m.workspaceGenerationLocks[int(lockKey[0])%len(m.workspaceGenerationLocks)]
	lock.Lock()
	defer lock.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if orgID == "" {
		// Older node lifecycle clients could omit orgId for an existing
		// workload. Resolve its tenant while holding the same workload lock.
		m.mu.Lock()
		if current := m.workloads[id]; current != nil {
			orgID = current.spec.OrgID
		}
		m.mu.Unlock()
		if orgID == "" {
			return mutate()
		}
	}
	key := sha256.Sum256([]byte(orgID + "\x00" + id))
	dir := filepath.Join(m.opts.StateDir, "workspace-generations")
	path := filepath.Join(dir, fmt.Sprintf("%x", key[:]))
	data, err := os.ReadFile(path)
	saved := int64(-1)
	switch {
	case err == nil:
		if generation == nil {
			return ErrWorkspaceGenerationRequired
		}
		saved, err = strconv.ParseInt(string(data), 10, 64)
		if err != nil || saved < 0 {
			return errors.New("invalid stored workspace generation")
		}
	case !errors.Is(err, os.ErrNotExist):
		return fmt.Errorf("read workspace generation: %w", err)
	}
	if generation == nil {
		return mutate()
	}
	if *generation < saved {
		return ErrWorkspaceGenerationSuperseded
	}
	if *generation == saved && lock.confirmedPath == path && lock.confirmedGeneration == saved {
		return mutate()
	}
	if *generation > saved {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			return fmt.Errorf("create workspace generation directory: %w", err)
		}
		tmp := path + ".tmp"
		defer os.Remove(tmp)
		if err := os.WriteFile(tmp, strconv.AppendInt(nil, *generation, 10), 0o640); err != nil {
			return fmt.Errorf("write workspace generation: %w", err)
		}
		if err := syncPath(tmp); err != nil {
			return fmt.Errorf("sync temporary workspace generation: %w", err)
		}
		if err := os.Rename(tmp, path); err != nil {
			return fmt.Errorf("persist workspace generation: %w", err)
		}
	} else if err := syncPath(path); err != nil {
		return fmt.Errorf("sync existing workspace generation: %w", err)
	}
	// A prior rename may be visible even though its directory sync failed.
	// Confirm both directory entries before accepting an equal retry.
	if err := syncPath(dir); err != nil {
		return fmt.Errorf("sync workspace generation directory: %w", err)
	}
	if err := syncPath(m.opts.StateDir); err != nil {
		return fmt.Errorf("sync workspace state directory: %w", err)
	}
	lock.confirmedPath, lock.confirmedGeneration = path, *generation
	return mutate()
}

func syncWorkspaceGenerationPath(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	return errors.Join(file.Sync(), file.Close())
}
