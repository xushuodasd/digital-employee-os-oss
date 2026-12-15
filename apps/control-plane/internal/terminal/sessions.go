package terminal

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"hash/crc32"
	"sync"
	"time"

	"github.com/google/uuid"
)

var (
	ErrNotFound  = errors.New("terminal session not found")
	ErrExpired   = errors.New("terminal session expired")
	ErrConflict  = errors.New("terminal session conflict")
	ErrForbidden = errors.New("terminal session forbidden")
)

const (
	StatusPending   = "pending"
	StatusConnected = "connected"
	StatusClosed    = "closed"
	DefaultTTL      = 60 * time.Second
)

type Session struct {
	ID          string     `json:"id"`
	OrgID       string     `json:"orgId"`
	WorkspaceID string     `json:"workspaceId"`
	UserID      string     `json:"userId"`
	WorkloadID  string     `json:"workloadId"`
	Generation  int64      `json:"generation"`
	Status      string     `json:"status"`
	ExpiresAt   time.Time  `json:"expiresAt"`
	CreatedAt   time.Time  `json:"createdAt"`
	ConnectedAt *time.Time `json:"connectedAt,omitempty"`
	ClosedAt    *time.Time `json:"closedAt,omitempty"`
	CloseReason string     `json:"closeReason,omitempty"`
	Token       string     `json:"token,omitempty"`
	tokenHash   string
	cancel      context.CancelFunc
}

type Hub struct {
	mu                sync.Mutex
	sessions          map[string]*Session
	byWorkspace       map[string]string // orgID/workspaceID -> sessionID
	accountRevocation map[string]uint64 // orgID/userID -> revision, populated only on revocation
	workspaceLocks    [64]sync.Mutex
}

func NewHub() *Hub {
	return &Hub{
		sessions:          make(map[string]*Session),
		byWorkspace:       make(map[string]string),
		accountRevocation: make(map[string]uint64),
	}
}

// LockWorkspace orders membership changes and ticket creation on this control plane.
func (h *Hub) LockWorkspace(orgID, workspaceID string) func() {
	lock := &h.workspaceLocks[crc32.ChecksumIEEE([]byte(workspaceKey(orgID, workspaceID)))%uint32(len(h.workspaceLocks))]
	lock.Lock()
	return lock.Unlock
}

type CreateInput struct {
	// ID is allocated by the caller when it needs to bind a workspace lease
	// before creating the ticket. The default is a new server-generated ID.
	ID          string
	OrgID       string
	WorkspaceID string
	UserID      string
	WorkloadID  string
	Generation  int64
	TTL         time.Duration
	// Authorize rechecks the account before a successful creation can replace the previous session.
	Authorize func() error
}

func (h *Hub) Create(input CreateInput) (Session, error) {
	account := input.OrgID + "/" + input.UserID
	var revision uint64
	if input.Authorize != nil {
		h.mu.Lock()
		revision = h.accountRevocation[account]
		h.mu.Unlock()
		if err := input.Authorize(); err != nil {
			return Session{}, err
		}
	}
	ttl := input.TTL
	if ttl <= 0 {
		ttl = DefaultTTL
	}
	token, hash, err := newToken()
	if err != nil {
		return Session{}, err
	}
	now := time.Now().UTC()
	id := input.ID
	if id == "" {
		id = uuid.NewString()
	}
	session := &Session{
		ID:          id,
		OrgID:       input.OrgID,
		WorkspaceID: input.WorkspaceID,
		UserID:      input.UserID,
		WorkloadID:  input.WorkloadID,
		Generation:  input.Generation,
		Status:      StatusPending,
		ExpiresAt:   now.Add(ttl),
		CreatedAt:   now,
		Token:       token,
		tokenHash:   hash,
	}
	key := workspaceKey(input.OrgID, input.WorkspaceID)
	h.mu.Lock()
	defer h.mu.Unlock()
	if input.Authorize != nil && revision != h.accountRevocation[account] {
		return Session{}, ErrForbidden
	}
	if previous := h.sessions[h.byWorkspace[key]]; previous != nil {
		previous.close("replaced")
	}
	h.sessions[session.ID] = session
	h.byWorkspace[key] = session.ID
	return *session, nil
}

func (h *Hub) Claim(id, orgID, userID, token string) (Session, error) {
	return h.claim(id, token, orgID, userID, true, nil)
}

// ClaimByToken claims a one-time ticket and registers cancellation of its WebSocket.
func (h *Hub) ClaimByToken(id, token string, cancel context.CancelFunc) (Session, error) {
	return h.claim(id, token, "", "", false, cancel)
}

func (h *Hub) claim(id, token, orgID, userID string, requireIdentity bool, cancel context.CancelFunc) (Session, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	session, ok := h.sessions[id]
	if !ok {
		return Session{}, ErrNotFound
	}
	if requireIdentity {
		if session.OrgID != orgID {
			return Session{}, ErrNotFound
		}
		if session.UserID != userID {
			return Session{}, ErrForbidden
		}
	}
	if session.Status == StatusClosed {
		return Session{}, ErrExpired
	}
	if time.Now().UTC().After(session.ExpiresAt) && session.Status == StatusPending {
		session.close("expired")
		return Session{}, ErrExpired
	}
	if subtleHashEqual(session.tokenHash, hashToken(token)) != 1 {
		return Session{}, ErrForbidden
	}
	if session.Status == StatusConnected {
		return Session{}, ErrConflict
	}
	now := time.Now().UTC()
	session.Status = StatusConnected
	session.ConnectedAt = &now
	session.cancel = cancel
	out := *session
	out.Token = ""
	return out, nil
}

func (h *Hub) Close(id, orgID, userID, reason string) (Session, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	session, ok := h.sessions[id]
	if !ok || session.OrgID != orgID {
		return Session{}, ErrNotFound
	}
	if userID != "" && session.UserID != userID {
		return Session{}, ErrForbidden
	}
	session.close(reason)
	out := *session
	out.Token = ""
	return out, nil
}

// RevokeMember closes this member's pending or connected session in the workspace.
func (h *Hub) RevokeMember(orgID, workspaceID, userID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if session := h.sessions[h.byWorkspace[workspaceKey(orgID, workspaceID)]]; session != nil && session.UserID == userID {
		session.close("member_revoked")
	}
}

func (h *Hub) RevokeWorkspaceBeforeGeneration(orgID, workspaceID string, generation int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if session := h.sessions[h.byWorkspace[workspaceKey(orgID, workspaceID)]]; session != nil && session.Generation < generation {
		session.close("workspace_network_changed")
	}
}

// RevokeUser closes every terminal for the account and rejects creations that started before revocation.
func (h *Hub) RevokeUser(orgID, userID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.accountRevocation[orgID+"/"+userID]++
	for _, id := range h.byWorkspace {
		if session := h.sessions[id]; session != nil && session.OrgID == orgID && session.UserID == userID {
			session.close("account_disabled")
		}
	}
}

// close runs under the hub lock. The first close owns the reason and timestamp.
func (s *Session) close(reason string) {
	if s.Status == StatusClosed {
		return
	}
	now := time.Now().UTC()
	s.Status = StatusClosed
	s.ClosedAt = &now
	s.CloseReason = reason
	if s.cancel != nil {
		s.cancel()
		s.cancel = nil
	}
}

func (h *Hub) Get(id, orgID, userID string) (Session, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	session, ok := h.sessions[id]
	if !ok || session.OrgID != orgID {
		return Session{}, ErrNotFound
	}
	if session.UserID != userID {
		return Session{}, ErrForbidden
	}
	out := *session
	out.Token = ""
	return out, nil
}

func workspaceKey(orgID, workspaceID string) string {
	return orgID + "/" + workspaceID
}

func newToken() (raw, hash string, err error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}
	raw = base64.RawURLEncoding.EncodeToString(buf)
	return raw, hashToken(raw), nil
}

func hashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func subtleHashEqual(a, b string) int {
	if len(a) != len(b) {
		return 0
	}
	var result byte
	for i := 0; i < len(a); i++ {
		result |= a[i] ^ b[i]
	}
	if result == 0 {
		return 1
	}
	return 0
}
