package bidmatch

import (
	"fmt"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

const (
	LevelHigh   = "高匹配"
	LevelFollow = "可跟进"
	LevelWatch  = "观察"
)

// DefaultProfile 在租户尚未配置画像时使用，避免新租户看到空白雷达。
func DefaultProfile(orgID string) domain.BidProfile {
	min := int64(500_000)
	max := int64(10_000_000)
	return domain.BidProfile{
		OrgID: orgID,
		Keywords: []string{
			"AI", "人工智能", "政务", "数据", "平台", "监测", "工单", "政策", "云",
		},
		Regions:       []string{"浙江", "江苏", "上海", "广东", "北京", "四川"},
		BudgetMinYuan: &min,
		BudgetMaxYuan: &max,
	}
}

func Score(notice domain.BidNotice, profile domain.BidProfile, now time.Time) domain.BidMatch {
	score := 20
	reasons := make([]string, 0, 4)
	haystack := strings.ToLower(notice.Title + " " + notice.Summary + " " + notice.Content)

	hits := make([]string, 0, 3)
	for _, keyword := range profile.Keywords {
		keyword = strings.TrimSpace(keyword)
		if keyword == "" {
			continue
		}
		if strings.Contains(haystack, strings.ToLower(keyword)) {
			hits = append(hits, keyword)
			if len(hits) == 3 {
				break
			}
		}
	}
	if len(hits) > 0 {
		score += min(len(hits)*8, 24)
		reasons = append(reasons, "关键词匹配："+strings.Join(hits, "、"))
	}

	if regionMatches(notice.Region, profile.Regions) {
		score += 18
		reasons = append(reasons, "区域匹配："+notice.Region)
	}

	switch {
	case notice.BudgetYuan == nil:
		score += 6
	case profile.BudgetMinYuan != nil && *notice.BudgetYuan < *profile.BudgetMinYuan:
		score += 4
		reasons = append(reasons, "预算偏低："+formatBudget(*notice.BudgetYuan))
	case profile.BudgetMaxYuan != nil && *notice.BudgetYuan > *profile.BudgetMaxYuan:
		score -= 8
		reasons = append(reasons, "预算超出范围："+formatBudget(*notice.BudgetYuan))
	default:
		score += 18
		reasons = append(reasons, "预算匹配："+formatBudget(*notice.BudgetYuan))
	}

	age := now.Sub(notice.PublishedAt)
	if age >= 0 && age <= 72*time.Hour {
		score += 14
		reasons = append(reasons, "72 小时内发布")
	} else if age >= 0 && age <= 7*24*time.Hour {
		score += 7
		reasons = append(reasons, "7 天内发布")
	}

	if notice.DeadlineAt != nil {
		until := notice.DeadlineAt.Sub(now)
		if until <= 0 {
			score -= 12
			reasons = append(reasons, "已截止")
		} else if until <= 72*time.Hour {
			score += 10
			reasons = append(reasons, "72 小时内截止")
		}
	}

	score = max(0, min(score, 99))
	if len(reasons) == 0 {
		reasons = append(reasons, "暂无强匹配信号")
	}
	if len(reasons) > 3 {
		reasons = reasons[:3]
	}

	return domain.BidMatch{Score: score, Level: levelFor(score), Reasons: reasons}
}

func levelFor(score int) string {
	switch {
	case score >= 80:
		return LevelHigh
	case score >= 60:
		return LevelFollow
	default:
		return LevelWatch
	}
}

func regionMatches(region string, regions []string) bool {
	region = strings.TrimSpace(region)
	if region == "" {
		return false
	}
	for _, candidate := range regions {
		candidate = strings.TrimSpace(candidate)
		if candidate != "" && strings.Contains(region, candidate) {
			return true
		}
	}
	return false
}

func formatBudget(yuan int64) string {
	if yuan >= 100_000_000 {
		return fmt.Sprintf("%.2f 亿元", float64(yuan)/100_000_000)
	}
	if yuan >= 10_000 {
		return fmt.Sprintf("%.0f 万元", float64(yuan)/10_000)
	}
	return fmt.Sprintf("%d 元", yuan)
}
