package store

import (
	"errors"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
)

// ConversationTitle 用首条用户消息生成会话标题，最多 24 个字符。
func ConversationTitle(message string) string {
	text := strings.Join(strings.Fields(message), " ")
	if text == "" {
		return "新对话"
	}
	runes := []rune(text)
	if len(runes) > 24 {
		return string(runes[:24]) + "…"
	}
	return text
}

func uniqueSorted(values []string) []string {
	set := make(map[string]struct{}, len(values))
	for _, value := range values {
		if value == "" {
			continue
		}
		set[value] = struct{}{}
	}
	result := make([]string, 0, len(set))
	for value := range set {
		result = append(result, value)
	}
	sort.Strings(result)
	return result
}

func isSubset(values, allowed []string) bool {
	allowedSet := make(map[string]struct{}, len(allowed))
	for _, value := range allowed {
		allowedSet[value] = struct{}{}
	}
	for _, value := range values {
		if _, ok := allowedSet[value]; !ok {
			return false
		}
	}
	return true
}

// isUniqueViolation 判断错误是否为唯一键冲突（Postgres 23505）。
func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// hasBusinessApprovalRole 判断用户是否具备业务写权限，可作为审批人。
func hasBusinessApprovalRole(roles []string) bool {
	for _, role := range roles {
		switch role {
		case "owner", "admin", "viewer":
			return true
		}
	}
	return false
}

// escapeLike 转义 LIKE 模式中的通配符，避免用户输入改变匹配范围。
func escapeLike(value string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(value)
}
