package dailybrief

import (
	"errors"
	"fmt"
	"net/mail"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/schedule"
)

var (
	ErrPlanRequired = errors.New("请先保存简报计划")
	ErrQueueFull    = errors.New("该组织已有过多待处理的简报任务")
)

type PlanInput struct {
	Topic     string `json:"topic"`
	Time      string `json:"time"`
	Timezone  string `json:"timezone"`
	Enabled   bool   `json:"enabled"`
	Recipient string `json:"recipient,omitempty"`
}

type Plan struct {
	PlanInput
	NextRunAt *time.Time `json:"nextRunAt,omitempty"`
}

type Run struct {
	ID             string     `json:"id"`
	Status         string     `json:"status"`
	Stage          string     `json:"stage"`
	Topic          string     `json:"topic"`
	Trigger        string     `json:"trigger"`
	CreatedAt      time.Time  `json:"createdAt"`
	StartedAt      *time.Time `json:"startedAt,omitempty"`
	FinishedAt     *time.Time `json:"finishedAt,omitempty"`
	Title          string     `json:"title,omitempty"`
	Markdown       string     `json:"markdown,omitempty"`
	Error          string     `json:"error,omitempty"`
	DeliveryStatus string     `json:"deliveryStatus,omitempty"`
}

func NormalizePlan(input PlanInput, now time.Time) (Plan, error) {
	input.Topic = strings.TrimSpace(input.Topic)
	input.Time = strings.TrimSpace(input.Time)
	input.Timezone = strings.TrimSpace(input.Timezone)
	input.Recipient = strings.TrimSpace(input.Recipient)
	if input.Topic == "" || utf8.RuneCountInString(input.Topic) > 120 || strings.ContainsFunc(input.Topic, unicode.IsControl) {
		return Plan{}, errors.New("主题必须是 1–120 个字符的单行文本")
	}
	if input.Timezone == "Local" || len(input.Timezone) > 80 {
		return Plan{}, errors.New("请选择 IANA 时区")
	}
	location, err := schedule.LoadLocation(input.Timezone)
	if err != nil {
		return Plan{}, err
	}
	input.Timezone = location.String()
	if _, err := dailySchedule(input.Time, input.Timezone); err != nil {
		return Plan{}, err
	}
	if input.Recipient != "" && !validMailbox(input.Recipient) {
		return Plan{}, errors.New("请输入单个有效的收件邮箱")
	}
	plan := Plan{PlanInput: input}
	if input.Enabled {
		next, err := nextRun(input.Time, input.Timezone, now)
		if err != nil {
			return Plan{}, err
		}
		plan.NextRunAt = &next
	}
	return plan, nil
}

func validMailbox(value string) bool {
	if len(value) > 254 || strings.ContainsAny(value, "\r\n\x00") {
		return false
	}
	address, err := mail.ParseAddress(value)
	return err == nil && address.Address == value
}

func dailySchedule(clock, zone string) (*schedule.Schedule, error) {
	parsed, err := time.Parse("15:04", clock)
	if err != nil || parsed.Format("15:04") != clock {
		return nil, errors.New("请输入 24 小时制运行时间 HH:MM")
	}
	return schedule.Parse(fmt.Sprintf("%d %d * * *", parsed.Minute(), parsed.Hour()), zone)
}

func nextRun(clock, zone string, after time.Time) (time.Time, error) {
	parsed, err := dailySchedule(clock, zone)
	if err != nil {
		return time.Time{}, err
	}
	at, err := parsed.Next(after)
	return at.UTC(), err
}
