package briefworker

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	RunPath       = "/internal/v1/daily-briefs/run"
	TokenHeader   = "X-Deos-Brief-Token"
	RunTimeout    = 45 * time.Second
	maxInputBytes = 4096
	maxEventBytes = 64 * 1024
)

type runFunc func(context.Context, Input, func(Event) error) error

func NewRunner() (http.Handler, error) {
	sources := os.Getenv("DEOS_BRIEF_SOURCES")
	allowHTTP := os.Getenv("DEOS_BRIEF_ALLOW_HTTP") == "1"
	if _, err := ParseSources(sources, allowHTTP); err != nil {
		return nil, err
	}
	runtime := setting("DEOS_BRIEF_RUNTIME", "nerdctl")
	if _, err := exec.LookPath(runtime); err != nil {
		return nil, errors.New("DEOS_BRIEF_RUNTIME must name an installed runtime command")
	}
	image := os.Getenv("DEOS_BRIEF_IMAGE")
	if image == "" || len(image) > 256 || !imageRef.MatchString(image) {
		return nil, errors.New("DEOS_BRIEF_IMAGE must identify the installed daily brief image")
	}
	network := setting("DEOS_BRIEF_NETWORK", "bridge")
	if strings.EqualFold(network, "host") || !networkName.MatchString(network) {
		return nil, errors.New("DEOS_BRIEF_NETWORK must identify an isolated network")
	}
	memory := setting("DEOS_BRIEF_MEMORY", "128m")
	memoryMB, err := strconv.Atoi(strings.TrimSuffix(memory, "m"))
	if err != nil || !strings.HasSuffix(memory, "m") || memoryMB < 32 || memoryMB > 1024 {
		return nil, errors.New("DEOS_BRIEF_MEMORY must be 32m to 1024m")
	}
	cpus := setting("DEOS_BRIEF_CPUS", "0.15")
	cores, err := strconv.ParseFloat(cpus, 64)
	if err != nil || !(cores >= 0.05 && cores <= 2) {
		return nil, errors.New("DEOS_BRIEF_CPUS must be between 0.05 and 2")
	}
	concurrency, err := strconv.Atoi(setting("DEOS_BRIEF_CONCURRENCY", "6"))
	if err != nil || concurrency < 1 || concurrency > 64 {
		return nil, errors.New("DEOS_BRIEF_CONCURRENCY must be between 1 and 64")
	}
	runner := &containerRunner{
		runtime: runtime, image: image, network: network, memory: memory, cpus: cpus,
		sources: sources, allowHTTP: allowHTTP,
	}
	return newHandler(os.Getenv("DEOS_BRIEF_RUNNER_TOKEN"), concurrency, runner.run)
}

var imageRef = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$`)
var networkName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`)
var runID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)

func setting(name, fallback string) string {
	value := os.Getenv(name)
	if value == "" {
		return fallback
	}
	return value
}

func ReadInput(reader io.Reader) (Input, error) {
	var input Input
	decoder := json.NewDecoder(io.LimitReader(reader, maxInputBytes+1))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || decoder.Decode(new(any)) != io.EOF {
		return Input{}, errors.New("invalid daily brief input")
	}
	input.Topic = strings.TrimSpace(input.Topic)
	if !runID.MatchString(input.RunID) || input.Topic == "" || utf8.RuneCountInString(input.Topic) > 120 ||
		strings.ContainsFunc(input.Topic, unicode.IsControl) {
		return Input{}, errors.New("invalid daily brief runId or topic")
	}
	return input, nil
}

func newHandler(secret string, concurrency int, run runFunc) (http.Handler, error) {
	if len(secret) < 12 || len(secret) > 4096 || strings.ContainsFunc(secret, unicode.IsSpace) {
		return nil, errors.New("DEOS_BRIEF_RUNNER_TOKEN must be a strong token without whitespace")
	}
	expected := sha256.Sum256([]byte(secret))
	slots := make(chan struct{}, concurrency)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST "+RunPath, func(w http.ResponseWriter, r *http.Request) {
		supplied := sha256.Sum256([]byte(r.Header.Get(TokenHeader)))
		if subtle.ConstantTimeCompare(expected[:], supplied[:]) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		defer r.Body.Close()
		input, err := ReadInput(http.MaxBytesReader(w, r.Body, maxInputBytes))
		if err != nil {
			http.Error(w, "invalid daily brief input", http.StatusBadRequest)
			return
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			w.Header().Set("Retry-After", "2")
			http.Error(w, "daily brief runner is busy", http.StatusServiceUnavailable)
			return
		}

		w.Header().Set("Content-Type", "application/x-ndjson")
		w.Header().Set("Cache-Control", "no-store")
		ctx, cancel := context.WithTimeout(r.Context(), RunTimeout)
		defer cancel()
		encoder := json.NewEncoder(w)
		controller := http.NewResponseController(w)
		emittedFinal := false
		emit := func(e Event) error {
			if err := encoder.Encode(e); err != nil {
				return err
			}
			emittedFinal = e.Stage == "done" || e.Stage == "failed"
			return controller.Flush()
		}
		if err := run(ctx, input, emit); !emittedFinal && r.Context().Err() == nil {
			message := "任务容器未返回结果，请重试。"
			if errors.Is(err, context.DeadlineExceeded) {
				message = "任务容器运行超时，请重试。"
			}
			_ = emit(Event{Stage: "failed", Error: message})
		}
	})
	return mux, nil
}

type containerRunner struct {
	runtime, image, network, memory, cpus, sources string
	allowHTTP                                      bool
}

func (runner *containerRunner) run(ctx context.Context, input Input, emit func(Event) error) error {
	var id [12]byte
	if _, err := rand.Read(id[:]); err != nil {
		return err
	}
	name := "deos-daily-brief-" + hex.EncodeToString(id[:])
	args := []string{
		"run", "--rm", "-i", "--pull=never", "--name", name, "--network", runner.network,
		"--memory", runner.memory, "--memory-swap", runner.memory, "--cpus", runner.cpus,
		"--pids-limit", "64", "--user", "65532:65532", "--read-only",
		"--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		"--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=16m",
		"--env", "DEOS_BRIEF_SOURCES",
	}
	if runner.allowHTTP {
		args = append(args, "--env", "DEOS_BRIEF_ALLOW_HTTP=1")
	}
	args = append(args, runner.image)
	payload, err := json.Marshal(input)
	if err != nil {
		return err
	}
	childCtx, stop := context.WithCancel(ctx)
	defer stop()
	cmd := exec.CommandContext(childCtx, runner.runtime, args...)
	cmd.Env = append(os.Environ(), "DEOS_BRIEF_SOURCES="+runner.sources)
	cmd.Stdin = strings.NewReader(string(payload))
	cmd.WaitDelay = 2 * time.Second
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}

	final, readErr := relayEvents(stdout, emit)
	if readErr != nil {
		stop()
	}
	waitErr := cmd.Wait()
	if readErr != nil || waitErr != nil {
		runner.remove(name)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.Join(readErr, waitErr)
	}
	return emit(final)
}

func relayEvents(reader io.Reader, emit func(Event) error) (Event, error) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), maxEventBytes)
	var final Event
	stage := ""
	for scanner.Scan() {
		var event Event
		if err := json.Unmarshal(scanner.Bytes(), &event); err != nil {
			return Event{}, errors.New("invalid daily brief worker response")
		}
		switch {
		case (event.Stage == "fetching" && stage == "") ||
			(event.Stage == "composing" && stage == "fetching"):
			if err := emit(event); err != nil {
				return Event{}, err
			}
		case (event.Stage == "done" && stage == "composing" && event.Title != "" && event.Markdown != "") ||
			(event.Stage == "failed" && final.Stage == "" && event.Error != ""):
			final = event
		default:
			return Event{}, errors.New("unexpected daily brief worker stage")
		}
		stage = event.Stage
	}
	if err := scanner.Err(); err != nil {
		return Event{}, err
	}
	if final.Stage == "" {
		return Event{}, errors.New("daily brief worker exited before a terminal event")
	}
	return final, nil
}

func (runner *containerRunner) remove(name string) {
	// The attached CLI may exit before the daemon reaps a cancelled job.
	// Bound the cleanup separately from the disconnected request.
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, runner.runtime, "rm", "-f", name)
	cmd.WaitDelay = time.Second
	output, err := cmd.CombinedOutput()
	if err == nil {
		return
	}
	if ctx.Err() == nil && strings.Contains(strings.ToLower(string(output)), "no such container") {
		return
	}
	slog.Warn("daily brief container cleanup failed", "container", name)
}
