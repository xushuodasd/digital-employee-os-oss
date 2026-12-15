package main

import (
	"strings"
	"testing"
)

func envLookup(values map[string]string) func(string) string {
	return func(key string) string { return values[key] }
}

func TestCloudAgentFlagsDefaultDisabled(t *testing.T) {
	flags, err := cloudAgentFlagsFromEnv(envLookup(nil))
	if err != nil {
		t.Fatalf("cloudAgentFlagsFromEnv: %v", err)
	}
	if flags.Legacy || flags.Dialog {
		t.Fatalf("flags = %+v, want both disabled by default", flags)
	}
}

func TestCloudAgentFlagsLegacyEnablesBoth(t *testing.T) {
	for _, value := range []string{"true", "1"} {
		flags, err := cloudAgentFlagsFromEnv(envLookup(map[string]string{
			"DEOS_CLOUD_AGENT_ENABLED": value,
		}))
		if err != nil {
			t.Fatalf("cloudAgentFlagsFromEnv(%q): %v", value, err)
		}
		if !flags.Legacy || !flags.Dialog {
			t.Fatalf("flags = %+v for legacy=%q, want both enabled", flags, value)
		}
	}
}

func TestCloudAgentFlagsDialogOnly(t *testing.T) {
	flags, err := cloudAgentFlagsFromEnv(envLookup(map[string]string{
		"DEOS_CLOUD_AGENT_ENABLED":        "false",
		"DEOS_CLOUD_AGENT_DIALOG_ENABLED": "true",
	}))
	if err != nil {
		t.Fatalf("cloudAgentFlagsFromEnv: %v", err)
	}
	if flags.Legacy || !flags.Dialog {
		t.Fatalf("flags = %+v, want dialog only", flags)
	}
}

func TestCloudAgentFlagsRejectInvalidBooleans(t *testing.T) {
	for _, key := range []string{"DEOS_CLOUD_AGENT_ENABLED", "DEOS_CLOUD_AGENT_DIALOG_ENABLED"} {
		_, err := cloudAgentFlagsFromEnv(envLookup(map[string]string{key: "yes please"}))
		if err == nil || !strings.Contains(err.Error(), key) {
			t.Fatalf("error = %v for %s, want boolean validation", err, key)
		}
	}
}
