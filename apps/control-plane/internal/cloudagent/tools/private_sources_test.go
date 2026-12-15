package tools

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

type privateFeedFixtureSocket struct {
	net.Conn
	remote net.Addr
}

func (c privateFeedFixtureSocket) RemoteAddr() net.Addr { return c.remote }

func TestPrivateSourcesOnlyDialConfiguredLiteralsAndRefuseRedirects(t *testing.T) {
	const allowed = "10.71.3.4:8088"
	const deniedRedirect = "http://10.71.3.4:8088/redirect-target"
	var dials, unexpected atomic.Int32
	mode := workspace.NetworkPrivate
	broker := newBroker(t, Config{
		SourcesJSON: `[
			{"name":"Allowed","url":"http://10.71.3.4:8088/feed"},
			{"name":"Redirecting","url":"http://10.71.3.4:8088/redirect"},
			{"name":"Denied IP","url":"http://10.71.3.5:8088/feed"},
			{"name":"Denied Port","url":"http://10.71.3.4:8089/feed"},
			{"name":"Denied DNS","url":"http://fixture.example.test:8088/feed"},
			{"name":"Denied Public","url":"http://198.51.100.11:8088/feed"}
		]`,
		AllowHTTP: true,
		NetworkMode: func(context.Context, Scope) (workspace.NetworkMode, error) {
			return mode, nil
		},
		PrivateEgress: &nodeagent.NetworkPolicy{Mode: "isolated", Egress: []nodeagent.EgressRule{
			{CIDR: "10.71.3.4/32", Protocol: "tcp", Ports: []int{8088}},
			{CIDR: "10.71.3.5/32", Protocol: "udp", Ports: []int{8088}},
			{CIDR: "198.51.100.11/32", Protocol: "any"},
		}},
	})
	broker.privateFeeds.dial = func(_ context.Context, network, address string) (net.Conn, error) {
		if network != "tcp4" || address != allowed {
			unexpected.Add(1)
			return nil, fmt.Errorf("fixture saw an unexpected network target")
		}
		dials.Add(1)
		client, server := net.Pipe()
		go func() {
			defer server.Close()
			req, err := http.ReadRequest(bufio.NewReader(server))
			if err != nil {
				return
			}
			switch req.URL.Path {
			case "/feed":
				const body = `<rss version="2.0"><channel><item><title>Internal AI fixture story</title><link>https://example.test/story</link></item></channel></rss>`
				fmt.Fprintf(server, "HTTP/1.1 200 OK\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s", len(body), body)
			case "/redirect":
				fmt.Fprintf(server, "HTTP/1.1 302 Found\r\nLocation: %s\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", deniedRedirect)
			default:
				unexpected.Add(1)
				io.WriteString(server, "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n")
			}
		}()
		return privateFeedFixtureSocket{Conn: client, remote: net.TCPAddrFromAddrPort(netip.MustParseAddrPort(allowed))}, nil
	}

	scope := testScope(SkillDailyBrief)
	result, err := call(t, broker, scope, ToolSourcesRead, "poll", `{}`)
	if err != nil || !strings.Contains(fmt.Sprint(result["content"]), "Internal AI fixture story") {
		t.Fatalf("private digest = %v, %v", result, err)
	}
	if dials.Load() != 2 || unexpected.Load() != 0 {
		t.Fatalf("accepted dials = %d, unexpected targets = %d", dials.Load(), unexpected.Load())
	}
	mode = workspace.NetworkDisabled
	if _, err := call(t, broker, scope, ToolSourcesRead, "poll", `{}`); !errors.Is(err, ErrNetworkDenied) || dials.Load() != 2 {
		t.Fatalf("revoked private fetch = %v, dials = %d", err, dials.Load())
	}
}

func TestPrivateFeedDialRejectsMismatchedConnectedAddress(t *testing.T) {
	network, err := newPrivateFeedNetwork(&nodeagent.NetworkPolicy{Mode: "isolated", Egress: []nodeagent.EgressRule{
		{CIDR: "10.71.3.4/32", Protocol: "tcp", Ports: []int{8088}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	client, server := net.Pipe()
	defer server.Close()
	network.dial = func(context.Context, string, string) (net.Conn, error) {
		return privateFeedFixtureSocket{Conn: client, remote: net.TCPAddrFromAddrPort(netip.MustParseAddrPort("10.71.3.5:8088"))}, nil
	}
	if conn, err := network.dialContext(t.Context(), "tcp", "10.71.3.4:8088"); conn != nil || !errors.Is(err, ErrNetworkDenied) {
		t.Fatalf("mismatched dial = %v, %v", conn, err)
	}
	if _, err := server.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Fatalf("mismatched socket was not closed: %v", err)
	}
}

func TestPrivateSourcesLocalSocket(t *testing.T) {
	host := os.Getenv("DEOS_TEST_PRIVATE_RSS_ADDRESS")
	if host == "" {
		t.Skip("set DEOS_TEST_PRIVATE_RSS_ADDRESS to a local RFC 1918 address in an isolated network")
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || !ip.Is4() || !ip.IsPrivate() {
		t.Fatalf("the local private RSS fixture requires an RFC 1918 IPv4 address")
	}
	listener, err := net.Listen("tcp4", net.JoinHostPort(host, "0"))
	if err != nil {
		t.Fatal(err)
	}
	var requests atomic.Int32
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		io.WriteString(w, `<rss version="2.0"><channel><item><title>Local AI fixture</title><link>https://example.test/story</link></item></channel></rss>`)
	})}
	t.Cleanup(func() { server.Close() })
	go server.Serve(listener)
	mode := workspace.NetworkPrivate
	broker := newBroker(t, Config{
		SourcesJSON: fmt.Sprintf(`[{"name":"Local","url":%q}]`, "http://"+listener.Addr().String()+"/feed"),
		AllowHTTP:   true,
		NetworkMode: func(context.Context, Scope) (workspace.NetworkMode, error) { return mode, nil },
		PrivateEgress: &nodeagent.NetworkPolicy{Mode: "isolated", Egress: []nodeagent.EgressRule{
			{CIDR: host + "/32", Protocol: "tcp", Ports: []int{listener.Addr().(*net.TCPAddr).Port}},
		}},
	})
	scope := testScope(SkillDailyBrief)
	result, err := call(t, broker, scope, ToolSourcesRead, "poll", `{}`)
	if err != nil || !strings.Contains(fmt.Sprint(result["content"]), "Local AI fixture") || requests.Load() != 1 {
		t.Fatalf("private socket result = %v, %v, requests = %d", result, err, requests.Load())
	}
	mode = workspace.NetworkDisabled
	if _, err := call(t, broker, scope, ToolSourcesRead, "poll", `{}`); !errors.Is(err, ErrNetworkDenied) || requests.Load() != 1 {
		t.Fatalf("revoked private socket = %v, requests = %d", err, requests.Load())
	}
}
