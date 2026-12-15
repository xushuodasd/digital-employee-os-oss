package acceptance_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/deos/agentd/internal/config"
)

const (
	internalToken = "acceptance-internal-token"
	tenantToken   = "acceptance-tenant-token"
	coldStartGoal = 800.0
	rssGoalBytes  = 40 << 20
)

type childProcess struct {
	cmd       *exec.Cmd
	done      chan error
	logs      bytes.Buffer
	startedAt time.Time
}

var httpClient = &http.Client{Timeout: 5 * time.Second}

func buildBinary(t *testing.T, dir, target string) string {
	t.Helper()
	output := filepath.Join(t.TempDir(), filepath.Base(target))
	cmd := exec.Command("go", "build", "-o", output, target)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GOWORK=off", "GOPROXY=off", "GOTOOLCHAIN=auto")
	if data, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build %s: %v\n%s", target, err, data)
	}
	return output
}

func startProcess(t *testing.T, cmd *exec.Cmd) *childProcess {
	t.Helper()
	process := &childProcess{cmd: cmd, done: make(chan error, 1)}
	cmd.Stdout = &process.logs
	cmd.Stderr = &process.logs
	process.startedAt = time.Now()
	if err := cmd.Start(); err != nil {
		t.Fatalf("start %s: %v", cmd.Path, err)
	}
	go func() { process.done <- cmd.Wait() }()
	return process
}

func stopProcess(process *childProcess, timeout time.Duration) {
	if process == nil || process.cmd.Process == nil {
		return
	}
	_ = process.cmd.Process.Signal(syscall.SIGTERM)
	select {
	case <-process.done:
	case <-time.After(timeout):
		_ = process.cmd.Process.Kill()
		select {
		case <-process.done:
		case <-time.After(2 * time.Second):
		}
	}
}

func freePort(t *testing.T) int {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("free port: %v", err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	_ = listener.Close()
	return port
}

func request(t *testing.T, method, url string, body any, headers map[string]string) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(data)
	}
	httpRequest, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if body != nil {
		httpRequest.Header.Set("Content-Type", "application/json")
	}
	for key, value := range headers {
		httpRequest.Header.Set(key, value)
	}
	response, err := httpClient.Do(httpRequest)
	if err != nil {
		return 0, nil
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	return response.StatusCode, data
}

func waitFor(t *testing.T, timeout time.Duration, description string, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", description)
}

func startNodeAgent(t *testing.T) (string, func()) {
	t.Helper()
	binary := buildBinary(t, "../../../node-agent", "./cmd/node-agent")
	port := freePort(t)
	base := fmt.Sprintf("http://127.0.0.1:%d", port)
	env := []string{
		"INTERNAL_API_TOKEN=" + internalToken,
		"NODE_AGENT_HTTP_ADDR=127.0.0.1:" + strconv.Itoa(port),
		"NODE_AGENT_STATE_DIR=" + t.TempDir(),
		"NODE_HEALTH_INTERVAL=100ms",
		"NODE_MEMORY_SAMPLE_INTERVAL=200ms",
		"NODE_STARTUP_TIMEOUT=5s",
		"NODE_STOP_TIMEOUT=2s",
		"NODE_ID=acceptance-node",
	}
	// 托管 CI 没有 nerdctl；用 host-exec 后端验证同一套编排逻辑。
	// 有 nerdctl 的 Linux 验收节点仍走默认容器后端。
	if _, err := exec.LookPath("nerdctl"); err != nil {
		env = append(env,
			"NODE_RUNTIME_BACKEND=exec",
			"NODE_ALLOW_HOST_EXEC=true",
			"NODE_CGROUP_MODE=off",
		)
	}
	cmd := exec.Command(binary)
	cmd.Env = append(os.Environ(), env...)
	process := startProcess(t, cmd)
	stopped := false
	stop := func() {
		if stopped {
			return
		}
		stopped = true
		stopProcess(process, 10*time.Second)
	}
	t.Cleanup(stop)

	waitFor(t, 10*time.Second, "node-agent health", func() bool {
		status, _ := request(t, http.MethodGet, base+"/healthz", nil, nil)
		return status == http.StatusOK
	})
	return base, stop
}

type workloadView struct {
	Spec struct {
		ID    string `json:"id"`
		OrgID string `json:"orgId"`
	} `json:"spec"`
	Status      string  `json:"status"`
	PID         int     `json:"pid"`
	Ready       bool    `json:"ready"`
	ColdStartMs float64 `json:"coldStartMs"`
	RSSBytes    int64   `json:"rssBytes"`
}

type agentdInfo struct {
	TenantID  string `json:"tenantId"`
	Ready     bool   `json:"ready"`
	Skills    int    `json:"skills"`
	RSSBytes  int64  `json:"rssBytes"`
	Employees int    `json:"employees"`
	Cache     struct {
		Entries int   `json:"entries"`
		Bytes   int64 `json:"bytes"`
	} `json:"cache"`
}

func writeAgentdConfig(t *testing.T, path string, httpAddr string, cacheDir string, readyFile string) {
	t.Helper()
	cfg := config.Config{
		TenantID:    "org-a",
		EmployeeSet: "default",
		HTTPAddr:    httpAddr,
		CacheDir:    cacheDir,
		ReadyFile:   readyFile,
		TenantToken: config.TokenConfig{
			Value:     tenantToken,
			ExpiresAt: time.Now().Add(time.Hour).UTC(),
		},
		Employees: []config.Employee{
			{
				ID:          "bid-analyst",
				Name:        "标讯分析师",
				Description: "分析标讯并生成摘要",
				Skills:      []string{"bid-summary"},
			},
		},
		Skills: []config.Skill{
			{
				ID:          "bid-summary",
				Name:        "标讯摘要",
				Description: "生成标讯要点摘要",
				Prompt:      "你是一名招投标分析师，请提炼要点。",
			},
		},
	}
	data, err := json.Marshal(cfg)
	if err != nil {
		t.Fatalf("marshal agentd config: %v", err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatalf("write agentd config: %v", err)
	}
}

func TestAgentdRunsUnderNodeAgent(t *testing.T) {
	nodeBase, stopNode := startNodeAgent(t)
	agentdBinary := buildBinary(t, "../..", "./cmd/agentd")
	// macOS validates and pages in a freshly built binary on first exec (and Go
	// 1.26 binaries are larger). Warm it so this gate measures agentd startup
	// rather than OS code-signing; the Linux container gate covers first start.
	warmUpAgentd(t, agentdBinary)

	agentPort := freePort(t)
	workDir := t.TempDir()
	configPath := filepath.Join(workDir, "agentd.json")
	writeAgentdConfig(t, configPath, "127.0.0.1:"+strconv.Itoa(agentPort), filepath.Join(workDir, "cache"), "")

	headers := map[string]string{"X-Deos-Internal-Token": internalToken}
	createBody := map[string]any{
		"orgId":         "org-a",
		"appId":         "copilot",
		"command":       []string{agentdBinary, "-config", configPath},
		"memoryLimitMb": 64,
		"restartPolicy": "never",
		"healthCheck": map[string]any{
			"type":             "http",
			"url":              fmt.Sprintf("http://127.0.0.1:%d/readyz", agentPort),
			"intervalSeconds":  1,
			"timeoutSeconds":   1,
			"failureThreshold": 3,
		},
	}
	status, body := request(t, http.MethodPost, nodeBase+"/v1/workloads", createBody, headers)
	if status != http.StatusCreated {
		t.Fatalf("create workload = %d %s", status, body)
	}
	var view workloadView
	if err := json.Unmarshal(body, &view); err != nil {
		t.Fatalf("decode workload: %v", err)
	}
	workloadID := view.Spec.ID
	t.Cleanup(func() {
		request(t, http.MethodDelete, nodeBase+"/v1/workloads/"+workloadID+"?orgId=org-a", nil, headers)
	})

	waitFor(t, 10*time.Second, "agentd ready", func() bool {
		status, data := request(t, http.MethodGet, nodeBase+"/v1/workloads/"+workloadID+"?orgId=org-a", nil, headers)
		if status != http.StatusOK {
			return false
		}
		if err := json.Unmarshal(data, &view); err != nil {
			return false
		}
		return view.Ready && view.ColdStartMs > 0
	})
	if view.Status != "running" {
		t.Fatalf("unexpected workload status: %+v", view)
	}
	t.Logf("node-agent observed agentd cold start: %.3fms, external rss: %d bytes", view.ColdStartMs, view.RSSBytes)
	if view.ColdStartMs > coldStartGoal {
		t.Fatalf("cold start %.3fms exceeds %.0fms", view.ColdStartMs, coldStartGoal)
	}

	agentBase := fmt.Sprintf("http://127.0.0.1:%d", agentPort)
	status, data := request(t, http.MethodGet, agentBase+"/v1/info", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("agentd info = %d %s", status, data)
	}
	var info agentdInfo
	if err := json.Unmarshal(data, &info); err != nil {
		t.Fatalf("decode agentd info: %v", err)
	}
	if info.TenantID != "org-a" || !info.Ready || info.Skills != 1 || info.Cache.Entries == 0 {
		t.Fatalf("unexpected agentd info: %+v", info)
	}
	if info.RSSBytes <= 0 {
		t.Fatalf("agentd did not report rss: %+v", info)
	}
	if info.RSSBytes > rssGoalBytes {
		t.Fatalf("agentd rss %d exceeds %d", info.RSSBytes, rssGoalBytes)
	}
	if bytes.Contains(data, []byte(tenantToken)) {
		t.Fatal("agentd info leaked tenant token")
	}
	t.Logf("agentd self max rss: %d bytes, cache entries: %d, cache bytes: %d",
		info.RSSBytes, info.Cache.Entries, info.Cache.Bytes)

	status, _ = request(t, http.MethodDelete, nodeBase+"/v1/workloads/"+workloadID+"?orgId=org-a", nil, headers)
	if status != http.StatusNoContent {
		t.Fatalf("delete workload = %d", status)
	}
	waitFor(t, 5*time.Second, "agentd stopped", func() bool {
		status, _ := request(t, http.MethodGet, agentBase+"/healthz", nil, nil)
		return status == 0
	})
	stopNode()
}

func warmUpAgentd(t *testing.T, binary string) {
	t.Helper()
	dir := t.TempDir()
	configPath := filepath.Join(dir, "agentd.json")
	readyFile := filepath.Join(dir, "agentd.addr")
	writeAgentdConfig(t, configPath, "127.0.0.1:0", filepath.Join(dir, "cache"), readyFile)
	process := startProcess(t, exec.Command(binary, "-config", configPath))
	address, err := waitReadyFile(readyFile, 15*time.Second)
	if err != nil {
		stopProcess(process, 5*time.Second)
		t.Fatalf("warm-up agentd: %v", err)
	}
	if err := waitReadyURL("http://"+address+"/readyz", 10*time.Second); err != nil {
		stopProcess(process, 5*time.Second)
		t.Fatalf("warm-up agentd ready: %v", err)
	}
	stopProcess(process, 5*time.Second)
}

func TestDensity40AgentdProcesses(t *testing.T) {
	agentdBinary := buildBinary(t, "../..", "./cmd/agentd")
	// macOS validates and pages in a freshly built binary on its first exec. Warm
	// it so the density numbers reflect agentd startup rather than OS code-signing;
	// TestAgentdRunsUnderNodeAgent keeps the unwarmed first-start measurement.
	warmUpAgentd(t, agentdBinary)
	root := t.TempDir()
	const count = 40

	processes := make([]*childProcess, count)
	fleetStartedAt := time.Now()
	for i := 0; i < count; i++ {
		dir := filepath.Join(root, fmt.Sprintf("w%02d", i))
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		configPath := filepath.Join(dir, "agentd.json")
		readyFile := filepath.Join(dir, "agentd.addr")
		writeAgentdConfig(t, configPath, "127.0.0.1:0", filepath.Join(dir, "cache"), readyFile)
		cmd := exec.Command(agentdBinary, "-config", configPath)
		processes[i] = startProcess(t, cmd)
	}
	t.Cleanup(func() {
		for _, process := range processes {
			if process != nil && process.cmd.Process != nil {
				_ = process.cmd.Process.Signal(syscall.SIGTERM)
			}
		}
		for _, process := range processes {
			if process == nil {
				continue
			}
			select {
			case <-process.done:
			case <-time.After(5 * time.Second):
				_ = process.cmd.Process.Kill()
				select {
				case <-process.done:
				case <-time.After(2 * time.Second):
				}
			}
		}
	})

	type result struct {
		index       int
		coldStartMs float64
		rssBytes    int64
		err         error
	}
	results := make(chan result, count)
	var wg sync.WaitGroup
	for i := 0; i < count; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			dir := filepath.Join(root, fmt.Sprintf("w%02d", index))
			readyFile := filepath.Join(dir, "agentd.addr")
			address, err := waitReadyFile(readyFile, 15*time.Second)
			var rssBytes int64
			if err == nil {
				err = waitReadyURL("http://"+address+"/readyz", 10*time.Second)
			}
			if err == nil {
				status, data := request(t, http.MethodGet, "http://"+address+"/v1/info", nil, nil)
				if status != http.StatusOK {
					err = fmt.Errorf("info status %d", status)
				} else {
					var info agentdInfo
					if decodeErr := json.Unmarshal(data, &info); decodeErr != nil {
						err = decodeErr
					} else {
						rssBytes = info.RSSBytes
					}
				}
			}
			results <- result{
				index:       index,
				coldStartMs: float64(time.Since(processes[index].startedAt).Microseconds()) / 1000,
				rssBytes:    rssBytes,
				err:         err,
			}
		}(i)
	}
	wg.Wait()
	close(results)

	collected := make([]result, 0, count)
	for item := range results {
		collected = append(collected, item)
	}
	if len(collected) != count {
		t.Fatalf("expected %d results, got %d", count, len(collected))
	}
	durations := make([]float64, 0, count)
	var totalRSS int64
	var maxRSS int64
	for _, item := range collected {
		if item.err != nil {
			t.Fatalf("agentd %d failed: %v", item.index, item.err)
		}
		durations = append(durations, item.coldStartMs)
		totalRSS += item.rssBytes
		if item.rssBytes > maxRSS {
			maxRSS = item.rssBytes
		}
	}
	sort.Float64s(durations)
	p50 := percentile(durations, 0.50)
	p95 := percentile(durations, 0.95)
	maximum := durations[len(durations)-1]
	averageRSS := totalRSS / int64(count)
	fleetReadyMs := float64(time.Since(fleetStartedAt).Microseconds()) / 1000
	t.Logf("agentd density: ready=%d fleetReady=%.3fms coldStart p50=%.3fms p95=%.3fms max=%.3fms rss avg=%d max=%d total=%d bytes",
		len(durations), fleetReadyMs, p50, p95, maximum, averageRSS, maxRSS, totalRSS)

	if p95 > coldStartGoal {
		t.Fatalf("cold start p95 %.3fms exceeds %.0fms", p95, coldStartGoal)
	}
	if maxRSS <= 0 {
		t.Fatal("agentd did not report rss")
	}
	if maxRSS > rssGoalBytes {
		t.Fatalf("agentd max rss %d exceeds %d", maxRSS, rssGoalBytes)
	}
}

func waitReadyFile(path string, timeout time.Duration) (string, error) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		data, err := os.ReadFile(path)
		if err == nil {
			address := strings.TrimSpace(string(data))
			if address != "" {
				return address, nil
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	return "", fmt.Errorf("ready file %s not written", path)
}

func waitReadyURL(url string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		response, err := httpClient.Get(url)
		if err == nil {
			_ = response.Body.Close()
			if response.StatusCode == http.StatusOK {
				return nil
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	return fmt.Errorf("ready url %s not reachable", url)
}

func percentile(sorted []float64, ratio float64) float64 {
	index := int(math.Ceil(ratio*float64(len(sorted)))) - 1
	if index < 0 {
		index = 0
	}
	if index >= len(sorted) {
		index = len(sorted) - 1
	}
	return sorted[index]
}
