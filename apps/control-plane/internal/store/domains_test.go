package store

import (
	"reflect"
	"testing"
)

// Store 必须保持按域组合：每个域接口都应声明方法，且组合后的方法集合与所有
// 域接口之和一致。新增方法时应加入对应域，而不是重新把方法堆回 Store。
func TestStoreInterfaceStaysDomainComposed(t *testing.T) {
	domains := []reflect.Type{
		reflect.TypeOf((*CollaborationStore)(nil)).Elem(),
		reflect.TypeOf((*WorkspaceAIKeyStore)(nil)).Elem(),
		reflect.TypeOf((*IdentityStore)(nil)).Elem(),
		reflect.TypeOf((*AppStore)(nil)).Elem(),
		reflect.TypeOf((*AuditStore)(nil)).Elem(),
		reflect.TypeOf((*BidStore)(nil)).Elem(),
		reflect.TypeOf((*OpportunityStore)(nil)).Elem(),
		reflect.TypeOf((*ApprovalStore)(nil)).Elem(),
		reflect.TypeOf((*DeckStore)(nil)).Elem(),
		reflect.TypeOf((*CopilotStore)(nil)).Elem(),
		reflect.TypeOf((*BillingStore)(nil)).Elem(),
		reflect.TypeOf((*ReportStore)(nil)).Elem(),
		reflect.TypeOf((*EmployeeStore)(nil)).Elem(),
		reflect.TypeOf((*EmployeeRunStore)(nil)).Elem(),
		reflect.TypeOf((*DesktopTaskStore)(nil)).Elem(),
		reflect.TypeOf((*DesktopWebhookStore)(nil)).Elem(),
		reflect.TypeOf((*WorkBuddyStore)(nil)).Elem(),
		reflect.TypeOf((*BrowserStore)(nil)).Elem(),
		reflect.TypeOf((*WorkspaceStore)(nil)).Elem(),
		reflect.TypeOf((*PersonalAppStore)(nil)).Elem(),
		reflect.TypeOf((*ConfirmationStore)(nil)).Elem(),
		reflect.TypeOf((*NotificationStore)(nil)).Elem(),
	}
	storeType := reflect.TypeOf((*Store)(nil)).Elem()
	sum := 1 // Ping 由 Store 直接声明，其余能力全部来自域接口。
	for _, domain := range domains {
		if domain.NumMethod() == 0 {
			t.Errorf("%s declares no methods", domain)
		}
		sum += domain.NumMethod()
	}
	if sum != storeType.NumMethod() {
		t.Fatalf("Store exposes %d methods, domain interfaces account for %d", storeType.NumMethod(), sum)
	}
}
