// Package schedule 实现数字员工排班使用的标准 5 段 cron 解析与下次触发时间计算。
//
// 支持语法：
//   - 分钟 0-59、小时 0-23、日 1-31、月 1-12、星期 0-7（0 和 7 都表示周日）
//   - *、*/n、a-b、a-b/n、以及逗号分隔的列表
//
// 语义遵循常见 cron 约定：当日与星期同时受限时，只要其中一个匹配即触发；
// 排班按员工配置的时区计算（默认 Asia/Shanghai），避免跨时区误触发。
// 夏令时前跳造成的不存在本地时刻会被跳过；回拨造成的重复本地时刻只在第一次
// 触发，不会在稍后的重复时刻再次触发。
package schedule

import (
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	// 嵌入时区数据库，保证容器环境没有 zoneinfo 时仍可按 Asia/Shanghai 计算。
	_ "time/tzdata"
)

// ErrNoNext 表示在搜索窗口内找不到下一次触发时间（例如 2 月 31 日）。
var ErrNoNext = errors.New("schedule has no next occurrence within 5 years")

// DefaultTimezone 是未指定时区时的默认排班时区。
const DefaultTimezone = "Asia/Shanghai"

// Schedule 是一个已解析的 cron 表达式。
type Schedule struct {
	spec  string
	loc   *time.Location
	field fieldSet
}

type fieldSet struct {
	minutes  []int
	hours    []int
	days     map[int]bool
	months   map[int]bool
	weekdays map[int]bool
	// dayStar / weekdayStar 用于实现「日与星期」的 cron 或语义。
	dayStar     bool
	weekdayStar bool
}

// Parse 解析 cron 表达式与时区。
func Parse(spec, timezone string) (*Schedule, error) {
	fields := strings.Fields(strings.TrimSpace(spec))
	if len(fields) != 5 {
		return nil, fmt.Errorf("cron 表达式需为 5 段（分 时 日 月 周），实际 %d 段", len(fields))
	}
	loc, err := LoadLocation(timezone)
	if err != nil {
		return nil, err
	}

	minutes, _, err := parseField(fields[0], 0, 59, "分钟")
	if err != nil {
		return nil, err
	}
	hours, _, err := parseField(fields[1], 0, 23, "小时")
	if err != nil {
		return nil, err
	}
	days, dayStar, err := parseField(fields[2], 1, 31, "日")
	if err != nil {
		return nil, err
	}
	months, _, err := parseField(fields[3], 1, 12, "月")
	if err != nil {
		return nil, err
	}
	weekdays, weekdayStar, err := parseField(fields[4], 0, 7, "星期")
	if err != nil {
		return nil, err
	}
	// 统一把 7 归一到 0，避免周日在两套值上都存在。
	if weekdays[7] {
		weekdays[0] = true
		delete(weekdays, 7)
	}

	return &Schedule{
		spec: strings.Join(fields, " "),
		loc:  loc,
		field: fieldSet{
			minutes:     sortedKeys(minutes),
			hours:       sortedKeys(hours),
			days:        days,
			months:      months,
			weekdays:    weekdays,
			dayStar:     dayStar,
			weekdayStar: weekdayStar,
		},
	}, nil
}

// LoadLocation 解析时区名称，空值回退到默认时区。
func LoadLocation(timezone string) (*time.Location, error) {
	name := strings.TrimSpace(timezone)
	if name == "" {
		name = DefaultTimezone
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return nil, fmt.Errorf("无效时区 %q", name)
	}
	return loc, nil
}

// Validate 只校验表达式与时区是否合法，不计算触发时间。
func Validate(spec, timezone string) error {
	_, err := Parse(spec, timezone)
	return err
}

// Spec 返回规范化后的原始表达式。
func (s *Schedule) Spec() string { return s.spec }

// Location 返回排班使用的时区。
func (s *Schedule) Location() *time.Location { return s.loc }

// Next 返回 strictly after 之后的下一次触发时间（精确到分钟）。
//
// 触发时刻按排班时区的本地墙上时间解释：
//   - 夏令时前跳导致不存在的本地时刻会被跳过，不会借 time.Date 的归一化
//     落到 01:30 或 03:30 等错误时刻；
//   - 夏令时回拨导致重复的本地时刻只在第一次（较早的绝对时刻）触发一次，
//     严格晚于该时刻之后不会在第二次重复触发；
//   - 民用日期以 UTC 推进，因此连整天都不存在的本地日期（例如
//     Pacific/Apia 的 2011-12-30）也会被跳过而不会卡住搜索。
func (s *Schedule) Next(after time.Time) (time.Time, error) {
	// 以 after 的本地民用日期作为起点，并以 UTC 日期逐日推进。UTC 没有夏令时，
	// AddDate 不受时区跳变影响；每个日期的星期、月、日仍是同一组民用字段。
	//
	// 这里直接比较 candidate.After(after)，而不是先把 after 截断到绝对分钟。
	// 历史时区的偏移可能含秒（例如 1900 年 Europe/Paris 为 +00:09:21），绝对
	// 分钟边界与本地 hh:mm:00 并不对齐；截断后加一分钟可能越过同一绝对分钟内
	// 稍晚出现的合法本地时刻。从 after 的民用日期开始枚举并做严格比较，既保留
	// strictly-after 语义，也不会跳过任何候选。
	localAfter := after.In(s.loc)
	day := time.Date(localAfter.Year(), localAfter.Month(), localAfter.Day(), 0, 0, 0, 0, time.UTC)

	// cron 的最小粒度是分钟；按天推进并只在匹配日期上枚举时分，避免逐分钟扫描。
	for offset := 0; offset < 5*366; offset++ {
		if s.matchDay(day) {
			year, month, dayOfMonth := day.Date()
			for _, hour := range s.field.hours {
				for _, minute := range s.field.minutes {
					candidate, exists := resolveWallClock(year, month, dayOfMonth, hour, minute, s.loc)
					if exists && candidate.After(after) {
						return candidate, nil
					}
				}
			}
		}
		day = day.AddDate(0, 0, 1)
	}
	return time.Time{}, ErrNoNext
}

// resolveWallClock 将本地民用日期和墙上时刻解析为第一个真实存在的绝对时刻。
// 夏令时前跳使该墙上时刻不存在时返回 false；夏令时回拨使它重复时返回较早的
// 一次。结果始终由精确的日期与时钟往返校验，不做逐分钟扫描。
func resolveWallClock(
	year int, month time.Month, day, hour, minute int, loc *time.Location,
) (time.Time, bool) {
	candidate := time.Date(year, month, day, hour, minute, 0, 0, loc)
	if !sameWallClock(candidate, year, month, day, hour, minute) {
		// time.Date 会把不存在的墙上时刻归一化到附近的真实时刻（例如把
		// 02:30 变成 01:30 或 03:30）；只有完整往返一致才表示它真实存在。
		return time.Time{}, false
	}

	// 回拨会让同一墙上时刻出现两次，而 time.Date 选择哪一次并无保证。若当前
	// 候选位于回拨后的区间，用该区间起点和切换前的偏移量推导较早的候选，并
	// 仅在它能精确往返时采用。
	start, _ := candidate.ZoneBounds()
	if !start.IsZero() {
		_, currentOffset := candidate.Zone()
		_, priorOffset := start.Add(-time.Second).In(loc).Zone()
		if priorOffset > currentOffset {
			earlier := candidate.Add(time.Duration(currentOffset-priorOffset) * time.Second)
			if earlier.Before(candidate) &&
				sameWallClock(earlier, year, month, day, hour, minute) {
				return earlier, true
			}
		}
	}
	return candidate, true
}

// sameWallClock 报告 t 的本地日期和时钟是否与请求的墙上时刻完全一致。秒和
// 纳秒也参与校验，避免把非整分钟的异常归一化当成有效时刻。
func sameWallClock(t time.Time, year int, month time.Month, day, hour, minute int) bool {
	return t.Year() == year && t.Month() == month && t.Day() == day &&
		t.Hour() == hour && t.Minute() == minute &&
		t.Second() == 0 && t.Nanosecond() == 0
}

// Next 是 Parse + Next 的便捷写法。
func Next(spec, timezone string, after time.Time) (time.Time, error) {
	parsed, err := Parse(spec, timezone)
	if err != nil {
		return time.Time{}, err
	}
	return parsed.Next(after)
}

func (s *Schedule) matchDay(day time.Time) bool {
	if !s.field.months[int(day.Month())] {
		return false
	}
	dayMatch := s.field.days[day.Day()]
	weekdayMatch := s.field.weekdays[int(day.Weekday())]
	// 两者都受限时取并集；只受限一个时按该字段判断。
	if !s.field.dayStar && !s.field.weekdayStar {
		return dayMatch || weekdayMatch
	}
	if s.field.dayStar && s.field.weekdayStar {
		return true
	}
	if s.field.dayStar {
		return weekdayMatch
	}
	return dayMatch
}

func parseField(raw string, min, max int, label string) (map[int]bool, bool, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, false, fmt.Errorf("%s 字段不能为空", label)
	}
	star := raw == "*" || strings.HasPrefix(raw, "*/")

	result := make(map[int]bool)
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			return nil, false, fmt.Errorf("%s 字段包含空项", label)
		}
		step := 1
		rangePart := part
		if index := strings.Index(part, "/"); index >= 0 {
			rangePart = part[:index]
			rawStep := part[index+1:]
			value, err := strconv.Atoi(rawStep)
			if err != nil || value <= 0 {
				return nil, false, fmt.Errorf("%s 字段步长 %q 无效", label, rawStep)
			}
			step = value
		}

		var lower, upper int
		switch {
		case rangePart == "*":
			lower, upper = min, max
		case strings.Contains(rangePart, "-"):
			bounds := strings.SplitN(rangePart, "-", 2)
			low, errLow := strconv.Atoi(strings.TrimSpace(bounds[0]))
			high, errHigh := strconv.Atoi(strings.TrimSpace(bounds[1]))
			if errLow != nil || errHigh != nil {
				return nil, false, fmt.Errorf("%s 字段范围 %q 无效", label, rangePart)
			}
			lower, upper = low, high
		default:
			value, err := strconv.Atoi(rangePart)
			if err != nil {
				return nil, false, fmt.Errorf("%s 字段 %q 不是数字", label, rangePart)
			}
			lower, upper = value, value
		}
		if lower < min || upper > max || lower > upper {
			return nil, false, fmt.Errorf("%s 取值需在 %d-%d 之间", label, min, max)
		}
		for value := lower; value <= upper; value += step {
			result[value] = true
		}
	}
	return result, star, nil
}

func sortedKeys(values map[int]bool) []int {
	keys := make([]int, 0, len(values))
	for value := range values {
		keys = append(keys, value)
	}
	sort.Ints(keys)
	return keys
}
