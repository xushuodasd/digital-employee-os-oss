package httpapi

import (
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	webProxyDialTimeout    = 3 * time.Second
	webProxyHeaderTimeout  = 30 * time.Second
	webProxyIdleTimeout    = 60 * time.Second
	webProxyMaxRequestBody = 32 << 20
)

// webTransport dials tenant containers directly. Environment proxies are
// disabled because the only legitimate target is the address reported by the
// container runtime.
func (h *Handlers) webTransport() *http.Transport {
	h.webClientOnce.Do(func() {
		h.webClient = &http.Transport{
			Proxy: nil,
			DialContext: (&net.Dialer{
				Timeout:   webProxyDialTimeout,
				KeepAlive: 30 * time.Second,
			}).DialContext,
			ForceAttemptHTTP2:     false,
			MaxIdleConns:          32,
			MaxIdleConnsPerHost:   8,
			IdleConnTimeout:       webProxyIdleTimeout,
			ResponseHeaderTimeout: webProxyHeaderTimeout,
		}
	})
	return h.webClient
}

// workloadWeb proxies an authorised request to one registered port inside a
// running workspace container. The control plane has already enforced tenant,
// ownership, workspace state and port allowlisting; the node only resolves the
// container address for the given workload and streams the response.
func (h *Handlers) workloadWeb(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	orgID := r.URL.Query().Get("orgId")
	port, err := strconv.Atoi(r.PathValue("port"))
	if err != nil || port < 1024 || port > 65535 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"port must be between 1024 and 65535", traceIDFrom(r.Context()))
		return
	}
	state, err := h.manager.ResolveContainer(r.Context(), id, orgID)
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	clearUpgradeDeadlines(w, r)
	target := &url.URL{Scheme: "http", Host: net.JoinHostPort(state.Address, strconv.Itoa(port))}
	originalHost := r.Host
	originalProto := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto"))
	if originalProto != "http" && originalProto != "https" {
		originalProto = "http"
	}
	// The public path is /v1/workloads/{id}/web/{port}<app path>. The container
	// app must only see its own path.
	prefix := "/v1/workloads/" + url.PathEscape(id) + "/web/" + strconv.Itoa(port)
	if r.Body != nil {
		r.Body = http.MaxBytesReader(w, r.Body, webProxyMaxRequestBody)
	}

	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			if appPath := strings.TrimPrefix(pr.In.URL.Path, prefix); appPath != pr.In.URL.Path {
				if appPath == "" {
					appPath = "/"
				}
				pr.Out.URL.Path = appPath
				pr.Out.URL.RawPath = ""
			}
			pr.Out.Host = originalHost
			pr.SetXForwarded()
			// orgId is a node-to-control-plane parameter; tenant code must not
			// see it (and must not be able to spoof it back to the node).
			query := pr.Out.URL.Query()
			query.Del("orgId")
			pr.Out.URL.RawQuery = query.Encode()
			// The internal node token never reaches tenant-controlled code, and
			// platform cookies are not forwarded even if a caller forgets to
			// strip them.
			pr.Out.Header.Del("X-Deos-Internal-Token")
			pr.Out.Header.Del("Authorization")
			if cookie := stripPlatformCookies(pr.In.Header.Get("Cookie")); cookie != "" {
				pr.Out.Header.Set("Cookie", cookie)
			} else {
				pr.Out.Header.Del("Cookie")
			}
		},
		Transport:     h.webTransport(),
		FlushInterval: 100 * time.Millisecond,
		ModifyResponse: func(resp *http.Response) error {
			rewriteLocation(resp, target, originalHost, originalProto)
			sanitizeSetCookie(resp)
			if resp.Header.Get("X-Content-Type-Options") == "" {
				resp.Header.Set("X-Content-Type-Options", "nosniff")
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, req *http.Request, proxyErr error) {
			h.logger.Warn("workspace web proxy failed",
				"workload_id", id, "port", port, "err", proxyErr)
			writeError(w, http.StatusBadGateway, "WEB_APP_UNREACHABLE",
				"workspace web app did not respond", traceIDFrom(req.Context()))
		},
	}
	proxy.ServeHTTP(w, r)
}

// rewriteLocation keeps redirects on the public app origin. Tenant code often
// derives absolute URLs from the request Host, but some frameworks emit the
// container address they listened on.
func rewriteLocation(resp *http.Response, target *url.URL, host, proto string) {
	location := resp.Header.Get("Location")
	if location == "" {
		return
	}
	parsed, err := url.Parse(location)
	if err != nil || parsed.Host == "" {
		return
	}
	if parsed.Host != target.Host {
		return
	}
	parsed.Scheme = proto
	parsed.Host = host
	resp.Header.Set("Location", parsed.String())
}

// stripPlatformCookies removes platform-owned cookies from a Cookie header.
// Anything else belongs to the tenant app and is passed through untouched.
func stripPlatformCookies(header string) string {
	parts := strings.Split(header, ";")
	kept := make([]string, 0, len(parts))
	for _, part := range parts {
		trimmed := strings.TrimSpace(part)
		if trimmed == "" {
			continue
		}
		name := trimmed
		if index := strings.IndexByte(trimmed, '='); index >= 0 {
			name = trimmed[:index]
		}
		if strings.HasPrefix(strings.ToLower(strings.TrimSpace(name)), "deos_") {
			continue
		}
		kept = append(kept, trimmed)
	}
	return strings.Join(kept, "; ")
}

// sanitizeSetCookie keeps app cookies host-only on the isolated app origin and
// prevents tenant code from shadowing platform cookies in the deos_ namespace.
func sanitizeSetCookie(resp *http.Response) {
	cookies := resp.Header.Values("Set-Cookie")
	if len(cookies) == 0 {
		return
	}
	cleaned := make([]string, 0, len(cookies))
	for _, cookie := range cookies {
		parts := strings.Split(cookie, ";")
		name := parts[0]
		if index := strings.IndexByte(name, '='); index >= 0 {
			name = name[:index]
		}
		if strings.HasPrefix(strings.ToLower(strings.TrimSpace(name)), "deos_") {
			continue
		}
		kept := parts[:0]
		for _, part := range parts {
			attribute := part
			if index := strings.IndexByte(attribute, '='); index >= 0 {
				attribute = attribute[:index]
			}
			if strings.EqualFold(strings.TrimSpace(attribute), "domain") {
				continue
			}
			kept = append(kept, part)
		}
		cleaned = append(cleaned, strings.Join(kept, ";"))
	}
	resp.Header.Del("Set-Cookie")
	for _, cookie := range cleaned {
		resp.Header.Add("Set-Cookie", cookie)
	}
}

// clearUpgradeDeadlines removes the server read/write deadlines for WebSocket
// upgrades so long-lived app sockets are not closed by the HTTP timeouts.
func clearUpgradeDeadlines(w http.ResponseWriter, r *http.Request) {
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return
	}
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Time{})
	_ = controller.SetWriteDeadline(time.Time{})
}
