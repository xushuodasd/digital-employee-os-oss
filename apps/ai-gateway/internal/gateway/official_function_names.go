package gateway

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
)

var upstreamFunctionName = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

type functionAliases map[string]string

func (a functionAliases) register(name string) (string, error) {
	if name == "" {
		return "", invalidNative("upstream function name is required")
	}
	alias := name
	if !upstreamFunctionName.MatchString(name) {
		digest := sha256.Sum256([]byte(name))
		alias = "tool_" + hex.EncodeToString(digest[:24])
	}
	if previous, exists := a[alias]; exists && previous != name {
		return "", invalidNative("upstream function names collide")
	}
	a[alias] = name
	return alias, nil
}

func (a functionAliases) original(name string) string {
	if original, ok := a[name]; ok {
		return original
	}
	return name
}

func (a functionAliases) rewritesNames() bool {
	for alias, original := range a {
		if alias != original {
			return true
		}
	}
	return false
}

// Streaming providers can split a name between events. Wait while a current
// fragment is both an exact registered name and a prefix of another name.
func (a functionAliases) completeName(name string) bool {
	if _, ok := a[name]; !ok {
		return false
	}
	for alias := range a {
		if len(alias) > len(name) && strings.HasPrefix(alias, name) {
			return false
		}
	}
	return true
}
