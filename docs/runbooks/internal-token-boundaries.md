# 内部服务令牌边界拆分

本手册把服务间共享的 `INTERNAL_API_TOKEN` 拆成两个按信任边界独立的令牌，并用 `DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS` 失败关闭。适用于需要限制单个令牌泄露影响的部署。

## 边界与变量

| 边界 | 变量 | 参与服务 |
| --- | --- | --- |
| 控制面/worker ↔ AI 网关 | `GATEWAY_INTERNAL_TOKEN` | 控制面、cloud-agent worker、ai-gateway |
| 控制面/worker ↔ node-agent | `NODE_AGENT_TOKEN` | 控制面、cloud-agent worker、node-agent |

`INTERNAL_API_TOKEN` 是旧的共享令牌。未配置边界令牌时仍回退到它；设置 `DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1` 后不再允许回退，配置加载失败即拒绝启动。边界说明见[威胁模型](../security/threat-model.md)与[系统架构](../architecture.md)。

开关取值为 `1`/`0`/`true`/`false`，未设置等同 `0`。

## 1. 生成两个独立令牌

分别生成两个 32 字节随机值，且都不同于现有的 `INTERNAL_API_TOKEN`：

```bash
openssl rand -hex 32   # GATEWAY_INTERNAL_TOKEN
openssl rand -hex 32   # NODE_AGENT_TOKEN
```

- 两个值不得相同，也不得等于共享令牌；否则开启开关时服务会拒绝启动。
- 令牌通过受管凭据存储或部署环境注入，不写入仓库、聊天、PR 或日志。
- 同一边界内所有服务必须使用同一个令牌值：控制面、cloud-agent worker 和 ai-gateway 的 `GATEWAY_INTERNAL_TOKEN` 一致；控制面、cloud-agent worker 和 node-agent 的 `NODE_AGENT_TOKEN` 一致。

## 2. 在每个服务设置拆分令牌

先只下发令牌并保持开关为 `0`，确认服务正常后再开启失败关闭。

- `deploy/cloud/.env`：填写 `GATEWAY_INTERNAL_TOKEN` 与 `NODE_AGENT_TOKEN`。Compose 会把它们传给 control-plane、ai-gateway 和同栈 `xunxing-dialog` cloud-agent worker。字段说明见 [`.env.example`](../../deploy/cloud/.env.example)。
- node-agent：在节点的 `/etc/deos/node-agent.env`（0600）设置 `NODE_AGENT_TOKEN`，与控制面和 worker 的值一致。步骤见 [云部署说明](../../deploy/cloud/README.md)。
- 独立 Linux node-host 上同时运行计划/运行（both 模式）worker 时，也在该进程的环境里设置两个拆分令牌。
- `INTERNAL_API_TOKEN` 可暂时保留，便于回滚。

## 3. 开启失败关闭

确认所有服务都已拿到正确的拆分令牌后，设置：

```dotenv
DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1
```

- 同栈部署写入 `deploy/cloud/.env`，Compose 会传给 control-plane、ai-gateway 与 cloud-agent worker。
- node-agent 写入节点的 `node-agent.env` 后重启进程。
- 重建服务使其读取新配置。开启后，缺失、彼此相同或等于 `INTERNAL_API_TOKEN` 的边界令牌会让对应服务的配置加载失败并退出；错误只列变量名，不包含令牌值。

## 4. 验证

1. 服务启动：`docker compose -f deploy/cloud/compose.yaml ps` 显示 control-plane、ai-gateway（以及已启用的 cloud-agent worker）为 healthy，日志中没有 `DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS` 配置错误。
2. 就绪探针：
   - 控制面 `GET /readyz` 返回 `200`。
   - ai-gateway `GET /healthz` 返回 `200`。
   - node-agent `GET /healthz` 返回 `200`（在节点本机检查）。
   - cloud-agent worker 使用其 `healthcheck` 子命令，Compose 探针结果为 healthy。
3. 跨边界调用：发起一次模型调用（控制面 → ai-gateway）和一次工作区启停或查询（控制面/worker → node-agent），确认未被鉴权拒绝。
4. 失败关闭抽查（仅预发环境）：在一个服务上去掉某个拆分令牌并重启，确认它以指明变量名的错误退出；恢复后再重启。不要在认证中的生产实例上执行。

## 5. 回滚

把 `DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS` 改回 `0`（或删除该变量）并重建所用服务，即恢复回退到 `INTERNAL_API_TOKEN` 的旧行为。node-agent 同步修改后重启。

若某个令牌可能已泄露，回滚开关不能替代轮换：在两端同时替换该边界的令牌，确认调用恢复后再结束旧值。

## 待验事项

- 本手册的验证步骤需在目标环境按其部署方式（同栈 Compose、独立 node-host、或两者并存）分别执行并记录日期、提交与环境。
- 开启开关前，必须确认所有参与服务都已更新到支持拆分的版本。
