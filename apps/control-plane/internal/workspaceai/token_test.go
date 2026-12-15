package workspaceai

import (
	"encoding/base64"
	"strings"
	"testing"
)

func testMasterKey() string {
	return base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
}

func TestGenerateAndHashToken(t *testing.T) {
	plain, hash, prefix, err := GenerateToken()
	if err != nil || !strings.HasPrefix(plain, TokenPrefix) || len(prefix) != 12 {
		t.Fatalf("GenerateToken() = %q %q %q %v", plain, hash, prefix, err)
	}
	if hash != HashToken(plain) || hash == plain {
		t.Fatalf("hash mismatch")
	}
}

func TestGenerateTokenShape(t *testing.T) {
	plain, hash, prefix, err := GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken() error = %v", err)
	}
	// dwk_ 前缀加 32 字节 base64url 编码后固定为 47 个字符；哈希为 SHA-256 十六进制。
	if len(plain) != len(TokenPrefix)+43 {
		t.Fatalf("token length = %d, want %d", len(plain), len(TokenPrefix)+43)
	}
	if prefix != TokenPrefixOf(plain) || prefix != plain[:12] {
		t.Fatalf("prefix = %q, want %q", prefix, plain[:12])
	}
	if len(hash) != 64 {
		t.Fatalf("hash length = %d, want 64", len(hash))
	}
	if plain == hash {
		t.Fatalf("hash must differ from plaintext")
	}

	other, _, _, err := GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken() error = %v", err)
	}
	if other == plain {
		t.Fatalf("GenerateToken() returned duplicate tokens")
	}
}

func TestHashTokenStable(t *testing.T) {
	plaintext := TokenPrefix + "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"
	first := HashToken(plaintext)
	if first != HashToken(plaintext) {
		t.Fatalf("HashToken is not stable")
	}
	if first == plaintext {
		t.Fatalf("HashToken must not return the plaintext")
	}
}

func TestTokenPrefixOf(t *testing.T) {
	plaintext := TokenPrefix + "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"
	if got := TokenPrefixOf(plaintext); got != plaintext[:12] {
		t.Fatalf("TokenPrefixOf() = %q, want %q", got, plaintext[:12])
	}
	if got := TokenPrefixOf("short"); got != "short" {
		t.Fatalf("TokenPrefixOf(short) = %q, want %q", got, "short")
	}
	if got := TokenPrefixOf(""); got != "" {
		t.Fatalf("TokenPrefixOf(empty) = %q, want empty", got)
	}
}

func TestSealOpenRoundTrip(t *testing.T) {
	sealer, err := NewSealer(testMasterKey())
	if err != nil {
		t.Fatalf("NewSealer() error = %v", err)
	}

	plaintext := TokenPrefix + "roundtrip-token-value"
	sealed, err := sealer.Seal(plaintext)
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}
	if sealed == plaintext || strings.Contains(sealed, plaintext) {
		t.Fatalf("Seal() must not expose plaintext")
	}

	opened, err := sealer.Open(sealed)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if opened != plaintext {
		t.Fatalf("Open() = %q, want %q", opened, plaintext)
	}

	again, err := sealer.Seal(plaintext)
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}
	if again == sealed {
		t.Fatalf("Seal() must use a fresh nonce")
	}
}

func TestSealOpenEmptyPlaintext(t *testing.T) {
	sealer, err := NewSealer(testMasterKey())
	if err != nil {
		t.Fatalf("NewSealer() error = %v", err)
	}
	sealed, err := sealer.Seal("")
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}
	opened, err := sealer.Open(sealed)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if opened != "" {
		t.Fatalf("Open() = %q, want empty", opened)
	}
}

func TestNewSealerRejectsInvalidMasterKey(t *testing.T) {
	tests := []struct {
		name string
		key  string
	}{
		{name: "bad base64", key: "not-valid-base64!!"},
		{name: "too short", key: base64.StdEncoding.EncodeToString([]byte("0123456789abcdef"))},
		{name: "too long", key: base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdefX"))},
		{name: "empty", key: ""},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if _, err := NewSealer(test.key); err == nil {
				t.Fatalf("NewSealer(%q) error = nil, want error", test.key)
			}
		})
	}
}

func TestOpenRejectsInvalidCiphertext(t *testing.T) {
	sealer, err := NewSealer(testMasterKey())
	if err != nil {
		t.Fatalf("NewSealer() error = %v", err)
	}

	sealed, err := sealer.Seal("tamper-target")
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	t.Run("empty", func(t *testing.T) {
		if _, err := sealer.Open(""); err == nil {
			t.Fatalf("Open(empty) error = nil, want error")
		}
	})

	t.Run("bad base64", func(t *testing.T) {
		if _, err := sealer.Open("not-valid-base64!!"); err == nil {
			t.Fatalf("Open(bad base64) error = nil, want error")
		}
	})

	t.Run("short", func(t *testing.T) {
		short := base64.RawURLEncoding.EncodeToString([]byte("short"))
		if _, err := sealer.Open(short); err == nil {
			t.Fatalf("Open(short) error = nil, want error")
		}
	})

	t.Run("tampered", func(t *testing.T) {
		blob, err := base64.RawURLEncoding.DecodeString(sealed)
		if err != nil {
			t.Fatalf("decode sealed value: %v", err)
		}
		blob[len(blob)-1] ^= 0xff
		tampered := base64.RawURLEncoding.EncodeToString(blob)
		if _, err := sealer.Open(tampered); err == nil {
			t.Fatalf("Open(tampered) error = nil, want error")
		}
	})
}

func TestOpenRejectsWrongKey(t *testing.T) {
	first, err := NewSealer(testMasterKey())
	if err != nil {
		t.Fatalf("NewSealer() error = %v", err)
	}
	second, err := NewSealer(base64.StdEncoding.EncodeToString([]byte("abcdef0123456789abcdef0123456789")))
	if err != nil {
		t.Fatalf("NewSealer() error = %v", err)
	}
	sealed, err := first.Seal("secret")
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}
	if _, err := second.Open(sealed); err == nil {
		t.Fatalf("Open() with wrong key error = nil, want error")
	}
}
