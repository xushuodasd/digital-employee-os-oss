package domain

import (
	"strconv"
	"strings"
)

// CoreVersion 是当前核心（控制面 + Shell）版本。
// 应用清单通过 minCoreVersion 声明最低兼容版本，安装时由服务端强制校验。
const CoreVersion = "0.26.0"

// AppStoreID 是租户的核心入口应用，不允许卸载，否则租户将失去下载其他应用的入口。
const AppStoreID = "app-store"

// CompareVersions 按点分十进制比较版本号，返回 -1、0、1。
// 非数字段按 0 处理，保证历史版本号（如 1.0）也能稳定比较。
func CompareVersions(left, right string) int {
	a := strings.Split(strings.TrimSpace(left), ".")
	b := strings.Split(strings.TrimSpace(right), ".")
	for i := 0; i < len(a) || i < len(b); i++ {
		var x, y int
		if i < len(a) {
			x, _ = strconv.Atoi(a[i])
		}
		if i < len(b) {
			y, _ = strconv.Atoi(b[i])
		}
		if x != y {
			if x < y {
				return -1
			}
			return 1
		}
	}
	return 0
}

// CoreVersionSatisfies 判断当前核心版本是否满足应用声明的最低版本。
// 空值视为不限制，便于兼容未声明 minCoreVersion 的历史应用。
func CoreVersionSatisfies(required string) bool {
	if strings.TrimSpace(required) == "" {
		return true
	}
	return CompareVersions(CoreVersion, required) >= 0
}
