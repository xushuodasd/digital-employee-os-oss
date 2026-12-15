// Package qiyaoengine hosts 七曜AI引擎, the desktop Pi loop, in a local Node process.
// The process has no credentials. The trusted caller owns model and tool access.
package qiyaoengine

import (
	"bufio"
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

const (
	maxMessageBytes   = 4 << 20
	defaultModelCalls = 6
	maxModelCalls     = 12
	maxToolCalls      = 24
)

var (
	ErrUnavailable = errors.New("七曜AI引擎 runtime unavailable")
	ErrProtocol    = errors.New("七曜AI引擎 host protocol failed")
	ErrExecution   = errors.New("七曜AI引擎 execution failed")
	ErrCallLimit   = errors.New("七曜AI引擎 call limit reached")
)

// desktop files are verbatim from qiyao-desktop aa5a15b. Its Pi and TypeBox
// notices are kept next to the upstream bundle.
//
//go:embed desktop runtime.cjs
var runtimeFiles embed.FS

// Tool describes a host capability using the desktop engine's string fields.
// AllowEmpty leaves semantic checks on empty strings to the host.
// Mutable operations should use a host-bound target rather than a path field:
// the desktop's receipts canonicalize path fields using Windows semantics.
type Tool struct {
	Name        string            `json:"name"`
	Description string            `json:"description"`
	Fields      map[string]string `json:"fields"`
	Optional    []string          `json:"optional,omitempty"`
	AllowEmpty  bool              `json:"allowEmpty,omitempty"`
	Mutation    bool              `json:"mutation,omitempty"`
}

// Config binds an engine run to its trusted model and tool handlers. Ask receives
// OpenAI-style messages and Pi tool declarations. It returns Pi's flat reply
// with text, model, finish, reasoning, and toolCalls. New model steps start at 1.
// A tool's expected validation failures are returned as data for Pi to act on.
// Handler errors abort the run unless RetryableModelError permits Pi to retry
// the same model step. Transport diagnostics are never sent to the model.
type Config struct {
	Messages            json.RawMessage
	Tools               []Tool
	Model               string
	Limits              *Limits
	MaxModelCalls       int
	LengthRecovery      string // Optional trusted guidance for retrying a truncated tool turn within the same budget.
	Ask                 func(context.Context, int, json.RawMessage, json.RawMessage) (json.RawMessage, error)
	CallTool            func(context.Context, string, map[string]string) (any, error)
	RetryableModelError func(error) bool
}

// Limits are the published limits of the model pinned for this run. A nil
// value lets the copied engine use its existing context defaults.
type Limits struct {
	ContextWindow   int `json:"contextWindow"`
	MaxOutputTokens int `json:"maxOutputTokens"`
}

type Result struct {
	Text       string `json:"text"`
	Model      string `json:"model"`
	Finish     string `json:"finish"`
	ModelCalls int    `json:"-"`
}

type request struct {
	Method   string          `json:"method"`
	ID       int             `json:"id"`
	Messages json.RawMessage `json:"messages"`
	Tools    json.RawMessage `json:"tools"`
	Key      string          `json:"key"`
	Name     string          `json:"name"`
	Args     json.RawMessage `json:"args"`
	Result   Result          `json:"result"`
	Code     string          `json:"code"`
}

type response struct {
	ID     int  `json:"id"`
	Result any  `json:"result"`
	Retry  bool `json:"retry,omitempty"`
}

// Stream is a bidirectional engine transport carrying newline-delimited JSON
// frames. The caller owns Close after a successful run; RunStream closes the
// stream when the run fails.
type Stream interface {
	io.Reader
	io.Writer
	Close() error
}

// Run evaluates the copied engine in a child process, with a new model/tool
// budget and no inherited environment or working directory for each run.
func Run(ctx context.Context, cfg Config) (Result, error) {
	cfg, _, err := normalizeConfig(cfg)
	if err != nil {
		return Result{}, err
	}

	node, err := exec.LookPath("node")
	if err != nil {
		return Result{}, ErrUnavailable
	}
	dir, err := os.MkdirTemp("", "qiyao-ai-engine-")
	if err != nil {
		return Result{}, ErrUnavailable
	}
	defer os.RemoveAll(dir)
	entry := filepath.Join(dir, "runtime.cjs")
	if err := writeRuntime(entry); err != nil {
		return Result{}, ErrUnavailable
	}

	childCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(childCtx, node, "--permission", "--allow-fs-read="+entry, entry)
	cmd.Dir = dir
	cmd.Env = []string{}
	input, err := cmd.StdinPipe()
	if err != nil {
		return Result{}, ErrUnavailable
	}
	defer input.Close()
	output, err := cmd.StdoutPipe()
	if err != nil {
		return Result{}, ErrUnavailable
	}
	if err := cmd.Start(); err != nil {
		if ctx.Err() != nil {
			return Result{}, ctx.Err()
		}
		return Result{}, ErrUnavailable
	}
	result, runErr := RunStream(ctx, cfg, processStream{input: input, output: output})
	if runErr != nil {
		cancel()
	}
	_ = input.Close()
	waitErr := cmd.Wait()
	if ctx.Err() != nil {
		return Result{}, ctx.Err()
	}
	if runErr != nil {
		return Result{}, runErr
	}
	if waitErr != nil {
		return Result{}, ErrExecution
	}
	return result, nil
}

// RunStream evaluates the copied engine over a caller-provided transport.
func RunStream(ctx context.Context, cfg Config, stream Stream) (Result, error) {
	cfg, tools, err := normalizeConfig(cfg)
	if err != nil {
		_ = stream.Close()
		return Result{}, err
	}
	result, err := exchange(ctx, cfg, tools, stream, stream)
	if err != nil {
		_ = stream.Close()
		return Result{}, err
	}
	return result, nil
}

// normalizeConfig validates a run and fills in its budget and model defaults.
func normalizeConfig(cfg Config) (Config, map[string]Tool, error) {
	if cfg.Ask == nil || (len(cfg.Tools) > 0 && cfg.CallTool == nil) || !isJSONArray(cfg.Messages) {
		return Config{}, nil, fmt.Errorf("%w: invalid run configuration", ErrProtocol)
	}
	tools := make(map[string]Tool, len(cfg.Tools))
	for _, tool := range cfg.Tools {
		_, exists := tools[tool.Name]
		_, pathArgument := tool.Fields["path"]
		if tool.Name == "" || exists || (tool.Mutation && pathArgument) {
			return Config{}, nil, fmt.Errorf("%w: invalid tool declaration", ErrProtocol)
		}
		tools[tool.Name] = tool
	}
	if cfg.MaxModelCalls < 1 || cfg.MaxModelCalls > maxModelCalls {
		cfg.MaxModelCalls = defaultModelCalls
	}
	if cfg.Model == "" {
		cfg.Model = "qiyao"
	}
	return cfg, tools, nil
}

// processStream joins a child process's stdin and stdout into one transport.
type processStream struct {
	input  io.Writer
	output io.Reader
}

func (s processStream) Read(p []byte) (int, error)  { return s.output.Read(p) }
func (s processStream) Write(p []byte) (int, error) { return s.input.Write(p) }
func (s processStream) Close() error                { return nil }

// Source returns the concatenated runtime entry written for a local run.
func Source() ([]byte, error) {
	var source bytes.Buffer
	for _, asset := range []string{
		"desktop/vendor/pi/pi-core.js",
		"desktop/pi-context.js",
		"desktop/pi-engine.js",
		"runtime.cjs",
	} {
		content, err := runtimeFiles.ReadFile(asset)
		if err != nil {
			return nil, err
		}
		source.Write(content)
		source.WriteString("\n;\n")
	}
	return source.Bytes(), nil
}

func writeRuntime(path string) error {
	source, err := Source()
	if err != nil {
		return err
	}
	return os.WriteFile(path, source, 0o600)
}

func exchange(ctx context.Context, cfg Config, tools map[string]Tool, input io.Writer, output io.Reader) (Result, error) {
	initial := struct {
		Messages       json.RawMessage `json:"messages"`
		Tools          []Tool          `json:"tools"`
		Model          string          `json:"model"`
		Limits         *Limits         `json:"limits,omitempty"`
		MaxModelCalls  int             `json:"maxModelCalls"`
		LengthRecovery string          `json:"lengthRecovery,omitempty"`
	}{
		Messages: cfg.Messages, Tools: append([]Tool{}, cfg.Tools...), Model: cfg.Model,
		Limits: cfg.Limits, MaxModelCalls: cfg.MaxModelCalls, LengthRecovery: cfg.LengthRecovery,
	}
	for index := range initial.Tools {
		if initial.Tools[index].Fields == nil {
			initial.Tools[index].Fields = map[string]string{}
		}
	}
	if err := writeMessage(input, initial); err != nil {
		return Result{}, err
	}
	scanner := bufio.NewScanner(output)
	scanner.Buffer(make([]byte, 4096), maxMessageBytes)
	steps := make(map[string]int, cfg.MaxModelCalls)
	modelCalls, toolCalls, lastID := 0, 0, 0
	var lastModelError error
	for scanner.Scan() {
		if err := ctx.Err(); err != nil {
			return Result{}, err
		}
		var message request
		if json.Unmarshal(scanner.Bytes(), &message) != nil {
			return Result{}, ErrProtocol
		}
		switch message.Method {
		case "done":
			if modelCalls == 0 || strings.TrimSpace(message.Result.Text) == "" && message.Result.Finish == "" {
				return Result{}, ErrProtocol
			}
			message.Result.ModelCalls = modelCalls
			return message.Result, nil
		case "failed":
			if message.Code == "limit" {
				return Result{}, ErrCallLimit
			}
			if lastModelError != nil {
				return Result{}, lastModelError
			}
			return Result{}, ErrExecution
		}
		if message.ID != lastID+1 {
			return Result{}, ErrProtocol
		}
		lastID = message.ID
		reply := response{ID: message.ID}
		switch message.Method {
		case "model":
			if message.Key == "" || len(message.Key) > 64 || !isJSONArray(message.Messages) || !isJSONArray(message.Tools) {
				return Result{}, ErrProtocol
			}
			if modelCalls == cfg.MaxModelCalls {
				return Result{}, ErrCallLimit
			}
			modelCalls++
			step, exists := steps[message.Key]
			if !exists {
				step = len(steps) + 1
				steps[message.Key] = step
			}
			result, err := cfg.Ask(ctx, step, message.Messages, message.Tools)
			lastModelError = err
			if err != nil {
				if cfg.RetryableModelError == nil || !cfg.RetryableModelError(err) {
					return Result{}, err
				}
				reply.Retry = true
			} else {
				reply.Result = result
			}
		case "tool":
			if toolCalls == maxToolCalls {
				return Result{}, ErrCallLimit
			}
			toolCalls++
			args, err := readToolArgs(tools, message.Name, message.Args)
			if err != nil {
				return Result{}, err
			}
			reply.Result, err = cfg.CallTool(ctx, message.Name, args)
			if err != nil {
				return Result{}, err
			}
		default:
			return Result{}, ErrProtocol
		}
		if err := writeMessage(input, reply); err != nil {
			return Result{}, err
		}
	}
	// A transport that reports a typed failure (for example a node declaring the
	// engine unavailable) must surface it instead of the generic protocol error.
	if err := scanner.Err(); err != nil {
		return Result{}, err
	}
	return Result{}, ErrProtocol
}

func isJSONArray(value json.RawMessage) bool {
	return bytes.HasPrefix(bytes.TrimSpace(value), []byte{'['}) && json.Valid(value)
}

func readToolArgs(tools map[string]Tool, name string, payload json.RawMessage) (map[string]string, error) {
	tool, exists := tools[name]
	if !exists {
		return nil, ErrProtocol
	}
	var fields map[string]*string
	if json.Unmarshal(payload, &fields) != nil || fields == nil {
		return nil, ErrProtocol
	}
	for key := range tool.Fields {
		if _, provided := fields[key]; !provided && !slices.Contains(tool.Optional, key) {
			return nil, ErrProtocol
		}
	}
	args := make(map[string]string, len(fields))
	for key, value := range fields {
		if _, allowed := tool.Fields[key]; !allowed || value == nil {
			return nil, ErrProtocol
		}
		args[key] = *value
	}
	return args, nil
}

func writeMessage(output io.Writer, value any) error {
	data, err := json.Marshal(value)
	if err != nil || len(data)+1 >= maxMessageBytes {
		return ErrProtocol
	}
	if _, err := output.Write(append(data, '\n')); err != nil {
		return ErrProtocol
	}
	return nil
}
