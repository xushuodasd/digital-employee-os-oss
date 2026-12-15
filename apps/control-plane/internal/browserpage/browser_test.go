package browserpage

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/google/uuid"
)

const fixtureURL = "https://fixture.example.test/report"

type fixtureNode struct {
	supported bool
	created   []nodeagent.WorkloadSpec
	reads     int
	deleted   int
	snapshot  string
}

func TestCaptureOnLocalNerdctl(t *testing.T) {
	address := os.Getenv("DEOS_TEST_BROWSER_NODE_URL")
	if address == "" {
		t.Skip("set DEOS_TEST_BROWSER_NODE_URL to an isolated local nerdctl node")
	}
	origin, err := url.Parse(address)
	if err != nil || origin.Scheme != "http" || origin.Hostname() != "127.0.0.1" || origin.User != nil {
		t.Fatal("the test node must expose an isolated loopback HTTP origin")
	}
	ip, err := netip.ParseAddr(os.Getenv("DEOS_TEST_BROWSER_PEER"))
	if err != nil || !ip.Is4() || !ip.IsPrivate() {
		t.Fatal("the synthetic test destination requires a private IPv4 address")
	}
	client, err := nodeagent.NewClient(address, os.Getenv("DEOS_TEST_BROWSER_NODE_TOKEN"), nil)
	if err != nil {
		t.Fatal(err)
	}
	const target = "http://fixture.example.test:8080/report.html"
	service, err := New(client, Config{
		Image: "qiyao/browser-snapshot:local", AllowHTTP: true,
		TargetsJSON: fmt.Sprintf(`[{"url":%q,"ip":%q}]`, target, ip.String()),
		DeploymentPolicy: &nodeagent.NetworkPolicy{Mode: "isolated", Egress: []nodeagent.EgressRule{
			{CIDR: netip.PrefixFrom(ip, 32).String(), Protocol: "tcp", Ports: []int{8080}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	scope := Scope{OrgID: uuid.NewString(), WorkspaceID: uuid.NewString(), OwnerID: uuid.NewString(), RunID: uuid.NewString()}
	policy := workspace.RuntimePolicy{NetworkMode: workspace.NetworkPrivate}
	readPolicy := func(context.Context) (workspace.RuntimePolicy, error) { return policy, nil }
	result, err := service.Capture(t.Context(), scope, target, readPolicy)
	if err != nil || result.URL != target || result.Title != "Browser fixture" || !strings.Contains(result.Text, "Visible fixture") ||
		strings.Contains(result.Text, "Hidden marker") || strings.Contains(result.Text, "Script marker") {
		t.Fatalf("actual Chromium snapshot = %+v, %v", result, err)
	}
	policy = workspace.RuntimePolicy{NetworkMode: workspace.NetworkDisabled, Revision: 1}
	if _, err := service.Capture(t.Context(), scope, target, readPolicy); !errors.Is(err, ErrNetworkDenied) {
		t.Fatalf("disabled browser = %v", err)
	}
}

func (n *fixtureNode) GetNode(context.Context) (nodeagent.NodeInfo, error) {
	return nodeagent.NodeInfo{Backend: "nerdctl", BrowserSnapshots: n.supported}, nil
}

func (n *fixtureNode) CreateWorkload(_ context.Context, spec nodeagent.WorkloadSpec) (nodeagent.WorkloadView, error) {
	n.created = append(n.created, spec)
	return nodeagent.WorkloadView{}, nil
}

func (n *fixtureNode) ReadBrowserSnapshot(context.Context, string, string) (int, []byte, error) {
	n.reads++
	return 200, []byte(n.snapshot), nil
}

func (n *fixtureNode) DeleteWorkload(context.Context, string, string) error {
	n.deleted++
	return nil
}

func fixtureConfig() Config {
	return Config{
		Image: "qiyao/browser:test", TargetsJSON: `[{"url":"https://fixture.example.test/report","ip":"10.70.0.5"}]`,
		DeploymentPolicy: &nodeagent.NetworkPolicy{Mode: "isolated", Egress: []nodeagent.EgressRule{
			{CIDR: "10.70.0.0/24", Protocol: "tcp", Ports: []int{443, 8000}},
		}},
	}
}

func TestCapturePinsExactDestinationAndCleansUp(t *testing.T) {
	node := &fixtureNode{supported: true, snapshot: `{"url":"https://fixture.example.test/report","title":"Fixture","text":"Page text"}`}
	service, err := New(node, fixtureConfig())
	if err != nil {
		t.Fatal(err)
	}
	var checks int
	got, err := service.Capture(t.Context(), Scope{OrgID: "tenant", WorkspaceID: "workspace", OwnerID: "owner", RunID: "run"},
		"HTTPS://FIXTURE.EXAMPLE.TEST:443/report", func(context.Context) (workspace.RuntimePolicy, error) {
			checks++
			return workspace.RuntimePolicy{NetworkMode: workspace.NetworkPrivate, Revision: 3}, nil
		})
	if err != nil || got.URL != fixtureURL || got.Title != "Fixture" || got.Text != "Page text" {
		t.Fatalf("snapshot = %+v, %v", got, err)
	}
	if len(node.created) != 1 || node.reads != 1 || node.deleted != 1 || checks < 3 {
		t.Fatalf("created=%d read=%d deleted=%d checks=%d", len(node.created), node.reads, node.deleted, checks)
	}
	spec := node.created[0]
	egress := spec.Container.NetworkPolicy.Egress
	if !spec.Container.BrowserSnapshot || len(spec.Container.Mounts) != 0 || spec.OrgID != "tenant" ||
		spec.Labels["deos.workspaceId"] != "workspace" || spec.Labels["deos.ownerId"] != "owner" || spec.Labels["deos.runId"] != "run" ||
		len(egress) != 1 || egress[0].CIDR != "10.70.0.5/32" || egress[0].Protocol != "tcp" || len(egress[0].Ports) != 1 || egress[0].Ports[0] != 443 ||
		spec.Env["QY_BROWSER_URL"] != fixtureURL || spec.Env["QY_BROWSER_IP"] != "10.70.0.5" || len(spec.Env) != 2 {
		t.Fatalf("unbounded or unscoped browser spec: %+v", spec)
	}
}

func TestCaptureDeniesOldNodeAndChangedPolicyBeforeEffects(t *testing.T) {
	for _, name := range []string{"old node", "unlisted path", "disabled", "pending", "switched before create", "revoked before read", "spoofed result"} {
		t.Run(name, func(t *testing.T) {
			node := &fixtureNode{supported: name != "old node", snapshot: `{"url":"https://different.example.test/","title":"Fake","text":"Fake text"}`}
			service, err := New(node, fixtureConfig())
			if err != nil {
				t.Fatal(err)
			}
			url := fixtureURL
			if name == "unlisted path" {
				url = "https://fixture.example.test/other"
			}
			checks := 0
			_, err = service.Capture(t.Context(), Scope{OrgID: "tenant", WorkspaceID: "workspace", OwnerID: "owner", RunID: "run"}, url,
				func(context.Context) (workspace.RuntimePolicy, error) {
					checks++
					policy := workspace.RuntimePolicy{NetworkMode: workspace.NetworkDeployment, Revision: 1}
					if name == "disabled" || (name == "revoked before read" && checks == 3) {
						policy.NetworkMode = workspace.NetworkDisabled
					}
					if name == "pending" {
						policy.NetworkPending = true
					}
					if name == "switched before create" && checks == 2 {
						policy.Revision++
					}
					return policy, nil
				})
			if err == nil {
				t.Fatal("an unapproved capture succeeded")
			}
			switch name {
			case "revoked before read":
				if !errors.Is(err, ErrNetworkDenied) || len(node.created) != 1 || node.reads != 0 || node.deleted != 1 {
					t.Fatalf("revoked browser: err=%v, node=%+v", err, node)
				}
			case "spoofed result":
				if len(node.created) != 1 || node.reads != 1 || node.deleted != 1 {
					t.Fatalf("spoofed browser: err=%v, node=%+v", err, node)
				}
			default:
				if len(node.created) != 0 || node.reads != 0 || node.deleted != 0 {
					t.Fatalf("precondition allowed effects: err=%v, node=%+v", err, node)
				}
			}
		})
	}
}
