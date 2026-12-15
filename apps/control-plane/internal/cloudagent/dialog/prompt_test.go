package dialog

import (
	"strings"
	"testing"
	"unicode/utf8"
)

// The durable store accepts up to 8000 Unicode code points. At four UTF-8
// bytes per code point that is 32 KiB, so the prompt compactor must forward
// every accepted message in full instead of cutting a valid final clause.
func TestCompactHistoryKeepsMaximumChineseQuestion(t *testing.T) {
	question := strings.Repeat("中", 7900) + "最后一句"
	if runes := utf8.RuneCountInString(question); runes > 8000 || runes != 7904 {
		t.Fatalf("test question has %d code points, want 7904", runes)
	}
	if len(question) > maxLatestUserBytes {
		t.Fatalf("test question is %d bytes, above the %d-byte prompt bound", len(question), maxLatestUserBytes)
	}

	got, err := compactHistory([]Message{{Role: "user", Content: question}})
	if err != nil {
		t.Fatalf("compactHistory: %v", err)
	}
	if !strings.Contains(got, question) {
		t.Fatal("valid Chinese question was not forwarded in full")
	}
	if !strings.Contains(got, "最后一句") {
		t.Fatal("the final Chinese clause was truncated")
	}
	if strings.Contains(got, "[truncated]") {
		t.Fatalf("valid input was truncated:\n%s", got)
	}
}

func TestCompactHistoryKeepsMaximumFourByteQuestion(t *testing.T) {
	question := strings.Repeat("𠀀", 8000) // U+20000 is four UTF-8 bytes.
	if len(question) != 32000 || len(question) > maxLatestUserBytes {
		t.Fatalf("test question is %d bytes, want 32000 <= %d", len(question), maxLatestUserBytes)
	}

	got, err := compactHistory([]Message{{Role: "user", Content: question}})
	if err != nil {
		t.Fatalf("compactHistory: %v", err)
	}
	if !strings.Contains(got, question) || strings.Contains(got, "[truncated]") {
		t.Fatal("maximum-size valid input was truncated")
	}
}
