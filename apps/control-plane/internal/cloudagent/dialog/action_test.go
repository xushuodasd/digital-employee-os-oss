package dialog

import (
	"errors"
	"strings"
	"testing"
)

func TestParseAction(t *testing.T) {
	tests := []struct {
		name       string
		raw        string
		kind       string
		path       string
		content    string
		wantErr    bool
		wantArgErr bool
	}{
		{name: "list root", raw: `{"action":"list_files","path":"."}`, kind: ActionListFiles, path: "."},
		{name: "list defaults root", raw: `{"action":"list_files"}`, kind: ActionListFiles, path: "."},
		{name: "read", raw: `{"action":"read_file","path":"notes.txt"}`, kind: ActionReadFile, path: "notes.txt"},
		{name: "write", raw: `{"action":"write_report","content":"# Report"}`, kind: ActionWrite, content: "# Report"},
		{name: "final", raw: `{"action":"final","content":"done"}`, kind: ActionFinal, content: "done"},
		{name: "ask", raw: `{"action":"ask","content":"which one?"}`, kind: ActionAsk, content: "which one?"},
		{
			name: "json fence",
			raw:  "```json\n{\"action\":\"final\",\"content\":\"fenced\"}\n```",
			kind: ActionFinal, content: "fenced",
		},
		{name: "plain fence", raw: "```\n{\"action\":\"final\",\"content\":\"plain\"}\n```", kind: ActionFinal, content: "plain"},

		{name: "plain text", raw: "I will read the file now.", wantErr: true},
		{name: "prose around fence", raw: "Here you go:\n```json\n{\"action\":\"final\",\"content\":\"x\"}\n```", wantErr: true},
		{name: "two fences", raw: "```json\n{\"action\":\"final\",\"content\":\"x\"}\n```\n```json\n{}\n```", wantErr: true},
		{name: "unclosed json ask", raw: "```json\r\n" + `{"action":"ask","content":"哪个文件？"}`, kind: ActionAsk, content: "哪个文件？"},
		{name: "unclosed fence with write", raw: "```json\n" + `{"action":"write_report","content":"data"}`, wantErr: true},
		{name: "unclosed unknown action", raw: "```json\n" + `{"action":"other","content":"x"}`, wantErr: true},
		{name: "unclosed unlabeled fence", raw: "```\n" + `{"action":"final","content":"x"}`, wantErr: true},
		{name: "truncated JSON in open fence", raw: "```json\n" + `{"action":"final","content":"x"`, wantErr: true},
		{name: "trailing text in open fence", raw: "```json\n" + `{"action":"final","content":"x"} done`, wantErr: true},
		{name: "second object in open fence", raw: "```json\n" + `{"action":"final","content":"x"}{}`, wantErr: true},
		{name: "empty reply in open fence", raw: "```json\n" + `{"action":"final","content":"  "}`, wantErr: true},
		{name: "unknown action", raw: `{"action":"shell","content":"ls"}`, wantErr: true},
		{name: "trailing json", raw: `{"action":"final","content":"x"}{"action":"final"}`, wantErr: true},
		{name: "traversal", raw: `{"action":"read_file","path":"../secret"}`, kind: ActionReadFile, wantArgErr: true},
		{name: "absolute", raw: `{"action":"read_file","path":"/etc/passwd"}`, kind: ActionReadFile, wantArgErr: true},
		{name: "backslash", raw: `{"action":"read_file","path":"a\\b"}`, kind: ActionReadFile, wantArgErr: true},
		{name: "non canonical", raw: `{"action":"read_file","path":"a/../b"}`, kind: ActionReadFile, wantArgErr: true},
		{name: "empty read path", raw: `{"action":"read_file"}`, kind: ActionReadFile, wantArgErr: true},
		{name: "empty write content", raw: `{"action":"write_report","content":""}`, kind: ActionWrite, wantArgErr: true},
		{name: "control in reply", raw: "{\"action\":\"final\",\"content\":\"a\\u0001b\"}", wantErr: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			action, err := parseAction(test.raw)
			if test.wantErr {
				if err == nil {
					t.Fatalf("parseAction(%q) = %#v, want error", test.raw, action)
				}
				if !errors.Is(err, ErrInvalidAction) {
					t.Fatalf("error = %v, want ErrInvalidAction", err)
				}
				return
			}
			if err != nil {
				t.Fatalf("parseAction(%q): %v", test.raw, err)
			}
			if test.wantArgErr {
				if action.argErr == nil || action.Kind != test.kind {
					t.Fatalf("action = %#v, want recoverable argument error", action)
				}
				return
			}
			if action.argErr != nil {
				t.Fatalf("unexpected argument error: %v", action.argErr)
			}
			if action.Kind != test.kind || action.Path != test.path || action.Content != test.content {
				t.Fatalf("action = %#v, want kind=%q path=%q content=%q", action, test.kind, test.path, test.content)
			}
		})
	}
}

func TestParseActionBounds(t *testing.T) {
	if _, err := parseAction(strings.Repeat("x", maxActionBytes+1)); err == nil {
		t.Fatal("oversized action accepted")
	}
	large := `{"action":"write_report","content":"` + strings.Repeat("a", maxReportBytes+1) + `"}`
	action, err := parseAction(large)
	if err != nil || action.argErr == nil {
		t.Fatalf("oversized report = %#v, %v; want recoverable argument error", action, err)
	}
}
