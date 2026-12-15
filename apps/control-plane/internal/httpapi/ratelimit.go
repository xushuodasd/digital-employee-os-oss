package httpapi

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// clientIP 提取请求来源地址：优先反向代理写入的 X-Forwarded-For 首段，
// 退化到 RemoteAddr 的主机部分。任何异常都返回空串，避免污染审计。
func clientIP(r *http.Request) string {
	if forwarded := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); forwarded != "" {
		first := strings.TrimSpace(strings.Split(forwarded, ",")[0])
		if first != "" {
			return first
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		return strings.TrimSpace(r.RemoteAddr)
	}
	return host
}

// rateRule 描述一个限流作用域的额度：窗口内允许的次数与窗口长度。
type rateRule struct {
	limit  int
	window time.Duration
}

// 动作级限流额度：会话创建低频、动作与任务下发相对高频。
var (
	rateBrowserSession   = rateRule{limit: 10, window: time.Minute}
	rateBrowserAction    = rateRule{limit: 60, window: time.Minute}
	rateDeviceTask       = rateRule{limit: 60, window: time.Minute}
	rateLogin            = rateRule{limit: 10, window: time.Minute}
	rateLoginSource      = rateRule{limit: 60, window: time.Minute}
	rateQiyaoTask        = rateRule{limit: 15, window: time.Minute}
	rateAppSession       = rateRule{limit: 10, window: time.Minute}
	rateAppSessionDenied = rateRule{limit: 1, window: time.Minute}
	// 网页抓取同时按用户与工作区限流，避免单个脚本耗尽工作区预算。
	rateWebFetch          = rateRule{limit: 30, window: time.Minute}
	rateWebFetchWorkspace = rateRule{limit: 120, window: time.Minute}
	// 工作区 AI 代理按密钥和工作区分别限流；对话比模型目录更昂贵。
	rateWorkspaceAIChat      = rateRule{limit: 60, window: time.Minute}
	rateWorkspaceAIWorkspace = rateRule{limit: 120, window: time.Minute}
	rateWorkspaceAIModels    = rateRule{limit: 120, window: time.Minute}
)

// tokenBucket 是最小可用的令牌桶：按时间线性补充，桶容量等于窗口额度。
type tokenBucket struct {
	tokens   float64
	capacity float64
	rate     float64
	updated  time.Time
}

// allow 依据流逝时间补充令牌；令牌足够时扣减并返回 true。
func (b *tokenBucket) allow(now time.Time) bool {
	elapsed := now.Sub(b.updated).Seconds()
	if elapsed > 0 {
		b.tokens += elapsed * b.rate
		if b.tokens > b.capacity {
			b.tokens = b.capacity
		}
		b.updated = now
	}
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// rateLimiter 是按 (org, actor, scope) 维度隔离的内存令牌桶集合。
// 控制面为单实例部署，内存实现足够；多实例场景应替换为共享存储。
type rateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*tokenBucket
	now     func() time.Time
}

func newRateLimiter() *rateLimiter {
	return &rateLimiter{buckets: make(map[string]*tokenBucket), now: time.Now}
}

// allow 判断本次请求是否放行，同时按需清理过期桶抑制内存增长。
func (l *rateLimiter) allow(key string, rule rateRule) bool {
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()

	bucket, ok := l.buckets[key]
	if !ok {
		bucket = &tokenBucket{
			tokens:   float64(rule.limit),
			capacity: float64(rule.limit),
			rate:     float64(rule.limit) / rule.window.Seconds(),
			updated:  now,
		}
		l.buckets[key] = bucket
	}
	if len(l.buckets) > 4096 {
		// 已闲置十分钟的桶在下次使用时必然回满，可以直接清理。
		for candidateKey, candidate := range l.buckets {
			if candidateKey == key {
				continue
			}
			if now.Sub(candidate.updated) > 10*time.Minute {
				delete(l.buckets, candidateKey)
			}
		}
	}
	return bucket.allow(now)
}

// allowRate 以 org+actor+scope 组合键做限流判定。
func (h *Handlers) allowRate(orgID, actorID, scope string, rule rateRule) bool {
	return h.rateLimiter.allow(orgID+"|"+actorID+"|"+scope, rule)
}
