package workspaceai

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
)

// TokenPrefix 是工作区 AI 访问令牌的固定前缀。
const TokenPrefix = "dwk_"

const (
	tokenRandomBytes = 32
	tokenPrefixLen   = 12
	sealerKeyBytes   = 32
)

// GenerateToken 生成工作区 AI 访问令牌，返回原文、SHA-256 哈希和可展示前缀。
// 原文只在创建响应中出现一次，数据库仅保存哈希；原文仅供封存后注入容器使用。
func GenerateToken() (plaintext, hash, prefix string, err error) {
	buffer := make([]byte, tokenRandomBytes)
	if _, err := rand.Read(buffer); err != nil {
		return "", "", "", fmt.Errorf("generate workspace AI token: %w", err)
	}
	plaintext = TokenPrefix + base64.RawURLEncoding.EncodeToString(buffer)
	return plaintext, HashToken(plaintext), TokenPrefixOf(plaintext), nil
}

// HashToken 返回令牌原文的 SHA-256 十六进制哈希，用于存储与比对。
func HashToken(plaintext string) string {
	digest := sha256.Sum256([]byte(plaintext))
	return hex.EncodeToString(digest[:])
}

// TokenPrefixOf 返回令牌前 12 个字符（含 dwk_ 前缀），用于展示与审计。
func TokenPrefixOf(plaintext string) string {
	if len(plaintext) <= tokenPrefixLen {
		return plaintext
	}
	return plaintext[:tokenPrefixLen]
}

// Sealer 使用 AES-256-GCM 封存令牌原文，仅用于向容器注入时解封。
type Sealer struct {
	aead cipher.AEAD
}

// NewSealer 构造 Sealer；masterKey 必须是 base64.StdEncoding 编码的 32 字节密钥。
func NewSealer(masterKey string) (*Sealer, error) {
	key, err := base64.StdEncoding.DecodeString(masterKey)
	if err != nil {
		return nil, fmt.Errorf("decode workspace AI master key: %w", err)
	}
	if len(key) != sealerKeyBytes {
		return nil, fmt.Errorf("workspace AI master key must be %d bytes, got %d", sealerKeyBytes, len(key))
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("create workspace AI cipher: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("create workspace AI GCM: %w", err)
	}
	return &Sealer{aead: aead}, nil
}

// Seal 使用随机 nonce 封存令牌原文，返回 nonce 前置后整体 base64url 编码的密文。
func (s *Sealer) Seal(plaintext string) (string, error) {
	nonce := make([]byte, s.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", fmt.Errorf("generate workspace AI nonce: %w", err)
	}
	sealed := s.aead.Seal(nil, nonce, []byte(plaintext), nil)
	blob := make([]byte, 0, len(nonce)+len(sealed))
	blob = append(blob, nonce...)
	blob = append(blob, sealed...)
	return base64.RawURLEncoding.EncodeToString(blob), nil
}

// Open 解封 Seal 生成的密文，拒绝空、过短、编码错误或被篡改的输入。
func (s *Sealer) Open(ciphertext string) (string, error) {
	blob, err := base64.RawURLEncoding.DecodeString(ciphertext)
	if err != nil {
		return "", fmt.Errorf("decode workspace AI ciphertext: %w", err)
	}
	nonceSize := s.aead.NonceSize()
	if len(blob) < nonceSize+s.aead.Overhead() {
		return "", errors.New("workspace AI ciphertext too short")
	}
	nonce, sealed := blob[:nonceSize], blob[nonceSize:]
	plaintext, err := s.aead.Open(nil, nonce, sealed, nil)
	if err != nil {
		return "", fmt.Errorf("open workspace AI ciphertext: %w", err)
	}
	return string(plaintext), nil
}
