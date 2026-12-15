package store

import (
	"context"
	"encoding/json"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

// IdentityStore 账号、成员、角色与个人访问令牌的读取和写入。
type IdentityStore interface {
	LoginLookup(ctx context.Context, email string) (domain.LoginUser, error)
	GetUser(ctx context.Context, orgID, userID string) (domain.User, error)
	ListUsers(ctx context.Context, orgID string) ([]domain.User, error)
	// M10.4 权限深化：成员、角色与临时授权的管理入口。
	CreateMember(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.MemberCreate,
	) (domain.User, error)
	UpdateMember(
		ctx context.Context,
		orgID, actorID, traceID, userID string,
		input domain.MemberUpdate,
	) (domain.User, error)
	ListRoleDefinitions(ctx context.Context, orgID string) ([]domain.RoleDefinition, error)
	CreateRoleDefinition(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.RoleInput,
	) (domain.RoleDefinition, error)
	UpdateRoleDefinition(
		ctx context.Context,
		orgID, actorID, traceID, roleID string,
		input domain.RoleInput,
	) (domain.RoleDefinition, error)
	DeleteRoleDefinition(ctx context.Context, orgID, actorID, traceID, roleID string) error
	// 个人访问令牌只保存哈希，解析走 SECURITY DEFINER 函数以支持无租户上下文的鉴权。
	CreatePersonalAccessToken(
		ctx context.Context,
		orgID, userID, actorID, traceID string,
		input domain.PATInput,
	) (domain.PersonalAccessToken, error)
	ListPersonalAccessTokens(
		ctx context.Context,
		orgID, userID string,
	) ([]domain.PersonalAccessToken, error)
	RevokePersonalAccessToken(
		ctx context.Context,
		orgID, userID, tokenID, actorID, traceID string,
	) error
	ResolvePersonalAccessToken(ctx context.Context, tokenHash string) (domain.PATPrincipal, error)
}

// AppStore 应用市场：应用清单、安装订阅、授权、评价与官方应用个人状态。
type AppStore interface {
	ListApps(ctx context.Context, orgID string) ([]domain.App, error)
	ListPlatformApps(ctx context.Context) ([]domain.App, error)
	SetAppStatus(
		ctx context.Context,
		orgID, actorID, appID, status, traceID string,
	) (domain.App, error)
	GetAppDetail(ctx context.Context, orgID, appID string) (domain.AppDetail, error)
	GetOfficialAppState(ctx context.Context, orgID, ownerID, appID string) (domain.OfficialAppUserState, error)
	SaveOfficialAppState(
		ctx context.Context, orgID, ownerID, appID string, state domain.OfficialAppUserState,
	) (domain.OfficialAppUserState, error)
	CreateAppReview(
		ctx context.Context,
		orgID, userID, appID, traceID string,
		rating int,
		comment string,
	) (domain.AppReview, error)
	InstallApp(
		ctx context.Context,
		orgID, actorID, appID, version, traceID, idempotencyKey, requestHash string,
		scopes []string,
		subscribe bool,
	) (domain.Install, bool, error)
	UpgradeApp(
		ctx context.Context,
		orgID, actorID, appID, traceID string,
		scopes []string,
	) (domain.Install, error)
	SubscribeApp(
		ctx context.Context,
		orgID, actorID, appID, traceID string,
	) (domain.Install, error)
	CancelAppSubscription(
		ctx context.Context,
		orgID, actorID, appID, traceID string,
	) (domain.Install, error)
	RefundAppSubscription(
		ctx context.Context,
		orgID, actorID, appID, traceID string,
	) (domain.Install, error)
	UninstallApp(ctx context.Context, orgID, actorID, appID, traceID string) error
	CreateGrant(
		ctx context.Context,
		orgID, actorID, appID, traceID string,
		req domain.GrantRequest,
	) (domain.Grant, error)
}

// AuditStore 动作审计的写入、查询、校验与锚点导出。
type AuditStore interface {
	// ListAudit 按筛选条件分页返回审计条目。
	ListAudit(ctx context.Context, orgID string, filter domain.AuditFilter) ([]domain.AuditEntry, error)
	// AppendAudit 追加一条动作审计；payload 原文不入库，只落哈希。
	AppendAudit(ctx context.Context, rec AuditRecord) error
	VerifyAudit(ctx context.Context, orgID string) (domain.AuditVerification, error)
	AuditAnchor(ctx context.Context, orgID string) (domain.AuditAnchor, error)
}

// BidStore 招投标公告与关注状态。
type BidStore interface {
	ListBidNotices(ctx context.Context, limit int) ([]domain.BidNotice, error)
	GetBidNotice(ctx context.Context, id string) (domain.BidNotice, error)
	UpsertBidNotices(ctx context.Context, notices []domain.BidNotice) (int, error)
	GetBidProfile(ctx context.Context, orgID string) (domain.BidProfile, error)
	GetBidFollows(ctx context.Context, orgID string) (map[string]domain.BidFollow, error)
	UpsertBidFollow(
		ctx context.Context,
		orgID, noticeID, status, note string,
	) (domain.BidFollow, error)
	DeleteBidFollow(ctx context.Context, orgID, noticeID string) error
}

// OpportunityStore 商机及其阶段与活动记录。
type OpportunityStore interface {
	ListOpportunities(
		ctx context.Context,
		orgID string,
		filter domain.OpportunityFilter,
	) ([]domain.Opportunity, error)
	GetOpportunity(ctx context.Context, orgID, opportunityID string) (domain.Opportunity, error)
	CreateOpportunity(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.OpportunityInput,
	) (domain.Opportunity, error)
	UpdateOpportunity(
		ctx context.Context,
		orgID, opportunityID, actorID, traceID string,
		input domain.OpportunityUpdate,
	) (domain.Opportunity, error)
	ChangeOpportunityStage(
		ctx context.Context,
		orgID, opportunityID, actorID, stage, note, lostReason, traceID string,
	) (domain.Opportunity, error)
	AddOpportunityActivity(
		ctx context.Context,
		orgID, opportunityID, actorID, traceID string,
		input domain.OpportunityActivityInput,
	) (domain.Opportunity, error)
	DeleteOpportunity(ctx context.Context, orgID, opportunityID, actorID, traceID string) error
}

// ApprovalStore 审批单、审批模板与审批策略。
type ApprovalStore interface {
	CreateApproval(
		ctx context.Context,
		orgID, requesterID, traceID string,
		input domain.ApprovalCreate,
	) (domain.Approval, error)
	ListApprovals(
		ctx context.Context,
		orgID string,
		filter domain.ApprovalFilter,
	) (domain.ApprovalList, error)
	ApprovalSummary(ctx context.Context, orgID, userID string) (domain.ApprovalSummary, error)
	GetApproval(ctx context.Context, orgID, approvalID string) (domain.Approval, error)
	SubmitApproval(
		ctx context.Context,
		orgID, approvalID, actorID, traceID string,
	) (domain.Approval, error)
	DecideApproval(
		ctx context.Context,
		orgID, approvalID, actorID string,
		actorIsAdmin bool,
		action, comment, traceID string,
	) (domain.Approval, error)
	AddApprovalApprover(
		ctx context.Context,
		orgID, approvalID, actorID string,
		actorIsAdmin bool,
		approverID, comment, traceID string,
	) (domain.Approval, error)
	TransferApprovalStep(
		ctx context.Context,
		orgID, approvalID, actorID, toApproverID, comment, traceID string,
	) (domain.Approval, error)
	AddApprovalComment(
		ctx context.Context,
		orgID, approvalID, actorID, body, traceID string,
	) (domain.Approval, error)
	RemindApproval(
		ctx context.Context,
		orgID, approvalID, actorID string,
		actorIsAdmin bool,
		traceID string,
	) (domain.Approval, error)
	CancelApproval(
		ctx context.Context,
		orgID, approvalID, actorID, traceID string,
	) (domain.Approval, error)
	ListApprovalTemplates(ctx context.Context, orgID string) ([]domain.ApprovalTemplate, error)
	CreateApprovalTemplate(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.ApprovalTemplateInput,
	) (domain.ApprovalTemplate, error)
	DeleteApprovalTemplate(ctx context.Context, orgID, templateID, actorID, traceID string) error
	ListApprovalPolicies(ctx context.Context, orgID string) ([]domain.ApprovalPolicy, error)
	GetApprovalPolicy(ctx context.Context, orgID, kind string) (domain.ApprovalPolicy, error)
	UpsertApprovalPolicy(
		ctx context.Context,
		orgID, actorID, traceID string,
		policy domain.ApprovalPolicy,
	) (domain.ApprovalPolicy, error)
}

// DeckStore 演示文稿。
type DeckStore interface {
	ListDecks(ctx context.Context, orgID string, limit int) ([]domain.Deck, error)
	GetDeck(ctx context.Context, orgID, deckID string) (domain.Deck, error)
	CreateDeck(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.DeckInput,
	) (domain.Deck, error)
	UpdateDeck(
		ctx context.Context,
		orgID, deckID, actorID, traceID string,
		input domain.DeckInput,
	) (domain.Deck, error)
}

// CopilotStore Copilot 会话与工具调用记录。
type CopilotStore interface {
	ListConversations(
		ctx context.Context,
		orgID, userID string,
		limit int,
	) ([]domain.Conversation, error)
	GetConversation(
		ctx context.Context,
		orgID, userID, conversationID string,
	) (domain.Conversation, error)
	CreateConversation(
		ctx context.Context,
		orgID, userID, title, model, traceID string,
	) (domain.Conversation, error)
	DeleteConversation(
		ctx context.Context,
		orgID, userID, conversationID, traceID string,
	) error
	AppendCopilotTurn(
		ctx context.Context,
		orgID, userID string,
		input domain.CopilotTurnInput,
	) (domain.Conversation, error)
	CreateToolCall(
		ctx context.Context,
		orgID, userID string,
		input domain.ToolCallInput,
	) (domain.ToolCall, error)
	GetToolCall(
		ctx context.Context,
		orgID, userID, toolCallID string,
	) (domain.ToolCall, error)
	UpdateToolCall(
		ctx context.Context,
		orgID, userID, toolCallID, status string,
		result json.RawMessage,
		errorMessage, traceID string,
	) (domain.ToolCall, error)
}

// BillingStore 钱包、流水、预算与账单聚合。
type BillingStore interface {
	GetWallet(ctx context.Context, orgID string) (domain.Wallet, error)
	ListLedger(ctx context.Context, orgID string, limit, offset int) ([]domain.LedgerEntry, error)
	TopUp(
		ctx context.Context,
		orgID, actorID, traceID, idempotencyKey, requestHash string,
		amountMicros int64,
	) (domain.Wallet, bool, error)
	Reserve(ctx context.Context, input domain.ReservationInput) (domain.Reservation, error)
	Settle(ctx context.Context, input domain.SettlementInput) (domain.Reservation, error)
	Release(ctx context.Context, orgID, requestID string) (domain.Reservation, error)
	ListBudgets(ctx context.Context, orgID string) ([]domain.Budget, error)
	UpsertBudget(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.BudgetInput,
	) (domain.Budget, error)
	DeleteBudget(ctx context.Context, orgID, budgetID, actorID, traceID string) error
	BillingSummary(ctx context.Context, orgID string, days int) (domain.BillingSummary, error)
	UpstreamUsage(ctx context.Context, orgID string, from, to time.Time, includeOfficialCosts bool) ([]domain.UpstreamUsage, error)
	// Dashboard 聚合销售、成本、审批、活动量与趋势，供经营看板使用。
	Dashboard(ctx context.Context, orgID string, query domain.DashboardQuery) (domain.Dashboard, error)
}

// ReportStore 汇报生成、渠道、投递与定时调度。
type ReportStore interface {
	// M10.6 汇报生产：按看板口径生成汇报，并管理模板、飞书渠道、投递与定时设置。
	ListReports(ctx context.Context, orgID string, filter domain.ReportFilter) (domain.ReportList, error)
	GetReport(ctx context.Context, orgID, reportID string) (domain.Report, error)
	// CreateReport 生成一份汇报；定时汇报按 org+kind+period 幂等，created 为 false 时返回已有汇报。
	CreateReport(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.ReportCreate,
	) (domain.Report, bool, error)
	ListReportTemplates(ctx context.Context, orgID string) ([]domain.ReportTemplate, error)
	CreateReportTemplate(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.ReportTemplateInput,
	) (domain.ReportTemplate, error)
	UpdateReportTemplate(
		ctx context.Context,
		orgID, templateID, actorID, traceID string,
		input domain.ReportTemplateInput,
	) (domain.ReportTemplate, error)
	DeleteReportTemplate(ctx context.Context, orgID, templateID, actorID, traceID string) error
	ListReportChannels(ctx context.Context, orgID string) ([]domain.ReportChannel, error)
	CreateReportChannel(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.ReportChannelInput,
	) (domain.ReportChannel, error)
	UpdateReportChannel(
		ctx context.Context,
		orgID, channelID, actorID, traceID string,
		input domain.ReportChannelInput,
	) (domain.ReportChannel, error)
	DeleteReportChannel(ctx context.Context, orgID, channelID, actorID, traceID string) error
	ListReportDeliveries(ctx context.Context, orgID, reportID string) ([]domain.ReportDelivery, error)
	CreateReportDelivery(
		ctx context.Context,
		orgID, reportID, channelID, actorID, traceID string,
	) (domain.ReportDelivery, error)
	// CreateReportDeliveriesForChannels 为启用渠道补建投递，供定时汇报自动分发使用。
	CreateReportDeliveriesForChannels(
		ctx context.Context,
		orgID, reportID, actorID, traceID string,
	) ([]domain.ReportDelivery, error)
	GetReportSchedule(ctx context.Context, orgID string) (domain.ReportSchedule, error)
	UpdateReportSchedule(
		ctx context.Context,
		orgID, actorID, traceID string,
		weeklyEnabled, monthlyEnabled bool,
	) (domain.ReportSchedule, error)
	// 以下方法供后台调度器跨租户扫描，调用方必须使用管理员连接。
	ListAllReportSchedules(ctx context.Context) ([]domain.ReportSchedule, error)
	ListPendingReportDeliveries(
		ctx context.Context,
		now time.Time,
		limit int,
	) ([]domain.ReportDeliveryJob, error)
	ClaimReportDelivery(
		ctx context.Context,
		orgID, deliveryID string,
		now time.Time,
	) (bool, error)
	FinishReportDelivery(ctx context.Context, orgID, deliveryID, status, lastError string) error
}

// EmployeeStore 数字员工及其账单聚合。
type EmployeeStore interface {
	ListEmployees(ctx context.Context, orgID string) ([]domain.DigitalEmployee, error)
	GetEmployee(ctx context.Context, orgID, employeeID string) (domain.DigitalEmployee, error)
	CreateEmployee(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.EmployeeInput,
	) (domain.DigitalEmployee, error)
	UpdateEmployee(
		ctx context.Context,
		orgID, employeeID, actorID, traceID string,
		input domain.EmployeeInput,
	) (domain.DigitalEmployee, error)
	DeleteEmployee(ctx context.Context, orgID, employeeID, actorID, traceID string) error
	EmployeeSummary(ctx context.Context, orgID string) (domain.EmployeeSummary, error)
	// 员工账单按账期聚合运行记录；组织账单包含零用量员工，详情返回按日与按触发方式拆分。
	EmployeeBillingOverview(
		ctx context.Context,
		orgID string,
		from, to time.Time,
	) (domain.EmployeeBillingOverview, error)
	EmployeeBillingDetail(
		ctx context.Context,
		orgID, employeeID string,
		from, to time.Time,
	) (domain.EmployeeBillingDetail, error)
}

// EmployeeRunStore 数字员工运行记录，供后台执行器使用。
type EmployeeRunStore interface {
	ListEmployeeRuns(
		ctx context.Context,
		orgID, employeeID string,
		limit int,
	) ([]domain.EmployeeRun, error)
	GetEmployeeRun(ctx context.Context, orgID, runID string) (domain.EmployeeRun, error)
	CreateEmployeeRun(
		ctx context.Context,
		orgID, employeeID, trigger, requestedBy, input, traceID string,
	) (domain.EmployeeRun, error)
	StartEmployeeRun(ctx context.Context, orgID, runID string) (domain.EmployeeRun, error)
	FinishEmployeeRun(
		ctx context.Context,
		orgID, runID string,
		result domain.EmployeeRunResult,
	) (domain.EmployeeRun, error)
}

// DesktopTaskStore 桌面任务与个人令牌限额统计。
type DesktopTaskStore interface {
	// 桌面任务按 org + user 隔离；执行结果由 worker 通过 Start/Finish 回写。
	// 带幂等键时同一 org + user 重复提交返回原任务，replayed 为 true。
	CreateDesktopTask(
		ctx context.Context,
		orgID, userID string,
		input domain.DesktopTaskInput,
		traceID string,
	) (domain.DesktopTask, bool, error)
	// CountDesktopTasksSince 按个人令牌统计指定时间后的任务数，用于 Agent Gateway 日限额。
	CountDesktopTasksSince(
		ctx context.Context,
		orgID, userID, patTokenID string,
		since time.Time,
	) (int, error)
	// FindDesktopTaskByIdempotencyKey 用于在限额校验前识别重放请求，避免重放被误判超限。
	FindDesktopTaskByIdempotencyKey(
		ctx context.Context,
		orgID, userID, idempotencyKey string,
	) (domain.DesktopTask, error)
	ListDesktopTasks(
		ctx context.Context,
		orgID, userID, status string,
		limit int,
	) ([]domain.DesktopTask, error)
	GetDesktopTask(ctx context.Context, orgID, userID, taskID string) (domain.DesktopTask, error)
	StartDesktopTask(ctx context.Context, orgID, taskID string) (domain.DesktopTask, error)
	FinishDesktopTask(
		ctx context.Context,
		orgID, taskID string,
		result domain.DesktopTaskResult,
	) (domain.DesktopTask, error)
	CancelDesktopTask(
		ctx context.Context,
		orgID, userID, taskID, traceID string,
	) (domain.DesktopTask, error)
}

// DesktopWebhookStore 桌面回调注册与投递结果。
type DesktopWebhookStore interface {
	CreateDesktopWebhook(
		ctx context.Context,
		orgID, userID string,
		input domain.DesktopWebhookInput,
		secret, traceID string,
	) (domain.DesktopWebhook, error)
	ListDesktopWebhooks(ctx context.Context, orgID, userID string) ([]domain.DesktopWebhook, error)
	DeleteDesktopWebhook(
		ctx context.Context,
		orgID, userID, webhookID, traceID string,
	) error
	ListActiveDesktopWebhooks(ctx context.Context, orgID string) ([]domain.DesktopWebhook, error)
	RecordDesktopWebhookDelivery(
		ctx context.Context,
		orgID, webhookID string,
		status int,
		errMessage string,
	) error
}

// WorkBuddyStore WorkBuddy 设备配对、任务租约与事件流。
type WorkBuddyStore interface {
	// WorkBuddy 设备接入：配对码只存哈希，配对在无租户上下文时通过安全函数完成。
	CreateWorkBuddyPairingCode(
		ctx context.Context,
		orgID, userID, codeHash string,
		expiresAt time.Time,
	) error
	ConsumeWorkBuddyPairingCode(
		ctx context.Context,
		input domain.WorkBuddyPairInput,
	) (domain.WorkBuddyDevice, error)
	ResolveWorkBuddyDevice(ctx context.Context, tokenHash string) (domain.WorkBuddyDevicePrincipal, error)
	ListWorkBuddyDevices(ctx context.Context, orgID string) ([]domain.WorkBuddyDevice, error)
	RevokeWorkBuddyDevice(ctx context.Context, orgID, deviceID, actorID, traceID string) error
	UpdateWorkBuddyCapabilities(
		ctx context.Context,
		orgID, deviceID, appVersion string,
		capabilities json.RawMessage,
	) (domain.WorkBuddyDevice, error)
	HeartbeatWorkBuddyDevice(ctx context.Context, orgID, deviceID string) (domain.WorkBuddyHeartbeat, error)
	CreateWorkBuddyTask(
		ctx context.Context,
		orgID, userID string,
		input domain.WorkBuddyTaskInput,
	) (domain.WorkBuddyTask, error)
	ListWorkBuddyTasks(ctx context.Context, orgID string, limit int) ([]domain.WorkBuddyTask, error)
	GetWorkBuddyTask(ctx context.Context, orgID, taskID string) (domain.WorkBuddyTask, error)
	// LeaseWorkBuddyTask 先把过期租约任务退回队列，再原子领取一条任务。
	LeaseWorkBuddyTask(
		ctx context.Context,
		orgID, deviceID string,
		leaseFor time.Duration,
	) (domain.WorkBuddyTask, bool, error)
	// AppendWorkBuddyTaskEvents 按 (task_id, seq) 幂等写入，返回最大序号与新增条数。
	AppendWorkBuddyTaskEvents(
		ctx context.Context,
		orgID, deviceID, taskID string,
		events []domain.WorkBuddyTaskEventInput,
	) (int64, int, error)
	CompleteWorkBuddyTask(
		ctx context.Context,
		orgID, deviceID, taskID, status, errorMessage string,
		result json.RawMessage,
	) (domain.WorkBuddyTask, error)
	ListWorkBuddyTaskEvents(
		ctx context.Context,
		orgID, taskID string,
		afterSeq int64,
		limit int,
	) ([]domain.WorkBuddyTaskEvent, error)
}

// BrowserStore 设备浏览器会话的编排与接管。
type BrowserStore interface {
	// 浏览器会话：会话挂在设备下，控制面只编排状态与访问控制。
	CreateBrowserSession(
		ctx context.Context,
		orgID, userID string,
		input domain.BrowserSessionInput,
	) (domain.BrowserSession, error)
	ListBrowserSessions(ctx context.Context, orgID, deviceID string, limit int) ([]domain.BrowserSession, error)
	GetBrowserSession(ctx context.Context, orgID, sessionID string) (domain.BrowserSession, error)
	// ReportBrowserSession 由设备上报 CDP 端点、页面地址与视口。
	ReportBrowserSession(
		ctx context.Context,
		orgID, deviceID, sessionID string,
		report domain.BrowserSessionReport,
	) (domain.BrowserSession, error)
	// TakeoverBrowserSession 真人接管：AI 动作在此之前必须等待，取消接管恢复 active。
	TakeoverBrowserSession(
		ctx context.Context,
		orgID, sessionID, actorID string,
		takeover bool,
	) (domain.BrowserSession, error)
	// CloseBrowserSession 关闭会话；ip 用于审计记录来源地址。
	CloseBrowserSession(
		ctx context.Context,
		orgID, sessionID, actorID, traceID, ip string,
	) (domain.BrowserSession, error)
}

// WorkspaceStore Linux 工作区、成员、Web 应用与期望状态。
type WorkspaceStore interface {
	// Linux 工作区：个人工作区按 org+owner 唯一；期望状态写入后由协调循环收敛到节点。
	EnsurePersonalWorkspace(
		ctx context.Context,
		orgID, ownerUserID, runtimeProfileID string,
	) (domain.Workspace, bool, error)
	EnsureTeamWorkspace(
		ctx context.Context,
		orgID, actorUserID, runtimeProfileID string,
	) (domain.Workspace, bool, error)
	GetWorkspace(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error)
	ListWorkspaces(ctx context.Context, orgID, viewerUserID string) ([]domain.Workspace, error)
	UserCanAccessWorkspace(
		ctx context.Context,
		orgID, workspaceID, userID string,
	) (bool, error)
	ListWorkspaceMembers(
		ctx context.Context,
		orgID, workspaceID string,
	) ([]domain.WorkspaceMembership, error)
	AddWorkspaceMember(
		ctx context.Context,
		orgID, workspaceID, actorUserID, userID, role string,
	) (domain.WorkspaceMembership, error)
	RemoveWorkspaceMember(
		ctx context.Context,
		orgID, workspaceID, actorUserID, userID string,
	) error
	RegisterWorkspaceWebApp(
		ctx context.Context,
		orgID, workspaceID, actorUserID string,
		port int,
		label string,
	) (domain.WorkspaceWebApp, error)
	ListWorkspaceWebApps(
		ctx context.Context,
		orgID, workspaceID, actorUserID string,
	) ([]domain.WorkspaceWebApp, error)
	GetWorkspaceWebAppByPort(
		ctx context.Context,
		orgID, workspaceID string,
		port int,
	) (domain.WorkspaceWebApp, error)
	SetWorkspaceDesiredState(
		ctx context.Context,
		orgID, workspaceID, actorUserID, desired string,
	) (domain.Workspace, error)
	ApplyWorkspaceObservation(
		ctx context.Context,
		orgID, workspaceID string,
		obs domain.WorkspaceObservation,
	) (domain.Workspace, error)
}

// StopPersonalProgram removes the running workloads of one immutable program version.
// It is called while the owning application row is locked against launches and builds.
type StopPersonalProgram func(context.Context, domain.PersonalApp, string, string) error

// PersonalAppStore 个人应用及其托管记录。
type PersonalAppStore interface {
	// 七曜巡星个人应用：应用与托管数据都按 org + owner + app 隔离。
	// 应用必须绑定调用者的个人工作区；记录写入在应用行锁内校验容量，
	// 修改通过版本号做并发检查。
	ListPersonalApps(ctx context.Context, orgID, ownerUserID string) ([]domain.PersonalApp, error)
	GetPersonalApp(ctx context.Context, orgID, ownerUserID, appID string) (domain.PersonalApp, error)
	CreatePersonalApp(
		ctx context.Context,
		orgID, ownerUserID, traceID string,
		input domain.PersonalAppInput,
	) (domain.PersonalApp, error)
	DeletePersonalApp(ctx context.Context, orgID, ownerUserID, appID, traceID string, stop StopPersonalProgram) error
	ListPersonalAppRecords(
		ctx context.Context,
		orgID, ownerUserID, appID string,
		limit, offset int,
	) ([]domain.PersonalAppRecord, error)
	GetPersonalAppRecord(
		ctx context.Context,
		orgID, ownerUserID, appID, recordID string,
	) (domain.PersonalAppRecord, error)
	CreatePersonalAppRecord(
		ctx context.Context,
		orgID, ownerUserID, appID, traceID string,
		data json.RawMessage,
	) (domain.PersonalAppRecord, error)
	UpdatePersonalAppRecord(
		ctx context.Context,
		orgID, ownerUserID, appID, recordID, traceID string,
		data json.RawMessage,
		version int64,
	) (domain.PersonalAppRecord, error)
	DeletePersonalAppRecord(
		ctx context.Context,
		orgID, ownerUserID, appID, recordID, traceID string,
		version int64,
	) error
}

// ConfirmationStore 桌面任务的人工确认。
type ConfirmationStore interface {
	CreateTaskConfirmation(
		ctx context.Context,
		orgID, taskID, userID, tool, action string,
		stepIndex int,
		expiresAt time.Time,
	) (domain.TaskConfirmation, error)
	ListTaskConfirmations(
		ctx context.Context,
		orgID, userID, status string,
		limit int,
	) ([]domain.TaskConfirmation, error)
	// The task result is present only when the decision changed that task's status.
	DecideTaskConfirmation(
		ctx context.Context,
		orgID, confirmationID, actorID, decision, note string,
	) (domain.TaskConfirmation, *domain.DesktopTask, error)
}

// NotificationStore 站内通知。
type NotificationStore interface {
	CreateUserNotification(
		ctx context.Context,
		orgID, userID, kind, taskID, title, body, artifactPath string,
	) (domain.UserNotification, error)
	ListUserNotifications(
		ctx context.Context,
		orgID, userID, cursor string,
		limit int,
	) ([]domain.UserNotification, string, error)
	MarkUserNotificationsRead(
		ctx context.Context,
		orgID, userID string,
		ids []string,
	) (int, error)
}

var (
	_ Store = (*Memory)(nil)
	_ Store = (*Postgres)(nil)
)
