package migrations

import "embed"

// FS 包含控制面数据库迁移脚本，按文件名顺序执行。
//
//go:embed *.sql
var FS embed.FS
