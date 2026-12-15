package webaccess

import (
	"fmt"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

const (
	// saveNameMaxRunes 是标题主体允许的最大字符数，扩展名不计入。
	saveNameMaxRunes = 60
	// saveNameTimeLayout 是回退文件名使用的时间戳格式（UTC）。
	saveNameTimeLayout = "20060102-150405"
)

// saveNameReplacer 把文件系统不安全的字符统一替换为连字符。
var saveNameReplacer = strings.NewReplacer(
	"/", "-",
	"\\", "-",
	":", "-",
	"*", "-",
	"?", "-",
	"\"", "-",
	"<", "-",
	">", "-",
	"|", "-",
)

// SaveName 根据页面标题生成安全的 Markdown 文件名。
//
// 标题先做 NFC 归一化，替换不安全字符、压缩空白、去掉首尾点和空格，并截断到
// 60 个字符。无法得到有效标题时回退为 page-<UTC 时间戳>。attempt 为 0 时返回
// 基础名，大于 0 时在扩展名前追加 -<attempt+1> 以区分重复保存。
func SaveName(title string, now time.Time, attempt int) string {
	stem := sanitizeSaveTitle(title)
	if stem == "" {
		stem = "page-" + now.UTC().Format(saveNameTimeLayout)
	}
	if attempt > 0 {
		stem = fmt.Sprintf("%s-%d", stem, attempt+1)
	}
	return stem + ".md"
}

// sanitizeSaveTitle 归一化标题并移除不安全字符，返回可能为空的主体。
func sanitizeSaveTitle(title string) string {
	stem := norm.NFC.String(title)
	stem = saveNameReplacer.Replace(stem)
	stem = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return '-'
		}
		return r
	}, stem)
	stem = strings.Join(strings.Fields(stem), " ")
	stem = strings.Trim(stem, ". ")
	if runes := []rune(stem); len(runes) > saveNameMaxRunes {
		stem = strings.Trim(string(runes[:saveNameMaxRunes]), ". ")
	}
	return stem
}
