package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
)

const (
	qiyaoPackageLimit = 12 * 1024 * 1024
	qiyaoTaskSource   = "qiyao"
)

var (
	qiyaoID      = regexp.MustCompile(`^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$`)
	qiyaoVersion = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9][a-z0-9.-]*)?$`)
	qiyaoDigest  = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

type qiyaoRelease struct {
	ID          string   `json:"id"`
	Version     string   `json:"version"`
	Kind        string   `json:"kind"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	SHA256      string   `json:"sha256"`
	OrgIDs      []string `json:"orgIds,omitempty"`
}

type qiyaoCatalog struct {
	Items []qiyaoRelease `json:"items"`
}

func (m *desktopHandlers) openQiyaoCatalog(w http.ResponseWriter, r *http.Request) (*os.Root, qiyaoCatalog, bool) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return nil, qiyaoCatalog{}, false
	}
	trace := traceIDFrom(r.Context())
	user, err := m.store.GetUser(r.Context(), orgID, claims.Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "MEMBER_NOT_FOUND")
		return nil, qiyaoCatalog{}, false
	}
	if user.Status != "active" || len(user.Roles) == 0 {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "active membership required", trace)
		return nil, qiyaoCatalog{}, false
	}
	if m.qiyaoCatalog == "" {
		return nil, qiyaoCatalog{Items: []qiyaoRelease{}}, true
	}
	root, err := os.OpenRoot(m.qiyaoCatalog)
	if err != nil {
		m.qiyaoCatalogError(w, r, err)
		return nil, qiyaoCatalog{}, false
	}
	data, err := readQiyaoFile(root, "catalog.json", 1024*1024)
	var catalog qiyaoCatalog
	if err == nil {
		err = json.Unmarshal(data, &catalog)
	}
	if err == nil {
		seen := make(map[string]bool, len(catalog.Items))
		filtered := make([]qiyaoRelease, 0, len(catalog.Items))
		for _, item := range catalog.Items {
			if len(item.ID) > 96 || !qiyaoID.MatchString(item.ID) || len(item.Version) > 64 ||
				!qiyaoVersion.MatchString(item.Version) || !qiyaoDigest.MatchString(item.SHA256) ||
				(item.Kind != "dlc" && item.Kind != "extension") || strings.TrimSpace(item.Name) == "" ||
				seen[item.ID] {
				err = errors.New("invalid or duplicate release metadata")
				break
			}
			seen[item.ID] = true
			if item.OrgIDs == nil || slices.Contains(item.OrgIDs, orgID) {
				item.OrgIDs = nil
				filtered = append(filtered, item)
			}
		}
		catalog.Items = filtered
	}
	if err != nil {
		_ = root.Close()
		m.qiyaoCatalogError(w, r, err)
		return nil, qiyaoCatalog{}, false
	}
	return root, catalog, true
}

func (m *desktopHandlers) listQiyaoReleases(w http.ResponseWriter, r *http.Request) {
	root, catalog, ok := m.openQiyaoCatalog(w, r)
	if root != nil {
		defer root.Close()
	}
	if ok {
		w.Header().Set("Cache-Control", "private, no-store")
		writeJSON(w, http.StatusOK, catalog)
	}
}

func (m *desktopHandlers) downloadQiyaoRelease(w http.ResponseWriter, r *http.Request) {
	root, catalog, ok := m.openQiyaoCatalog(w, r)
	if !ok {
		return
	}
	if root != nil {
		defer root.Close()
	}
	for _, item := range catalog.Items {
		if item.ID != r.PathValue("id") || item.Version != r.PathValue("version") {
			continue
		}
		data, err := readQiyaoFile(root, "packages/"+item.ID+"/"+item.Version+".qydlc", qiyaoPackageLimit)
		if err != nil {
			m.qiyaoCatalogError(w, r, err)
			return
		}
		digest := sha256.Sum256(data)
		if hex.EncodeToString(digest[:]) != item.SHA256 {
			m.qiyaoCatalogError(w, r, errors.New("release digest mismatch"))
			return
		}
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Type", "application/vnd.qiyao.dlc+json")
		_, _ = w.Write(data)
		return
	}
	writeError(w, http.StatusNotFound, "RELEASE_NOT_FOUND", "release not found", traceIDFrom(r.Context()))
}

func readQiyaoFile(root *os.Root, path string, limit int64) ([]byte, error) {
	file, err := root.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > limit {
		return nil, errors.New("invalid catalog file size or type")
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if int64(len(data)) > limit {
		return nil, errors.New("catalog file exceeds limit")
	}
	return data, err
}

func (m *desktopHandlers) qiyaoCatalogError(w http.ResponseWriter, r *http.Request, err error) {
	trace := traceIDFrom(r.Context())
	m.logger.Error("qiyao catalog unavailable", "err", err, "trace_id", trace)
	writeError(w, http.StatusServiceUnavailable, "CATALOG_UNAVAILABLE", "release catalog unavailable", trace)
}
