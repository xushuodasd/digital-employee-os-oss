package programapp

import (
	"context"
	"errors"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/google/uuid"
)

func TestWorkspaceProgramCheckUsesTemporaryIsolatedSourceAndCleansUp(t *testing.T) {
	service, node := newProgramNode(t)
	source := []byte("print('selected source')")
	checks := 0
	authorize := func(context.Context) error {
		checks++
		return nil
	}
	for range 2 {
		if err := service.CheckWorkspaceSource(t.Context(), testProject, source, authorize); err != nil {
			t.Fatal(err)
		}
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if checks < 4 || len(node.created) != 2 || len(node.workloads) != 0 || len(node.volumes) != 1 {
		t.Fatalf("checks=%d workloads created=%d live=%d volumes=%d", checks, len(node.created), len(node.workloads), len(node.volumes))
	}
	for _, stage := range node.files {
		if len(stage) != 0 {
			t.Fatalf("temporary source files remain: %d", len(stage))
		}
	}
	for _, check := range node.created {
		container := check.Container
		if check.OrgID != testProject.OrgID || check.Labels["deos.workspaceId"] != testProject.WorkspaceID ||
			check.Labels["deos.programVersion"] != testProject.VersionID || container.SecurityProfile != "isolated-program" ||
			container.NetworkPolicy == nil || len(container.NetworkPolicy.Egress) != 0 ||
			len(container.Mounts) != 1 || !container.Mounts[0].ReadOnly || len(container.Tmpfs) != 2 ||
			!strings.HasPrefix(container.Mounts[0].Source, "/node/volumes/qy-work-check-") ||
			!strings.HasPrefix(container.Tmpfs[1], "/data:") {
			t.Fatalf("workspace check escaped its bounded profile: %+v", check)
		}
	}
	if node.created[0].Container.Mounts[0].Source == node.created[1].Container.Mounts[0].Source {
		t.Fatal("workspace checks reused a staged source directory")
	}
}

func TestWorkspaceProgramCheckInjectsAIEnvironmentWithoutAppIdentity(t *testing.T) {
	service, node := newProgramNode(t)
	enableProgramAI(t, service, node, &fakeAIKeys{token: "dwk_plaintext_token"})
	// The arbitrary workspace source check has no personal app identity: AppID is
	// only the stable owner volume key and ProgramID is empty.
	project := testProject
	project.ProgramID = ""
	if err := service.CheckWorkspaceSource(
		t.Context(), project, []byte("print('selected source')"),
		func(context.Context) error { return nil },
	); err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if len(node.created) != 1 {
		t.Fatalf("workspace check created %d workloads, want 1", len(node.created))
	}
	assertProgramAIEnv(t, node.created[0], "dwk_plaintext_token", "")
	if len(node.workloads) != 0 {
		t.Fatal("workspace check left its temporary workload running")
	}
}

func TestWorkspaceProgramCheckOnLocalNerdctl(t *testing.T) {
	address := os.Getenv("DEOS_TEST_PROGRAM_NODE_URL")
	if address == "" {
		t.Skip("set DEOS_TEST_PROGRAM_NODE_URL to an isolated local nerdctl node")
	}
	origin, err := url.Parse(address)
	if err != nil || origin.Scheme != "http" || origin.Hostname() != "127.0.0.1" || origin.User != nil {
		t.Fatal("the test node must expose an isolated loopback HTTP origin")
	}
	client, err := nodeagent.NewClient(address, os.Getenv("DEOS_TEST_PROGRAM_NODE_TOKEN"), nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	info, err := client.GetNode(ctx)
	if err != nil || info.Backend != "nerdctl" {
		t.Fatalf("isolated nerdctl node is unavailable: %v", err)
	}
	service, err := New(client, "python:3.12-alpine")
	if err != nil {
		t.Fatal(err)
	}
	const source = `from http.server import BaseHTTPRequestHandler, HTTPServer

class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        health = self.path == "/healthz"
        body = b"ok" if health else b"<!doctype html><title>Workspace fixture</title>"
        self.send_response(200)
        self.send_header("Content-Type", "text/plain" if health else "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

HTTPServer(("0.0.0.0", 8000), Fixture).serve_forever()
`
	project := Project{OrgID: uuid.NewString(), WorkspaceID: uuid.NewString(), AppID: uuid.NewString(), VersionID: uuid.NewString()}
	if err := service.CheckWorkspaceSource(ctx, project, []byte(source), func(context.Context) error { return nil }); err != nil {
		t.Fatalf("actual workspace source check: %v", err)
	}
	stageID := project.key("qy-work-check-", "", "")
	files, err := client.ListFiles(ctx, stageID, project.OrgID, "")
	if err != nil || len(files) != 0 {
		t.Fatalf("temporary source directory was not removed: count=%d, %v", len(files), err)
	}
}

func TestWorkspaceProgramCheckReauthorizesAfterStaging(t *testing.T) {
	service, node := newProgramNode(t)
	revoked := errors.New("revoked")
	calls := 0
	err := service.CheckWorkspaceSource(t.Context(), testProject, []byte("# local fixture"), func(context.Context) error {
		calls++
		if calls == 2 {
			return revoked
		}
		return nil
	})
	if !errors.Is(err, revoked) {
		t.Fatalf("expected revocation = %v", err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if len(node.created) != 0 {
		t.Fatal("revocation allowed a workload creation")
	}
	for _, stage := range node.files {
		if len(stage) != 0 {
			t.Fatal("discarded stage remained after revocation")
		}
	}
}

func TestWorkspaceProgramCheckCleansUpAfterCancellation(t *testing.T) {
	service, node := newProgramNode(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	checks := 0
	err := service.CheckWorkspaceSource(ctx, testProject, []byte("# local fixture"), func(ctx context.Context) error {
		checks++
		if checks == 3 {
			cancel()
		}
		return ctx.Err()
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled check = %v", err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if len(node.created) != 1 || len(node.workloads) != 0 {
		t.Fatalf("cancelled check: created=%d live=%d", len(node.created), len(node.workloads))
	}
	for _, stage := range node.files {
		if len(stage) != 0 {
			t.Fatal("cancelled check retained staged source")
		}
	}
}
