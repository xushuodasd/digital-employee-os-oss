# 架构决策记录（ADR）

| 编号 | 标题 | 状态 |
|---|---|---|
| [0001](./0001-tech-stack.md) | 技术栈与运行形态 | Accepted |
| [0002](./0002-modular-monolith.md) | 控制面采用模块化单体 | Accepted |
| [0003](./0003-multi-tenancy.md) | 多租户采用共享库 + RLS | Accepted |
| [0004](./0004-app-manifest.md) | 应用清单驱动扩展 | Accepted |
| [0005](./0005-ai-gateway.md) | AI 网关独立部署 | Accepted |
| [0006](./0006-billing-ledger.md) | 双账本与预扣结算 | Accepted |
| [0007](./0007-official-model-credentials.md) | 平台管理员在后台接入官方模型渠道 | Accepted |
| [0008](./0008-official-model-interfaces.md) | 官方模型按供应商的官方接口接入 | Accepted |
| [0009](./0009-qiyao-points-pricing.md) | 七曜点数计价与平台成本记录 | Accepted |
| [0010](./0010-desktop-agent-model-sources.md) | 容器与桌面 Agent 的模型来源 | Accepted |
| [0011](./0011-official-model-routing.md) | 官方模型多链路熔断与稳定优先路由 | Accepted |
| [0012](./0012-desktop-api-contract.md) | 七曜桌面端与 OS 共用版本化 API 契约 | Accepted |
| [0013](./0013-ecosystem-contract-freeze.md) | 生态接入契约 v1 冻结 | Accepted |
| [0014](./0014-remote-app-runtime-pilot.md) | 远程应用运行时最小沙箱试点 | Accepted |

新增 ADR 时：

1. 文件名使用 `NNNN-title.md`。
2. 必须包含状态、背景、决策、后果、备选方案。
3. 不可逆或影响多团队的决策必须评审后再实现。
