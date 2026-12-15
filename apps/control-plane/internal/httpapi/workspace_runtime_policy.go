package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspace"
)

type workspacePolicyView struct {
	workspace.RuntimePolicy
	CanManage          bool                    `json:"canManage"`
	IdleAvailable      bool                    `json:"idleAvailable"`
	WebAccessAvailable bool                    `json:"webAccessAvailable"`
	AIEngineAvailable  bool                    `json:"aiEngineAvailable"`
	NetworkStatus      string                  `json:"networkStatus"`
	NetworkModes       []workspace.NetworkMode `json:"networkModes"`
}

func WithWorkspaceIdleConfigured(configured bool) Option {
	return func(h *Handlers) { h.workspaceIdleConfigured = configured }
}

// WithAIEngineMode 配置控制面的 AI 引擎运行模式。只有 workspace 模式允许按工作区开启。
func WithAIEngineMode(mode string) Option {
	return func(h *Handlers) { h.aiEngineMode = mode }
}

func (m *workspaceHandlers) workspacePolicyNodeAvailable(ctx context.Context) bool {
	if m.workspaceReconciler == nil || m.workspaceReconciler.Runtime == nil {
		return false
	}
	check, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	node, err := m.workspaceReconciler.Runtime.GetNode(check)
	return err == nil && node.Backend == "nerdctl" && node.WorkspaceGenerationFence
}

func (m *workspaceHandlers) workspaceRuntimePolicyView(policy workspace.RuntimePolicy, manage, nodeAvailable bool, kind string) workspacePolicyView {
	status := "applied"
	if policy.NetworkPending {
		status = "pending"
	}
	modes := []workspace.NetworkMode{}
	if nodeAvailable {
		modes = append(modes, workspace.NetworkDeployment)
		if _, err := m.workspaceReconciler.ProfileForNetworkMode(workspace.NetworkPrivate); err == nil {
			modes = append(modes, workspace.NetworkPrivate, workspace.NetworkDisabled)
		}
	}
	return workspacePolicyView{
		RuntimePolicy: policy, CanManage: manage, IdleAvailable: m.workspaceIdleConfigured && nodeAvailable,
		WebAccessAvailable: !m.webAccessDisabled && m.webFetcher != nil,
		AIEngineAvailable:  m.aiEngineMode == "workspace" && kind == domain.WorkspaceKindPersonal,
		NetworkStatus:      status, NetworkModes: modes,
	}
}

func (m *workspaceHandlers) canManageWorkspaceRuntime(ctx context.Context, ws domain.Workspace, actorID string) (bool, error) {
	if ws.Kind == domain.WorkspaceKindPersonal {
		return ws.OwnerUserID == actorID, nil
	}
	members, err := m.store.ListWorkspaceMembers(ctx, ws.OrgID, ws.ID)
	if err != nil {
		return false, err
	}
	for _, member := range members {
		if member.UserID == actorID {
			return member.Role == domain.WorkspaceMemberRoleOwner, nil
		}
	}
	return false, nil
}

func (m *workspaceHandlers) getWorkspaceRuntimePolicy(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	policies, ok := m.store.(workspace.RuntimePolicyStore)
	if !ok {
		m.writeWorkspacePolicyUnavailable(w, r)
		return
	}
	ctx := r.Context()
	policy, err := policies.GetWorkspaceRuntimePolicy(ctx, ws.OrgID, ws.ID)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	manage, err := m.canManageWorkspaceRuntime(ctx, ws, claimsFrom(ctx).Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, m.workspaceRuntimePolicyView(policy, manage, m.workspacePolicyNodeAvailable(ctx), ws.Kind))
}

type workspaceRuntimePolicyInput struct {
	IdleTimeoutSeconds *int
	IdleTimeoutSet     bool
	NetworkMode        workspace.NetworkMode
	NetworkModeSet     bool
	WebAccessEnabled   bool
	WebAccessSet       bool
	AIEngineEnabled    bool
	AIEngineSet        bool
	Revision           int64
}

func decodeWorkspaceRuntimePolicy(w http.ResponseWriter, r *http.Request) (workspaceRuntimePolicyInput, bool) {
	var body struct {
		IdleTimeoutSeconds json.RawMessage `json:"idleTimeoutSeconds"`
		NetworkMode        json.RawMessage `json:"networkMode"`
		WebAccessEnabled   json.RawMessage `json:"webAccessEnabled"`
		AIEngineEnabled    json.RawMessage `json:"aiEngineEnabled"`
		Revision           *int64          `json:"revision"`
	}
	var input workspaceRuntimePolicyInput
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&body) != nil || !errors.Is(decoder.Decode(new(any)), io.EOF) ||
		body.Revision == nil || *body.Revision < 0 {
		return input, false
	}
	input.Revision = *body.Revision
	if len(body.IdleTimeoutSeconds) > 0 {
		if json.Unmarshal(body.IdleTimeoutSeconds, &input.IdleTimeoutSeconds) != nil {
			return workspaceRuntimePolicyInput{}, false
		}
		if input.IdleTimeoutSeconds != nil && (*input.IdleTimeoutSeconds < 1 || *input.IdleTimeoutSeconds > math.MaxInt32) {
			return workspaceRuntimePolicyInput{}, false
		}
		input.IdleTimeoutSet = true
	}
	if len(body.NetworkMode) > 0 {
		var mode *workspace.NetworkMode
		if json.Unmarshal(body.NetworkMode, &mode) != nil || mode == nil {
			return workspaceRuntimePolicyInput{}, false
		}
		switch *mode {
		case workspace.NetworkDeployment, workspace.NetworkPrivate, workspace.NetworkDisabled:
		default:
			return workspaceRuntimePolicyInput{}, false
		}
		input.NetworkMode, input.NetworkModeSet = *mode, true
	}
	if len(body.WebAccessEnabled) > 0 {
		var enabled *bool
		if json.Unmarshal(body.WebAccessEnabled, &enabled) != nil || enabled == nil {
			return workspaceRuntimePolicyInput{}, false
		}
		input.WebAccessEnabled, input.WebAccessSet = *enabled, true
	}
	if len(body.AIEngineEnabled) > 0 {
		var enabled *bool
		if json.Unmarshal(body.AIEngineEnabled, &enabled) != nil || enabled == nil {
			return workspaceRuntimePolicyInput{}, false
		}
		input.AIEngineEnabled, input.AIEngineSet = *enabled, true
	}
	return input, true
}

func (m *workspaceHandlers) updateWorkspaceRuntimePolicy(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	actorID := claimsFrom(ctx).Subject
	manage, err := m.canManageWorkspaceRuntime(ctx, ws, actorID)
	if err != nil || !manage {
		if err == nil {
			err = store.ErrForbidden
		}
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	input, valid := decodeWorkspaceRuntimePolicy(w, r)
	if !valid {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "a valid runtime policy update is required", traceIDFrom(ctx))
		return
	}
	policies, ok := m.store.(workspace.RuntimePolicyStore)
	if !ok {
		m.writeWorkspacePolicyUnavailable(w, r)
		return
	}
	current, err := policies.GetWorkspaceRuntimePolicy(ctx, ws.OrgID, ws.ID)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	if input.Revision != current.Revision {
		m.writeWorkspacePolicyConflict(w, r)
		return
	}
	// 只拒绝把网页访问从停用改为开启的真实迁移；客户端回显已存储的 true
	// （全量 PUT 或重新读取后的保存）在停用的部署上必须照常成功。
	if m.webAccessDisabled && input.WebAccessSet && input.WebAccessEnabled && !current.WebAccessEnabled {
		writeError(w, http.StatusServiceUnavailable, "WEB_ACCESS_UNAVAILABLE",
			"web access is disabled in this deployment", traceIDFrom(ctx))
		return
	}
	// AI 引擎同样只拒绝真实的停用到开启迁移；回显已存储的 true 必须成功。
	if input.AIEngineSet && input.AIEngineEnabled && !current.AIEngineEnabled {
		if ws.Kind != domain.WorkspaceKindPersonal {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
				"the AI engine can only be enabled for personal workspaces", traceIDFrom(ctx))
			return
		}
		if m.aiEngineMode != "workspace" {
			writeError(w, http.StatusServiceUnavailable, "AI_ENGINE_UNAVAILABLE",
				"the AI engine is not available in this deployment mode", traceIDFrom(ctx))
			return
		}
	}
	merged := current
	merged.Revision = input.Revision
	if input.IdleTimeoutSet {
		merged.IdleTimeoutSeconds = input.IdleTimeoutSeconds
	}
	if input.NetworkModeSet {
		merged.NetworkMode = input.NetworkMode
	}
	if input.WebAccessSet {
		merged.WebAccessEnabled = input.WebAccessEnabled
	}
	if input.AIEngineSet {
		merged.AIEngineEnabled = input.AIEngineEnabled
	}
	nodeAvailable := m.workspacePolicyNodeAvailable(ctx)
	networkChanged := merged.NetworkMode != current.NetworkMode
	if networkChanged {
		if _, err := m.workspaceReconciler.ProfileForNetworkMode(merged.NetworkMode); err != nil || !nodeAvailable {
			writeError(w, http.StatusServiceUnavailable, "WORKSPACE_NETWORK_POLICY_UNAVAILABLE",
				"changing workspace network mode requires a compatible node and isolated networking for restrictions", traceIDFrom(ctx))
			return
		}
	}
	idleAvailable := m.workspaceIdleConfigured && nodeAvailable
	idleChanged := (merged.IdleTimeoutSeconds == nil) != (current.IdleTimeoutSeconds == nil) ||
		(merged.IdleTimeoutSeconds != nil && current.IdleTimeoutSeconds != nil &&
			*merged.IdleTimeoutSeconds != *current.IdleTimeoutSeconds)
	if idleChanged && merged.IdleTimeoutSeconds != nil && !idleAvailable {
		m.writeWorkspacePolicyUnavailable(w, r)
		return
	}
	saved, err := policies.SetWorkspaceRuntimePolicy(ctx, ws.OrgID, ws.ID, actorID, merged)
	if errors.Is(err, store.ErrConflict) {
		m.writeWorkspacePolicyConflict(w, r)
		return
	}
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	if networkChanged {
		m.revokeOldWorkspaceNetworkSessions(ctx, ws)
	}
	if saved.Revision != input.Revision {
		payload, _ := json.Marshal(saved)
		if err := m.store.AppendAudit(ctx, store.AuditRecord{
			OrgID: ws.OrgID, ActorID: actorID, Action: "workspace.runtime_policy.update",
			ResourceType: "workspace", ResourceID: ws.ID, TraceID: traceIDFrom(ctx), Payload: payload,
		}); err != nil {
			m.logger.Warn("audit workspace runtime policy", "workspace_id", ws.ID, "err", err)
		}
	}
	status := http.StatusOK
	if saved.NetworkPending {
		status = http.StatusAccepted
		if nodeAvailable {
			// A committed policy must still reach the node if the browser disconnects.
			reconcile, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
			_, applyErr := m.workspaceReconciler.Reconcile(reconcile, ws.OrgID, ws.ID)
			cancel()
			if applyErr != nil {
				m.logger.Warn("apply workspace network policy", "workspace_id", ws.ID, "err", applyErr)
			}
		}
		confirmed, err := policies.GetWorkspaceRuntimePolicy(ctx, ws.OrgID, ws.ID)
		if err == nil {
			if confirmed.Revision != saved.Revision {
				m.writeWorkspacePolicyConflict(w, r)
				return
			}
			saved = confirmed
			if !confirmed.NetworkPending {
				status = http.StatusOK
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, status, m.workspaceRuntimePolicyView(saved, true, nodeAvailable, ws.Kind))
}

func (m *workspaceHandlers) revokeOldWorkspaceNetworkSessions(ctx context.Context, before domain.Workspace) {
	check, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	generation := before.Generation + 1
	if current, err := m.store.GetWorkspace(check, before.OrgID, before.ID); err == nil {
		generation = current.Generation
	}
	if m.terminalHub != nil {
		m.terminalHub.RevokeWorkspaceBeforeGeneration(before.OrgID, before.ID, generation)
	}
	if m.workspaceWebHub != nil {
		m.workspaceWebHub.revokeBeforeGeneration(before.OrgID, before.ID, generation)
	}
}

func (m *workspaceHandlers) writeWorkspacePolicyUnavailable(w http.ResponseWriter, r *http.Request) {
	writeError(w, http.StatusServiceUnavailable, "WORKSPACE_IDLE_POLICY_UNAVAILABLE",
		"automatic idle stop requires a scheduler database and a compatible node", traceIDFrom(r.Context()))
}

func (m *workspaceHandlers) writeWorkspacePolicyConflict(w http.ResponseWriter, r *http.Request) {
	writeError(w, http.StatusConflict, "WORKSPACE_RUNTIME_POLICY_CONFLICT",
		"runtime policy revision changed; reload before saving", traceIDFrom(r.Context()))
}
