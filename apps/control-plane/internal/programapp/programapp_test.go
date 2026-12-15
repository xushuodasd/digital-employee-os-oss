package programapp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/nodeagent"
)

const testAIProxyURL = "http://10.70.0.10:8090/ai/v1"

type fakeAIKeys struct {
	token string
	err   error
	calls int
}

func (f *fakeAIKeys) EnsureDefault(context.Context, string, string) (string, error) {
	f.calls++
	if f.err != nil {
		return "", f.err
	}
	return f.token, nil
}

func enableProgramAI(t *testing.T, service *Service, node *programNode, keys AIKeyProvider) {
	t.Helper()
	node.mu.Lock()
	node.programAIEgress = true
	node.programEgress = &nodeagent.EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	node.mu.Unlock()
	service.AIKeys = keys
	service.AIProxyURL = testAIProxyURL
	service.AIDefaultModel = "gpt-platform-default"
}

func assertProgramAIEnv(t *testing.T, spec nodeagent.WorkloadSpec, token, programID string) {
	t.Helper()
	want := map[string]string{
		"DEOS_AI_BASE_URL": testAIProxyURL,
		"DEOS_AI_API_KEY":  token,
		"DEOS_AI_MODEL":    "gpt-platform-default",
	}
	for key, value := range want {
		if spec.Env[key] != value {
			t.Fatalf("%s env = %q, want %q", key, spec.Env[key], value)
		}
	}
	if programID != "" {
		if spec.Env["DEOS_PROGRAM_ID"] != programID {
			t.Fatalf("DEOS_PROGRAM_ID = %q, want %q", spec.Env["DEOS_PROGRAM_ID"], programID)
		}
	} else if _, ok := spec.Env["DEOS_PROGRAM_ID"]; ok {
		t.Fatalf("DEOS_PROGRAM_ID = %q, want it absent", spec.Env["DEOS_PROGRAM_ID"])
	}
	if spec.Container == nil || spec.Container.NetworkPolicy == nil {
		t.Fatalf("program workload has no network policy: %+v", spec.Container)
	}
	policy := spec.Container.NetworkPolicy
	if policy.Mode != "isolated" || len(policy.Egress) != 1 {
		t.Fatalf("program AI network policy = %+v, want one isolated egress rule", policy)
	}
	rule := policy.Egress[0]
	if rule.CIDR != "10.70.0.10/32" || rule.Protocol != "tcp" || !slices.Equal(rule.Ports, []int{8090}) {
		t.Fatalf("program AI egress rule = %+v", rule)
	}
}

func assertNoProgramAI(t *testing.T, spec nodeagent.WorkloadSpec) {
	t.Helper()
	for _, key := range []string{"DEOS_AI_BASE_URL", "DEOS_AI_API_KEY", "DEOS_AI_MODEL", "DEOS_PROGRAM_ID"} {
		if _, ok := spec.Env[key]; ok {
			t.Fatalf("program AI env %s was injected without AI access", key)
		}
	}
	if spec.Container == nil || spec.Container.NetworkPolicy == nil ||
		spec.Container.NetworkPolicy.Mode != "isolated" || len(spec.Container.NetworkPolicy.Egress) != 0 {
		t.Fatalf("program without AI access must keep zero egress: %+v", spec.Container)
	}
}

var testProject = Project{
	OrgID:       "00000000-0000-0000-0000-000000000001",
	WorkspaceID: "00000000-0000-0000-0000-000000000002",
	AppID:       "00000000-0000-0000-0000-000000000003",
	VersionID:   "00000000-0000-0000-0000-000000000004",
	ProgramID:   "00000000-0000-0000-0000-000000000003",
}

func TestCheckedProgramKeepsExactSourceAndAppData(t *testing.T) {
	service, node := newProgramNode(t)
	ctx := t.Context()
	original := []byte("print('checked candidate')")
	if err := service.Write(ctx, testProject, "main.py", original); err != nil {
		t.Fatal(err)
	}
	if err := service.Write(ctx, testProject, "../workspace.py", original); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unsafe write: %v", err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	// Opening the checked version must not pick up changes to the editable draft.
	if err := service.Write(ctx, testProject, "main.py", []byte("print('unverified draft')")); err != nil {
		t.Fatal(err)
	}
	id, err := service.Start(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	again, err := service.Start(ctx, testProject, digest)
	if err != nil || again != id {
		t.Fatalf("expected the same workload after reopening, got %q, %v", again, err)
	}
	other := testProject
	other.AppID = "00000000-0000-0000-0000-000000000005"
	if _, err := service.Start(ctx, other, digest); !errors.Is(err, ErrInvalid) {
		t.Fatalf("another app opened a checked digest: %v", err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if len(node.created) != 2 || len(node.workloads) != 1 {
		t.Fatalf("expected a temporary check and a reusable app workload, created=%d active=%d", len(node.created), len(node.workloads))
	}
	check, app := node.created[0], node.created[1]
	if check.Container.SecurityProfile != "isolated-program" || app.Container.SecurityProfile != "isolated-program" {
		t.Fatal("program workloads must use the hardened runtime")
	}
	if len(check.Container.Mounts) != 1 || !check.Container.Mounts[0].ReadOnly ||
		len(check.Container.Tmpfs) != 2 || !strings.HasPrefix(check.Container.Tmpfs[1], "/data:") {
		t.Fatalf("checks must use disposable data and immutable source: %+v", check.Container)
	}
	sourceID := testProject.source(digest)
	if len(app.Container.Mounts) != 2 || app.Container.Mounts[0].Source != node.volumes[sourceID].Path ||
		!app.Container.Mounts[0].ReadOnly || app.Container.Mounts[1].ReadOnly ||
		app.Container.Mounts[1].Source != node.volumes[testProject.data()].Path ||
		node.files[sourceID]["main.py"] != string(original) {
		t.Fatalf("app must mount the exact checked source and stable app data: %+v", app.Container)
	}
}

func TestSeedDraftCopiesOnlyCheckedSourceIntoNewProgramVersion(t *testing.T) {
	service, node := newProgramNode(t)
	ctx := t.Context()
	for name, content := range map[string]string{"main.py": "print('checked')", "index.html": "checked page"} {
		if err := service.Write(ctx, testProject, name, []byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	if err := service.Write(ctx, testProject, "main.py", []byte("unverified old draft")); err != nil {
		t.Fatal(err)
	}
	revision := testProject
	revision.VersionID = "00000000-0000-0000-0000-000000000006"
	if _, err := service.SeedDraft(ctx, testProject, testProject.VersionID, digest); !errors.Is(err, ErrInvalid) {
		t.Fatalf("seed inside the old version: %v", err)
	}
	other := revision
	other.AppID = "00000000-0000-0000-0000-000000000007"
	if _, err := service.SeedDraft(ctx, other, testProject.VersionID, digest); !errors.Is(err, ErrInvalid) {
		t.Fatalf("seed from another app's version: %v", err)
	}
	if names, err := service.SeedDraft(ctx, revision, testProject.VersionID, digest); err != nil || !slices.Equal(names, []string{"index.html", "main.py"}) {
		t.Fatalf("draft seeded with %v, %v", names, err)
	}
	if content, err := service.Read(ctx, revision, "main.py"); err != nil || string(content) != "print('checked')" {
		t.Fatalf("draft did not receive the checked source: %q, %v", content, err)
	}
	if err := service.Write(ctx, revision, "main.py", []byte("new revision")); err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if node.files[testProject.source(digest)]["main.py"] != "print('checked')" || node.files[revision.draft()][checkStamp] != "" || node.files[revision.data()] != nil {
		t.Fatal("seeding or editing the new draft changed checked source or copied runtime metadata/data")
	}
}

func TestRemoveVersionWorkloads(t *testing.T) {
	service, node := newProgramNode(t)
	ctx := t.Context()
	start := func(project Project) (string, string, string) {
		t.Helper()
		if err := service.Write(ctx, project, "main.py", []byte("print('checked')")); err != nil {
			t.Fatal(err)
		}
		digest, err := service.Check(ctx, project)
		if err != nil {
			t.Fatal(err)
		}
		released, err := service.Start(ctx, project, digest)
		if err != nil {
			t.Fatal(err)
		}
		preview, err := service.StartPreview(ctx, project, digest)
		if err != nil {
			t.Fatal(err)
		}
		return digest, released, preview
	}
	digest, released, preview := start(testProject)
	other := testProject
	other.AppID = "b7bd54d6-2d54-4dd6-a1eb-2112ee0130bd"
	_, otherRelease, otherPreview := start(other)
	node.workloads[preview].Spec.Labels["deos.programId"] = other.AppID
	if err := service.RemoveVersionWorkloads(ctx, testProject, digest); !errors.Is(err, ErrInvalid) {
		t.Fatalf("mismatched workload identity: %v", err)
	}
	node.workloads[preview].Spec.Labels["deos.programId"] = testProject.AppID
	for i := 0; i < 2; i++ {
		if err := service.RemoveVersionWorkloads(ctx, testProject, digest); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{released, preview} {
		if _, ok := node.workloads[id]; ok {
			t.Fatalf("deleted version workload %s still exists", id)
		}
	}
	for _, id := range []string{otherRelease, otherPreview} {
		if node.workloads[id].Status != "running" {
			t.Fatalf("other app workload %s changed", id)
		}
	}
	for _, id := range []string{testProject.data(), testProject.source(digest), testProject.draft()} {
		if _, ok := node.volumes[id]; !ok {
			t.Fatalf("missing retained project volume %s", id)
		}
	}
}

func TestPreviewProgramUsesTemporaryData(t *testing.T) {
	service, node := newProgramNode(t)
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('checked preview')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	previewID, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	preview := node.workloads[previewID].Spec
	_, hasPersistentData := node.volumes[testProject.data()]
	node.mu.Unlock()
	if hasPersistentData {
		t.Fatal("preview provisioned the published app's data volume")
	}
	if len(preview.Container.Mounts) != 1 || !preview.Container.Mounts[0].ReadOnly ||
		len(preview.Container.Tmpfs) != 2 || !strings.HasPrefix(preview.Container.Tmpfs[1], "/data:") {
		t.Fatalf("preview must mount only immutable source and use disposable data: %+v", preview.Container)
	}
	if again, err := service.StartPreview(ctx, testProject, digest); err != nil || again != previewID {
		t.Fatalf("reopening the preview changed its workload: %q, %v", again, err)
	}
	releaseID, err := service.Start(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	if releaseID == previewID || releaseID != testProject.key("qy-app-", testProject.VersionID, digest) {
		t.Fatalf("published workload %q must keep its original ID and differ from preview %q", releaseID, previewID)
	}
	node.mu.Lock()
	released := node.workloads[releaseID]
	released.Status = "stopped"
	node.workloads[releaseID] = released
	node.mu.Unlock()
	if restarted, err := service.Start(ctx, testProject, digest); err != nil || restarted != releaseID {
		t.Fatalf("restarting the published version changed its workload: %q, %v", restarted, err)
	}

	next := testProject
	next.VersionID = "00000000-0000-0000-0000-000000000006"
	if err := service.Write(ctx, next, "main.py", []byte("print('next checked version')")); err != nil {
		t.Fatal(err)
	}
	nextDigest, err := service.Check(ctx, next)
	if err != nil {
		t.Fatal(err)
	}
	nextID, err := service.Start(ctx, next, nextDigest)
	if err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if node.workloads[releaseID].Status != "stopped" || node.workloads[nextID].Status != "running" || nextID == releaseID {
		t.Fatal("published restarts and version changes must target the correct workloads")
	}
	dataPath := node.volumes[testProject.data()].Path
	for _, id := range []string{releaseID, nextID} {
		mounts := node.workloads[id].Spec.Container.Mounts
		if len(mounts) != 2 || mounts[1].Source != dataPath || mounts[1].Target != "/data" || mounts[1].ReadOnly {
			t.Fatalf("published version %s did not mount the original writable data volume: %+v", id, mounts)
		}
	}
}

func TestPublishedProgramReclaimsOnlyItsPreviewWhenStarting(t *testing.T) {
	service, node := newProgramNode(t)
	ctx := t.Context()
	checked := func(project Project) string {
		t.Helper()
		if err := service.Write(ctx, project, "main.py", []byte("print('checked preview')")); err != nil {
			t.Fatal(err)
		}
		digest, err := service.Check(ctx, project)
		if err != nil {
			t.Fatal(err)
		}
		return digest
	}
	other := testProject
	other.VersionID = "00000000-0000-0000-0000-000000000006"
	otherDigest := checked(other)
	digest := checked(testProject)
	node.mu.Lock()
	node.maxWorkloads = 2
	node.mu.Unlock()
	otherID, err := service.StartPreview(ctx, other, otherDigest)
	if err != nil {
		t.Fatal(err)
	}
	previewID, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	formalID, err := service.Start(ctx, testProject, digest)
	if err != nil {
		t.Fatalf("published version could not replace its preview on a full node: %v", err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if _, exists := node.workloads[previewID]; exists {
		t.Fatal("promoted preview still occupies capacity")
	}
	if node.workloads[otherID].Status != "running" || node.workloads[formalID].Status != "running" {
		t.Fatal("promotion must leave the other preview running and start the published version")
	}
}

func TestPublishedProgramRequiresSingleWriterNodeCapability(t *testing.T) {
	service, node := newProgramNode(t)
	node.mu.Lock()
	node.legacy = true
	node.mu.Unlock()
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('checked preview')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.StartPreview(ctx, testProject, digest); err != nil {
		t.Fatalf("legacy nodes should still support previews: %v", err)
	}
	if _, err := service.Start(ctx, testProject, digest); err == nil {
		t.Fatal("published program started before the node advertised single-writer support")
	}
}

func TestCheckDoesNotFollowProgramRedirect(t *testing.T) {
	service, node := newProgramNode(t)
	var requests atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		requests.Add(1)
	}))
	defer target.Close()
	node.mu.Lock()
	node.redirect = target.URL
	node.mu.Unlock()
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('ready')")); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Check(ctx, testProject); !errors.Is(err, ErrCheckFailed) {
		t.Fatalf("redirect readiness: %v", err)
	}
	if requests.Load() != 0 {
		t.Fatal("program redirected the internal node request")
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if len(node.workloads) != 0 {
		t.Fatal("a failed startup check left its test workload running")
	}
}

func TestCheckCleanupAllowsNodeToStopAndRemoveContainer(t *testing.T) {
	var remaining time.Duration
	transport := checkRoundTripper(func(req *http.Request) (*http.Response, error) {
		if deadline, ok := req.Context().Deadline(); ok {
			remaining = time.Until(deadline)
		}
		if err := req.Context().Err(); err != nil {
			t.Fatalf("cleanup inherited cancellation from the caller: %v", err)
		}
		return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody}, nil
	})
	client, err := nodeagent.NewClient("http://node.test", "", &http.Client{Transport: transport})
	if err != nil {
		t.Fatal(err)
	}
	service, err := New(client, "python:3.12-alpine")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := service.removeTemporaryWorkload(ctx, "qy-test-cleanup", testProject.OrgID); err != nil {
		t.Fatal(err)
	}
	if remaining < 10*time.Second || remaining > 20*time.Second {
		t.Fatalf("node container cleanup needs a deadline with 10s to 20s remaining, got %v", remaining)
	}
}

func TestProgramAIInjectsEnvAndSingleEgressForCheckPreviewAndPublished(t *testing.T) {
	service, node := newProgramNode(t)
	keys := &fakeAIKeys{token: "dwk_plaintext_token"}
	enableProgramAI(t, service, node, keys)
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('ai program')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	previewID, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	appID, err := service.Start(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if len(node.created) != 3 {
		t.Fatalf("created %d workloads, want check, preview and published", len(node.created))
	}
	sawPreview, sawPublished := false, false
	for _, spec := range node.created {
		assertProgramAIEnv(t, spec, "dwk_plaintext_token", testProject.ProgramID)
		switch spec.ID {
		case previewID:
			sawPreview = true
		case appID:
			sawPublished = true
		}
	}
	if !sawPreview || !sawPublished {
		t.Fatalf("preview=%v published=%v were not both injected", sawPreview, sawPublished)
	}
}

func TestProgramAISkippedWithoutNodeCapability(t *testing.T) {
	service, node := newProgramNode(t)
	keys := &fakeAIKeys{token: "dwk_plaintext_token"}
	service.AIKeys = keys
	service.AIProxyURL = testAIProxyURL
	service.AIDefaultModel = "gpt-platform-default"
	node.mu.Lock()
	node.programAIEgress = false
	node.mu.Unlock()
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('no ai')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.StartPreview(ctx, testProject, digest); err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	for _, spec := range node.created {
		assertNoProgramAI(t, spec)
	}
	if keys.calls != 0 {
		t.Fatalf("EnsureDefault called %d times without the node capability", keys.calls)
	}
}

func TestProgramAIKeyFailureStillStartsProgram(t *testing.T) {
	service, node := newProgramNode(t)
	keys := &fakeAIKeys{err: errors.New("key store unavailable")}
	enableProgramAI(t, service, node, keys)
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('degraded')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatalf("check failed when the AI key was unavailable: %v", err)
	}
	previewID, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatalf("preview failed when the AI key was unavailable: %v", err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if view := node.workloads[previewID]; view.Status != "running" {
		t.Fatalf("program did not start without AI env: %+v", view)
	}
	assertNoProgramAI(t, node.workloads[previewID].Spec)
}

func TestProgramAIEgressMatchesProxyURL(t *testing.T) {
	service, node := newProgramNode(t)
	enableProgramAI(t, service, node, &fakeAIKeys{token: "dwk_plaintext_token"})
	ai := service.resolveProgramAI(t.Context(), testProject)
	if ai.egress == nil {
		t.Fatal("AI proxy was configured but no egress rule was derived")
	}
	if ai.egress.CIDR != "10.70.0.10/32" || ai.egress.Protocol != "tcp" || !slices.Equal(ai.egress.Ports, []int{8090}) {
		t.Fatalf("derived egress = %+v", ai.egress)
	}
	if ai.env["DEOS_PROGRAM_ID"] != testProject.ProgramID {
		t.Fatalf("DEOS_PROGRAM_ID = %q", ai.env["DEOS_PROGRAM_ID"])
	}
}

func TestProgramAICredentialRefreshRecreatesWorkload(t *testing.T) {
	service, node := newProgramNode(t)
	keys := &fakeAIKeys{token: "dwk_old_token"}
	enableProgramAI(t, service, node, keys)
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('rotate')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	id, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	keys.token = "dwk_new_token"
	again, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatalf("credential refresh failed: %v", err)
	}
	if again != id {
		t.Fatalf("credential refresh changed the workload ID: %q, want %q", again, id)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	deleted := slices.Contains(node.deleted, id)
	if !deleted {
		t.Fatal("credential refresh did not delete the stale workload")
	}
	var versions []nodeagent.WorkloadSpec
	for _, spec := range node.created {
		if spec.ID == id {
			versions = append(versions, spec)
		}
	}
	if len(versions) != 2 {
		t.Fatalf("workload %q was created %d times, want 2", id, len(versions))
	}
	if versions[0].Env["DEOS_AI_API_KEY"] != "dwk_old_token" || versions[1].Env["DEOS_AI_API_KEY"] != "dwk_new_token" {
		t.Fatalf("workload credential versions = %q, %q", versions[0].Env["DEOS_AI_API_KEY"], versions[1].Env["DEOS_AI_API_KEY"])
	}
	if !reflect.DeepEqual(versions[0].Container, versions[1].Container) ||
		!reflect.DeepEqual(versions[0].Labels, versions[1].Labels) ||
		!slices.Equal(versions[0].Command, versions[1].Command) {
		t.Fatal("credential refresh changed the workload identity or mounts")
	}
	if node.workloads[id].Status != "running" {
		t.Fatalf("recreated workload status = %q, want running", node.workloads[id].Status)
	}
}

func TestProgramAIEnableAndDisableRecreatesWorkload(t *testing.T) {
	service, node := newProgramNode(t)
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('toggle')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	id, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	assertNoProgramAI(t, node.workloads[id].Spec)
	node.mu.Unlock()

	enableProgramAI(t, service, node, &fakeAIKeys{token: "dwk_plaintext_token"})
	if again, err := service.StartPreview(ctx, testProject, digest); err != nil || again != id {
		t.Fatalf("enabling AI: id=%q err=%v", again, err)
	}
	node.mu.Lock()
	enabled := node.workloads[id].Spec
	enabledDeleted := slices.Contains(node.deleted, id)
	node.mu.Unlock()
	assertProgramAIEnv(t, enabled, "dwk_plaintext_token", testProject.ProgramID)
	if !enabledDeleted {
		t.Fatal("enabling AI did not recreate the workload")
	}

	// A node that explicitly reports no program AI support is a definite
	// degradation: the program returns to zero egress instead of staying stale.
	node.mu.Lock()
	node.programAIEgress = false
	node.mu.Unlock()
	if again, err := service.StartPreview(ctx, testProject, digest); err != nil || again != id {
		t.Fatalf("disabling AI: id=%q err=%v", again, err)
	}
	node.mu.Lock()
	disabled := node.workloads[id].Spec
	node.mu.Unlock()
	assertNoProgramAI(t, disabled)
}

func TestProgramAIModelChangeRecreatesWorkload(t *testing.T) {
	service, node := newProgramNode(t)
	enableProgramAI(t, service, node, &fakeAIKeys{token: "dwk_plaintext_token"})
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('model')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	id, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	service.AIDefaultModel = "gpt-other-model"
	again, err := service.StartPreview(ctx, testProject, digest)
	if err != nil || again != id {
		t.Fatalf("model change: id=%q err=%v", again, err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if !slices.Contains(node.deleted, id) {
		t.Fatal("AI model change did not recreate the workload")
	}
	if got := node.workloads[id].Spec.Env["DEOS_AI_MODEL"]; got != "gpt-other-model" {
		t.Fatalf("DEOS_AI_MODEL = %q, want gpt-other-model", got)
	}
}

func TestProgramAITransientKeyFailureKeepsExistingAI(t *testing.T) {
	service, node := newProgramNode(t)
	keys := &fakeAIKeys{token: "dwk_plaintext_token"}
	enableProgramAI(t, service, node, keys)
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('transient')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	id, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	keys.err = errors.New("key store unavailable")
	again, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatalf("transient AI failure failed the start: %v", err)
	}
	if again != id {
		t.Fatalf("transient AI failure changed the workload: %q, want %q", again, id)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if slices.Contains(node.deleted, id) {
		t.Fatal("transient AI failure deleted the running AI workload")
	}
	created := 0
	for _, spec := range node.created {
		if spec.ID == id {
			created++
		}
	}
	if created != 1 {
		t.Fatalf("workload %q created %d times, want the original only", id, created)
	}
	if got := node.workloads[id].Spec.Env["DEOS_AI_API_KEY"]; got != "dwk_plaintext_token" {
		t.Fatalf("transient failure stripped AI credentials: %q", got)
	}
	if node.workloads[id].Status != "running" {
		t.Fatalf("workload status = %q, want running", node.workloads[id].Status)
	}
}

func TestProgramAITransientNodeCheckKeepsExistingAI(t *testing.T) {
	service, node := newProgramNode(t)
	enableProgramAI(t, service, node, &fakeAIKeys{token: "dwk_plaintext_token"})
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('transient node')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	id, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	node.infoError = true
	node.mu.Unlock()
	again, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatalf("transient node check failed the start: %v", err)
	}
	if again != id {
		t.Fatalf("transient node check changed the workload: %q, want %q", again, id)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if slices.Contains(node.deleted, id) {
		t.Fatal("transient node check deleted the running AI workload")
	}
	if got := node.workloads[id].Spec.Env["DEOS_AI_API_KEY"]; got != "dwk_plaintext_token" {
		t.Fatalf("transient node check stripped AI credentials: %q", got)
	}
}

func TestProgramAIEmptyDefaultModelOmitsModel(t *testing.T) {
	service, node := newProgramNode(t)
	enableProgramAI(t, service, node, &fakeAIKeys{token: "dwk_plaintext_token"})
	service.AIDefaultModel = ""
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('no model')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	id, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	spec := node.workloads[id].Spec
	if _, ok := spec.Env["DEOS_AI_MODEL"]; ok {
		t.Fatalf("DEOS_AI_MODEL = %q, want it absent", spec.Env["DEOS_AI_MODEL"])
	}
	if spec.Env["DEOS_AI_BASE_URL"] != testAIProxyURL || spec.Env["DEOS_AI_API_KEY"] != "dwk_plaintext_token" ||
		len(spec.Container.NetworkPolicy.Egress) != 1 {
		t.Fatalf("AI env without a default model = %+v", spec)
	}
}

func TestProgramAIInvalidProxyURLSkipsInjection(t *testing.T) {
	service, node := newProgramNode(t)
	keys := &fakeAIKeys{token: "dwk_plaintext_token"}
	enableProgramAI(t, service, node, keys)
	service.AIProxyURL = "http://ai.example.test:8090/ai/v1"
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('bad url')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	id, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	assertNoProgramAI(t, node.workloads[id].Spec)
	if keys.calls != 0 {
		t.Fatalf("EnsureDefault called %d times for an unparseable proxy URL", keys.calls)
	}
}

func TestProgramAIPublishedCredentialRefreshRemovesPreviewAndRecreates(t *testing.T) {
	service, node := newProgramNode(t)
	keys := &fakeAIKeys{token: "dwk_old_token"}
	enableProgramAI(t, service, node, keys)
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('published rotate')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	appID, err := service.Start(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	keys.token = "dwk_new_token"
	previewID, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	again, err := service.Start(ctx, testProject, digest)
	if err != nil {
		t.Fatalf("published credential refresh failed: %v", err)
	}
	if again != appID {
		t.Fatalf("published refresh changed the workload ID: %q, want %q", again, appID)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if !slices.Contains(node.deleted, previewID) {
		t.Fatal("published refresh did not remove the preview through beforeStart")
	}
	if !slices.Contains(node.deleted, appID) {
		t.Fatal("published refresh did not delete the stale published workload")
	}
	var versions []nodeagent.WorkloadSpec
	for _, spec := range node.created {
		if spec.ID == appID {
			versions = append(versions, spec)
		}
	}
	if len(versions) != 2 {
		t.Fatalf("published workload %q created %d times, want 2", appID, len(versions))
	}
	if versions[1].Env["DEOS_AI_API_KEY"] != "dwk_new_token" {
		t.Fatalf("published workload token = %q, want the refreshed token", versions[1].Env["DEOS_AI_API_KEY"])
	}
	if node.workloads[appID].Status != "running" {
		t.Fatalf("recreated published workload status = %q, want running", node.workloads[appID].Status)
	}
}

func TestProgramSpecChangeStillReturnsInvalid(t *testing.T) {
	service, node := newProgramNode(t)
	enableProgramAI(t, service, node, &fakeAIKeys{token: "dwk_plaintext_token"})
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('spec')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	id, err := service.StartPreview(ctx, testProject, digest)
	if err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	view := node.workloads[id]
	view.Spec.Env["QY_APP_PORT"] = "9999"
	node.workloads[id] = view
	node.mu.Unlock()
	if _, err := service.StartPreview(ctx, testProject, digest); !errors.Is(err, ErrInvalid) {
		t.Fatalf("non-AI spec change = %v, want ErrInvalid", err)
	}
}

func TestProgramAIComparisonSeparatesIdentityFromAccess(t *testing.T) {
	service := &Service{image: "python:3.12-alpine"}
	egress := &nodeagent.EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	active := func(token, model string) programAI {
		return programAI{status: programAIActive, egress: egress, env: map[string]string{
			"DEOS_AI_BASE_URL": testAIProxyURL,
			"DEOS_AI_API_KEY":  token,
			"DEOS_AI_MODEL":    model,
			"DEOS_PROGRAM_ID":  testProject.ProgramID,
		}}
	}
	oldSpec := service.workload(testProject, "qy-app-test", "digest", "/src", "/data", active("dwk_old", "model-a"))
	newSpec := service.workload(testProject, "qy-app-test", "digest", "/src", "/data", active("dwk_new", "model-a"))
	modelSpec := service.workload(testProject, "qy-app-test", "digest", "/src", "/data", active("dwk_old", "model-b"))
	noneSpec := service.workload(testProject, "qy-app-test", "digest", "/src", "/data", programAI{status: programAIDisabled})
	for _, changed := range []nodeagent.WorkloadSpec{newSpec, modelSpec, noneSpec} {
		if !sameProgramIdentity(oldSpec, changed) {
			t.Fatal("sameProgramIdentity treated an AI access change as a spec change")
		}
	}
	if !programAIAccessChanged(oldSpec, newSpec) {
		t.Fatal("programAIAccessChanged missed a refreshed token")
	}
	if !programAIAccessChanged(oldSpec, modelSpec) {
		t.Fatal("programAIAccessChanged missed an AI model change")
	}
	if !programAIAccessChanged(oldSpec, noneSpec) || !programAIAccessChanged(noneSpec, oldSpec) {
		t.Fatal("programAIAccessChanged missed a zero/single egress transition")
	}
	if programAIAccessChanged(oldSpec, oldSpec) {
		t.Fatal("programAIAccessChanged reported a change for identical specs")
	}
	if !hasProgramAI(oldSpec) || hasProgramAI(noneSpec) {
		t.Fatal("hasProgramAI misclassified the specs")
	}
	tampered := oldSpec
	tampered.Container = &nodeagent.ContainerSpec{
		Image: "evil:latest", User: "0:0", SecurityProfile: "isolated-program",
		NetworkPolicy: oldSpec.Container.NetworkPolicy,
	}
	if sameProgramIdentity(oldSpec, tampered) {
		t.Fatal("sameProgramIdentity accepted a tampered container")
	}
}

func TestProgramAIEgressMismatchSurfacesNodeError(t *testing.T) {
	service, node := newProgramNode(t)
	enableProgramAI(t, service, node, &fakeAIKeys{token: "dwk_plaintext_token"})
	node.mu.Lock()
	node.programEgress = &nodeagent.EgressRule{CIDR: "10.70.0.11/32", Protocol: "tcp", Ports: []int{8090}}
	node.mu.Unlock()
	ctx := t.Context()
	if err := service.Write(ctx, testProject, "main.py", []byte("print('mismatch')")); err != nil {
		t.Fatal(err)
	}
	_, err := service.Check(ctx, testProject)
	if !errors.Is(err, nodeagent.ErrInvalid) {
		t.Fatalf("node egress mismatch = %v, want nodeagent.ErrInvalid", err)
	}
	if strings.Contains(err.Error(), "dwk_plaintext_token") {
		t.Fatalf("node error leaked the AI token: %v", err)
	}
	if !strings.Contains(err.Error(), "egress") {
		t.Fatalf("node error is not diagnosable: %v", err)
	}
}

type checkRoundTripper func(*http.Request) (*http.Response, error)

func (f checkRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

type programNode struct {
	mu              sync.Mutex
	volumes         map[string]nodeagent.VolumeView
	files           map[string]map[string]string
	workloads       map[string]nodeagent.WorkloadView
	created         []nodeagent.WorkloadSpec
	deleted         []string
	redirect        string
	maxWorkloads    int
	legacy          bool
	programAIEgress bool
	programEgress   *nodeagent.EgressRule
	infoError       bool
}

func newProgramNode(t *testing.T) (*Service, *programNode) {
	t.Helper()
	node := &programNode{
		volumes: make(map[string]nodeagent.VolumeView), files: make(map[string]map[string]string),
		workloads: make(map[string]nodeagent.WorkloadView),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/node", func(w http.ResponseWriter, r *http.Request) {
		if node.infoError {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		info := map[string]any{"nodeId": "test-node", "backend": "nerdctl"}
		if !node.legacy {
			info["personalProgramSingleWriter"] = true
		}
		if node.programAIEgress {
			info["programAIEgress"] = true
		}
		_ = json.NewEncoder(w).Encode(info)
	})
	mux.HandleFunc("POST /v1/volumes", node.ensureVolume)
	mux.HandleFunc("GET /v1/volumes/{id}", node.getVolume)
	mux.HandleFunc("GET /v1/volumes/{id}/files", node.listFiles)
	mux.HandleFunc("DELETE /v1/volumes/{id}/files", node.removeFiles)
	mux.HandleFunc("/v1/volumes/{id}/content", node.file)
	mux.HandleFunc("POST /v1/workloads", node.create)
	mux.HandleFunc("GET /v1/workloads/{id}", node.get)
	mux.HandleFunc("POST /v1/workloads/{id}/start", node.start)
	mux.HandleFunc("DELETE /v1/workloads/{id}", node.remove)
	mux.HandleFunc("GET /v1/workloads/{id}/web/8000/", node.probe)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Deos-Internal-Token") != "node-only" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		node.mu.Lock()
		defer node.mu.Unlock()
		mux.ServeHTTP(w, r)
	}))
	t.Cleanup(server.Close)
	client, err := nodeagent.NewClient(server.URL, "node-only", nil)
	if err != nil {
		t.Fatal(err)
	}
	service, err := New(client, "python:3.12-alpine")
	if err != nil {
		t.Fatal(err)
	}
	return service, node
}

func (n *programNode) ensureVolume(w http.ResponseWriter, r *http.Request) {
	var req nodeagent.VolumeEnsureRequest
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	volume := nodeagent.VolumeView{
		ID: req.ID, OrgID: req.OrgID, Path: "/node/volumes/" + req.ID,
		ByteLimit: req.ByteLimit, InodeLimit: req.InodeLimit,
	}
	n.volumes[req.ID] = volume
	n.files[req.ID] = make(map[string]string)
	_ = json.NewEncoder(w).Encode(volume)
}

func (n *programNode) getVolume(w http.ResponseWriter, r *http.Request) {
	volume, ok := n.volumes[r.PathValue("id")]
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	_ = json.NewEncoder(w).Encode(volume)
}

func (n *programNode) listFiles(w http.ResponseWriter, r *http.Request) {
	var entries []nodeagent.FileEntry
	for name, file := range n.files[r.PathValue("id")] {
		entries = append(entries, nodeagent.FileEntry{Name: name, Path: name, Size: int64(len(file))})
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"items": entries})
}

func (n *programNode) file(w http.ResponseWriter, r *http.Request) {
	files := n.files[r.PathValue("id")]
	name := r.URL.Query().Get("path")
	file, exists := files[name]
	if r.Method == http.MethodGet {
		if !exists {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = io.WriteString(w, file)
		return
	}
	if r.Header.Get("If-None-Match") == "*" && exists {
		w.WriteHeader(http.StatusPreconditionFailed)
		return
	}
	raw, _ := io.ReadAll(r.Body)
	files[name] = string(raw)
	w.WriteHeader(http.StatusNoContent)
}

func (n *programNode) removeFiles(w http.ResponseWriter, r *http.Request) {
	files := n.files[r.PathValue("id")]
	name := r.URL.Query().Get("path")
	for file := range files {
		if file == name || strings.HasPrefix(file, name+"/") {
			delete(files, file)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (n *programNode) create(w http.ResponseWriter, r *http.Request) {
	var spec nodeagent.WorkloadSpec
	if json.NewDecoder(r.Body).Decode(&spec) != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if err := n.validateProgramEgress(spec); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"code": "INVALID", "message": err.Error()})
		return
	}
	if n.maxWorkloads > 0 && len(n.workloads) >= n.maxWorkloads {
		w.WriteHeader(http.StatusConflict)
		_ = json.NewEncoder(w).Encode(map[string]string{"code": "CAPACITY_EXCEEDED"})
		return
	}
	view := nodeagent.WorkloadView{Spec: spec, Status: "running", Ready: true}
	n.stopPreviousWriter(spec)
	n.workloads[spec.ID] = view
	n.created = append(n.created, spec)
	_ = json.NewEncoder(w).Encode(view)
}

// validateProgramEgress mirrors the node-agent: an isolated program may keep
// zero egress, or exactly the single rule configured as PROGRAM_AI_EGRESS.
func (n *programNode) validateProgramEgress(spec nodeagent.WorkloadSpec) error {
	if spec.Container == nil || spec.Container.SecurityProfile != "isolated-program" {
		return nil
	}
	policy := spec.Container.NetworkPolicy
	if policy == nil {
		return errors.New("isolated-program requires an isolated network policy")
	}
	if len(policy.Egress) == 0 {
		return nil
	}
	if n.programEgress == nil || len(policy.Egress) != 1 ||
		!reflect.DeepEqual(policy.Egress[0], *n.programEgress) {
		return errors.New("isolated-program egress does not match PROGRAM_AI_EGRESS")
	}
	return nil
}

func (n *programNode) get(w http.ResponseWriter, r *http.Request) {
	view, exists := n.workloads[r.PathValue("id")]
	if !exists {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	_ = json.NewEncoder(w).Encode(view)
}

func (n *programNode) start(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	view, exists := n.workloads[id]
	if !exists {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	n.stopPreviousWriter(view.Spec)
	view.Status = "running"
	n.workloads[id] = view
	_ = json.NewEncoder(w).Encode(view)
}

func (n *programNode) stopPreviousWriter(spec nodeagent.WorkloadSpec) {
	for _, mount := range spec.Container.Mounts {
		if mount.Target != "/data" || mount.ReadOnly {
			continue
		}
		for id, old := range n.workloads {
			if id == spec.ID {
				continue
			}
			for _, oldMount := range old.Spec.Container.Mounts {
				if oldMount == mount {
					old.Status = "stopped"
					n.workloads[id] = old
				}
			}
		}
	}
}

func (n *programNode) remove(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	n.deleted = append(n.deleted, id)
	delete(n.workloads, id)
	w.WriteHeader(http.StatusNoContent)
}

func (n *programNode) probe(w http.ResponseWriter, r *http.Request) {
	if n.redirect != "" {
		http.Redirect(w, r, n.redirect, http.StatusFound)
		return
	}
	if strings.HasSuffix(r.URL.Path, "/healthz") {
		_, _ = io.WriteString(w, "ready")
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = io.WriteString(w, "<!doctype html><title>Checked program</title>")
}
