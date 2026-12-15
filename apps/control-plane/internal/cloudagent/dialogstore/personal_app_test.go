package dialogstore

import "testing"

func TestNormalizePersonalAppProjectID(t *testing.T) {
	for _, raw := range []string{"personal-apps/abc", "apps/x", "a", " a/b "} {
		cleaned, err := normalizePersonalAppProjectID(raw)
		if err != nil || cleaned == "" {
			t.Fatalf("valid project id %q = %q, %v", raw, cleaned, err)
		}
	}
	for _, raw := range []string{"", " ", "..", "../x", "a/../../b", "/abs", "//server/share", `a\b`, "a\x00b"} {
		if _, err := normalizePersonalAppProjectID(raw); err == nil {
			t.Fatalf("project id %q was accepted", raw)
		}
	}
	// Trailing whitespace is trimmed, so the same logical project replays.
	cleaned, err := normalizePersonalAppProjectID(" personal-apps/app ")
	if err != nil || cleaned != "personal-apps/app" {
		t.Fatalf("trimmed project id = %q, %v", cleaned, err)
	}
}

func TestPersonalAppRequestHashBindsIntent(t *testing.T) {
	base := personalAppRequestHash(PersonalAppUpdate, "app-1", "personal-apps/app-1", 2, "增加字段")
	if base != personalAppRequestHash(PersonalAppUpdate, "app-1", "personal-apps/app-1", 2, "增加字段") {
		t.Fatal("identical intent produced a different hash")
	}
	for name, other := range map[string]string{
		"mode":    personalAppRequestHash(PersonalAppCreate, "app-1", "personal-apps/app-1", 2, "增加字段"),
		"app":     personalAppRequestHash(PersonalAppUpdate, "app-2", "personal-apps/app-1", 2, "增加字段"),
		"project": personalAppRequestHash(PersonalAppUpdate, "app-1", "personal-apps/app-2", 2, "增加字段"),
		"version": personalAppRequestHash(PersonalAppUpdate, "app-1", "personal-apps/app-1", 3, "增加字段"),
		"message": personalAppRequestHash(PersonalAppUpdate, "app-1", "personal-apps/app-1", 2, "删除字段"),
	} {
		if other == base {
			t.Fatalf("%s did not change the request hash", name)
		}
	}
}
