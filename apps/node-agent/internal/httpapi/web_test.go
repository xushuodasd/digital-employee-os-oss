package httpapi

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/node-agent/internal/containerruntime"
	"github.com/deos/node-agent/internal/runtime"
)

type webFakeRuntime struct {
	mu      sync.Mutex
	address string
	states  map[string]containerruntime.State
	execs   []containerruntime.ExecOptions
	// engineOutput is replayed by the second Exec, which the AI engine handler
	// treats as the engine process.
	engineOutput []byte
	// keepEngineOpen makes the engine session block on Read until Close.
	keepEngineOpen bool
	// execFailAt makes the Nth Exec (1-based) fail. Zero never fails.
	execFailAt int
}

func (f *webFakeRuntime) Start(_ context.Context, spec containerruntime.Spec) (containerruntime.State, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.states == nil {
		f.states = map[string]containerruntime.State{}
	}
	state := containerruntime.State{
		Name: spec.Name, ID: "cid-1", Status: "running", Running: true, PID: 4242, Address: f.address,
	}
	f.states[spec.Name] = state
	return state, nil
}

func (f *webFakeRuntime) List(context.Context) ([]containerruntime.State, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]containerruntime.State, 0, len(f.states))
	for _, state := range f.states {
		out = append(out, state)
	}
	return out, nil
}

func (f *webFakeRuntime) Inspect(_ context.Context, name string) (containerruntime.State, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	state, ok := f.states[name]
	if !ok {
		return containerruntime.State{}, errors.New("not found")
	}
	return state, nil
}

func (f *webFakeRuntime) Stop(_ context.Context, name string, _ time.Duration) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.states, name)
	return nil
}

func (f *webFakeRuntime) Remove(_ context.Context, name string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.states, name)
	return nil
}

func (f *webFakeRuntime) Pause(_ context.Context, name string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	state := f.states[name]
	state.Paused = true
	f.states[name] = state
	return nil
}

func (f *webFakeRuntime) Unpause(_ context.Context, name string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	state := f.states[name]
	state.Paused = false
	f.states[name] = state
	return nil
}

func (f *webFakeRuntime) Exec(_ context.Context, _ string, opts containerruntime.ExecOptions) (containerruntime.ExecSession, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.execs = append(f.execs, opts)
	if f.execFailAt > 0 && len(f.execs) == f.execFailAt {
		return nil, errors.New("exec failed")
	}
	var output []byte
	keepOpen := false
	if len(f.execs) == 2 {
		output = append([]byte(nil), f.engineOutput...)
		keepOpen = f.keepEngineOpen
	}
	return newFakeExecSession(output, keepOpen), nil
}

func (f *webFakeRuntime) execCalls() []containerruntime.ExecOptions {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]containerruntime.ExecOptions(nil), f.execs...)
}

func (f *webFakeRuntime) setEngineOutput(output []byte) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.engineOutput = append([]byte(nil), output...)
}

func (f *webFakeRuntime) failExecAt(call int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.execFailAt = call
}

func (f *webFakeRuntime) holdEngineOpen() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.keepEngineOpen = true
}

type fakeExecSession struct {
	mu       sync.Mutex
	input    bytes.Buffer
	output   *bytes.Reader
	keepOpen bool
	closed   chan struct{}
	once     sync.Once
}

func newFakeExecSession(output []byte, keepOpen bool) *fakeExecSession {
	return &fakeExecSession{
		output:   bytes.NewReader(output),
		keepOpen: keepOpen,
		closed:   make(chan struct{}),
	}
}

func (s *fakeExecSession) Write(p []byte) (int, error) {
	select {
	case <-s.closed:
		return 0, io.ErrClosedPipe
	default:
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.input.Write(p)
}

func (s *fakeExecSession) Read(p []byte) (int, error) {
	if s.keepOpen {
		<-s.closed
		return 0, io.EOF
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.output.Read(p)
}

func (s *fakeExecSession) Close() error {
	s.once.Do(func() { close(s.closed) })
	return nil
}

func (s *fakeExecSession) Wait() error { return nil }

// newWebTestStack starts a container stand-in, a node manager backed by the
// fake container runtime and the node HTTP router. It returns the node server
// and the port the stand-in listens on.
func newWebTestStack(t *testing.T, upstream http.HandlerFunc) (*httptest.Server, string, *webFakeRuntime) {
	t.Helper()
	upstreamServer := httptest.NewServer(upstream)
	t.Cleanup(upstreamServer.Close)
	parsed, err := url.Parse(upstreamServer.URL)
	if err != nil {
		t.Fatalf("parse upstream: %v", err)
	}
	host, port, err := net.SplitHostPort(parsed.Host)
	if err != nil {
		t.Fatalf("split upstream host: %v", err)
	}
	containers := &webFakeRuntime{address: host}
	manager, err := runtime.NewManager(runtime.Options{
		NodeID:               "web-node",
		StateDir:             t.TempDir(),
		CPUMillis:            4000,
		MemoryMB:             8192,
		MaxWorkloads:         10,
		DefaultMemoryLimitMB: 32,
		HealthInterval:       time.Hour,
		MemorySampleInterval: time.Hour,
		StartupTimeout:       2 * time.Second,
		StopTimeout:          2 * time.Second,
		RestartBackoff:       10 * time.Millisecond,
		Backend:              "nerdctl",
		ContainerRuntime:     containers,
		AllowLoopbackTargets: true,
		Logger:               slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = manager.Shutdown(ctx)
	})
	if _, err := manager.Create(runtime.Spec{
		ID: "workspace-1", OrgID: "org-1", MemoryLimitMB: 32, RestartPolicy: runtime.RestartNever,
		Container: &runtime.ContainerSpec{Image: "deos/linux-workspace:test", Network: "bridge"},
	}); err != nil {
		t.Fatalf("create workload: %v", err)
	}
	server := httptest.NewServer(NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), manager, testToken, nil))
	t.Cleanup(server.Close)
	return server, port, containers
}

func TestWorkloadWebProxyStreamsToContainer(t *testing.T) {
	var gotHost, gotToken, gotAuth, gotCookie, gotQuery string
	nodeServer, port, _ := newWebTestStack(t, func(w http.ResponseWriter, r *http.Request) {
		gotHost = r.Host
		gotQuery = r.URL.RawQuery
		gotToken = r.Header.Get("X-Deos-Internal-Token")
		gotAuth = r.Header.Get("Authorization")
		gotCookie = r.Header.Get("Cookie")
		w.Header().Add("Set-Cookie", "app=1; Path=/; Domain = example.internal")
		w.Header().Add("Set-Cookie", "deos_web_session=shadow; Path=/")
		w.Header().Set("Location", "http://"+r.Host+"/next")
		w.WriteHeader(http.StatusCreated)
		_, _ = io.WriteString(w, "from-container:"+r.URL.Path)
	})
	request, _ := http.NewRequest(http.MethodGet,
		nodeServer.URL+"/v1/workloads/workspace-1/web/"+port+"/hello?orgId=org-1&keep=1", nil)
	request.Host = "ws-session.localhost:15384"
	request.Header.Set("Authorization", "Bearer "+testToken)
	request.Header.Set("Cookie", "deos_web_session=secret; app=1")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("proxy request: %v", err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusCreated || string(body) != "from-container:/hello" {
		t.Fatalf("proxy response = %d %q", response.StatusCode, body)
	}
	if gotHost != "ws-session.localhost:15384" {
		t.Fatalf("upstream host = %q", gotHost)
	}
	if gotToken != "" || gotAuth != "" {
		t.Fatalf("internal credentials leaked to container: token=%q auth=%q", gotToken, gotAuth)
	}
	if gotCookie != "app=1" {
		t.Fatalf("platform cookie leaked to container: %q", gotCookie)
	}
	if gotQuery != "keep=1" {
		t.Fatalf("node parameter leaked to container: query=%q", gotQuery)
	}
	if location := response.Header.Get("Location"); location != "http://ws-session.localhost:15384/next" {
		t.Fatalf("location = %q", location)
	}
	setCookies := response.Header.Values("Set-Cookie")
	if len(setCookies) != 1 || strings.Contains(strings.ToLower(setCookies[0]), "domain") {
		t.Fatalf("set-cookie sanitisation failed: %q", setCookies)
	}
	if strings.Contains(strings.Join(setCookies, ";"), "deos_") {
		t.Fatalf("platform cookie namespace not protected: %q", setCookies)
	}
}

func TestWorkloadWebProxyRejectsInvalidTargets(t *testing.T) {
	nodeServer, port, containers := newWebTestStack(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "ok")
	})
	base := nodeServer.URL + "/v1/workloads/"

	cases := []struct {
		name   string
		path   string
		token  string
		status int
	}{
		{"missing token", "workspace-1/web/" + port + "?orgId=org-1", "", http.StatusUnauthorized},
		{"invalid port", "workspace-1/web/80?orgId=org-1", testToken, http.StatusBadRequest},
		{"unknown workload", "missing/web/" + port + "?orgId=org-1", testToken, http.StatusNotFound},
		{"wrong org", "workspace-1/web/" + port + "?orgId=org-2", testToken, http.StatusNotFound},
	}
	for _, tc := range cases {
		request, _ := http.NewRequest(http.MethodGet, base+tc.path, nil)
		if tc.token != "" {
			request.Header.Set("Authorization", "Bearer "+tc.token)
		}
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		response.Body.Close()
		if response.StatusCode != tc.status {
			t.Fatalf("%s status = %d, want %d", tc.name, response.StatusCode, tc.status)
		}
	}

	// A container without a reachable address must not be proxied.
	containers.mu.Lock()
	state := containers.states["deos-workspace-1"]
	state.Address = ""
	containers.states["deos-workspace-1"] = state
	containers.mu.Unlock()
	request, _ := http.NewRequest(http.MethodGet, base+"workspace-1/web/"+port+"?orgId=org-1", nil)
	request.Header.Set("Authorization", "Bearer "+testToken)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("no address: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusConflict {
		t.Fatalf("no address status = %d, want 409", response.StatusCode)
	}
}

func TestRewriteLocationUsesPublicOrigin(t *testing.T) {
	target, _ := url.Parse("http://172.17.0.5:8080")
	response := &http.Response{Header: http.Header{}}
	response.Header.Set("Location", "http://172.17.0.5:8080/login?next=%2F")
	rewriteLocation(response, target, "ws-abc.localhost:15384", "https")
	if got := response.Header.Get("Location"); got != "https://ws-abc.localhost:15384/login?next=%2F" {
		t.Fatalf("location = %q", got)
	}
	response.Header.Set("Location", "https://elsewhere.example/x")
	rewriteLocation(response, target, "ws-abc.localhost:15384", "https")
	if got := response.Header.Get("Location"); got != "https://elsewhere.example/x" {
		t.Fatalf("foreign location changed: %q", got)
	}
}
