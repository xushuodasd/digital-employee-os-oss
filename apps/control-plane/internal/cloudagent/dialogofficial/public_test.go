package dialogofficial

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const (
	publicLocalOrg   = "local-org-1"
	publicLocalOwner = "local-user-1"
	publicRemoteOrg  = "remote-org-1"
	publicRemoteUser = "remote-user-1"

	publicRefreshOld = "refresh-token-old-012345678901234567890123"
	publicRefreshNew = "refresh-token-new-012345678901234567890123"

	publicModelsPath   = "/v1/orgs/" + publicRemoteOrg + "/qiyao/models"
	publicInvocations  = "/v1/orgs/" + publicRemoteOrg + "/qiyao/model-invocations"
	publicTokenPath    = "/v1/auth/desktop/token"
	publicTokenSettled = "official dialog invocation settled"
)

var publicNow = time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)

type publicRequest struct {
	method string
	path   string
	header http.Header
	body   []byte
}

type publicCapture struct {
	mu       sync.Mutex
	requests []publicRequest
}

func (c *publicCapture) add(r *http.Request) {
	var body []byte
	if r.Body != nil {
		body, _ = io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(body))
	}
	c.mu.Lock()
	c.requests = append(c.requests, publicRequest{
		method: r.Method,
		path:   r.URL.Path,
		header: r.Header.Clone(),
		body:   body,
	})
	c.mu.Unlock()
}

func (c *publicCapture) snapshot() []publicRequest {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]publicRequest(nil), c.requests...)
}

func (c *publicCapture) count(path string) int {
	total := 0
	for _, request := range c.snapshot() {
		if request.path == path {
			total++
		}
	}
	return total
}

func (c *publicCapture) all(path string) []publicRequest {
	found := make([]publicRequest, 0)
	for _, request := range c.snapshot() {
		if request.path == path {
			found = append(found, request)
		}
	}
	return found
}

func fakeAccessToken(t *testing.T, subject, org string) string {
	t.Helper()
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	payload, err := json.Marshal(map[string]string{"sub": subject, "org": org})
	if err != nil {
		t.Fatalf("marshal token claims: %v", err)
	}
	return header + "." + base64.RawURLEncoding.EncodeToString(payload) + ".signature"
}

func publicAccountBinding(
	origin, accessToken, refreshToken string, expiresAt time.Time,
) accountBinding {
	return accountBinding{
		Origin:       origin,
		LocalOrgID:   publicLocalOrg,
		LocalOwnerID: publicLocalOwner,
		RemoteOrgID:  publicRemoteOrg,
		RemoteUserID: publicRemoteUser,
		AccessToken:  accessToken,
		RefreshToken: refreshToken,
		ExpiresAt:    expiresAt,
	}
}

func writePublicAccount(t *testing.T, binding accountBinding) string {
	t.Helper()
	raw, err := json.Marshal(binding)
	if err != nil {
		t.Fatalf("marshal binding: %v", err)
	}
	path := filepath.Join(t.TempDir(), "qiyao-account.json")
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("write binding: %v", err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatalf("chmod binding: %v", err)
	}
	return path
}

func readPublicAccount(t *testing.T, path string) accountBinding {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read binding: %v", err)
	}
	var binding accountBinding
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&binding); err != nil {
		t.Fatalf("decode binding: %v", err)
	}
	return binding
}

func publicTokenJSONFor(
	t *testing.T, accessToken, refreshToken, userID, orgID string, expiresAt time.Time,
) string {
	t.Helper()
	var response tokenResponse
	response.Token = accessToken
	response.ExpiresAt = expiresAt
	response.RefreshToken = refreshToken
	response.User.ID = userID
	response.User.OrgID = orgID
	raw, err := json.Marshal(response)
	if err != nil {
		t.Fatalf("marshal token response: %v", err)
	}
	return string(raw)
}

func publicTokenJSON(t *testing.T, accessToken, refreshToken string, expiresAt time.Time) string {
	return publicTokenJSONFor(t, accessToken, refreshToken, publicRemoteUser, publicRemoteOrg, expiresAt)
}

func newPublicTestClient(
	t *testing.T, server *httptest.Server, path string, logger *slog.Logger,
) *PublicClient {
	t.Helper()
	client, err := newPublic(path, "", logger, server.Client(), func() time.Time { return publicNow })
	if err != nil {
		t.Fatalf("newPublic: %v", err)
	}
	return client
}

func TestPublicCompleteUsesScopedBindingAndPublicContract(t *testing.T) {
	accessToken := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	var logs bytes.Buffer
	capture := &publicCapture{}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capture.add(r)
		switch r.URL.Path {
		case publicModelsPath:
			writeJSONResponse(w, http.StatusOK, catalogJSON)
		case publicInvocations:
			writeJSONResponse(w, http.StatusOK, chatReply(testReplyText))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	path := writePublicAccount(t,
		publicAccountBinding(server.URL, accessToken, publicRefreshOld, publicNow.Add(time.Hour)))
	client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(&logs, nil)))

	content, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 1,
		[]Message{{Role: "user", Content: testMessageText}})
	if err != nil {
		t.Fatalf("Complete: %v", err)
	}
	if content != testReplyText {
		t.Fatalf("content = %q, want %q", content, testReplyText)
	}

	requests := capture.snapshot()
	if len(requests) != 2 {
		t.Fatalf("public requests = %d, want catalog and invocation", len(requests))
	}
	discovery, invocation := requests[0], requests[1]
	if discovery.method != http.MethodGet || discovery.path != publicModelsPath {
		t.Fatalf("catalog request = %s %s", discovery.method, discovery.path)
	}
	if invocation.method != http.MethodPost || invocation.path != publicInvocations {
		t.Fatalf("invocation request = %s %s", invocation.method, invocation.path)
	}
	for _, request := range requests {
		if got := request.header.Get("Authorization"); got != "Bearer "+accessToken {
			t.Fatalf("Authorization = %q, want the bound bearer token", got)
		}
		for _, header := range []string{"X-Internal-Token", "X-Tenant-ID", "X-Subject-ID"} {
			if request.header.Get(header) != "" {
				t.Fatalf("public request carried local internal header %s", header)
			}
		}
		for name, values := range request.header {
			for _, value := range values {
				if strings.Contains(value, testToken) {
					t.Fatalf("internal token leaked into header %s", name)
				}
			}
		}
		if strings.Contains(request.path, accessToken) || strings.Contains(string(request.body), accessToken) {
			t.Fatal("access token leaked into the request URL or body")
		}
	}
	if discovery.header.Get("Idempotency-Key") != "" {
		t.Fatal("catalog discovery unexpectedly sent an Idempotency-Key")
	}
	key := invocation.header.Get("Idempotency-Key")
	if !identityPattern.MatchString(key) {
		t.Fatalf("Idempotency-Key = %q is not a valid stable key", key)
	}
	if invocation.header.Get("Content-Type") != "application/json" {
		t.Fatalf("Content-Type = %q", invocation.header.Get("Content-Type"))
	}
	var sent sentInvocation
	if err := json.Unmarshal(invocation.body, &sent); err != nil {
		t.Fatalf("decode invocation body: %v (%s)", err, invocation.body)
	}
	if sent.Model != defaultDialogID {
		t.Fatalf("model = %q, want the catalog default %q", sent.Model, defaultDialogID)
	}
	if sent.Capability != "chat" || sent.Stream {
		t.Fatalf("capability = %q stream = %v, want chat and false", sent.Capability, sent.Stream)
	}
	if sent.Input.MaxTokens != 512 {
		t.Fatalf("max_tokens = %d, want the catalog output cap 512", sent.Input.MaxTokens)
	}
	if len(sent.Input.Messages) != 1 || sent.Input.Messages[0].Role != "user" ||
		sent.Input.Messages[0].Content != testMessageText {
		t.Fatalf("messages = %#v", sent.Input.Messages)
	}

	// A different local owner must fail closed before any fetch or send.
	before := len(capture.snapshot())
	content, err = client.Complete(context.Background(), publicLocalOrg, "other-owner", "run-2", 1,
		[]Message{{Role: "user", Content: testMessageText}})
	if content != "" {
		t.Fatalf("content = %q, want empty on a scoped binding rejection", content)
	}
	requireCode(t, err, CodeInvalidConfig)
	if after := len(capture.snapshot()); after != before {
		t.Fatalf("scoped rejection reached the public origin: %d -> %d requests", before, after)
	}

	lines := strings.Split(strings.TrimSpace(logs.String()), "\n")
	if len(lines) != 1 {
		t.Fatalf("log lines = %d, want one settlement line: %s", len(lines), logs.String())
	}
	var entry map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &entry); err != nil {
		t.Fatalf("decode settlement log: %v (%s)", err, lines[0])
	}
	if entry["msg"] != publicTokenSettled || entry["model"] != defaultDialogID {
		t.Fatalf("settlement log = %s", lines[0])
	}
	if entry["points_micros"] != float64(10000) || entry["points_settled"] != true {
		t.Fatalf("settlement log did not carry the real points: %s", lines[0])
	}
	for _, secret := range []string{testMessageText, testReplyText, accessToken, publicRefreshOld} {
		if strings.Contains(logs.String(), secret) {
			t.Fatalf("settlement log leaked %q: %s", secret, logs.String())
		}
	}
}

func TestPublicConfiguredModelOverride(t *testing.T) {
	accessToken := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	capture := &publicCapture{}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capture.add(r)
		switch r.URL.Path {
		case publicModelsPath:
			writeJSONResponse(w, http.StatusOK, catalogJSON)
		case publicInvocations:
			writeJSONResponse(w, http.StatusOK, chatReply(testReplyText))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	path := writePublicAccount(t,
		publicAccountBinding(server.URL, accessToken, publicRefreshOld, publicNow.Add(time.Hour)))
	client, err := newPublic(path, configuredDialog, slog.New(slog.NewJSONHandler(io.Discard, nil)),
		server.Client(), func() time.Time { return publicNow })
	if err != nil {
		t.Fatalf("newPublic: %v", err)
	}
	if _, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 1,
		[]Message{{Role: "user", Content: testMessageText}}); err != nil {
		t.Fatalf("Complete: %v", err)
	}
	invocations := capture.all(publicInvocations)
	if len(invocations) != 1 {
		t.Fatalf("invocation calls = %d, want one", len(invocations))
	}
	var sent sentInvocation
	if err := json.Unmarshal(invocations[0].body, &sent); err != nil {
		t.Fatalf("decode invocation body: %v", err)
	}
	if sent.Model != configuredDialog {
		t.Fatalf("model = %q, want the configured override %q", sent.Model, configuredDialog)
	}
	if sent.Input.MaxTokens != 2048 {
		t.Fatalf("max_tokens = %d, want the configured model's catalog cap of 2048", sent.Input.MaxTokens)
	}
}

func TestPublicAcceptsCompletedInvocationEnvelope(t *testing.T) {
	accessToken := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	var logs bytes.Buffer
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case publicModelsPath:
			writeJSONResponse(w, http.StatusOK, catalogJSON)
		case publicInvocations:
			envelope, err := json.Marshal(map[string]any{
				"id":         "inv-1",
				"model":      defaultDialogID,
				"capability": "chat",
				"status":     "completed",
				"result":     json.RawMessage(chatReply(testReplyText)),
			})
			if err != nil {
				t.Errorf("marshal envelope: %v", err)
				http.Error(w, "encode", http.StatusInternalServerError)
				return
			}
			writeJSONResponse(w, http.StatusOK, string(envelope))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	path := writePublicAccount(t,
		publicAccountBinding(server.URL, accessToken, publicRefreshOld, publicNow.Add(time.Hour)))
	client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(&logs, nil)))
	content, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 1,
		[]Message{{Role: "user", Content: testMessageText}})
	if err != nil {
		t.Fatalf("Complete: %v", err)
	}
	if content != testReplyText {
		t.Fatalf("content = %q, want %q", content, testReplyText)
	}
	if strings.Contains(logs.String(), testMessageText) || strings.Contains(logs.String(), testReplyText) {
		t.Fatalf("envelope settlement log leaked content: %s", logs.String())
	}
	if !strings.Contains(logs.String(), `"points_micros":10000`) {
		t.Fatalf("envelope settlement log lost the real points: %s", logs.String())
	}
}

func TestPublicRejectsInvalidBindingBeforeNetwork(t *testing.T) {
	accessToken := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	base := publicAccountBinding("https://qiyao.example.test", accessToken, publicRefreshOld,
		publicNow.Add(time.Hour))
	mutate := func(change func(*accountBinding)) accountBinding {
		binding := base
		change(&binding)
		return binding
	}
	tests := []struct {
		name    string
		binding accountBinding
	}{
		{
			name:    "http origin",
			binding: mutate(func(b *accountBinding) { b.Origin = "http://qiyao.example.test" }),
		},
		{
			name:    "credentials in origin",
			binding: mutate(func(b *accountBinding) { b.Origin = "https://user:pass@qiyao.example.test" }),
		},
		{
			name:    "path in origin",
			binding: mutate(func(b *accountBinding) { b.Origin = "https://qiyao.example.test/v1" }),
		},
		{
			name:    "query in origin",
			binding: mutate(func(b *accountBinding) { b.Origin = "https://qiyao.example.test?token=secret" }),
		},
		{
			name:    "scoped local owner",
			binding: mutate(func(b *accountBinding) { b.LocalOwnerID = "../other-owner" }),
		},
		{
			name: "remote access token mismatch",
			binding: mutate(func(b *accountBinding) {
				b.AccessToken = fakeAccessToken(t, publicRemoteUser, "other-remote-org")
			}),
		},
		{
			name:    "missing refresh token",
			binding: mutate(func(b *accountBinding) { b.RefreshToken = "" }),
		},
		{
			name:    "zero expiry",
			binding: mutate(func(b *accountBinding) { b.ExpiresAt = time.Time{} }),
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var hits atomic.Int32
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hits.Add(1)
				http.NotFound(w, r)
			}))
			defer server.Close()

			binding := test.binding
			if binding.Origin == base.Origin {
				binding.Origin = server.URL
			}
			path := writePublicAccount(t, binding)
			client, err := newPublic(path, "", nil, server.Client(), func() time.Time { return publicNow })
			if err == nil || client != nil {
				t.Fatalf("newPublic = (%v, %v), want a binding rejection", client, err)
			}
			requireCode(t, err, CodeInvalidConfig)
			if hits.Load() != 0 {
				t.Fatalf("invalid binding reached the network %d times", hits.Load())
			}
		})
	}
}

func TestPublicRejectsRelativeAccountFile(t *testing.T) {
	client, err := newPublic("qiyao-account.json", "", nil, nil, nil)
	if err == nil || client != nil {
		t.Fatalf("newPublic = (%v, %v), want a relative-path rejection", client, err)
	}
	requireCode(t, err, CodeInvalidConfig)
}

func TestPublicRejectsUnknownBindingFields(t *testing.T) {
	accessToken := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	raw, err := json.Marshal(publicAccountBinding("https://qiyao.example.test", accessToken,
		publicRefreshOld, publicNow.Add(time.Hour)))
	if err != nil {
		t.Fatalf("marshal binding: %v", err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatalf("decode binding fields: %v", err)
	}
	fields["extra"] = true
	raw, err = json.Marshal(fields)
	if err != nil {
		t.Fatalf("marshal extended binding: %v", err)
	}
	path := filepath.Join(t.TempDir(), "qiyao-account.json")
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("write binding: %v", err)
	}
	client, err := newPublic(path, "", nil, nil, nil)
	if err == nil || client != nil {
		t.Fatalf("newPublic = (%v, %v), want a strict JSON rejection", client, err)
	}
	requireCode(t, err, CodeInvalidConfig)
}

func TestPublicRejectsWideBindingFileMode(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows does not expose Unix permission bits")
	}
	accessToken := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	path := writePublicAccount(t,
		publicAccountBinding("https://qiyao.example.test", accessToken, publicRefreshOld, publicNow.Add(time.Hour)))
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatalf("chmod binding: %v", err)
	}
	client, err := newPublic(path, "", nil, nil, nil)
	if err == nil || client != nil {
		t.Fatalf("newPublic = (%v, %v), want an owner-only mode rejection", client, err)
	}
	requireCode(t, err, CodeInvalidConfig)
}

func TestPublicRefreshesExpiredCredentialAndPersistsRotation(t *testing.T) {
	oldAccess := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	newAccess := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	capture := &publicCapture{}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capture.add(r)
		switch r.URL.Path {
		case publicTokenPath:
			var body struct {
				ClientID     string `json:"client_id"`
				GrantType    string `json:"grant_type"`
				RefreshToken string `json:"refresh_token"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				writeJSONResponse(w, http.StatusBadRequest, `{"code":"invalid_request"}`)
				return
			}
			if body.ClientID != desktopClientID || body.GrantType != refreshGrantType ||
				body.RefreshToken != publicRefreshOld {
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			writeJSONResponse(w, http.StatusOK,
				publicTokenJSON(t, newAccess, publicRefreshNew, publicNow.Add(time.Hour)))
		case publicModelsPath:
			if r.Header.Get("Authorization") != "Bearer "+newAccess {
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			writeJSONResponse(w, http.StatusOK, catalogJSON)
		case publicInvocations:
			if r.Header.Get("Authorization") != "Bearer "+newAccess {
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			writeJSONResponse(w, http.StatusOK, chatReply(testReplyText))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	path := writePublicAccount(t,
		publicAccountBinding(server.URL, oldAccess, publicRefreshOld, publicNow.Add(-time.Minute)))
	client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(io.Discard, nil)))

	content, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 1,
		[]Message{{Role: "user", Content: testMessageText}})
	if err != nil {
		t.Fatalf("Complete: %v", err)
	}
	if content != testReplyText {
		t.Fatalf("content = %q, want %q", content, testReplyText)
	}
	if tokenCalls := capture.count(publicTokenPath); tokenCalls != 1 {
		t.Fatalf("refresh calls = %d, want exactly one", tokenCalls)
	}
	refresh := capture.all(publicTokenPath)[0]
	if refresh.method != http.MethodPost {
		t.Fatalf("refresh method = %q, want POST", refresh.method)
	}
	if refresh.header.Get("Authorization") != "" {
		t.Fatal("refresh grant carried an Authorization header")
	}
	for _, header := range []string{"X-Internal-Token", "X-Tenant-ID", "X-Subject-ID"} {
		if refresh.header.Get(header) != "" {
			t.Fatalf("refresh grant carried local internal header %s", header)
		}
	}
	var grant struct {
		ClientID     string `json:"client_id"`
		GrantType    string `json:"grant_type"`
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.Unmarshal(refresh.body, &grant); err != nil {
		t.Fatalf("decode refresh grant: %v", err)
	}
	if grant.ClientID != desktopClientID || grant.GrantType != refreshGrantType ||
		grant.RefreshToken != publicRefreshOld {
		t.Fatalf("refresh grant = %#v", grant)
	}
	for _, request := range append(capture.all(publicModelsPath), capture.all(publicInvocations)...) {
		if request.header.Get("Authorization") != "Bearer "+newAccess {
			t.Fatal("model request did not use the rotated access token")
		}
	}

	persisted := readPublicAccount(t, path)
	if persisted.AccessToken != newAccess || persisted.RefreshToken != publicRefreshNew {
		t.Fatal("rotated credential pair was not persisted")
	}
	if !persisted.ExpiresAt.Equal(publicNow.Add(time.Hour)) {
		t.Fatalf("persisted expiresAt = %s, want the refreshed expiry", persisted.ExpiresAt)
	}
	if persisted.Origin != server.URL || persisted.LocalOrgID != publicLocalOrg ||
		persisted.LocalOwnerID != publicLocalOwner || persisted.RemoteOrgID != publicRemoteOrg ||
		persisted.RemoteUserID != publicRemoteUser {
		t.Fatalf("persisted binding changed scope: %#v", persisted)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatalf("stat binding: %v", err)
		}
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("binding mode = %04o, want 0600", info.Mode().Perm())
		}
	}

	// A second turn reuses the unexpired rotated token without another refresh.
	if _, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 2,
		[]Message{{Role: "user", Content: testMessageText}}); err != nil {
		t.Fatalf("second Complete: %v", err)
	}
	if tokenCalls := capture.count(publicTokenPath); tokenCalls != 1 {
		t.Fatalf("refresh calls after cached token = %d, want one", tokenCalls)
	}
}

func TestPublicRefreshesOnceAfterUnauthorizedCatalog(t *testing.T) {
	oldAccess := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	newAccess := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	var tokenCalls, catalogCalls, invocationCalls atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case publicTokenPath:
			tokenCalls.Add(1)
			writeJSONResponse(w, http.StatusOK,
				publicTokenJSON(t, newAccess, publicRefreshNew, publicNow.Add(time.Hour)))
		case publicModelsPath:
			if catalogCalls.Add(1) == 1 {
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			if r.Header.Get("Authorization") != "Bearer "+newAccess {
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			writeJSONResponse(w, http.StatusOK, catalogJSON)
		case publicInvocations:
			invocationCalls.Add(1)
			if r.Header.Get("Authorization") != "Bearer "+newAccess {
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			writeJSONResponse(w, http.StatusOK, chatReply(testReplyText))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	path := writePublicAccount(t,
		publicAccountBinding(server.URL, oldAccess, publicRefreshOld, publicNow.Add(time.Hour)))
	client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(io.Discard, nil)))

	content, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 1,
		[]Message{{Role: "user", Content: testMessageText}})
	if err != nil {
		t.Fatalf("Complete: %v", err)
	}
	if content != testReplyText {
		t.Fatalf("content = %q, want %q", content, testReplyText)
	}
	if tokenCalls.Load() != 1 || catalogCalls.Load() != 2 || invocationCalls.Load() != 1 {
		t.Fatalf("calls = token:%d catalog:%d invocation:%d, want 1/2/1",
			tokenCalls.Load(), catalogCalls.Load(), invocationCalls.Load())
	}
	if persisted := readPublicAccount(t, path); persisted.AccessToken != newAccess {
		t.Fatal("401 rotation was not persisted")
	}
}

func TestPublicRefreshesOnceAfterUnauthorizedInvocation(t *testing.T) {
	oldAccess := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	newAccess := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	capture := &publicCapture{}
	var tokenCalls atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capture.add(r)
		switch r.URL.Path {
		case publicTokenPath:
			tokenCalls.Add(1)
			writeJSONResponse(w, http.StatusOK,
				publicTokenJSON(t, newAccess, publicRefreshNew, publicNow.Add(time.Hour)))
		case publicModelsPath:
			if r.Header.Get("Authorization") != "Bearer "+oldAccess {
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			writeJSONResponse(w, http.StatusOK, catalogJSON)
		case publicInvocations:
			if len(capture.all(publicInvocations)) == 1 {
				// The first paid attempt is rejected before settlement.
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			if r.Header.Get("Authorization") != "Bearer "+newAccess {
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			writeJSONResponse(w, http.StatusOK, chatReply(testReplyText))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	path := writePublicAccount(t,
		publicAccountBinding(server.URL, oldAccess, publicRefreshOld, publicNow.Add(time.Hour)))
	client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(io.Discard, nil)))

	content, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 1,
		[]Message{{Role: "user", Content: testMessageText}})
	if err != nil {
		t.Fatalf("Complete: %v", err)
	}
	if content != testReplyText {
		t.Fatalf("content = %q, want %q", content, testReplyText)
	}
	if tokenCalls.Load() != 1 {
		t.Fatalf("refresh calls = %d, want one", tokenCalls.Load())
	}
	invocations := capture.all(publicInvocations)
	if len(invocations) != 2 {
		t.Fatalf("invocation calls = %d, want one 401 and one retry", len(invocations))
	}
	if invocations[0].header.Get("Idempotency-Key") != invocations[1].header.Get("Idempotency-Key") {
		t.Fatal("401 retry changed the Idempotency-Key")
	}
	if invocations[1].header.Get("Authorization") != "Bearer "+newAccess {
		t.Fatal("401 retry did not use the rotated access token")
	}
}

func TestPublicDeniesRedirects(t *testing.T) {
	t.Run("catalog redirect", func(t *testing.T) {
		var externalHits atomic.Int32
		external := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			externalHits.Add(1)
			writeJSONResponse(w, http.StatusOK, catalogJSON)
		}))
		defer external.Close()

		accessToken := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == publicModelsPath {
				w.Header().Set("Location", external.URL+publicModelsPath)
				w.WriteHeader(http.StatusTemporaryRedirect)
				return
			}
			http.NotFound(w, r)
		}))
		defer server.Close()

		path := writePublicAccount(t,
			publicAccountBinding(server.URL, accessToken, publicRefreshOld, publicNow.Add(time.Hour)))
		client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(io.Discard, nil)))
		content, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 1,
			[]Message{{Role: "user", Content: testMessageText}})
		if content != "" {
			t.Fatalf("content = %q, want empty on redirect", content)
		}
		requireCode(t, err, CodeRedirectDenied)
		if externalHits.Load() != 0 {
			t.Fatal("redirect target was contacted")
		}
	})

	t.Run("refresh redirect", func(t *testing.T) {
		var externalHits atomic.Int32
		external := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			externalHits.Add(1)
			writeJSONResponse(w, http.StatusOK, "{}")
		}))
		defer external.Close()

		accessToken := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == publicTokenPath {
				w.Header().Set("Location", external.URL+publicTokenPath)
				w.WriteHeader(http.StatusFound)
				return
			}
			http.NotFound(w, r)
		}))
		defer server.Close()

		path := writePublicAccount(t,
			publicAccountBinding(server.URL, accessToken, publicRefreshOld, publicNow.Add(-time.Minute)))
		client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(io.Discard, nil)))
		content, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 1,
			[]Message{{Role: "user", Content: testMessageText}})
		if content != "" {
			t.Fatalf("content = %q, want empty on redirect", content)
		}
		requireCode(t, err, CodeRedirectDenied)
		if externalHits.Load() != 0 {
			t.Fatal("refresh redirect target was contacted")
		}
	})
}

func TestPublicRefreshSerializedAcrossConcurrentCalls(t *testing.T) {
	oldAccess := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	newAccess := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	capture := &publicCapture{}
	var tokenCalls atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capture.add(r)
		switch r.URL.Path {
		case publicTokenPath:
			tokenCalls.Add(1)
			time.Sleep(20 * time.Millisecond)
			writeJSONResponse(w, http.StatusOK,
				publicTokenJSON(t, newAccess, publicRefreshNew, publicNow.Add(time.Hour)))
		case publicModelsPath:
			if r.Header.Get("Authorization") != "Bearer "+newAccess {
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			writeJSONResponse(w, http.StatusOK, catalogJSON)
		case publicInvocations:
			if r.Header.Get("Authorization") != "Bearer "+newAccess {
				writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
				return
			}
			writeJSONResponse(w, http.StatusOK, chatReply(testReplyText))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	path := writePublicAccount(t,
		publicAccountBinding(server.URL, oldAccess, publicRefreshOld, publicNow.Add(-time.Minute)))
	client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(io.Discard, nil)))

	const calls = 8
	var workers sync.WaitGroup
	errs := make(chan error, calls)
	for i := 0; i < calls; i++ {
		workers.Add(1)
		go func(index int) {
			defer workers.Done()
			_, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner,
				fmt.Sprintf("run-%d", index), 1,
				[]Message{{Role: "user", Content: testMessageText}})
			errs <- err
		}(i)
	}
	workers.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent Complete: %v", err)
		}
	}
	if tokenCalls.Load() != 1 {
		t.Fatalf("refresh calls = %d, want one serialized rotation", tokenCalls.Load())
	}
	if got := capture.count(publicModelsPath); got != calls {
		t.Fatalf("catalog calls = %d, want %d", got, calls)
	}
	if got := capture.count(publicInvocations); got != calls {
		t.Fatalf("invocation calls = %d, want %d", got, calls)
	}
}

func TestPublicRejectsRefreshIdentityMismatch(t *testing.T) {
	t.Run("mismatched remote identity", func(t *testing.T) {
		oldAccess := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
		mismatched := fakeAccessToken(t, publicRemoteUser, "other-remote-org")
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != publicTokenPath {
				http.NotFound(w, r)
				return
			}
			writeJSONResponse(w, http.StatusOK, publicTokenJSONFor(t, mismatched, publicRefreshNew,
				publicRemoteUser, "other-remote-org", publicNow.Add(time.Hour)))
		}))
		defer server.Close()

		path := writePublicAccount(t,
			publicAccountBinding(server.URL, oldAccess, publicRefreshOld, publicNow.Add(-time.Minute)))
		client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(io.Discard, nil)))
		content, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 1,
			[]Message{{Role: "user", Content: testMessageText}})
		if content != "" {
			t.Fatalf("content = %q, want empty on identity mismatch", content)
		}
		requireCode(t, err, CodeForbidden)
		persisted := readPublicAccount(t, path)
		if persisted.AccessToken != oldAccess || persisted.RefreshToken != publicRefreshOld {
			t.Fatal("rejected refresh changed the persisted credential")
		}
	})

	t.Run("rejected refresh", func(t *testing.T) {
		oldAccess := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != publicTokenPath {
				http.NotFound(w, r)
				return
			}
			writeJSONResponse(w, http.StatusUnauthorized, `{"code":"unauthorized"}`)
		}))
		defer server.Close()

		path := writePublicAccount(t,
			publicAccountBinding(server.URL, oldAccess, publicRefreshOld, publicNow.Add(-time.Minute)))
		client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(io.Discard, nil)))
		content, err := client.Complete(context.Background(), publicLocalOrg, publicLocalOwner, "run-1", 1,
			[]Message{{Role: "user", Content: testMessageText}})
		if content != "" {
			t.Fatalf("content = %q, want empty on rejected refresh", content)
		}
		requireCode(t, err, CodeUnauthorized)
	})
}
