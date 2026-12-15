package store

import (
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

// normalizeReportTemplateInput 校验模板入参；板块按产品定义顺序收敛。
func normalizeReportTemplateInput(input domain.ReportTemplateInput) (domain.ReportTemplateInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || len(input.Name) > 60 {
		return input, fmt.Errorf("%w: 模板名称长度应为 1-60 个字符", ErrValidation)
	}
	input.Kind = strings.TrimSpace(input.Kind)
	if input.Kind == "" {
		input.Kind = "all"
	}
	if !domain.ReportTemplateKindAllowed(input.Kind) {
		return input, fmt.Errorf("%w: 模板类型只支持 weekly/monthly/manual/all", ErrValidation)
	}
	sections, err := domain.NormalizeReportSections(input.Sections)
	if err != nil {
		return input, fmt.Errorf("%w: %s", ErrValidation, err.Error())
	}
	input.Sections = sections
	return input, nil
}

// normalizeReportChannelInput 校验渠道入参。SSRF 地址校验在 HTTP 层完成。
func normalizeReportChannelInput(input domain.ReportChannelInput) (domain.ReportChannelInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || len(input.Name) > 60 {
		return input, fmt.Errorf("%w: 渠道名称长度应为 1-60 个字符", ErrValidation)
	}
	input.Type = strings.TrimSpace(input.Type)
	if input.Type == "" {
		input.Type = domain.ReportChannelFeishu
	}
	if input.Type != domain.ReportChannelFeishu {
		return input, fmt.Errorf("%w: 渠道类型只支持 feishu_webhook", ErrValidation)
	}
	input.TargetURL = strings.TrimSpace(input.TargetURL)
	parsed, err := url.Parse(input.TargetURL)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return input, fmt.Errorf("%w: 渠道地址必须是有效的 http/https URL", ErrValidation)
	}
	input.Secret = strings.TrimSpace(input.Secret)
	if len(input.Secret) > 200 {
		return input, fmt.Errorf("%w: 签名密钥过长", ErrValidation)
	}
	return input, nil
}

// selectReportTemplate 优先使用指定模板，其次按汇报类型选择默认模板或通用模板。
func selectReportTemplate(
	templates []domain.ReportTemplate,
	kind, templateID string,
) (domain.ReportTemplate, error) {
	if templateID != "" {
		for _, template := range templates {
			if template.ID == templateID {
				return template, nil
			}
		}
		return domain.ReportTemplate{}, fmt.Errorf("%w: 汇报模板不存在", ErrNotFound)
	}
	candidates := make([]domain.ReportTemplate, 0, 2)
	for _, template := range templates {
		if template.Kind == kind && template.IsDefault {
			return template, nil
		}
		if template.Kind == "all" && template.IsDefault {
			candidates = append(candidates, template)
		}
	}
	if len(candidates) > 0 {
		return candidates[0], nil
	}
	for _, template := range templates {
		if template.Kind == kind || template.Kind == "all" {
			return template, nil
		}
	}
	// 模板被删除时仍允许生成汇报，使用内置默认板块。
	return domain.ReportTemplate{
		Name:     "内置默认模板",
		Kind:     "all",
		Sections: domain.DefaultReportSections(),
	}, nil
}

// reportPeriodForInput 计算本次生成的周期。
func reportPeriodForInput(input domain.ReportCreate, now time.Time) (domain.ReportPeriod, error) {
	kind := strings.TrimSpace(input.Kind)
	if !domain.ReportKindAllowed(kind) {
		return domain.ReportPeriod{}, fmt.Errorf("%w: 汇报类型只支持 weekly/monthly/manual", ErrValidation)
	}
	if kind == domain.ReportKindManual {
		if strings.TrimSpace(input.From) == "" || strings.TrimSpace(input.To) == "" {
			return domain.ReportPeriod{}, fmt.Errorf("%w: 手动汇报必须提供开始与结束日期", ErrValidation)
		}
		period, err := domain.ManualReportPeriod(input.From, input.To)
		if err != nil {
			return domain.ReportPeriod{}, fmt.Errorf("%w: %s", ErrValidation, err.Error())
		}
		return period, nil
	}
	period, err := domain.PreviousReportPeriod(kind, now)
	if err != nil {
		return domain.ReportPeriod{}, fmt.Errorf("%w: %s", ErrValidation, err.Error())
	}
	return period, nil
}

// sortReportDeliveries 按创建时间倒序排列投递记录。
func sortReportDeliveries(items []domain.ReportDelivery) {
	for i := 1; i < len(items); i++ {
		for j := i; j > 0 && items[j].CreatedAt.After(items[j-1].CreatedAt); j-- {
			items[j], items[j-1] = items[j-1], items[j]
		}
	}
}
