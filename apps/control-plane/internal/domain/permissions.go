package domain

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// PermissionID 是控制面权限点的稳定标识。系统角色与自定义角色都映射到同一套权限点，
// 端点只校验权限点，不再直接依赖角色名，从而支持租户自定义角色。
type PermissionID string

const (
	PermissionMemberManage           PermissionID = "member.manage"
	PermissionRoleRead               PermissionID = "role.read"
	PermissionRoleManage             PermissionID = "role.manage"
	PermissionAuditRead              PermissionID = "audit.read"
	PermissionAppInstall             PermissionID = "app.install"
	PermissionAppGrant               PermissionID = "app.grant"
	PermissionAppSubscribe           PermissionID = "app.subscribe"
	PermissionAppUnsubscribe         PermissionID = "app.unsubscribe"
	PermissionAppReview              PermissionID = "app.review"
	PermissionBidFollow              PermissionID = "bid.follow"
	PermissionOpportunityWrite       PermissionID = "opportunity.write"
	PermissionApprovalWrite          PermissionID = "approval.write"
	PermissionApprovalTemplateManage PermissionID = "approval.template.manage"
	PermissionApprovalPolicyManage   PermissionID = "approval.policy.manage"
	PermissionDeckWrite              PermissionID = "deck.write"
	PermissionCopilotUse             PermissionID = "copilot.use"
	PermissionEmployeeRead           PermissionID = "employee.read"
	PermissionEmployeeManage         PermissionID = "employee.manage"
	PermissionBillingRead            PermissionID = "billing.read"
	PermissionBillingWrite           PermissionID = "billing.write"
	PermissionBillingReconcile       PermissionID = "billing.reconcile"
	PermissionDashboardRead          PermissionID = "dashboard.read"
	PermissionReportRead             PermissionID = "report.read"
	PermissionReportManage           PermissionID = "report.manage"
	PermissionDesktopWebhook         PermissionID = "desktop.webhook"
	PermissionDeviceRead             PermissionID = "device.read"
	PermissionDeviceManage           PermissionID = "device.manage"
	PermissionDeviceTask             PermissionID = "device.task"
	PermissionPlatformAppManage      PermissionID = "platform.app.manage"
)

// PermissionDefinition 是权限中心展示用的权限点元数据。
type PermissionDefinition struct {
	ID          string `json:"id"`
	Category    string `json:"category"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

// PermissionCatalog 是全部租户权限点，按类别分组返回给前端。
var PermissionCatalog = []PermissionDefinition{
	{ID: string(PermissionMemberManage), Category: "组织", Name: "成员管理", Description: "新增成员、禁用成员、调整角色与数据范围"},
	{ID: string(PermissionRoleRead), Category: "组织", Name: "角色查看", Description: "查看系统角色、自定义角色与权限点"},
	{ID: string(PermissionRoleManage), Category: "组织", Name: "角色管理", Description: "创建、编辑、删除租户自定义角色"},
	{ID: string(PermissionAuditRead), Category: "组织", Name: "审计读取", Description: "查看审计日志并校验哈希链"},
	{ID: string(PermissionAppInstall), Category: "应用", Name: "应用安装", Description: "安装、升级、卸载应用"},
	{ID: string(PermissionAppGrant), Category: "应用", Name: "应用授权", Description: "向用户或角色授予应用访问范围"},
	{ID: string(PermissionAppSubscribe), Category: "应用", Name: "应用订阅", Description: "开通付费应用订阅"},
	{ID: string(PermissionAppUnsubscribe), Category: "应用", Name: "订阅管理", Description: "取消订阅与按比例退款"},
	{ID: string(PermissionAppReview), Category: "应用", Name: "应用评价", Description: "对已安装应用发表评价"},
	{ID: string(PermissionBidFollow), Category: "业务", Name: "标讯跟进", Description: "标记标讯跟进状态与备注"},
	{ID: string(PermissionOpportunityWrite), Category: "业务", Name: "商机写操作", Description: "新建、编辑、推进、删除商机与跟进记录"},
	{ID: string(PermissionApprovalWrite), Category: "业务", Name: "审批操作", Description: "创建、提交、撤回、决策审批与留言"},
	{ID: string(PermissionApprovalTemplateManage), Category: "业务", Name: "审批模板", Description: "维护租户审批模板"},
	{ID: string(PermissionApprovalPolicyManage), Category: "业务", Name: "审批策略", Description: "配置高风险审批类型与审批人数"},
	{ID: string(PermissionDeckWrite), Category: "业务", Name: "汇报编辑", Description: "创建与编辑 Web PPT"},
	{ID: string(PermissionCopilotUse), Category: "AI", Name: "Copilot 与桌面协作", Description: "使用 Copilot、桌面任务与 Agent Gateway"},
	{ID: string(PermissionEmployeeRead), Category: "AI", Name: "数字员工查看", Description: "查看数字员工、运行记录与汇总"},
	{ID: string(PermissionEmployeeManage), Category: "AI", Name: "数字员工管理", Description: "创建、编辑、删除与立即运行数字员工"},
	{ID: string(PermissionBillingRead), Category: "计费", Name: "账单查看", Description: "查看钱包、账本、预算、汇总与员工账单"},
	{ID: string(PermissionBillingWrite), Category: "计费", Name: "充值预算", Description: "充值、调整与删除预算"},
	{ID: string(PermissionBillingReconcile), Category: "计费", Name: "供应商对账", Description: "查看与执行供应商账单对账"},
	{ID: string(PermissionDashboardRead), Category: "经营", Name: "经营看板", Description: "查看销售、成本、审批与活动量的经营汇总"},
	{ID: string(PermissionReportRead), Category: "经营", Name: "汇报查看", Description: "查看经营周报、月报与手动汇报"},
	{ID: string(PermissionReportManage), Category: "经营", Name: "汇报生产", Description: "生成汇报、维护模板与飞书渠道、发送投递"},
	{ID: string(PermissionDesktopWebhook), Category: "平台", Name: "桌面回调", Description: "创建与删除桌面任务回调配置"},
	{ID: string(PermissionDeviceRead), Category: "设备", Name: "设备查看", Description: "查看 WorkBuddy 设备、任务与事件"},
	{ID: string(PermissionDeviceManage), Category: "设备", Name: "设备管理", Description: "创建配对码、撤销设备"},
	{ID: string(PermissionDeviceTask), Category: "设备", Name: "设备任务", Description: "向本机 WorkBuddy 下发浏览器任务"},
	{ID: string(PermissionPlatformAppManage), Category: "平台", Name: "平台目录管理", Description: "平台运营专用：应用上下架"},
}

var permissionByID = func() map[string]PermissionDefinition {
	result := make(map[string]PermissionDefinition, len(PermissionCatalog))
	for _, definition := range PermissionCatalog {
		result[definition.ID] = definition
	}
	return result
}()

// PermissionExists 判断权限点是否在目录中。
func PermissionExists(id string) bool {
	_, ok := permissionByID[id]
	return ok
}

// AllPermissionIDs 返回全部权限点 ID。
func AllPermissionIDs() []string {
	result := make([]string, 0, len(PermissionCatalog))
	for _, definition := range PermissionCatalog {
		result = append(result, definition.ID)
	}
	return result
}

// RoleDefinition 同时描述系统角色与租户自定义角色。
type RoleDefinition struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	Permissions []string  `json:"permissions"`
	System      bool      `json:"system"`
	MemberCount int       `json:"memberCount"`
	OrgID       string    `json:"-"`
	CreatedAt   time.Time `json:"createdAt,omitempty"`
	UpdatedAt   time.Time `json:"updatedAt,omitempty"`
}

// SystemRoleDefinitions 是内置角色及其权限点，作为权限判定的唯一事实来源。
var SystemRoleDefinitions = []RoleDefinition{
	{
		ID: "owner", Name: "所有者", System: true,
		Description: "租户所有者，拥有全部租户管理权限",
		Permissions: tenantAdminPermissions(),
	},
	{
		ID: "admin", Name: "管理员", System: true,
		Description: "租户管理员，协助所有者管理成员、应用与账单",
		Permissions: tenantAdminPermissions(),
	},
	{
		ID: "viewer", Name: "业务成员", System: true,
		Description: "非管理员业务成员，可跟进标讯、商机、审批与汇报",
		Permissions: []string{
			string(PermissionAppReview),
			string(PermissionBidFollow),
			string(PermissionOpportunityWrite),
			string(PermissionApprovalWrite),
			string(PermissionApprovalTemplateManage),
			string(PermissionDeckWrite),
			string(PermissionCopilotUse),
			string(PermissionEmployeeRead),
			string(PermissionBillingRead),
			string(PermissionDashboardRead),
			string(PermissionReportRead),
			string(PermissionDeviceRead),
			string(PermissionDeviceTask),
		},
	},
	{
		ID: "auditor", Name: "审计员", System: true,
		Description: "业务与账单只读，可查看审计并校验哈希链",
		Permissions: []string{
			string(PermissionAuditRead),
			string(PermissionBillingRead),
			string(PermissionBillingReconcile),
			string(PermissionDashboardRead),
			string(PermissionReportRead),
			string(PermissionDeviceRead),
		},
	},
	{
		ID: "sysadmin", Name: "系统管理员", System: true,
		Description: "三员之一：仅负责应用安装、卸载与授权",
		Permissions: []string{
			string(PermissionAppInstall),
			string(PermissionAppGrant),
			string(PermissionBillingRead),
		},
	},
	{
		ID: "secadmin", Name: "安全管理员", System: true,
		Description: "三员之一：负责应用订阅、计费写入与对账",
		Permissions: []string{
			string(PermissionAppSubscribe),
			string(PermissionBillingRead),
			string(PermissionBillingWrite),
			string(PermissionBillingReconcile),
		},
	},
	{
		ID: "auditadmin", Name: "审计管理员", System: true,
		Description: "三员之一：负责审计读取与对账检查",
		Permissions: []string{
			string(PermissionAuditRead),
			string(PermissionBillingRead),
			string(PermissionBillingReconcile),
		},
	},
	{
		ID: "platform", Name: "平台运营", System: true,
		Description: "平台目录管理，不参与租户业务",
		Permissions: []string{
			string(PermissionPlatformAppManage),
			string(PermissionAuditRead),
		},
	},
	// 兼容历史种子角色：manager/member 与业务成员能力一致，后续不再扩展。
	{ID: "manager", Name: "经理", System: true, Description: "兼容角色，能力等同业务成员", Permissions: viewerPermissions()},
	{ID: "member", Name: "成员", System: true, Description: "兼容角色，能力等同业务成员", Permissions: viewerPermissions()},
}

func tenantAdminPermissions() []string {
	return []string{
		string(PermissionMemberManage),
		string(PermissionRoleRead),
		string(PermissionRoleManage),
		string(PermissionAuditRead),
		string(PermissionAppInstall),
		string(PermissionAppGrant),
		string(PermissionAppSubscribe),
		string(PermissionAppUnsubscribe),
		string(PermissionAppReview),
		string(PermissionBidFollow),
		string(PermissionOpportunityWrite),
		string(PermissionApprovalWrite),
		string(PermissionApprovalTemplateManage),
		string(PermissionApprovalPolicyManage),
		string(PermissionDeckWrite),
		string(PermissionCopilotUse),
		string(PermissionEmployeeRead),
		string(PermissionEmployeeManage),
		string(PermissionBillingRead),
		string(PermissionBillingWrite),
		string(PermissionBillingReconcile),
		string(PermissionDashboardRead),
		string(PermissionReportRead),
		string(PermissionReportManage),
		string(PermissionDesktopWebhook),
		string(PermissionDeviceRead),
		string(PermissionDeviceManage),
		string(PermissionDeviceTask),
	}
}

func viewerPermissions() []string {
	return []string{
		string(PermissionAppReview),
		string(PermissionBidFollow),
		string(PermissionOpportunityWrite),
		string(PermissionApprovalWrite),
		string(PermissionApprovalTemplateManage),
		string(PermissionDeckWrite),
		string(PermissionCopilotUse),
		string(PermissionEmployeeRead),
		string(PermissionBillingRead),
		string(PermissionDashboardRead),
		string(PermissionReportRead),
		string(PermissionDeviceRead),
		string(PermissionDeviceTask),
	}
}

var systemRolePermissions = func() map[string][]string {
	result := make(map[string][]string, len(SystemRoleDefinitions))
	for _, definition := range SystemRoleDefinitions {
		result[definition.ID] = append([]string(nil), definition.Permissions...)
	}
	return result
}()

// SystemRoleByID 返回系统角色定义。
func SystemRoleByID(id string) (RoleDefinition, bool) {
	for _, definition := range SystemRoleDefinitions {
		if definition.ID == id {
			return definition, true
		}
	}
	return RoleDefinition{}, false
}

// SystemRoleIDs 返回全部内置角色 ID。
func SystemRoleIDs() []string {
	result := make([]string, 0, len(SystemRoleDefinitions))
	for _, definition := range SystemRoleDefinitions {
		result = append(result, definition.ID)
	}
	return result
}

// RolePermissions 返回系统角色权限；非系统角色返回空，需要调用方合并数据库中的自定义权限。
func RolePermissions(role string) []string {
	return systemRolePermissions[role]
}

// EffectivePermissions 合并系统角色权限与自定义角色权限，去重并排序。
func EffectivePermissions(roles, customPermissions []string) []string {
	seen := make(map[string]struct{}, len(customPermissions)+len(roles)*4)
	for _, role := range roles {
		for _, permission := range systemRolePermissions[role] {
			seen[permission] = struct{}{}
		}
	}
	for _, permission := range customPermissions {
		if PermissionExists(permission) {
			seen[permission] = struct{}{}
		}
	}
	result := make([]string, 0, len(seen))
	for permission := range seen {
		result = append(result, permission)
	}
	sort.Strings(result)
	return result
}

// HasPermission 判断权限点集合是否包含目标权限。
func HasPermission(permissions []string, required string) bool {
	for _, permission := range permissions {
		if permission == required {
			return true
		}
	}
	return false
}

// ValidateCustomRolePermissions 校验自定义角色的权限点集合。
func ValidateCustomRolePermissions(permissions []string) ([]string, error) {
	seen := make(map[string]struct{}, len(permissions))
	result := make([]string, 0, len(permissions))
	for _, raw := range permissions {
		permission := strings.TrimSpace(raw)
		if permission == "" {
			continue
		}
		if !PermissionExists(permission) {
			return nil, fmt.Errorf("unknown permission %q", permission)
		}
		if permission == string(PermissionPlatformAppManage) {
			return nil, fmt.Errorf("platform permission cannot be granted to tenant roles")
		}
		if _, ok := seen[permission]; ok {
			continue
		}
		seen[permission] = struct{}{}
		result = append(result, permission)
	}
	sort.Strings(result)
	return result, nil
}

// ValidateRoleID 校验自定义角色 ID。
func ValidateRoleID(id string) error {
	if len(id) < 2 || len(id) > 64 {
		return fmt.Errorf("role id must be 2-64 characters")
	}
	for _, char := range id {
		if (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9') || char == '_' || char == '-' {
			continue
		}
		return fmt.Errorf("role id may only contain a-z, 0-9, _ and -")
	}
	if _, ok := SystemRoleByID(id); ok {
		return fmt.Errorf("system role id is reserved")
	}
	return nil
}

// IsHighRiskRoleChange 判断角色变更是否触及 owner/admin；这类变更需要所有者审批。
func IsHighRiskRoleChange(before, after []string) bool {
	has := func(roles []string, target string) bool {
		for _, role := range roles {
			if role == target {
				return true
			}
		}
		return false
	}
	for _, sensitive := range []string{"owner", "admin"} {
		if has(before, sensitive) != has(after, sensitive) {
			return true
		}
	}
	return false
}

// ValidateTenantRoleAssignment 校验租户内可分配的角色集合。
// 平台角色只服务于平台组织，不能通过成员管理下发；三员角色仍保持互斥。
func ValidateTenantRoleAssignment(roles []string) error {
	if len(roles) == 0 {
		return fmt.Errorf("at least one role is required")
	}
	seen := make(map[string]struct{}, len(roles))
	cleaned := make([]string, 0, len(roles))
	for _, raw := range roles {
		role := strings.TrimSpace(raw)
		if role == "" {
			continue
		}
		if role == "platform" {
			return fmt.Errorf("platform role cannot be assigned inside a tenant")
		}
		if _, ok := seen[role]; ok {
			continue
		}
		seen[role] = struct{}{}
		cleaned = append(cleaned, role)
	}
	if len(cleaned) == 0 {
		return fmt.Errorf("at least one role is required")
	}
	if first, second, conflict := AdminRoleConflict(cleaned); conflict {
		return fmt.Errorf("roles %s and %s are mutually exclusive", first, second)
	}
	return nil
}

// ValidateDataScope 校验成员数据范围。
func ValidateDataScope(scope string) error {
	switch strings.TrimSpace(scope) {
	case "all", "department", "self":
		return nil
	default:
		return fmt.Errorf("dataScope must be all, department or self")
	}
}

// RoleAssignment 是成员的一条角色授权，ExpiresAt 为空表示长期有效。
type RoleAssignment struct {
	RoleID    string     `json:"roleId"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
}

// MemberCreate 是新增成员入参。
type MemberCreate struct {
	Email       string
	DisplayName string
	Password    string
	Department  string
	DataScope   string
	Roles       []RoleAssignment
}

// MemberUpdate 是成员更新入参；nil 字段表示不修改。
type MemberUpdate struct {
	DisplayName *string
	Status      *string
	Department  *string
	DataScope   *string
	Roles       *[]RoleAssignment
}

// RoleInput 是自定义角色创建/更新入参。
type RoleInput struct {
	ID          string
	Name        string
	Description string
	Permissions []string
}

// ValidateRoleInput 校验自定义角色字段。
func ValidateRoleInput(input RoleInput, requireID bool) error {
	if requireID {
		if err := ValidateRoleID(strings.TrimSpace(input.ID)); err != nil {
			return err
		}
	}
	name := strings.TrimSpace(input.Name)
	if name == "" || len([]rune(name)) > 50 {
		return fmt.Errorf("role name must be 1-50 characters")
	}
	if len([]rune(strings.TrimSpace(input.Description))) > 200 {
		return fmt.Errorf("role description is too long")
	}
	if len(input.Permissions) == 0 {
		return fmt.Errorf("role must include at least one permission")
	}
	return nil
}

// ActiveRoleIDs 返回未过期的角色 ID。
func ActiveRoleIDs(assignments []RoleAssignment, now time.Time) []string {
	result := make([]string, 0, len(assignments))
	for _, assignment := range assignments {
		if assignment.ExpiresAt != nil && !assignment.ExpiresAt.After(now) {
			continue
		}
		result = append(result, assignment.RoleID)
	}
	sort.Strings(result)
	return result
}

// RolesValidUntil 计算临时授权的最早到期时间：只要存在长期角色则不限制令牌。
func RolesValidUntil(assignments []RoleAssignment, now time.Time) *time.Time {
	if len(assignments) == 0 {
		return nil
	}
	var earliest *time.Time
	for _, assignment := range assignments {
		if assignment.ExpiresAt == nil || !assignment.ExpiresAt.After(now) {
			return nil
		}
		if earliest == nil || assignment.ExpiresAt.Before(*earliest) {
			value := *assignment.ExpiresAt
			earliest = &value
		}
	}
	return earliest
}
