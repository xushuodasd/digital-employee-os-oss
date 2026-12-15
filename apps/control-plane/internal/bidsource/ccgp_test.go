package bidsource

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

func TestCCGPFetchParsesListAndDetail(t *testing.T) {
	listHTML, err := os.ReadFile("testdata/list.html")
	if err != nil {
		t.Fatalf("read list fixture: %v", err)
	}
	detailHTML, err := os.ReadFile("testdata/detail.html")
	if err != nil {
		t.Fatalf("read detail fixture: %v", err)
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		switch r.URL.Path {
		case "/cggg/dfgg/":
			_, _ = w.Write(listHTML)
		case "/cggg/dfgg/gkzb/202611/t20261123_27738500.htm":
			_, _ = w.Write(detailHTML)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	source := &CCGP{
		BaseURL:     server.URL,
		Pages:       1,
		DetailLimit: 1,
		Delay:       time.Millisecond,
		Client:      server.Client(),
	}

	notices, err := source.Fetch(context.Background())
	if err != nil {
		t.Fatalf("fetch: %v", err)
	}
	if len(notices) != 1 {
		t.Fatalf("notices = %d, want 1", len(notices))
	}

	notice := notices[0]
	if notice.ExternalID != "t20261123_27738500" {
		t.Fatalf("external id = %s", notice.ExternalID)
	}
	if notice.NoticeType != "公开招标" {
		t.Fatalf("type = %s", notice.NoticeType)
	}
	if notice.URL != server.URL+"/cggg/dfgg/gkzb/202611/t20261123_27738500.htm" {
		t.Fatalf("url = %s", notice.URL)
	}
	if notice.BudgetYuan == nil || *notice.BudgetYuan != 8_600_000 {
		t.Fatalf("budget = %v", notice.BudgetYuan)
	}
	if notice.DeadlineAt == nil || notice.DeadlineAt.Format("2006-01-02 15:04") != "2026-12-01 09:30" {
		t.Fatalf("deadline = %v", notice.DeadlineAt)
	}
	if notice.Buyer != "某市大数据局" {
		t.Fatalf("buyer = %s", notice.Buyer)
	}
	if notice.Summary == "" {
		t.Fatalf("summary is empty")
	}
	if notice.Content == "" {
		t.Fatalf("content is empty")
	}
}

func TestParseBudget(t *testing.T) {
	cases := []struct {
		raw  string
		want int64
	}{
		{"￥860.000000万元（人民币）", 8_600_000},
		{"603,450.00元", 603_450},
		{"1.2亿元", 120_000_000},
		{"", 0},
	}
	for _, testCase := range cases {
		got := parseBudget(testCase.raw)
		if testCase.want == 0 {
			if got != nil {
				t.Fatalf("parseBudget(%q) = %v, want nil", testCase.raw, *got)
			}
			continue
		}
		if got == nil || *got != testCase.want {
			t.Fatalf("parseBudget(%q) = %v, want %d", testCase.raw, got, testCase.want)
		}
	}
}

func TestFixtureSource(t *testing.T) {
	notices, err := (Fixture{}).Fetch(context.Background())
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	if len(notices) == 0 {
		t.Fatalf("fixture returned no notices")
	}
	for _, notice := range notices {
		if notice.ExternalID == "" || notice.Title == "" {
			t.Fatalf("incomplete fixture notice: %+v", notice)
		}
	}
}
