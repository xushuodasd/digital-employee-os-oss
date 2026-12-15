package domain

import (
	"encoding/json"
	"time"
)

type LoginUser struct {
	ID           string
	OrgID        string
	Email        string
	DisplayName  string
	PasswordHash string
	Status       string
	Department   string
	DataScope    string
	Roles        []string
	// RoleAssignments 保留临时授权的到期时间，用于登录时计算令牌失效时间。
	RoleAssignments []RoleAssignment
	// RolePermissions 是自定义角色带来的附加权限点；系统角色权限由 domain 统一映射。
	RolePermissions []string
	RolesValidUntil *time.Time
	CreatedAt       time.Time
}

type User struct {
	ID              string           `json:"id"`
	OrgID           string           `json:"orgId"`
	Email           string           `json:"email"`
	DisplayName     string           `json:"displayName"`
	Status          string           `json:"status"`
	Department      string           `json:"department,omitempty"`
	DataScope       string           `json:"dataScope"`
	Roles           []string         `json:"roles"`
	RoleAssignments []RoleAssignment `json:"roleAssignments,omitempty"`
	Permissions     []string         `json:"permissions"`
	CreatedAt       time.Time        `json:"createdAt"`
}

type App struct {
	ID               string    `json:"id"`
	Name             string    `json:"name"`
	Version          string    `json:"version"`
	Type             string    `json:"type"`
	Category         string    `json:"category"`
	Icon             string    `json:"icon,omitempty"`
	Entry            string    `json:"entry"`
	Permissions      []string  `json:"permissions"`
	Installed        bool      `json:"installed"`
	MinCoreVersion   string    `json:"minCoreVersion,omitempty"`
	Distribution     string    `json:"distribution,omitempty"`
	Tagline          string    `json:"tagline,omitempty"`
	Summary          string    `json:"summary,omitempty"`
	Publisher        string    `json:"publisher,omitempty"`
	Status           string    `json:"status,omitempty"`
	Plan             string    `json:"plan"`
	PriceCents       int       `json:"priceCents"`
	TrialDays        int       `json:"trialDays"`
	SLA              string    `json:"sla,omitempty"`
	RatingAvg        float64   `json:"ratingAvg"`
	RatingCount      int       `json:"ratingCount"`
	InstalledVersion string    `json:"installedVersion,omitempty"`
	UpdateAvailable  bool      `json:"updateAvailable"`
	Description      string    `json:"description,omitempty"`
	Highlights       []string  `json:"highlights,omitempty"`
	Steps            []AppStep `json:"steps,omitempty"`
	DataAccess       []string  `json:"dataAccess,omitempty"`

	SubscriptionStatus   string     `json:"subscriptionStatus,omitempty"`
	SubscribedPriceCents int        `json:"subscribedPriceCents,omitempty"`
	CurrentPeriodEnd     *time.Time `json:"currentPeriodEnd,omitempty"`
}

type AppStep struct {
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

type AppVersion struct {
	Version    string    `json:"version"`
	Changelog  string    `json:"changelog"`
	ReleasedAt time.Time `json:"releasedAt"`
}

type AppReview struct {
	ID        string    `json:"id"`
	UserID    string    `json:"userId"`
	UserName  string    `json:"userName"`
	Rating    int       `json:"rating"`
	Comment   string    `json:"comment,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type AppDetail struct {
	App
	Versions      []AppVersion `json:"versions"`
	Reviews       []AppReview  `json:"reviews"`
	CanReview     bool         `json:"canReview"`
	TrialEndsAt   *time.Time   `json:"trialEndsAt,omitempty"`
	GrantedScopes []string     `json:"grantedScopes"`
}

type Install struct {
	ID                   string     `json:"id"`
	AppID                string     `json:"appId"`
	Version              string     `json:"version"`
	Status               string     `json:"status"`
	GrantedScopes        []string   `json:"grantedScopes"`
	Plan                 string     `json:"plan"`
	TrialEndsAt          *time.Time `json:"trialEndsAt,omitempty"`
	SubscriptionStatus   string     `json:"subscriptionStatus"`
	SubscribedPriceCents int        `json:"subscribedPriceCents,omitempty"`
	CurrentPeriodEnd     *time.Time `json:"currentPeriodEnd,omitempty"`
	InstalledAt          time.Time  `json:"installedAt"`
}

type GrantRequest struct {
	SubjectType string     `json:"subjectType"`
	SubjectID   string     `json:"subjectId"`
	Scopes      []string   `json:"scopes"`
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
}

// AppSession 是远程应用在桌面沙箱中打开前签发的短期描述。
// 试点阶段不包含一次性票据和代理跳转，只返回经审核的入口与来源。
type AppSession struct {
	SessionID   string    `json:"sessionId"`
	AppID       string    `json:"appId"`
	Title       string    `json:"title"`
	EntryURL    string    `json:"entryUrl"`
	Origin      string    `json:"origin"`
	Permissions []string  `json:"permissions"`
	ExpiresAt   time.Time `json:"expiresAt"`
}

type Grant struct {
	ID          string     `json:"id"`
	InstallID   string     `json:"installId"`
	SubjectType string     `json:"subjectType"`
	SubjectID   string     `json:"subjectId"`
	Scopes      []string   `json:"scopes"`
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
	CreatedAt   time.Time  `json:"createdAt"`
}

type AuditEntry struct {
	ID           int64     `json:"id"`
	OrgID        string    `json:"-"`
	ActorID      string    `json:"actorId,omitempty"`
	Action       string    `json:"action"`
	ResourceType string    `json:"resourceType"`
	ResourceID   string    `json:"resourceId"`
	PayloadHash  string    `json:"payloadHash,omitempty"`
	TraceID      string    `json:"traceId"`
	IP           string    `json:"ip,omitempty"`
	PrevHash     string    `json:"prevHash,omitempty"`
	EntryHash    string    `json:"entryHash,omitempty"`
	CreatedAt    time.Time `json:"createdAt"`
}

// AuditVerification is the result of walking an org's audit hash chain.
type AuditVerification struct {
	Valid    bool   `json:"valid"`
	Checked  int    `json:"checked"`
	HeadHash string `json:"headHash,omitempty"`
	BrokenID int64  `json:"brokenId,omitempty"`
	Reason   string `json:"reason,omitempty"`
}

// AuditAnchor is a portable snapshot of a tenant's audit chain head, intended
// to be persisted by an external WORM store or SIEM.
type AuditAnchor struct {
	OrgID      string     `json:"orgId"`
	HeadHash   string     `json:"headHash"`
	EntryCount int        `json:"entryCount"`
	LatestAt   *time.Time `json:"latestAt,omitempty"`
}

type BidNotice struct {
	ID          string     `json:"id"`
	Source      string     `json:"source"`
	ExternalID  string     `json:"externalId"`
	NoticeType  string     `json:"noticeType"`
	Title       string     `json:"title"`
	Buyer       string     `json:"buyer"`
	Region      string     `json:"region"`
	BudgetYuan  *int64     `json:"budgetYuan,omitempty"`
	DeadlineAt  *time.Time `json:"deadlineAt,omitempty"`
	PublishedAt time.Time  `json:"publishedAt"`
	URL         string     `json:"url"`
	Summary     string     `json:"summary"`
	Content     string     `json:"content,omitempty"`
	RawHash     string     `json:"-"`
	FetchedAt   time.Time  `json:"fetchedAt"`
}

type BidProfile struct {
	OrgID         string
	Keywords      []string
	Regions       []string
	BudgetMinYuan *int64
	BudgetMaxYuan *int64
}

type BidMatch struct {
	Score   int      `json:"score"`
	Level   string   `json:"level"`
	Reasons []string `json:"reasons"`
}

type BidFollow struct {
	NoticeID  string    `json:"noticeId"`
	Status    string    `json:"status"`
	Note      string    `json:"note,omitempty"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type BidListItem struct {
	BidNotice
	Match        BidMatch   `json:"match"`
	Followed     bool       `json:"followed"`
	FollowStatus string     `json:"followStatus,omitempty"`
	FollowNote   string     `json:"followNote,omitempty"`
	FollowedAt   *time.Time `json:"followedAt,omitempty"`
}

type ApprovalStep struct {
	ID           string     `json:"id"`
	ApproverID   string     `json:"approverId"`
	ApproverName string     `json:"approverName"`
	Status       string     `json:"status"`
	Comment      string     `json:"comment,omitempty"`
	DecidedAt    *time.Time `json:"decidedAt,omitempty"`
}

type ApprovalEvent struct {
	ID        int64     `json:"id"`
	ActorID   string    `json:"actorId"`
	ActorName string    `json:"actorName"`
	Action    string    `json:"action"`
	Comment   string    `json:"comment,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
}

type Approval struct {
	OrgID          string            `json:"-"`
	ID             string            `json:"id"`
	Kind           string            `json:"kind"`
	Title          string            `json:"title"`
	Summary        string            `json:"summary"`
	Status         string            `json:"status"`
	Mode           string            `json:"mode"`
	RequesterID    string            `json:"requesterId"`
	RequesterName  string            `json:"requesterName"`
	SourceType     string            `json:"sourceType,omitempty"`
	SourceID       string            `json:"sourceId,omitempty"`
	Payload        map[string]any    `json:"payload,omitempty"`
	Steps          []ApprovalStep    `json:"steps"`
	Events         []ApprovalEvent   `json:"events,omitempty"`
	Comments       []ApprovalComment `json:"comments,omitempty"`
	HighRisk       bool              `json:"highRisk"`
	CanDecide      bool              `json:"canDecide"`
	IsRequester    bool              `json:"isRequester"`
	CanRemind      bool              `json:"canRemind"`
	CanAddApprover bool              `json:"canAddApprover"`
	CanTransfer    bool              `json:"canTransfer"`
	Overdue        bool              `json:"overdue"`
	WaitedMinutes  int               `json:"waitedMinutes"`
	SubmittedAt    *time.Time        `json:"submittedAt,omitempty"`
	LastRemindedAt *time.Time        `json:"lastRemindedAt,omitempty"`
	CreatedAt      time.Time         `json:"createdAt"`
	UpdatedAt      time.Time         `json:"updatedAt"`
}

type ApprovalCreate struct {
	Kind       string
	Title      string
	Summary    string
	Mode       string
	SourceType string
	SourceID   string
	Payload    map[string]any
	Approvers  []string
	Submit     bool
}

type DeckSlide struct {
	ID      string   `json:"id"`
	Title   string   `json:"title"`
	Bullets []string `json:"bullets"`
	Notes   string   `json:"notes,omitempty"`
	Layout  string   `json:"layout,omitempty"`
}

type Deck struct {
	OrgID      string      `json:"-"`
	ID         string      `json:"id"`
	Title      string      `json:"title"`
	Theme      string      `json:"theme"`
	Slides     []DeckSlide `json:"slides,omitempty"`
	SlideCount int         `json:"slideCount"`
	Version    int         `json:"version"`
	CreatedBy  string      `json:"createdBy"`
	UpdatedBy  string      `json:"updatedBy"`
	CreatedAt  time.Time   `json:"createdAt"`
	UpdatedAt  time.Time   `json:"updatedAt"`
}

type DeckInput struct {
	Title  string
	Theme  string
	Slides []DeckSlide

	// Optional preconditions come from authenticated HTTP request headers.
	CreateKey       string `json:"-"`
	ExpectedVersion int    `json:"-"`
}

type Wallet struct {
	OrgID           string    `json:"orgId"`
	Currency        string    `json:"currency"`
	BalanceMicros   int64     `json:"balanceMicros"`
	ReservedMicros  int64     `json:"reservedMicros"`
	AvailableMicros int64     `json:"availableMicros"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

type Reservation struct {
	ID             string    `json:"id"`
	OrgID          string    `json:"orgId"`
	RequestID      string    `json:"requestId"`
	Model          string    `json:"model"`
	AppID          string    `json:"appId,omitempty"`
	AgentID        string    `json:"agentId,omitempty"`
	RunID          string    `json:"runId,omitempty"`
	Currency       string    `json:"currency"`
	ReservedMicros int64     `json:"reservedMicros"`
	SettledMicros  int64     `json:"settledMicros"`
	Status         string    `json:"status"`
	Replayed       bool      `json:"replayed,omitempty"`
	CreatedAt      time.Time `json:"createdAt"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

type ReservationInput struct {
	OrgID        string
	RequestID    string
	Model        string
	AppID        string
	AgentID      string
	RunID        string
	Currency     string
	AmountMicros int64
}

type SettlementInput struct {
	OrgID              string
	RequestID          string
	ActualMicros       int64
	PromptTokens       int
	CompletionTokens   int
	Upstream           string
	UpstreamModel      string
	UpstreamRequestID  string
	UpstreamCostMicros int64
	UpstreamCostKnown  bool
	QiyaoSettlement    *QiyaoSettlement
}

type QiyaoSettlement struct {
	Capability                 string                 `json:"capability,omitempty"`
	UsageUnits                 map[string]json.Number `json:"usageUnits,omitempty"`
	PricingRevision            int64                  `json:"pricingRevision,omitempty"`
	CustomerPrices             []QiyaoUnitPrice       `json:"customerPrices,omitempty"`
	RouteID                    string                 `json:"routeId,omitempty"`
	UpstreamCurrency           string                 `json:"upstreamCurrency,omitempty"`
	UpstreamOriginalCostMicros *int64                 `json:"upstreamOriginalCostMicros,omitempty"`
}

type QiyaoUnitPrice struct {
	Unit         string `json:"unit"`
	PointsMicros int64  `json:"pointsMicros"`
}

type LedgerEntry struct {
	*QiyaoSettlement
	OrgID               string    `json:"-"`
	ID                  int64     `json:"id"`
	RequestID           string    `json:"requestId"`
	EntryType           string    `json:"entryType"`
	AmountMicros        int64     `json:"amountMicros"`
	BalanceAfterMicros  int64     `json:"balanceAfterMicros"`
	ReservedAfterMicros int64     `json:"reservedAfterMicros"`
	Currency            string    `json:"currency"`
	Model               string    `json:"model,omitempty"`
	AppID               string    `json:"appId,omitempty"`
	AgentID             string    `json:"agentId,omitempty"`
	RunID               string    `json:"runId,omitempty"`
	Upstream            string    `json:"upstream,omitempty"`
	UpstreamModel       string    `json:"upstreamModel,omitempty"`
	UpstreamRequestID   string    `json:"upstreamRequestId,omitempty"`
	UpstreamCostMicros  int64     `json:"upstreamCostMicros,omitempty"`
	UpstreamCostKnown   bool      `json:"upstreamCostKnown,omitempty"`
	PromptTokens        int       `json:"promptTokens"`
	CompletionTokens    int       `json:"completionTokens"`
	CreatedAt           time.Time `json:"createdAt"`
}

type Budget struct {
	ID              string    `json:"id"`
	OrgID           string    `json:"-"`
	Scope           string    `json:"scope"`
	ScopeID         string    `json:"scopeId"`
	Period          string    `json:"period"`
	Currency        string    `json:"currency"`
	LimitMicros     int64     `json:"limitMicros"`
	ReservedMicros  int64     `json:"reservedMicros"`
	SpentMicros     int64     `json:"spentMicros"`
	AvailableMicros int64     `json:"availableMicros"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

type BudgetInput struct {
	Scope       string
	ScopeID     string
	LimitMicros int64
}

type BillingTotals struct {
	SpendMicros      int64 `json:"spendMicros"`
	PromptTokens     int64 `json:"promptTokens"`
	CompletionTokens int64 `json:"completionTokens"`
	Requests         int64 `json:"requests"`
}

type BillingBreakdown struct {
	Key              string `json:"key"`
	SpendMicros      int64  `json:"spendMicros"`
	PromptTokens     int64  `json:"promptTokens"`
	CompletionTokens int64  `json:"completionTokens"`
	Requests         int64  `json:"requests"`
}

type BillingDaily struct {
	Date             string `json:"date"`
	SpendMicros      int64  `json:"spendMicros"`
	PromptTokens     int64  `json:"promptTokens"`
	CompletionTokens int64  `json:"completionTokens"`
	Requests         int64  `json:"requests"`
}

type BillingSummary struct {
	IncludesQiyaoSettlement bool               `json:"-"`
	Currency                string             `json:"currency"`
	Wallet                  Wallet             `json:"wallet"`
	Budgets                 []Budget           `json:"budgets"`
	Today                   BillingTotals      `json:"today"`
	Month                   BillingTotals      `json:"month"`
	CostedSpendMicros       int64              `json:"costedSpendMicros"`
	UpstreamCostMicros      int64              `json:"upstreamCostMicros"`
	MarginMicros            int64              `json:"marginMicros"`
	MarginPercent           float64            `json:"marginPercent"`
	ByModel                 []BillingBreakdown `json:"byModel"`
	ByApp                   []BillingBreakdown `json:"byApp"`
	ByAgent                 []BillingBreakdown `json:"byAgent"`
	ByRun                   []BillingBreakdown `json:"byRun"`
	Daily                   []BillingDaily     `json:"daily"`
	Alerts                  []BillingAlert     `json:"alerts"`
}

type BillingAlert struct {
	Code     string  `json:"code"`
	Severity string  `json:"severity"`
	Message  string  `json:"message"`
	Value    float64 `json:"value"`
}

type UpstreamUsage struct {
	Upstream           string `json:"upstream"`
	UpstreamModel      string `json:"upstreamModel"`
	Requests           int64  `json:"requests"`
	PromptTokens       int64  `json:"promptTokens"`
	CompletionTokens   int64  `json:"completionTokens"`
	UpstreamCostMicros int64  `json:"upstreamCostMicros"`
	CustomerCostMicros int64  `json:"customerCostMicros"`
}

type ReconciliationItem struct {
	Upstream           string  `json:"upstream"`
	UpstreamModel      string  `json:"upstreamModel"`
	LocalRequests      int64   `json:"localRequests"`
	ProviderRequests   int64   `json:"providerRequests"`
	LocalCostMicros    int64   `json:"localCostMicros"`
	ProviderCostMicros int64   `json:"providerCostMicros"`
	DiffMicros         int64   `json:"diffMicros"`
	DiffPercent        float64 `json:"diffPercent"`
}

type ReconciliationResult struct {
	From               string               `json:"from"`
	To                 string               `json:"to"`
	LocalCostMicros    int64                `json:"localCostMicros"`
	ProviderCostMicros int64                `json:"providerCostMicros"`
	DiffMicros         int64                `json:"diffMicros"`
	DiffPercent        float64              `json:"diffPercent"`
	TolerancePercent   float64              `json:"tolerancePercent"`
	Matched            bool                 `json:"matched"`
	Items              []ReconciliationItem `json:"items"`
}

type ProviderUsage struct {
	Upstream           string `json:"upstream"`
	UpstreamModel      string `json:"upstreamModel"`
	Requests           int64  `json:"requests"`
	PromptTokens       int64  `json:"promptTokens"`
	CompletionTokens   int64  `json:"completionTokens"`
	UpstreamCostMicros int64  `json:"upstreamCostMicros"`
}
