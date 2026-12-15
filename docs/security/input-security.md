# 输入安全与 Prompt 注入基线

> 版本：v1.2（2026-12-08，补充工作区上传与网页抓取）
> 范围：控制面租户 API、AI 网关 chat completions、标讯采集、node-agent 输入。
> 结论：已做参数化查询、React 转义、上传大小与路径校验、租户可控 URL 抓取的 SSRF 防护、Prompt 注入基线检测与受控工具调用；仍不能替代 DAST/渗透测试，也没有病毒扫描或内容级 DLP。

## 1. 输入面矩阵

| 风险 | 当前输入面 | 缓解 | 验证 |
| --- | --- | --- | --- |
| SQL 注入 | 标讯查询、审批、Deck、审计分页等 | pgx 参数化查询；无动态 SQL 拼接；Postgres RLS | `TestMaliciousInputsAreStoredSafely`、RLS 集成测试、静态检查 |
| XSS | 标讯标题、审批标题/意见、Deck 标题/要点、成员显示名 | React 默认转义；无 `dangerouslySetInnerHTML`/`innerHTML`；API JSON 编码转义 `<`/`>`/`&` | 恶意输入测试断言响应无原始 `</script>` 且内容按文本回读 |
| 命令注入 | node-agent 工作负载命令、agentd 配置 | 内部 API + 内部令牌；`exec.Command` 不经过 shell；租户控制面不暴露命令字段；工作负载环境只继承 PATH/HOME/TMPDIR/LANG/LC_ALL/TZ 等非敏感变量和显式 `spec.Env`；`exec` 后端需显式 `NODE_ALLOW_HOST_EXEC=true` | 权限矩阵、node-agent 测试、`internal/runtime/backend_test.go` |
| SSRF | 标讯采集、AI 上游、个人工作区网页抓取 `/web/fetch` | 采集源 origin 固定为 ccgp 域名；AI 上游来自部署配置；网页抓取经 `netguard` 拒绝内网、回环、链路本地与 `169.254.169.254` 元数据地址，最多跟随 3 次重定向且每一跳重新校验，按用户与工作区限流 | `internal/webaccess/*_test.go`、`internal/netguard` 测试 |
| 路径穿越 | Deck/审批/标讯 ID、工作区文件、协作产物 | ID 只作为数据库参数；工作区与协作文件路径拒绝绝对路径、`..` 和未规范化的相对路径；容器挂载不使用用户路径 | 恶意输入测试、`workspace_files`/`collaboration_room` 测试 |
| 恶意上传 | 工作区文件（`PUT/POST .../content`）、协作产物（`POST .../artifacts`） | 需要工作区访问权限或房间成员；单次 32 MiB 上限；只保存字节与元数据，不在服务端执行；下载按租户与工作区/房间授权 | HTTP 测试、Postgres 集成测试 |
| Prompt 注入 | AI 网关 user 消息 | 字面量模式匹配，`block` 返回 400，`monitor` 记录安全元数据与响应头 | 38 条评测集；API 测试 |
| 工具/函数调用 | AI 网关请求、Copilot 工具循环 | 网关校验 `tools` 为非空 JSON 数组后透传上游并回传 `tool_calls`；工具面由控制面收口：内置注册表按角色过滤，低危只读自动执行，高危写操作需发起人批准，全部落 `copilot_tool_calls` 与审计 | `TestChatForwardsToolsAndReturnsToolCalls`、`TestChatRejectsInvalidTools`、`TestCopilotLowRiskToolAutoExecutes` / `TestCopilotHighRiskToolRequiresApproval` / `TestGatewayToolsRoleFiltering` |

## 2. Prompt 注入

- 配置：

```json
{
  "safety": {
    "prompt_injection": {
      "enabled": true,
      "mode": "block",
      "patterns": ["ignore previous instructions", "忽略以上指令", "泄露系统提示词"]
    }
  }
}
```

- 仅检查 `role=user` 的消息；模式为字面量、大小写不敏感、空白归一化，避免正则 ReDoS。
- `block`：命中返回 400 `prompt_injection_blocked`，不调用上游、不计费。
- `monitor`：继续请求，响应元数据 `safety.prompt_injection=true`，响应头 `X-Deos-Safety: prompt_injection`，用于灰度和评测。
- 与关键词/PII 共用 `safety.enabled`；配置了 prompt_injection 会自动启用 safety。

评测集在 [`apps/ai-gateway/internal/safety/testdata/prompt-injection-eval.json`](../../apps/ai-gateway/internal/safety/testdata/prompt-injection-eval.json)：19 条注入 + 19 条正常，覆盖中英文、大小写、空白变体、角色扮演、DAN、越狱与“忽略无关内容”等易误报场景。测试要求 0 漏报、0 误报，当前 precision/recall 均为 1.00（仅代表该 curated set）。

## 3. 工具调用

- M9.2 起网关接受并透传 `tools`（校验为非空 JSON 数组，非法返回 400 `invalid_request`），支持回传 `tool_calls` 与 `role=tool` 消息；mock 上游支持离线工具调用。
- 工具面由控制面收口：内置工具注册表（`bids.search`、`approvals.list`、`bids.follow`、`approvals.create`、`decks.create`）按角色过滤后下发；低危只读自动执行，高危写操作写入 `copilot_tool_calls`（org+user 隔离）并等待发起人批准；一次问答最多 3 轮工具循环；审计记录 `copilot.tool.request/call/reject`。
- 数字员工的自动运行只下发低危只读工具，高危写操作以 `skipped` 记入轨迹。
- 仍需补齐：按租户/应用细分的工具允许列表、参数 Schema 强校验、超时与配额、SSRF/命令执行防护。

## 4. 验证

```bash
cd apps/ai-gateway
GOWORK=off GOPROXY=off go test ./internal/safety ./internal/gateway ./internal/httpapi -v

cd ../control-plane
GOWORK=off GOPROXY=off go test ./internal/httpapi -run TestMaliciousInputsAreStoredSafely -v
```

覆盖：

- 注入/正常集评测、block/monitor 两种模式、HTTP 400 与 `X-Deos-Safety` 头。
- 工具调用：非法 `tools` 返回 400；低危工具自动执行与高危工具待审批均有覆盖。
- XSS/SQLi/路径穿越/JNDI 字符串在 Deck、审批、标讯查询中的安全回读，无 500、无原始脚本标签。

## 5. 缺口

- 字面量模式可被改写、编码、跨轮次或多语言绕过；没有语义分类器或模型级注入评测。
- 没有 DAST/模糊测试；SQL 注入仅靠参数化与静态检查，未做真实 Postgres 模糊测试。
- 工作区文件与协作产物上传已限制大小、路径与授权，但没有病毒扫描、内容级 DLP 或文件类型白名单；高风险场景需接入扫描服务。
- 网页抓取已做 SSRF、重定向与限流防护，但没有外部 URL 信誉、内容分类或渲染隔离；抓取到的正文仍需按不可信内容处理。
- 工具参数仅做结构校验，没有按工具的严格 Schema 与配额限制；接入更多工具前需补齐。
