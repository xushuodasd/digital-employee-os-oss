package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

type memoryIdempotency struct {
	requestHash string
	install     domain.Install
}

type Memory struct {
	collaborationRooms    map[string]*memoryCollaborationRoom
	mu                    sync.RWMutex
	users                 map[string]domain.LoginUser
	apps                  map[string]domain.App
	appVersions           map[string][]domain.AppVersion
	appReviews            map[string]domain.AppReview
	installs              map[string]domain.Install
	grants                []domain.Grant
	audit                 []domain.AuditEntry
	idempotency           map[string]memoryIdempotency
	roles                 map[string]struct{}
	nextAuditID           int64
	bidNotices            map[string]domain.BidNotice
	bidProfiles           map[string]domain.BidProfile
	bidFollows            map[string]map[string]domain.BidFollow
	opportunities         map[string]domain.Opportunity
	opportunityActivities map[string][]domain.OpportunityActivity
	approvals             map[string]domain.Approval
	approvalPolicies      map[string]map[string]domain.ApprovalPolicy
	approvalTemplates     map[string]domain.ApprovalTemplate
	approvalComments      map[string][]domain.ApprovalComment
	nextApprovalCommentID int64
	decks                 map[string]domain.Deck
	deckCreateReceipts    map[memoryDeckCreateScope]memoryDeckCreateReceipt
	conversations         map[string]domain.Conversation
	conversationMsgs      map[string][]domain.ConversationMessage
	toolCalls             map[string]domain.ToolCall
	nextApprovalEventID   int64
	wallets               map[string]*domain.Wallet
	reservations          map[string]*domain.Reservation
	billingLedger         []domain.LedgerEntry
	nextLedgerID          int64
	billingIdempotency    map[string]memoryBillingIdempotency
	budgets               map[string]*domain.Budget
	budgetsByID           map[string]*domain.Budget
	budgetHolds           map[string][]memoryBudgetHold
	employees             map[string]domain.DigitalEmployee
	employeeRuns          map[string]domain.EmployeeRun
	patHashIndex          map[string]string
	personalTokens        map[string]domain.PersonalAccessToken
	desktopTasks          map[string]domain.DesktopTask
	desktopTaskKeys       map[string]string
	desktopWebhooks       map[string]domain.DesktopWebhook
	customRoles           map[string]domain.RoleDefinition
	reportTemplates       map[string]domain.ReportTemplate
	reports               map[string]domain.Report
	reportChannels        map[string]domain.ReportChannel
	reportDeliveries      map[string]domain.ReportDelivery
	reportSchedules       map[string]domain.ReportSchedule
	workbuddyCodes        map[string]memoryWorkBuddyCode
	workbuddyDevices      map[string]domain.WorkBuddyDevice
	workbuddyDeviceTokens map[string]string
	workbuddyTasks        map[string]domain.WorkBuddyTask
	workbuddyEvents       map[string][]domain.WorkBuddyTaskEvent
	browserSessions       map[string]domain.BrowserSession
	workspaces            map[string]domain.Workspace
	taskConfirmations     map[string]domain.TaskConfirmation
	userNotifications     map[string]domain.UserNotification
	notificationReads     map[string]bool
	workspaceMembers      map[string]domain.WorkspaceMembership
	workspaceWebApps      map[string]domain.WorkspaceWebApp
	personalApps          map[string]domain.PersonalApp
	personalAppRecords    map[string]domain.PersonalAppRecord
	officialAppStates     map[officialAppStateKey]domain.OfficialAppUserState
	workspaceAIKeys       map[string]domain.WorkspaceAIKey
	workspaceAIKeyHashes  map[string]string
}

// memoryWorkBuddyCode 保存配对码状态；原文不入库，只按哈希索引。
type memoryWorkBuddyCode struct {
	orgID     string
	userID    string
	expiresAt time.Time
	used      bool
}

func NewMemory() *Memory {
	m := &Memory{
		users:                 make(map[string]domain.LoginUser),
		apps:                  make(map[string]domain.App),
		appVersions:           make(map[string][]domain.AppVersion),
		appReviews:            make(map[string]domain.AppReview),
		installs:              make(map[string]domain.Install),
		idempotency:           make(map[string]memoryIdempotency),
		bidNotices:            make(map[string]domain.BidNotice),
		bidProfiles:           make(map[string]domain.BidProfile),
		bidFollows:            make(map[string]map[string]domain.BidFollow),
		opportunities:         make(map[string]domain.Opportunity),
		opportunityActivities: make(map[string][]domain.OpportunityActivity),
		approvals:             make(map[string]domain.Approval),
		approvalPolicies:      make(map[string]map[string]domain.ApprovalPolicy),
		approvalTemplates:     make(map[string]domain.ApprovalTemplate),
		approvalComments:      make(map[string][]domain.ApprovalComment),
		decks:                 make(map[string]domain.Deck),
		conversations:         make(map[string]domain.Conversation),
		conversationMsgs:      make(map[string][]domain.ConversationMessage),
		toolCalls:             make(map[string]domain.ToolCall),
		wallets:               make(map[string]*domain.Wallet),
		reservations:          make(map[string]*domain.Reservation),
		billingIdempotency:    make(map[string]memoryBillingIdempotency),
		budgets:               make(map[string]*domain.Budget),
		budgetsByID:           make(map[string]*domain.Budget),
		budgetHolds:           make(map[string][]memoryBudgetHold),
		employees:             make(map[string]domain.DigitalEmployee),
		employeeRuns:          make(map[string]domain.EmployeeRun),
		patHashIndex:          make(map[string]string),
		personalTokens:        make(map[string]domain.PersonalAccessToken),
		desktopTasks:          make(map[string]domain.DesktopTask),
		desktopTaskKeys:       make(map[string]string),
		desktopWebhooks:       make(map[string]domain.DesktopWebhook),
		customRoles:           make(map[string]domain.RoleDefinition),
		reportTemplates:       make(map[string]domain.ReportTemplate),
		reports:               make(map[string]domain.Report),
		reportChannels:        make(map[string]domain.ReportChannel),
		reportDeliveries:      make(map[string]domain.ReportDelivery),
		reportSchedules:       make(map[string]domain.ReportSchedule),
		workbuddyCodes:        make(map[string]memoryWorkBuddyCode),
		workbuddyDevices:      make(map[string]domain.WorkBuddyDevice),
		workbuddyDeviceTokens: make(map[string]string),
		workbuddyTasks:        make(map[string]domain.WorkBuddyTask),
		workbuddyEvents:       make(map[string][]domain.WorkBuddyTaskEvent),
		browserSessions:       make(map[string]domain.BrowserSession),
		workspaces:            make(map[string]domain.Workspace),
		taskConfirmations:     make(map[string]domain.TaskConfirmation),
		userNotifications:     make(map[string]domain.UserNotification),
		notificationReads:     make(map[string]bool),
		workspaceMembers:      make(map[string]domain.WorkspaceMembership),
		workspaceWebApps:      make(map[string]domain.WorkspaceWebApp),
		personalApps:          make(map[string]domain.PersonalApp),
		personalAppRecords:    make(map[string]domain.PersonalAppRecord),
		officialAppStates:     make(map[officialAppStateKey]domain.OfficialAppUserState),
		workspaceAIKeys:       make(map[string]domain.WorkspaceAIKey),
		workspaceAIKeyHashes:  make(map[string]string),
		roles: map[string]struct{}{
			"owner": {}, "admin": {}, "manager": {}, "member": {}, "viewer": {}, "auditor": {},
			"sysadmin": {}, "secadmin": {}, "auditadmin": {}, "platform": {},
		},
	}
	m.seedWallet("00000000-0000-0000-0000-000000000001", 100_000_000)
	m.seedWallet("00000000-0000-0000-0000-000000000010", 100_000_000)
	m.seedBudget("00000000-0000-0000-0000-000000000001", "tenant", "", 50_000_000)
	m.seedBudget("00000000-0000-0000-0000-000000000010", "tenant", "", 50_000_000)

	m.users["00000000-0000-0000-0000-000000000002"] = domain.LoginUser{
		ID:           "00000000-0000-0000-0000-000000000002",
		OrgID:        "00000000-0000-0000-0000-000000000001",
		Email:        "demo@deos.local",
		DisplayName:  "Demo Owner",
		PasswordHash: mustHash("demo1234"),
		Roles:        []string{"owner"},
	}
	m.users["00000000-0000-0000-0000-000000000003"] = domain.LoginUser{
		ID:           "00000000-0000-0000-0000-000000000003",
		OrgID:        "00000000-0000-0000-0000-000000000001",
		Email:        "viewer@deos.local",
		DisplayName:  "Demo Viewer",
		PasswordHash: mustHash("viewer1234"),
		Roles:        []string{"viewer"},
	}
	m.users["00000000-0000-0000-0000-000000000004"] = domain.LoginUser{
		ID:           "00000000-0000-0000-0000-000000000004",
		OrgID:        "00000000-0000-0000-0000-000000000001",
		Email:        "member@deos.local",
		DisplayName:  "Demo Member",
		PasswordHash: mustHash("member1234"),
		Roles:        []string{"viewer"},
	}
	m.users["00000000-0000-0000-0000-000000000011"] = domain.LoginUser{
		ID:           "00000000-0000-0000-0000-000000000011",
		OrgID:        "00000000-0000-0000-0000-000000000010",
		Email:        "other@deos.local",
		DisplayName:  "Other Owner",
		PasswordHash: mustHash("other1234"),
		Roles:        []string{"owner"},
	}
	m.users["00000000-0000-0000-0000-000000000020"] = domain.LoginUser{
		ID:           "00000000-0000-0000-0000-000000000020",
		OrgID:        "00000000-0000-0000-0000-000000000020",
		Email:        "platform@deos.local",
		DisplayName:  "Platform Operator",
		PasswordHash: mustHash("demo1234"),
		Roles:        []string{"platform"},
	}
	// 核心最小化：每个租户默认只预装应用市场，其他应用需在应用商店下载。
	for _, orgID := range []string{
		"00000000-0000-0000-0000-000000000001",
		"00000000-0000-0000-0000-000000000010",
		"00000000-0000-0000-0000-000000000020",
	} {
		m.installs[installKey(orgID, "app-store")] = domain.Install{
			ID:                 "install-" + orgID + "-app-store",
			AppID:              "app-store",
			Version:            "1.0.0",
			Status:             "installed",
			GrantedScopes:      []string{"app.read"},
			Plan:               "free",
			SubscriptionStatus: "none",
			InstalledAt:        time.Now().UTC(),
		}
	}

	m.apps["bid-radar"] = domain.App{
		ID: "bid-radar", Name: "标讯雷达", Version: "1.1.0", Type: "native",
		Category: "sales", Icon: "/icons/bid-radar.svg", Entry: "apps/bid-radar",
		Permissions: []string{"bid.read", "bid.export"},
		Tagline:     "全网标讯，第一时间找到能跟的单",
		Summary:     "采集公开招标公告，按租户画像评分、摘要、跟进，并能从标讯直接生成商机审批草稿。",
		Publisher:   "DEOS", Status: "published", Plan: "free", SLA: "99.9% 可用性",
		Highlights: []string{
			"每天同步公开标讯并按匹配度排序",
			"每条标讯给出可解释的匹配理由",
			"一键生成商机草稿并进入审批",
		},
		Steps: []domain.AppStep{
			{Title: "选择画像", Detail: "配置行业、区域与预算范围"},
			{Title: "自动匹配", Detail: "采集器同步公告并计算匹配分"},
			{Title: "跟进闭环", Detail: "标记状态、生成商机并提审批"},
		},
		DataAccess: []string{"公开招标公告", "租户画像", "跟进记录"},
	}
	m.apps["approval"] = domain.App{
		ID: "approval", Name: "审批中心", Version: "1.0.0", Type: "native",
		Category: "operations", Icon: "/icons/approval.svg", Entry: "apps/approval",
		Permissions: []string{"approval.read", "approval.decide"},
		Tagline:     "所有 AI 动作，先审后发",
		Summary:     "把商机、合同、付款与数据导出纳入统一审批，高风险类型强制双人复核并全程留痕。",
		Publisher:   "DEOS", Status: "published", Plan: "free", SLA: "99.9% 可用性",
		Highlights: []string{
			"或签/会签与审批事件完整留痕",
			"高风险类型强制双人复核",
			"租户可自定义高风险策略",
		},
		Steps: []domain.AppStep{
			{Title: "发起", Detail: "填写类型、说明与审批人"},
			{Title: "决策", Detail: "审批人通过或驳回并留下意见"},
			{Title: "归档", Detail: "事件写入审计哈希链"},
		},
		DataAccess: []string{"审批单", "审批事件", "审计日志"},
	}
	m.apps["deck"] = domain.App{
		ID: "deck", Name: "Web PPT", Version: "1.0.0", Type: "native",
		Category: "content", Icon: "/icons/deck.svg", Entry: "apps/deck",
		Permissions: []string{"deck.read", "deck.write"},
		Tagline:     "一句话生成可交付的演示",
		Summary:     "从大纲到排版再到 PPTX 导出，全部在浏览器完成，适合方案汇报与售前材料。",
		Publisher:   "DEOS", Status: "published", Plan: "trial", TrialDays: 14, SLA: "99.5% 可用性",
		Highlights: []string{
			"大纲、页面与主题一键生成",
			"浏览器内编辑与排版",
			"30 页 PPTX 秒级导出",
		},
		Steps: []domain.AppStep{
			{Title: "生成大纲", Detail: "输入主题与页数"},
			{Title: "调整页面", Detail: "编辑标题、要点与图表"},
			{Title: "导出分享", Detail: "导出 PPTX 或生成分享稿"},
		},
		DataAccess: []string{"演示文稿", "导出文件"},
	}
	m.apps["copilot"] = domain.App{
		ID: "copilot", Name: "对话 Copilot", Version: "1.0.0", Type: "agent",
		Category: "ai", Icon: "/icons/copilot.svg", Entry: "apps/copilot",
		Permissions: []string{"ai.invoke", "app.open"},
		Tagline:     "把问题直接变成动作",
		Summary:     "面向全员的对话入口，可打开应用、查询业务数据，并把结果交给审批或工作流。",
		Publisher:   "DEOS", Status: "published", Plan: "paid", PriceCents: 9900, TrialDays: 7, SLA: "99.9% 可用性",
		Highlights: []string{
			"自然语言打开应用与查询",
			"回答附 trace 与成本",
			"高风险动作自动转审批",
		},
		Steps: []domain.AppStep{
			{Title: "提问", Detail: "描述目标或业务问题"},
			{Title: "路由", Detail: "选择模型与工具链"},
			{Title: "行动", Detail: "打开应用、生成草稿或提审批"},
		},
		DataAccess: []string{"对话内容", "应用目录", "业务只读摘要"},
	}
	m.apps["agent-center"] = domain.App{
		ID: "agent-center", Name: "员工中心", Version: "1.0.0", Type: "native",
		Category: "ai", Icon: "/icons/agent-center.svg", Entry: "apps/agent-center",
		Permissions: []string{"agent.read", "run.read"},
		Tagline:     "数字员工的排班、日志与成本",
		Summary:     "统一查看数字员工的运行状态、任务记录与 token 成本，异常可追溯到单次运行。",
		Publisher:   "DEOS", Status: "published", Plan: "paid", PriceCents: 19900, SLA: "99.9% 可用性",
		Highlights: []string{
			"运行状态与历史任务",
			"单次运行日志与成本",
			"异常与失败重试记录",
		},
		Steps: []domain.AppStep{
			{Title: "创建员工", Detail: "选择技能与模型"},
			{Title: "分配任务", Detail: "按排班或手动触发"},
			{Title: "复盘", Detail: "查看日志、成本与产物"},
		},
		DataAccess: []string{"运行记录", "任务输入输出", "成本流水"},
	}
	m.apps["ai-governance"] = domain.App{
		ID: "ai-governance", Name: "AI 治理中心", Version: "1.0.0", Type: "native",
		Category: "ai", Icon: "/icons/ai-governance.svg", Entry: "apps/ai-governance",
		Permissions: []string{"model.read", "model.route", "billing.read"},
		Tagline:     "把模型账单管住，省下的才是利润",
		Summary:     "模型目录、路由、预算、钱包与账单集中治理，成本异常可下钻到单次调用。",
		Publisher:   "DEOS", Status: "published", Plan: "paid", PriceCents: 29900, TrialDays: 7, SLA: "99.9% 可用性",
		Highlights: []string{
			"模型目录与路由策略",
			"预算硬熔断与钱包冻结",
			"成本、毛利与对账看板",
		},
		Steps: []domain.AppStep{
			{Title: "接入模型", Detail: "配置上游与价格"},
			{Title: "设置预算", Detail: "按租户或应用限额"},
			{Title: "对账", Detail: "核对账单与上游成本"},
		},
		DataAccess: []string{"模型目录", "调用流水", "账单与预算"},
	}
	m.apps["app-store"] = domain.App{
		ID: "app-store", Name: "应用市场", Version: "1.0.0", Type: "native",
		Category: "market", Icon: "/icons/app-store.svg", Entry: "apps/app-store",
		Permissions: []string{"app.read"},
		Tagline:     "发现、试用、安装企业应用",
		Summary:     "浏览企业应用目录，查看权限、版本、定价与评价，安装后立即出现在启动台与程序坞。",
		Publisher:   "DEOS", Status: "published", Plan: "free", SLA: "99.9% 可用性",
		Highlights: []string{
			"统一查看能力、权限与定价",
			"安装后立即进入工作台",
			"版本更新与评价闭环",
		},
		Steps: []domain.AppStep{
			{Title: "发现", Detail: "按类别、评分与关键词筛选"},
			{Title: "评估", Detail: "查看权限、数据访问与更新日志"},
			{Title: "安装", Detail: "确认授权后安装到当前租户"},
		},
		DataAccess: []string{"应用目录", "租户安装状态", "评价"},
	}
	m.apps["opportunities"] = domain.App{
		ID: "opportunities", Name: "商机管理", Version: "1.0.0", Type: "native",
		Category: "sales", Icon: "/icons/opportunities.svg", Entry: "apps/opportunities",
		Permissions: []string{"opportunity.read", "opportunity.write"},
		Tagline:     "从标讯到签约，一条漏斗看清",
		Summary:     "把标讯转成商机，按阶段推进并记录每次跟进，实时查看漏斗、加权金额与赢单率。",
		Publisher:   "DEOS", Status: "published", Plan: "free", SLA: "99.9% 可用性",
		Highlights: []string{
			"标讯一键转商机，来源可追溯",
			"阶段看板与加权金额预测",
			"跟进活动时间线完整留痕",
		},
		Steps: []domain.AppStep{
			{Title: "识别", Detail: "从标讯转换或手工新建商机"},
			{Title: "推进", Detail: "按阶段移动并记录跟进"},
			{Title: "复盘", Detail: "查看漏斗、赢单率与人均产出"},
		},
		DataAccess: []string{"商机", "跟进活动", "标讯来源"},
	}
	m.apps["report"] = domain.App{
		ID: "report", Name: "汇报中心", Version: "1.0.0", Type: "native",
		Category: "analytics", Icon: "/icons/report.svg", Entry: "apps/report",
		Permissions: []string{"report.read", "report.manage"},
		Tagline:     "周报月报自动生成，飞书一键送达",
		Summary:     "复用经营看板口径，按自然周/月生成经营汇报，支持模板编排、Markdown 导出、打印与飞书群推送。",
		Publisher:   "DEOS", Status: "published", Plan: "free", SLA: "99.9% 可用性",
		Highlights: []string{
			"上周周报与上月月报自动生成",
			"模板决定板块顺序与呈现范围",
			"导出 Markdown、打印或推送飞书群",
		},
		Steps: []domain.AppStep{
			{Title: "定周期", Detail: "启用周报/月报或手动选日期"},
			{Title: "编排模板", Detail: "选择核心指标、销售、成本、风险等板块"},
			{Title: "生成分发", Detail: "生成后导出、打印或推送飞书"},
		},
		DataAccess: []string{"经营看板聚合", "汇报模板", "飞书群 Webhook"},
	}

	m.apps["official-policy-intelligence"] = domain.App{
		ID: "official-policy-intelligence", Name: "政策、情报员工", Version: "1.0.0", Type: "native",
		Category: "ai", Entry: "apps/official-policy-intelligence", Distribution: "builtin",
		Permissions: []string{"app.open"},
		Tagline:     "订阅政策主题，查阅每日简报与原文出处",
		Summary:     "按主题、时间和时区安排政策简报。从个人工作区查阅运行结果和原文链接。",
		Publisher:   "DEOS", Status: "published", Plan: "free",
		Highlights: []string{"每日定时执行", "查看运行记录和简报原文出处"},
		Steps: []domain.AppStep{
			{Title: "设定计划", Detail: "填写主题、时间和时区"},
			{Title: "阅读简报", Detail: "从运行记录打开结果和原文链接"},
		},
		DataAccess: []string{"个人简报计划", "个人工作区的运行记录与简报文件"},
	}

	now := time.Now().UTC()
	for id, app := range m.apps {
		version := domain.AppVersion{
			Version: app.Version, Changelog: "首个版本。", ReleasedAt: now.Add(-30 * 24 * time.Hour),
		}
		m.appVersions[id] = []domain.AppVersion{version}
	}
	m.appVersions["bid-radar"] = []domain.AppVersion{
		{Version: "1.0.0", Changelog: "首个版本：公开标讯采集、匹配评分与摘要导出。", ReleasedAt: now.Add(-60 * 24 * time.Hour)},
		{Version: "1.1.0", Changelog: "新增商机草稿与审批联动，优化匹配理由展示。", ReleasedAt: now.Add(-3 * 24 * time.Hour)},
	}
	m.appVersions["app-store"] = []domain.AppVersion{
		{Version: "1.0.0", Changelog: "首个版本：应用详情、安装、版本与评价。", ReleasedAt: now.Add(-24 * time.Hour)},
	}
	m.appVersions["official-policy-intelligence"] = []domain.AppVersion{
		{Version: "1.0.0", Changelog: "首个版本：简报订阅、运行记录和产物阅读。", ReleasedAt: now},
	}
	m.seedQiyaoOfficialAppCatalog(now)
	m.appReviews[reviewKey("00000000-0000-0000-0000-000000000001", "bid-radar", "00000000-0000-0000-0000-000000000003")] = domain.AppReview{
		ID: "review-bid-radar-viewer", UserID: "00000000-0000-0000-0000-000000000003",
		UserName: "Demo Viewer", Rating: 5, Comment: "匹配理由清楚，跟进状态一眼能看到。",
		CreatedAt: now.Add(-48 * time.Hour), UpdatedAt: now.Add(-48 * time.Hour),
	}
	m.appReviews[reviewKey("00000000-0000-0000-0000-000000000001", "deck", "00000000-0000-0000-0000-000000000002")] = domain.AppReview{
		ID: "review-deck-owner", UserID: "00000000-0000-0000-0000-000000000002",
		UserName: "Demo Owner", Rating: 4, Comment: "导出的 PPTX 在 Office 里可正常编辑。",
		CreatedAt: now.Add(-24 * time.Hour), UpdatedAt: now.Add(-24 * time.Hour),
	}

	m.seedBids()
	m.seedOpportunities()
	m.seedDecks()
	m.seedConversations()
	m.seedEmployees()
	m.seedReports()

	return m
}

func mustHash(password string) string {
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.MinCost)
	if err != nil {
		panic(err)
	}
	return string(hash)
}

func (m *Memory) Ping(context.Context) error {
	return nil
}

func (m *Memory) LoginLookup(_ context.Context, email string) (domain.LoginUser, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	needle := strings.ToLower(strings.TrimSpace(email))
	now := time.Now().UTC()
	for _, user := range m.users {
		if !strings.EqualFold(user.Email, needle) || userStatus(user.Status) != "active" {
			continue
		}
		user.Roles = m.effectiveRoleIDs(user)
		user.RolePermissions = m.customPermissions(user.Roles, user.OrgID)
		user.RolesValidUntil = domain.RolesValidUntil(user.RoleAssignments, now)
		return user, nil
	}
	return domain.LoginUser{}, ErrNotFound
}

func (m *Memory) GetUser(_ context.Context, orgID, userID string) (domain.User, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	user, ok := m.users[userID]
	if !ok || user.OrgID != orgID {
		return domain.User{}, ErrNotFound
	}
	return m.userView(user), nil
}

func (m *Memory) ListApps(_ context.Context, orgID string) ([]domain.App, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	result := make([]domain.App, 0, len(m.apps))
	for _, app := range m.apps {
		app = withManifestDefaults(app)
		install, installed := m.installs[installKey(orgID, app.ID)]
		app.Installed = installed && install.Status == "installed"
		if app.Status != "published" && !app.Installed {
			continue
		}
		if app.Installed {
			app.InstalledVersion = install.Version
			app.UpdateAvailable = versionGreater(app.Version, install.Version)
			app.SubscriptionStatus = domain.EffectiveSubscriptionStatus(
				install.SubscriptionStatus, install.CurrentPeriodEnd, time.Now().UTC(),
			)
			app.SubscribedPriceCents = install.SubscribedPriceCents
			app.CurrentPeriodEnd = install.CurrentPeriodEnd
		}
		app.RatingAvg, app.RatingCount = m.appRating(orgID, app.ID)
		result = append(result, cloneApp(app))
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Category == result[j].Category {
			return result[i].Name < result[j].Name
		}
		return result[i].Category < result[j].Category
	})
	return result, nil
}

func (m *Memory) InstallApp(
	_ context.Context,
	orgID, actorID, appID, version, traceID, idempotencyKey, requestHash string,
	scopes []string,
	subscribe bool,
) (domain.Install, bool, error) {
	if idempotencyKey == "" {
		return domain.Install{}, false, fmt.Errorf("%w: idempotency key is required", ErrValidation)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	idempotencyKey = idempotencyKeyKey(orgID, actorID, idempotencyKey)
	if existing, ok := m.idempotency[idempotencyKey]; ok {
		if existing.requestHash != requestHash {
			return domain.Install{}, false, ErrIdempotencyConflict
		}
		return existing.install, true, nil
	}

	app, ok := m.apps[appID]
	if !ok || app.Status != "published" {
		return domain.Install{}, false, ErrNotFound
	}
	if !domain.CoreVersionSatisfies(app.MinCoreVersion) {
		return domain.Install{}, false, fmt.Errorf(
			"%w: %s requires core %s, current %s",
			ErrCoreVersionTooLow, appID, app.MinCoreVersion, domain.CoreVersion,
		)
	}
	scopes = uniqueSorted(scopes)
	if !isSubset(scopes, app.Permissions) {
		return domain.Install{}, false, fmt.Errorf("%w: scopes exceed app permissions", ErrValidation)
	}
	if version == "" {
		version = app.Version
	}
	if !m.appVersionKnownLocked(appID, version) {
		return domain.Install{}, false, fmt.Errorf("%w: unknown app version", ErrValidation)
	}

	key := installKey(orgID, appID)
	if existing, ok := m.installs[key]; ok && existing.Status == "installed" {
		return domain.Install{}, false, ErrConflict
	}

	now := time.Now().UTC()
	install := domain.Install{
		ID:                 uuid.NewString(),
		AppID:              appID,
		Version:            version,
		Status:             "installed",
		GrantedScopes:      scopes,
		Plan:               app.Plan,
		SubscriptionStatus: "none",
		InstalledAt:        now,
	}
	if app.TrialDays > 0 {
		ends := now.Add(time.Duration(app.TrialDays) * 24 * time.Hour)
		install.TrialEndsAt = &ends
		install.SubscriptionStatus = "trialing"
		install.CurrentPeriodEnd = &ends
	}
	if subscribe && app.PriceCents > 0 {
		if err := m.chargeAppLocked(orgID, appID, app.PriceCents, now); err != nil {
			return domain.Install{}, false, err
		}
		ends := now.Add(domain.AppSubscriptionPeriod)
		install.Plan = "paid"
		install.SubscriptionStatus = "active"
		install.SubscribedPriceCents = app.PriceCents
		install.CurrentPeriodEnd = &ends
	}
	m.installs[key] = install
	m.addAuditLocked(orgID, actorID, "app.install", "app", appID, requestHash, traceID)
	m.idempotency[idempotencyKey] = memoryIdempotency{
		requestHash: requestHash,
		install:     install,
	}
	return install, false, nil
}

func (m *Memory) UninstallApp(_ context.Context, orgID, actorID, appID, traceID string) error {
	if appID == domain.AppStoreID {
		return ErrCoreAppProtected
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	key := installKey(orgID, appID)
	install, ok := m.installs[key]
	if !ok || install.Status != "installed" {
		return ErrNotFound
	}
	install.Status = "archived"
	m.installs[key] = install
	m.addAuditLocked(orgID, actorID, "app.uninstall", "app", appID, "", traceID)
	return nil
}

func (m *Memory) CreateGrant(
	_ context.Context,
	orgID, actorID, appID, traceID string,
	req domain.GrantRequest,
) (domain.Grant, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if req.SubjectType != "user" && req.SubjectType != "role" {
		return domain.Grant{}, fmt.Errorf("%w: invalid subjectType", ErrValidation)
	}
	install, ok := m.installs[installKey(orgID, appID)]
	if !ok || install.Status != "installed" {
		return domain.Grant{}, ErrNotFound
	}
	scopes := uniqueSorted(req.Scopes)
	if !isSubset(scopes, install.GrantedScopes) {
		return domain.Grant{}, fmt.Errorf("%w: scopes exceed install scopes", ErrValidation)
	}
	if req.SubjectType == "user" {
		user, ok := m.users[req.SubjectID]
		if !ok || user.OrgID != orgID {
			return domain.Grant{}, fmt.Errorf("%w: user not found", ErrValidation)
		}
	} else if _, ok := m.roles[req.SubjectID]; !ok {
		return domain.Grant{}, fmt.Errorf("%w: role not found", ErrValidation)
	}

	grant := domain.Grant{
		ID:          uuid.NewString(),
		InstallID:   install.ID,
		SubjectType: req.SubjectType,
		SubjectID:   req.SubjectID,
		Scopes:      scopes,
		ExpiresAt:   req.ExpiresAt,
		CreatedAt:   time.Now().UTC(),
	}
	m.grants = append(m.grants, grant)
	m.addAuditLocked(orgID, actorID, "app.grant", "app", appID, "", traceID)
	return grant, nil
}

// ListAudit 按筛选条件返回审计条目，支持动作、资源、操作人与时间区间过滤。
func (m *Memory) ListAudit(_ context.Context, orgID string, filter domain.AuditFilter) ([]domain.AuditEntry, error) {
	filter = domain.NormalizeAuditFilter(filter)

	m.mu.RLock()
	defer m.mu.RUnlock()

	filtered := make([]domain.AuditEntry, 0, len(m.audit))
	for _, entry := range m.audit {
		if entry.OrgID != orgID {
			continue
		}
		if filter.Action != "" && entry.Action != filter.Action {
			continue
		}
		if filter.ResourceType != "" && entry.ResourceType != filter.ResourceType {
			continue
		}
		if filter.ActorID != "" && entry.ActorID != filter.ActorID {
			continue
		}
		if filter.From != nil && entry.CreatedAt.Before(*filter.From) {
			continue
		}
		if filter.To != nil && !entry.CreatedAt.Before(*filter.To) {
			continue
		}
		filtered = append(filtered, entry)
	}
	sort.Slice(filtered, func(i, j int) bool {
		if filtered[i].CreatedAt.Equal(filtered[j].CreatedAt) {
			return filtered[i].ID > filtered[j].ID
		}
		return filtered[i].CreatedAt.After(filtered[j].CreatedAt)
	})
	if filter.Offset >= len(filtered) {
		return []domain.AuditEntry{}, nil
	}
	end := filter.Offset + filter.Limit
	if end > len(filtered) {
		end = len(filtered)
	}
	return filtered[filter.Offset:end], nil
}

// AppendAudit 追加一条动作审计，供 HTTP 层记录浏览器与设备动作。
func (m *Memory) AppendAudit(_ context.Context, rec AuditRecord) error {
	payloadHash := ""
	if len(rec.Payload) > 0 {
		sum := sha256.Sum256(rec.Payload)
		payloadHash = hex.EncodeToString(sum[:])
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.addAuditWithIPLocked(
		rec.OrgID, rec.ActorID, rec.Action, rec.ResourceType,
		rec.ResourceID, payloadHash, rec.TraceID, rec.IP,
	)
	return nil
}

func (m *Memory) VerifyAudit(_ context.Context, orgID string) (domain.AuditVerification, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	entries := make([]domain.AuditEntry, 0)
	for _, entry := range m.audit {
		if entry.OrgID == orgID {
			entries = append(entries, entry)
		}
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].ID < entries[j].ID })

	previous := ""
	for index, entry := range entries {
		if entry.PrevHash != previous {
			return domain.AuditVerification{
				Valid:    false,
				Checked:  index,
				HeadHash: previous,
				BrokenID: entry.ID,
				Reason:   "previous hash mismatch",
			}, nil
		}
		expected := domain.AuditHash(
			previous, entry.OrgID, entry.ActorID, entry.Action,
			entry.ResourceType, entry.ResourceID, entry.PayloadHash, entry.TraceID, entry.CreatedAt,
		)
		if entry.EntryHash != expected {
			return domain.AuditVerification{
				Valid:    false,
				Checked:  index,
				HeadHash: previous,
				BrokenID: entry.ID,
				Reason:   "entry hash mismatch",
			}, nil
		}
		previous = entry.EntryHash
	}
	return domain.AuditVerification{Valid: true, Checked: len(entries), HeadHash: previous}, nil
}

func (m *Memory) addAuditLocked(orgID, actorID, action, resourceType, resourceID, payloadHash, traceID string) {
	m.addAuditWithIPLocked(orgID, actorID, action, resourceType, resourceID, payloadHash, traceID, "")
}

// addAuditWithIPLocked 在哈希链基础上记录来源 IP；IP 不参与哈希计算。
func (m *Memory) addAuditWithIPLocked(
	orgID, actorID, action, resourceType, resourceID, payloadHash, traceID, ip string,
) {
	createdAt := time.Now().UTC()
	previous := ""
	for index := len(m.audit) - 1; index >= 0; index-- {
		if m.audit[index].OrgID == orgID {
			previous = m.audit[index].EntryHash
			break
		}
	}
	entryHash := domain.AuditHash(
		previous, orgID, actorID, action, resourceType, resourceID, payloadHash, traceID, createdAt,
	)

	m.nextAuditID++
	m.audit = append(m.audit, domain.AuditEntry{
		ID:           m.nextAuditID,
		ActorID:      actorID,
		Action:       action,
		ResourceType: resourceType,
		ResourceID:   resourceID,
		PayloadHash:  payloadHash,
		TraceID:      traceID,
		IP:           ip,
		PrevHash:     previous,
		EntryHash:    entryHash,
		CreatedAt:    createdAt,
		OrgID:        orgID,
	})
}

func installKey(orgID, appID string) string {
	return orgID + "|" + appID
}

func idempotencyKeyKey(orgID, actorID, key string) string {
	return orgID + "|" + actorID + "|" + key
}
