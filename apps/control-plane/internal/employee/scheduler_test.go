package employee

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

const (
	schedulerTestOrgID      = "00000000-0000-0000-0000-000000000001"
	schedulerTestOwnerID    = "00000000-0000-0000-0000-000000000002"
	schedulerTestActorID    = "00000000-0000-0000-0000-000000000003"
	schedulerTestEmployeeID = "00000000-0000-0000-0000-00000000e001"
)

// schedulerClaimer 用内存存储提供真实的租户账号读取，只替换跨租户领取。
type schedulerClaimer struct {
	*store.Memory
	item domain.DigitalEmployee
}

func (c *schedulerClaimer) ClaimDue(context.Context, time.Time, int) ([]domain.DigitalEmployee, error) {
	return []domain.DigitalEmployee{c.item}, nil
}

func (c *schedulerClaimer) FailStaleRuns(context.Context, time.Time) (int64, error) {
	return 0, nil
}

// failingSchedulerClaimer 模拟复核账号时的临时存储故障。
type failingSchedulerClaimer struct {
	*schedulerClaimer
}

func (f *failingSchedulerClaimer) GetUser(context.Context, string, string) (domain.User, error) {
	return domain.User{}, errors.New("database temporarily unavailable")
}

type recordingTokenIssuer struct {
	users []domain.LoginUser
}

func (r *recordingTokenIssuer) Issue(user domain.LoginUser) (string, time.Time, error) {
	r.users = append(r.users, user)
	return "scheduler-token", time.Now().Add(time.Hour), nil
}

func newSchedulerTestGateway(t *testing.T, calls *atomic.Int64) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if calls != nil {
			calls.Add(1)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{
			"model":"deos-fast",
			"choices":[{"message":{"role":"assistant","content":"定时巡检完成"}}],
			"usage":{"prompt_tokens":12,"completion_tokens":6,"total_tokens":18},
			"deos":{"trace_id":"trace-scheduler","cost_micros":21}
		}`)
	}))
	t.Cleanup(server.Close)
	return server
}

func TestSchedulerSkipsRevokedOwnerWithoutTokenOrRun(t *testing.T) {
	ctx := context.Background()
	memory := store.NewMemory()
	employee, err := memory.GetEmployee(ctx, schedulerTestOrgID, schedulerTestEmployeeID)
	if err != nil {
		t.Fatalf("get seeded employee: %v", err)
	}

	disabled := "disabled"
	if _, err := memory.UpdateMember(
		ctx, schedulerTestOrgID, schedulerTestActorID, "trace-revoke", employee.OwnerID,
		domain.MemberUpdate{Status: &disabled},
	); err != nil {
		t.Fatalf("disable owner: %v", err)
	}
	before, err := memory.ListEmployeeRuns(ctx, schedulerTestOrgID, employee.ID, 0)
	if err != nil {
		t.Fatalf("list runs before: %v", err)
	}

	var calls atomic.Int64
	gateway := newSchedulerTestGateway(t, &calls)
	issuer := &recordingTokenIssuer{}
	scheduler := NewScheduler(
		&schedulerClaimer{Memory: memory, item: employee},
		NewRunner(memory, gateway.URL, &fakeToolbox{}),
		issuer,
		slog.Default(),
		time.Minute,
	)

	scheduler.execute(ctx, employee)

	if len(issuer.users) != 0 {
		t.Fatalf("revoked owner received tokens: %+v", issuer.users)
	}
	after, err := memory.ListEmployeeRuns(ctx, schedulerTestOrgID, employee.ID, 0)
	if err != nil {
		t.Fatalf("list runs after: %v", err)
	}
	if len(after) != len(before) {
		t.Fatalf("revoked owner queued runs: before=%d after=%d", len(before), len(after))
	}
	if calls.Load() != 0 {
		t.Fatalf("revoked owner reached the model gateway %d times", calls.Load())
	}

	stored, err := memory.GetEmployee(ctx, schedulerTestOrgID, employee.ID)
	if err != nil {
		t.Fatalf("reload employee: %v", err)
	}
	if !stored.Enabled {
		t.Fatal("scheduler must not mutate employee settings when the owner is revoked")
	}
}

func TestSchedulerSkipsDowngradedOwnerWithoutPermission(t *testing.T) {
	ctx := context.Background()
	memory := store.NewMemory()

	admin, err := memory.CreateMember(
		ctx, schedulerTestOrgID, schedulerTestOwnerID, "trace-downgrade",
		domain.MemberCreate{
			Email:       "scheduler-downgraded@deos.local",
			DisplayName: "Scheduler Downgraded",
			Password:    "admin1234",
			DataScope:   "all",
			Roles:       []domain.RoleAssignment{{RoleID: "admin"}},
		},
	)
	if err != nil {
		t.Fatalf("create admin: %v", err)
	}
	employee, err := memory.CreateEmployee(
		ctx, schedulerTestOrgID, admin.ID, "trace-downgrade-employee",
		domain.EmployeeInput{
			Name:        "被降级员工",
			Model:       "deos-fast",
			Instruction: "执行巡检",
			Schedule:    "*/5 * * * *",
			Timezone:    "Asia/Shanghai",
			Enabled:     true,
			OwnerID:     admin.ID,
		},
	)
	if err != nil {
		t.Fatalf("create employee: %v", err)
	}

	viewerRoles := []domain.RoleAssignment{{RoleID: "viewer"}}
	if _, err := memory.UpdateMember(
		ctx, schedulerTestOrgID, schedulerTestOwnerID, "trace-downgrade", admin.ID,
		domain.MemberUpdate{Roles: &viewerRoles},
	); err != nil {
		t.Fatalf("downgrade admin: %v", err)
	}
	before, err := memory.ListEmployeeRuns(ctx, schedulerTestOrgID, employee.ID, 0)
	if err != nil {
		t.Fatalf("list runs before: %v", err)
	}

	var calls atomic.Int64
	gateway := newSchedulerTestGateway(t, &calls)
	issuer := &recordingTokenIssuer{}
	scheduler := NewScheduler(
		&schedulerClaimer{Memory: memory, item: employee},
		NewRunner(memory, gateway.URL, &fakeToolbox{}),
		issuer,
		slog.Default(),
		time.Minute,
	)

	scheduler.execute(ctx, employee)

	if len(issuer.users) != 0 {
		t.Fatalf("downgraded owner received tokens: %+v", issuer.users)
	}
	after, err := memory.ListEmployeeRuns(ctx, schedulerTestOrgID, employee.ID, 0)
	if err != nil {
		t.Fatalf("list runs after: %v", err)
	}
	if len(after) != len(before) {
		t.Fatalf("downgraded owner queued runs: before=%d after=%d", len(before), len(after))
	}
	if calls.Load() != 0 {
		t.Fatalf("downgraded owner reached the model gateway %d times", calls.Load())
	}
}

func TestSchedulerUsesActiveRolesForNonOwner(t *testing.T) {
	ctx := context.Background()
	memory := store.NewMemory()

	admin, err := memory.CreateMember(
		ctx, schedulerTestOrgID, schedulerTestOwnerID, "trace-admin",
		domain.MemberCreate{
			Email:       "scheduler-admin@deos.local",
			DisplayName: "Scheduler Admin",
			Password:    "admin1234",
			DataScope:   "all",
			Roles:       []domain.RoleAssignment{{RoleID: "admin"}},
		},
	)
	if err != nil {
		t.Fatalf("create admin: %v", err)
	}
	employee, err := memory.CreateEmployee(
		ctx, schedulerTestOrgID, admin.ID, "trace-admin-employee",
		domain.EmployeeInput{
			Name:        "管理员员工",
			Model:       "deos-fast",
			Instruction: "执行巡检",
			Schedule:    "*/5 * * * *",
			Timezone:    "Asia/Shanghai",
			Enabled:     true,
			OwnerID:     admin.ID,
		},
	)
	if err != nil {
		t.Fatalf("create employee: %v", err)
	}

	var calls atomic.Int64
	gateway := newSchedulerTestGateway(t, &calls)
	issuer := &recordingTokenIssuer{}
	scheduler := NewScheduler(
		&schedulerClaimer{Memory: memory, item: employee},
		NewRunner(memory, gateway.URL, &fakeToolbox{}),
		issuer,
		slog.Default(),
		time.Minute,
	)

	scheduler.execute(ctx, employee)

	if len(issuer.users) != 1 {
		t.Fatalf("issued tokens = %d, want 1", len(issuer.users))
	}
	issued := issuer.users[0]
	if issued.ID != admin.ID || issued.OrgID != schedulerTestOrgID {
		t.Fatalf("issued principal = %+v, want admin in current org", issued)
	}
	if len(issued.Roles) != 1 || issued.Roles[0] != "admin" {
		t.Fatalf("issued roles = %v, want actual [admin]", issued.Roles)
	}
	permissions := domain.EffectivePermissions(issued.Roles, issued.RolePermissions)
	if !domain.HasPermission(permissions, string(domain.PermissionEmployeeManage)) {
		t.Fatalf("issued permissions missing employee.manage: %v", permissions)
	}

	runs, err := memory.ListEmployeeRuns(ctx, schedulerTestOrgID, employee.ID, 0)
	if err != nil {
		t.Fatalf("list runs: %v", err)
	}
	if len(runs) != 1 || runs[0].Status != domain.RunSucceeded {
		t.Fatalf("scheduled runs = %+v", runs)
	}
	if calls.Load() == 0 {
		t.Fatal("active admin run did not reach the model gateway")
	}
}

func TestSchedulerFailsClosedOnIdentityLookupErrorWithoutMutation(t *testing.T) {
	ctx := context.Background()
	memory := store.NewMemory()
	employee, err := memory.GetEmployee(ctx, schedulerTestOrgID, schedulerTestEmployeeID)
	if err != nil {
		t.Fatalf("get seeded employee: %v", err)
	}
	beforeRuns, err := memory.ListEmployeeRuns(ctx, schedulerTestOrgID, employee.ID, 0)
	if err != nil {
		t.Fatalf("list runs before: %v", err)
	}
	beforeEmployee, err := memory.GetEmployee(ctx, schedulerTestOrgID, employee.ID)
	if err != nil {
		t.Fatalf("reload employee before: %v", err)
	}

	var calls atomic.Int64
	gateway := newSchedulerTestGateway(t, &calls)
	issuer := &recordingTokenIssuer{}
	claimer := &failingSchedulerClaimer{
		schedulerClaimer: &schedulerClaimer{Memory: memory, item: employee},
	}
	scheduler := NewScheduler(
		claimer,
		NewRunner(memory, gateway.URL, &fakeToolbox{}),
		issuer,
		slog.Default(),
		time.Minute,
	)

	scheduler.execute(ctx, employee)

	if len(issuer.users) != 0 {
		t.Fatalf("lookup failure still issued tokens: %+v", issuer.users)
	}
	afterRuns, err := memory.ListEmployeeRuns(ctx, schedulerTestOrgID, employee.ID, 0)
	if err != nil {
		t.Fatalf("list runs after: %v", err)
	}
	if len(afterRuns) != len(beforeRuns) {
		t.Fatalf("lookup failure queued runs: before=%d after=%d", len(beforeRuns), len(afterRuns))
	}
	if calls.Load() != 0 {
		t.Fatalf("lookup failure reached the model gateway %d times", calls.Load())
	}

	afterEmployee, err := memory.GetEmployee(ctx, schedulerTestOrgID, employee.ID)
	if err != nil {
		t.Fatalf("reload employee after: %v", err)
	}
	if afterEmployee.Enabled != beforeEmployee.Enabled {
		t.Fatalf("transient lookup failure mutated enabled: %v -> %v",
			beforeEmployee.Enabled, afterEmployee.Enabled)
	}
	switch {
	case beforeEmployee.NextRunAt == nil && afterEmployee.NextRunAt != nil,
		beforeEmployee.NextRunAt != nil && afterEmployee.NextRunAt == nil,
		beforeEmployee.NextRunAt != nil && !beforeEmployee.NextRunAt.Equal(*afterEmployee.NextRunAt):
		t.Fatalf("transient lookup failure mutated next run: %v -> %v",
			beforeEmployee.NextRunAt, afterEmployee.NextRunAt)
	}
}
