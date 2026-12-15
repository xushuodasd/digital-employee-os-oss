package store

import (
	"context"
	"encoding/json"
	"sort"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

// CreateWorkBuddyPairingCode 保存一次性配对码哈希，默认 10 分钟有效。
func (m *Memory) CreateWorkBuddyPairingCode(
	_ context.Context,
	orgID, userID, codeHash string,
	expiresAt time.Time,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.workbuddyCodes[codeHash] = memoryWorkBuddyCode{
		orgID: orgID, userID: userID, expiresAt: expiresAt,
	}
	return nil
}

// ConsumeWorkBuddyPairingCode 原子消费配对码并创建设备。
func (m *Memory) ConsumeWorkBuddyPairingCode(
	_ context.Context,
	input domain.WorkBuddyPairInput,
) (domain.WorkBuddyDevice, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	now := time.Now().UTC()
	code, ok := m.workbuddyCodes[input.CodeHash]
	if !ok || code.used || !code.expiresAt.After(now) {
		return domain.WorkBuddyDevice{}, ErrNotFound
	}
	code.used = true
	m.workbuddyCodes[input.CodeHash] = code

	device := domain.WorkBuddyDevice{
		ID:           uuid.NewString(),
		OrgID:        code.orgID,
		UserID:       code.userID,
		Name:         input.Name,
		Platform:     input.Platform,
		AppVersion:   input.AppVersion,
		Fingerprint:  input.Fingerprint,
		Status:       domain.WorkBuddyDeviceActive,
		Capabilities: input.Capabilities,
		LastSeenAt:   &now,
		PairedAt:     &now,
		CreatedAt:    now,
	}
	m.workbuddyDevices[device.ID] = device
	m.workbuddyDeviceTokens[input.TokenHash] = device.ID
	return device, nil
}

// ResolveWorkBuddyDevice 解析设备令牌；撤销后的设备立即失效。
func (m *Memory) ResolveWorkBuddyDevice(
	_ context.Context,
	tokenHash string,
) (domain.WorkBuddyDevicePrincipal, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	deviceID, ok := m.workbuddyDeviceTokens[tokenHash]
	if !ok {
		return domain.WorkBuddyDevicePrincipal{}, ErrNotFound
	}
	device, ok := m.workbuddyDevices[deviceID]
	if !ok || device.Status != domain.WorkBuddyDeviceActive {
		return domain.WorkBuddyDevicePrincipal{}, ErrNotFound
	}
	return domain.WorkBuddyDevicePrincipal{
		DeviceID: device.ID, OrgID: device.OrgID, UserID: device.UserID,
	}, nil
}

// ListWorkBuddyDevices 返回租户内全部设备，最近配对优先。
func (m *Memory) ListWorkBuddyDevices(ctx context.Context, orgID string) ([]domain.WorkBuddyDevice, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.WorkBuddyDevice, 0)
	for _, device := range m.workbuddyDevices {
		if device.OrgID == orgID {
			items = append(items, device)
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].CreatedAt.After(items[j].CreatedAt) })
	return items, nil
}

// RevokeWorkBuddyDevice 撤销设备，令牌立即不可用。
func (m *Memory) RevokeWorkBuddyDevice(
	_ context.Context,
	orgID, deviceID, actorID, traceID string,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	device, ok := m.workbuddyDevices[deviceID]
	if !ok || device.OrgID != orgID {
		return ErrNotFound
	}
	if device.Status == domain.WorkBuddyDeviceRevoked {
		return nil
	}
	now := time.Now().UTC()
	device.Status = domain.WorkBuddyDeviceRevoked
	device.RevokedAt = &now
	m.workbuddyDevices[deviceID] = device
	return nil
}

// UpdateWorkBuddyCapabilities 覆盖设备能力清单与客户端版本。
func (m *Memory) UpdateWorkBuddyCapabilities(
	_ context.Context,
	orgID, deviceID, appVersion string,
	capabilities json.RawMessage,
) (domain.WorkBuddyDevice, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	device, ok := m.workbuddyDevices[deviceID]
	if !ok || device.OrgID != orgID || device.Status != domain.WorkBuddyDeviceActive {
		return domain.WorkBuddyDevice{}, ErrNotFound
	}
	if appVersion != "" {
		device.AppVersion = appVersion
	}
	if len(capabilities) > 0 {
		device.Capabilities = capabilities
	}
	now := time.Now().UTC()
	device.LastSeenAt = &now
	m.workbuddyDevices[deviceID] = device
	return device, nil
}

// HeartbeatWorkBuddyDevice 更新在线时间并返回待处理任务数。
func (m *Memory) HeartbeatWorkBuddyDevice(
	_ context.Context,
	orgID, deviceID string,
) (domain.WorkBuddyHeartbeat, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	device, ok := m.workbuddyDevices[deviceID]
	if !ok || device.OrgID != orgID || device.Status != domain.WorkBuddyDeviceActive {
		return domain.WorkBuddyHeartbeat{}, ErrNotFound
	}
	now := time.Now().UTC()
	device.LastSeenAt = &now
	m.workbuddyDevices[deviceID] = device

	result := domain.WorkBuddyHeartbeat{ServerTime: now, LastSeenAt: now, HeartbeatSeconds: 30}
	for _, task := range m.workbuddyTasks {
		if task.OrgID != orgID || task.DeviceID != deviceID {
			continue
		}
		switch task.Status {
		case domain.WorkBuddyTaskQueued:
			result.QueuedTasks++
		case domain.WorkBuddyTaskRunning:
			result.RunningTasks++
		}
	}
	return result, nil
}

// CreateWorkBuddyTask 向在线设备下发任务，初始状态为 queued。
func (m *Memory) CreateWorkBuddyTask(
	_ context.Context,
	orgID, userID string,
	input domain.WorkBuddyTaskInput,
) (domain.WorkBuddyTask, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	device, ok := m.workbuddyDevices[input.DeviceID]
	if !ok || device.OrgID != orgID || device.Status != domain.WorkBuddyDeviceActive {
		return domain.WorkBuddyTask{}, ErrNotFound
	}
	now := time.Now().UTC()
	task := domain.WorkBuddyTask{
		ID:        uuid.NewString(),
		OrgID:     orgID,
		DeviceID:  input.DeviceID,
		CreatedBy: userID,
		Kind:      input.Kind,
		Status:    domain.WorkBuddyTaskQueued,
		Input:     input.Input,
		CreatedAt: now,
		UpdatedAt: now,
	}
	m.workbuddyTasks[task.ID] = task
	return task, nil
}

// ListWorkBuddyTasks 返回租户最近任务。
func (m *Memory) ListWorkBuddyTasks(ctx context.Context, orgID string, limit int) ([]domain.WorkBuddyTask, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.WorkBuddyTask, 0)
	for _, task := range m.workbuddyTasks {
		if task.OrgID == orgID {
			items = append(items, task)
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].CreatedAt.After(items[j].CreatedAt) })
	if limit > 0 && len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

// GetWorkBuddyTask 读取单个任务。
func (m *Memory) GetWorkBuddyTask(ctx context.Context, orgID, taskID string) (domain.WorkBuddyTask, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	task, ok := m.workbuddyTasks[taskID]
	if !ok || task.OrgID != orgID {
		return domain.WorkBuddyTask{}, ErrNotFound
	}
	return task, nil
}

// LeaseWorkBuddyTask 退回过期租约后领取一条排队任务。
func (m *Memory) LeaseWorkBuddyTask(
	_ context.Context,
	orgID, deviceID string,
	leaseFor time.Duration,
) (domain.WorkBuddyTask, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	now := time.Now().UTC()
	candidates := make([]domain.WorkBuddyTask, 0)
	for id, task := range m.workbuddyTasks {
		if task.OrgID != orgID || task.DeviceID != deviceID {
			continue
		}
		if task.Status == domain.WorkBuddyTaskRunning && task.LeaseUntil != nil && task.LeaseUntil.Before(now) {
			task.Status = domain.WorkBuddyTaskQueued
			task.LeaseUntil = nil
			task.UpdatedAt = now
			m.workbuddyTasks[id] = task
		}
		if task.Status == domain.WorkBuddyTaskQueued {
			candidates = append(candidates, task)
		}
	}
	if len(candidates) == 0 {
		return domain.WorkBuddyTask{}, false, nil
	}
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].CreatedAt.Before(candidates[j].CreatedAt) })

	task := candidates[0]
	lease := now.Add(leaseFor)
	task.Status = domain.WorkBuddyTaskRunning
	task.Attempts++
	task.LeaseUntil = &lease
	task.StartedAt = &now
	task.UpdatedAt = now
	m.workbuddyTasks[task.ID] = task
	return task, true, nil
}

// AppendWorkBuddyTaskEvents 幂等写入事件，重复 seq 不覆盖。
func (m *Memory) AppendWorkBuddyTaskEvents(
	_ context.Context,
	orgID, deviceID, taskID string,
	events []domain.WorkBuddyTaskEventInput,
) (int64, int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	task, ok := m.workbuddyTasks[taskID]
	if !ok || task.OrgID != orgID || task.DeviceID != deviceID {
		return 0, 0, ErrNotFound
	}
	now := time.Now().UTC()
	existing := make(map[int64]struct{}, len(m.workbuddyEvents[taskID]))
	for _, event := range m.workbuddyEvents[taskID] {
		existing[event.Seq] = struct{}{}
	}
	var lastSeq int64
	added := 0
	for _, event := range events {
		if event.Seq > lastSeq {
			lastSeq = event.Seq
		}
		if _, found := existing[event.Seq]; found {
			continue
		}
		m.workbuddyEvents[taskID] = append(m.workbuddyEvents[taskID], domain.WorkBuddyTaskEvent{
			Seq: event.Seq, Type: event.Type, Data: event.Data, CreatedAt: now,
		})
		existing[event.Seq] = struct{}{}
		added++
	}
	sort.Slice(m.workbuddyEvents[taskID], func(i, j int) bool {
		return m.workbuddyEvents[taskID][i].Seq < m.workbuddyEvents[taskID][j].Seq
	})
	task.UpdatedAt = now
	m.workbuddyTasks[taskID] = task
	return lastSeq, added, nil
}

// CompleteWorkBuddyTask 写入终态；重复回写保持幂等。
func (m *Memory) CompleteWorkBuddyTask(
	_ context.Context,
	orgID, deviceID, taskID, status, errorMessage string,
	result json.RawMessage,
) (domain.WorkBuddyTask, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	task, ok := m.workbuddyTasks[taskID]
	if !ok || task.OrgID != orgID || task.DeviceID != deviceID {
		return domain.WorkBuddyTask{}, ErrNotFound
	}
	if domain.IsTerminalWorkBuddyTask(task.Status) {
		return task, nil
	}
	now := time.Now().UTC()
	task.Status = status
	task.ErrorMessage = errorMessage
	if len(result) > 0 {
		task.Result = result
	}
	task.LeaseUntil = nil
	task.FinishedAt = &now
	task.UpdatedAt = now
	m.workbuddyTasks[taskID] = task
	return task, nil
}

// ListWorkBuddyTaskEvents 按 seq 递增返回事件，支持断线后从 afterSeq 续传。
func (m *Memory) ListWorkBuddyTaskEvents(
	ctx context.Context,
	orgID, taskID string,
	afterSeq int64,
	limit int,
) ([]domain.WorkBuddyTaskEvent, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	task, ok := m.workbuddyTasks[taskID]
	if !ok || task.OrgID != orgID {
		return nil, ErrNotFound
	}
	items := make([]domain.WorkBuddyTaskEvent, 0)
	for _, event := range m.workbuddyEvents[taskID] {
		if event.Seq > afterSeq {
			items = append(items, event)
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Seq < items[j].Seq })
	if limit > 0 && len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}
