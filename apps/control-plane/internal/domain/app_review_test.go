package domain

import (
	"strings"
	"testing"
)

func TestValidateAppReview(t *testing.T) {
	cases := []struct {
		name    string
		rating  int
		comment string
		wantErr bool
	}{
		{"valid five stars", 5, "很好用", false},
		{"empty comment", 1, "", false},
		{"rating too low", 0, "x", true},
		{"rating too high", 6, "x", true},
		{"comment too long", 3, strings.Repeat("好", 501), true},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			err := ValidateAppReview(testCase.rating, testCase.comment)
			if testCase.wantErr && err == nil {
				t.Fatalf("expected error")
			}
			if !testCase.wantErr && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}
