package store

import (
	"context"
	"encoding/json"
	"sort"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func clonePersonalApp(item domain.PersonalApp) domain.PersonalApp {
	return item
}

func clonePersonalAppRecord(item domain.PersonalAppRecord) domain.PersonalAppRecord {
	cloned := item
	cloned.Data = append(json.RawMessage(nil), item.Data...)
	return cloned
}

// personalAppLocked 校验应用归属与应用所绑定的个人工作区；调用方必须持有锁。
func (m *Memory) personalAppLocked(
	orgID, ownerUserID, appID string,
) (domain.PersonalApp, bool) {
	item, ok := m.personalApps[appID]
	if !ok || item.OrgID != orgID || item.OwnerUserID != ownerUserID {
		return domain.PersonalApp{}, false
	}
	workspace, ok := m.workspaces[item.WorkspaceID]
	if !ok || workspace.OrgID != orgID ||
		workspace.Kind != domain.WorkspaceKindPersonal ||
		workspace.OwnerUserID != ownerUserID {
		return domain.PersonalApp{}, false
	}
	return item, true
}

func (m *Memory) ListPersonalApps(
	_ context.Context,
	orgID, ownerUserID string,
) ([]domain.PersonalApp, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.PersonalApp, 0)
	for appID := range m.personalApps {
		item, ok := m.personalAppLocked(orgID, ownerUserID, appID)
		if !ok {
			continue
		}
		items = append(items, clonePersonalApp(item))
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].UpdatedAt.Equal(items[j].UpdatedAt) {
			return items[i].ID > items[j].ID
		}
		return items[i].UpdatedAt.After(items[j].UpdatedAt)
	})
	return items, nil
}

func (m *Memory) GetPersonalApp(
	_ context.Context,
	orgID, ownerUserID, appID string,
) (domain.PersonalApp, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	item, ok := m.personalAppLocked(orgID, ownerUserID, appID)
	if !ok {
		return domain.PersonalApp{}, ErrNotFound
	}
	return clonePersonalApp(item), nil
}

func (m *Memory) CreatePersonalApp(
	_ context.Context,
	orgID, ownerUserID, traceID string,
	input domain.PersonalAppInput,
) (domain.PersonalApp, error) {
	input, err := normalizePersonalAppInput(input)
	if err != nil {
		return domain.PersonalApp{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	workspace, ok := m.workspaces[input.WorkspaceID]
	if !ok || workspace.OrgID != orgID ||
		workspace.Kind != domain.WorkspaceKindPersonal ||
		workspace.OwnerUserID != ownerUserID {
		return domain.PersonalApp{}, ErrNotFound
	}

	now := time.Now().UTC()
	item := domain.PersonalApp{
		ID:          uuid.NewString(),
		OrgID:       orgID,
		OwnerUserID: ownerUserID,
		WorkspaceID: input.WorkspaceID,
		Name:        input.Name,
		Description: input.Description,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	m.personalApps[item.ID] = item
	m.addAuditLocked(orgID, ownerUserID, "personal_app.create", "personal_app", item.ID, "", traceID)
	return clonePersonalApp(item), nil
}

func (m *Memory) DeletePersonalApp(
	_ context.Context,
	orgID, ownerUserID, appID, traceID string,
	_ StopPersonalProgram,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.personalAppLocked(orgID, ownerUserID, appID); !ok {
		return ErrNotFound
	}
	for recordID, record := range m.personalAppRecords {
		if record.OrgID == orgID && record.OwnerUserID == ownerUserID && record.AppID == appID {
			delete(m.personalAppRecords, recordID)
		}
	}
	delete(m.personalApps, appID)
	m.addAuditLocked(orgID, ownerUserID, "personal_app.delete", "personal_app", appID, "", traceID)
	return nil
}

func (m *Memory) ListPersonalAppRecords(
	_ context.Context,
	orgID, ownerUserID, appID string,
	limit, offset int,
) ([]domain.PersonalAppRecord, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 200 {
		limit = 200
	}
	if offset < 0 {
		offset = 0
	}

	m.mu.RLock()
	defer m.mu.RUnlock()
	if _, ok := m.personalAppLocked(orgID, ownerUserID, appID); !ok {
		return nil, ErrNotFound
	}

	items := make([]domain.PersonalAppRecord, 0)
	for _, record := range m.personalAppRecords {
		if record.OrgID != orgID || record.OwnerUserID != ownerUserID || record.AppID != appID {
			continue
		}
		items = append(items, clonePersonalAppRecord(record))
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].CreatedAt.Equal(items[j].CreatedAt) {
			return items[i].ID < items[j].ID
		}
		return items[i].CreatedAt.Before(items[j].CreatedAt)
	})
	if offset >= len(items) {
		return []domain.PersonalAppRecord{}, nil
	}
	items = items[offset:]
	if len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

func (m *Memory) GetPersonalAppRecord(
	_ context.Context,
	orgID, ownerUserID, appID, recordID string,
) (domain.PersonalAppRecord, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if _, ok := m.personalAppLocked(orgID, ownerUserID, appID); !ok {
		return domain.PersonalAppRecord{}, ErrNotFound
	}
	record, ok := m.personalAppRecords[recordID]
	if !ok || record.OrgID != orgID || record.OwnerUserID != ownerUserID || record.AppID != appID {
		return domain.PersonalAppRecord{}, ErrNotFound
	}
	return clonePersonalAppRecord(record), nil
}

func (m *Memory) CreatePersonalAppRecord(
	_ context.Context,
	orgID, ownerUserID, appID, traceID string,
	data json.RawMessage,
) (domain.PersonalAppRecord, error) {
	if err := validatePersonalAppRecordData(data); err != nil {
		return domain.PersonalAppRecord{}, err
	}
	sizeBytes := len(data)

	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.personalAppLocked(orgID, ownerUserID, appID); !ok {
		return domain.PersonalAppRecord{}, ErrNotFound
	}

	count := 0
	total := 0
	for _, record := range m.personalAppRecords {
		if record.OrgID != orgID || record.OwnerUserID != ownerUserID || record.AppID != appID {
			continue
		}
		count++
		total += record.SizeBytes
	}
	if count >= domain.PersonalAppMaxRecords || total+sizeBytes > domain.PersonalAppMaxTotalBytes {
		return domain.PersonalAppRecord{}, ErrQuotaExceeded
	}

	now := time.Now().UTC()
	item := domain.PersonalAppRecord{
		ID:          uuid.NewString(),
		OrgID:       orgID,
		OwnerUserID: ownerUserID,
		AppID:       appID,
		Data:        append(json.RawMessage(nil), data...),
		SizeBytes:   sizeBytes,
		Version:     1,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	m.personalAppRecords[item.ID] = item
	m.addAuditLocked(
		orgID, ownerUserID, "personal_app.record.create", "personal_app_record",
		item.ID, personalAppRecordPayloadHash(data), traceID,
	)
	return clonePersonalAppRecord(item), nil
}

func (m *Memory) UpdatePersonalAppRecord(
	_ context.Context,
	orgID, ownerUserID, appID, recordID, traceID string,
	data json.RawMessage,
	version int64,
) (domain.PersonalAppRecord, error) {
	if version <= 0 {
		return domain.PersonalAppRecord{}, ErrValidation
	}
	if err := validatePersonalAppRecordData(data); err != nil {
		return domain.PersonalAppRecord{}, err
	}
	sizeBytes := len(data)

	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.personalAppLocked(orgID, ownerUserID, appID); !ok {
		return domain.PersonalAppRecord{}, ErrNotFound
	}
	item, ok := m.personalAppRecords[recordID]
	if !ok || item.OrgID != orgID || item.OwnerUserID != ownerUserID || item.AppID != appID {
		return domain.PersonalAppRecord{}, ErrNotFound
	}
	if item.Version != version {
		return domain.PersonalAppRecord{}, ErrVersionConflict
	}

	total := 0
	for _, record := range m.personalAppRecords {
		if record.OrgID != orgID || record.OwnerUserID != ownerUserID || record.AppID != appID {
			continue
		}
		total += record.SizeBytes
	}
	if total-item.SizeBytes+sizeBytes > domain.PersonalAppMaxTotalBytes {
		return domain.PersonalAppRecord{}, ErrQuotaExceeded
	}

	item.Data = append(json.RawMessage(nil), data...)
	item.SizeBytes = sizeBytes
	item.Version++
	item.UpdatedAt = time.Now().UTC()
	m.personalAppRecords[item.ID] = item
	m.addAuditLocked(
		orgID, ownerUserID, "personal_app.record.update", "personal_app_record",
		item.ID, personalAppRecordPayloadHash(data), traceID,
	)
	return clonePersonalAppRecord(item), nil
}

func (m *Memory) DeletePersonalAppRecord(
	_ context.Context,
	orgID, ownerUserID, appID, recordID, traceID string,
	version int64,
) error {
	if version <= 0 {
		return ErrValidation
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.personalAppLocked(orgID, ownerUserID, appID); !ok {
		return ErrNotFound
	}
	record, ok := m.personalAppRecords[recordID]
	if !ok || record.OrgID != orgID || record.OwnerUserID != ownerUserID || record.AppID != appID {
		return ErrNotFound
	}
	if record.Version != version {
		return ErrVersionConflict
	}
	delete(m.personalAppRecords, recordID)
	m.addAuditLocked(
		orgID, ownerUserID, "personal_app.record.delete", "personal_app_record", recordID, "", traceID,
	)
	return nil
}
