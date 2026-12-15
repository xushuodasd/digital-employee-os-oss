package domain

import "testing"

func TestCompareVersions(t *testing.T) {
	cases := []struct {
		left, right string
		want        int
	}{
		{"0.26.0", "0.26.0", 0},
		{"0.26.1", "0.26.0", 1},
		{"0.26", "0.26.0", 0},
		{"0.9.0", "0.10.0", -1},
		{"1.0.0", "0.99.99", 1},
	}
	for _, tc := range cases {
		if got := CompareVersions(tc.left, tc.right); got != tc.want {
			t.Fatalf("CompareVersions(%q, %q) = %d, want %d", tc.left, tc.right, got, tc.want)
		}
	}
}

func TestCoreVersionSatisfies(t *testing.T) {
	if !CoreVersionSatisfies("") {
		t.Fatalf("empty requirement should be satisfied")
	}
	if !CoreVersionSatisfies(CoreVersion) {
		t.Fatalf("current core should satisfy itself")
	}
	if CoreVersionSatisfies("99.0.0") {
		t.Fatalf("future core requirement should not be satisfied")
	}
}
