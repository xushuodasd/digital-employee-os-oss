package webaccess

import (
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func filenameTestTime() time.Time {
	return time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
}

func TestFilenameStripsUnsafeCharacters(t *testing.T) {
	t.Parallel()

	name := SaveName(" 示例/新闻:标题? ", filenameTestTime(), 0)
	for _, bad := range []string{"/", "\\", ":", "*", "?", "\"", "<", ">", "|"} {
		if strings.Contains(name, bad) {
			t.Errorf("SaveName result %q contains unsafe character %q", name, bad)
		}
	}
	if !strings.HasSuffix(name, ".md") {
		t.Errorf("SaveName result %q does not end with .md", name)
	}
}

func TestFilenameEmptyFallsBackToTimestamp(t *testing.T) {
	t.Parallel()

	const want = "page-20261205-120000.md"
	if got := SaveName("", filenameTestTime(), 0); got != want {
		t.Errorf("SaveName(empty) = %q, want %q", got, want)
	}
}

func TestFilenameTruncatesLongTitle(t *testing.T) {
	t.Parallel()

	name := SaveName(strings.Repeat("字", 100), filenameTestTime(), 0)
	stem := strings.TrimSuffix(name, ".md")
	if got := utf8.RuneCountInString(stem); got != 60 {
		t.Errorf("truncated stem length = %d, want 60", got)
	}
}

func TestFilenameAttemptSuffix(t *testing.T) {
	t.Parallel()

	cases := []struct {
		attempt int
		want    string
	}{
		{0, "标题.md"},
		{1, "标题-2.md"},
		{2, "标题-3.md"},
	}
	for _, tc := range cases {
		if got := SaveName("标题", filenameTestTime(), tc.attempt); got != tc.want {
			t.Errorf("SaveName(标题, attempt=%d) = %q, want %q", tc.attempt, got, tc.want)
		}
	}
}

func TestFilenameReservedNamesFallBack(t *testing.T) {
	t.Parallel()

	const want = "page-20261205-120000.md"
	for _, title := range []string{".", "..", "   "} {
		if got := SaveName(title, filenameTestTime(), 0); got != want {
			t.Errorf("SaveName(%q) = %q, want %q", title, got, want)
		}
	}
}
