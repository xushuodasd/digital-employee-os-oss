package dialog

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/cloudagent/qiyaoengine"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/google/uuid"
)

const qiyaoPersonalAppMaxCalls = 6

var errQiyaoUnverifiedDraft = errors.New("qiyao ai engine did not verify the working draft")

type personalAppToolModel interface {
	ForToolRun(ctx context.Context, orgID, ownerID, runID string) (dialogofficial.ToolRun, error)
}

func (w *Worker) runPersonalAppEngine(ctx context.Context, job Job, volumeID string, runID uuid.UUID, rules []personalAppRule, messages []ChatMessage, base json.RawMessage, pin *personalAppToolRun) (domain.PersonalAppDefinition, error) {
	var zero domain.PersonalAppDefinition
	wireMessages, err := json.Marshal(messages)
	if err != nil {
		return zero, err
	}
	draft := &personalAppEngineDraft{
		worker: w, job: job, volumeID: volumeID, rules: rules,
		filePath:     path.Join(job.ProjectID, "versions", runID.String()+".draft.json"),
		base:         base,
		canSelectWeb: pin != nil,
	}
	tools := []qiyaoengine.Tool{
		{Name: "read_candidate", Description: "读取当前运行的工作草稿。首次构建可以为空。"},
		// An intentional rewrite may restore an earlier draft after a
		// different one. Pi must dispatch it instead of reusing its receipt.
		{Name: "write_candidate", Description: "写入这次运行的工作草稿。写入后需重新校验。", Fields: map[string]string{
			"definition": "完整 WebOS 个人应用定义的 JSON 文本",
		}},
		{Name: "validate_candidate", Description: "从 Linux 工作区读回当前草稿，按 WebOS 个人应用定义校验。"},
	}
	if draft.canSelectWeb {
		tools = append(tools, qiyaoengine.Tool{
			Name: "select_web_candidate", Description: "本轮用户明确要求网页、首页、布局、视觉风格或交互改版时，切换到同一应用的 Linux 网页构建。仅在写入记录候选前可用。",
		})
	}
	result, err := w.runPinnedPersonalAppToolEngine(ctx, job, qiyaoengine.Config{
		Messages: wireMessages, MaxModelCalls: min(w.maxCalls, qiyaoPersonalAppMaxCalls),
		Tools: tools, CallTool: draft.call,
	}, pin)
	if err != nil {
		return zero, err
	}
	if draft.checked == nil || (result.Finish != "" && result.Finish != "stop") {
		return zero, errQiyaoUnverifiedDraft
	}
	if _, _, err := w.authorize(ctx, job); err != nil {
		return zero, err
	}
	raw, err := draft.read(ctx)
	if err != nil || sha256.Sum256(raw) != draft.writtenDigest {
		return zero, errQiyaoUnverifiedDraft
	}
	return *draft.checked, nil
}

type personalAppToolRun struct {
	run      dialogofficial.ToolRun
	lastStep int
}

func (w *Worker) pinPersonalAppToolRun(ctx context.Context, job Job) (*personalAppToolRun, error) {
	if w.personalAppTools == nil {
		return nil, ErrPersonalAppUnavailable
	}
	if _, _, err := w.authorize(ctx, job); err != nil {
		return nil, err
	}
	run, err := w.personalAppTools.ForToolRun(ctx, job.OrgID, job.OwnerID, job.RunID)
	if err != nil {
		return nil, err
	}
	return &personalAppToolRun{run: run}, nil
}

func (w *Worker) runPersonalAppToolEngine(ctx context.Context, job Job, cfg qiyaoengine.Config) (qiyaoengine.Result, error) {
	return w.runPinnedPersonalAppToolEngine(ctx, job, cfg, nil)
}

func (w *Worker) runPinnedPersonalAppToolEngine(ctx context.Context, job Job, cfg qiyaoengine.Config, pin *personalAppToolRun) (qiyaoengine.Result, error) {
	if pin == nil {
		var err error
		pin, err = w.pinPersonalAppToolRun(ctx, job)
		if err != nil {
			return qiyaoengine.Result{}, err
		}
	}
	run := pin.run
	offset := pin.lastStep
	cfg.Model = run.ModelID
	if run.ContextTokens > 0 {
		cfg.Limits = &qiyaoengine.Limits{
			ContextWindow: run.ContextTokens, MaxOutputTokens: run.MaxOutputTokens,
		}
	}
	cfg.Ask = func(callCtx context.Context, step int, messages, tools json.RawMessage) (json.RawMessage, error) {
		if _, _, err := w.authorize(callCtx, job); err != nil {
			return nil, err
		}
		step += offset
		pin.lastStep = max(pin.lastStep, step)
		turn, err := run.Complete(callCtx, step, messages, tools)
		if err != nil {
			return nil, err
		}
		return json.Marshal(turn)
	}
	if w.aiEngineMode == "workspace" {
		source, err := qiyaoengine.Source()
		if err != nil {
			return qiyaoengine.Result{}, err
		}
		// Fixed fields only: no prompt, model text, or file content.
		w.logger.Info("workspace ai engine run started",
			"mode", "workspace", "org_id", job.OrgID,
			"workspace_id", job.WorkspaceID, "run_id", job.RunID)
		stream, err := w.engineHost.Open(ctx, job, source, w.maxRuntime)
		if err != nil {
			w.logger.Info("workspace ai engine run finished",
				"mode", "workspace", "org_id", job.OrgID,
				"workspace_id", job.WorkspaceID, "run_id", job.RunID, "result", "failed")
			return qiyaoengine.Result{}, err
		}
		defer stream.Close()
		result, runErr := qiyaoengine.RunStream(ctx, cfg, stream)
		outcome := "succeeded"
		if runErr != nil && !errors.Is(runErr, errWebCandidateSelected) {
			outcome = "failed"
		}
		w.logger.Info("workspace ai engine run finished",
			"mode", "workspace", "org_id", job.OrgID,
			"workspace_id", job.WorkspaceID, "run_id", job.RunID, "result", outcome)
		return result, runErr
	}
	return qiyaoengine.Run(ctx, cfg)
}

type personalAppEngineDraft struct {
	worker        *Worker
	job           Job
	volumeID      string
	filePath      string
	base          json.RawMessage
	canSelectWeb  bool
	dirty         bool
	rules         []personalAppRule
	writtenDigest [sha256.Size]byte
	checked       *domain.PersonalAppDefinition
}

type personalAppToolResult struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
	Content string `json:"content,omitempty"`
}

func (draft *personalAppEngineDraft) call(ctx context.Context, name string, args map[string]string) (any, error) {
	if _, _, err := draft.worker.authorize(ctx, draft.job); err != nil {
		return nil, err
	}
	result, note, err := draft.execute(ctx, name, args)
	if err != nil && !errors.Is(err, errWebCandidateSelected) {
		return nil, err
	}
	if recordErr := draft.worker.recordPersonalAppTool(ctx, draft.job, name, note); recordErr != nil {
		return nil, recordErr
	}
	return result, err
}

func (w *Worker) recordPersonalAppTool(ctx context.Context, job Job, name, note string) error {
	recordCtx, cancel := context.WithTimeout(ctx, storeCallTimeout)
	defer cancel()
	if err := w.store.RecordTool(recordCtx, job, name, note, ""); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if errors.Is(err, dialogstore.ErrLeaseLost) {
			return ErrLeaseLost
		}
		return ErrPersistence
	}
	return nil
}

func (draft *personalAppEngineDraft) execute(ctx context.Context, name string, args map[string]string) (personalAppToolResult, string, error) {
	switch name {
	case "select_web_candidate":
		if !draft.canSelectWeb {
			return personalAppToolResult{}, "", ErrInvalidAction
		}
		if draft.dirty {
			return personalAppToolResult{Message: "记录候选已写入，本轮不能切换构建类型。"}, "记录候选已写入，未切换构建类型。", nil
		}
		return personalAppToolResult{}, "七曜AI引擎已选择为同一应用生成 Linux 网页候选。", errWebCandidateSelected
	case "read_candidate":
		raw, err := draft.read(ctx)
		if errors.Is(err, nodeagent.ErrNotFound) {
			if len(draft.base) > 0 {
				return personalAppToolResult{OK: true, Message: "已读取修改前的应用定义。", Content: string(draft.base)}, "七曜AI引擎已读取修改前的应用定义。", nil
			}
			return personalAppToolResult{OK: true, Message: "当前运行还没有草稿。"}, "七曜AI引擎检查了工作区，当前运行尚无草稿。", nil
		}
		if err != nil {
			return personalAppToolResult{}, "", err
		}
		return personalAppToolResult{OK: true, Message: "已读取当前草稿。", Content: string(raw)}, "七曜AI引擎已读取工作草稿。", nil
	case "write_candidate":
		draft.checked = nil
		raw := args["definition"]
		if len(raw) == 0 || len(raw) > domain.MaxPersonalAppDefinitionBytes || !utf8.ValidString(raw) {
			return personalAppToolResult{Message: "定义必须是非空 UTF-8 文本，且最多 512 KiB。"}, "七曜AI引擎提交的工作草稿超出文本限制。", nil
		}
		if err := draft.worker.checkPersonalAppRules(ctx, draft.volumeID, draft.job, draft.rules); err != nil {
			return personalAppToolResult{}, "", err
		}
		if _, _, err := draft.worker.authorize(ctx, draft.job); err != nil {
			return personalAppToolResult{}, "", err
		}
		if err := draft.worker.volumes.Upload(ctx, draft.volumeID, draft.job.OrgID, draft.filePath, strings.NewReader(raw), int64(len(raw))); err != nil {
			return personalAppToolResult{}, "", ErrWorkspace
		}
		draft.writtenDigest = sha256.Sum256([]byte(raw))
		draft.dirty = true
		return personalAppToolResult{OK: true, Message: "工作草稿已写入。"}, "七曜AI引擎已写入工作草稿。", nil
	case "validate_candidate":
		draft.checked = nil
		raw, err := draft.read(ctx)
		if errors.Is(err, nodeagent.ErrNotFound) {
			return personalAppToolResult{Message: "请先写入工作草稿，再重新校验。"}, "七曜AI引擎尚未读取到可校验的草稿。", nil
		}
		if err != nil {
			return personalAppToolResult{}, "", err
		}
		if sha256.Sum256(raw) != draft.writtenDigest {
			return personalAppToolResult{Message: "工作区草稿与本次写入的内容不一致，请重新写入。"}, "七曜AI引擎发现工作草稿与写入内容不一致。", nil
		}
		definition, err := domain.DecodePersonalAppDefinition(raw)
		if err != nil {
			return personalAppToolResult{Message: boundObservation(err.Error())}, "七曜AI引擎校验失败，已返回修正提示。", nil
		}
		draft.checked = &definition
		return personalAppToolResult{OK: true, Message: "工作区草稿通过 WebOS v1 定义校验。"}, "七曜AI引擎已从工作区读回并校验通过。", nil
	default:
		return personalAppToolResult{}, "", ErrInvalidAction
	}
}

func (draft *personalAppEngineDraft) read(ctx context.Context) ([]byte, error) {
	file, size, err := draft.worker.volumes.Download(ctx, draft.volumeID, draft.job.OrgID, draft.filePath)
	if errors.Is(err, nodeagent.ErrNotFound) {
		return nil, nodeagent.ErrNotFound
	}
	if err != nil {
		return nil, ErrWorkspace
	}
	defer file.Close()
	if size > domain.MaxPersonalAppDefinitionBytes {
		return nil, ErrWorkspace
	}
	raw, err := io.ReadAll(io.LimitReader(file, domain.MaxPersonalAppDefinitionBytes+1))
	if err != nil || len(raw) > domain.MaxPersonalAppDefinitionBytes || !utf8.Valid(raw) {
		return nil, ErrWorkspace
	}
	return raw, nil
}
