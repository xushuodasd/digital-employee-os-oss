# 企业云端桌面 TODO 与路线图（2026-12-05）

## 0. 文档元信息

| 项目 | 值 |
| --- | --- |
| 文档路径 | `docs/superpowers/plans/2026-12-05-enterprise-cloud-desktop.md` |
| 文档性质 | Superpowers TODO / 路线图；逐任务文件范围、依赖、所有权、现状、验收证据、终态失败条件 |
| 设计依据 | `../specs/2026-12-04-qiyao-os-full-design.md`（已批准，47 个应用） |
| 基线 main | `838bb24` |
| 候选 RC | 最新同 SHA 完整 `26cb3dd`（短 SHA；真实 Linux AMD64/PostgreSQL/Chrome 正式 45/45 映射全部 47（新增 Poster 移动端用例）、企业 9/9、访问/程序 2、中断 1、ACL 2、WorkspaceIdle 1、exit 0；静态 1045/1045、140 文件、8 既有 lint；types/contract/format/docs/secret 通过；Linux 4 Go exit 0；企业 opt-in 3/3；同 SHA 双 worker 停机独立证明待做）；04:50 历史同 SHA 完整 `b2610f4`（短 SHA；真实 Linux AMD64/PostgreSQL/Chrome 正式 44/44=47、企业 9/9、访问/程序/回滚 2、中断 1、账号/团队撤销 2、exit 0；静态 1017/1017、139 文件、8 既有 lint；契约/types/format/doc/secret 干净；Linux 4 Go exit 0；手动原始恢复 1/1；不含较新 UI）；04:25 及更早精确 `90f50c8`（`full-release-90f50c8.log` exit 0）保留为历史；`73c29df910f2e6a0e7edfdb99a485daac6f30acf`（02:15 正式 `qiyao-scheduled-2e52e8a09b96` exit 0）与 `7dfa7d0`（产品回归基线）保留；01:37 精确候选 `35b6291` 保留 |
| 最新检查点（05:20；05:30 附记） | 05:20 HEAD `01de365`；05:30 集成 HEAD `928e6c3`；最强同 SHA 完整 `26cb3dd`（短 SHA，本地证明）：真实 Linux AMD64/PostgreSQL/Chrome 正式 45/45 官方浏览器用例映射全部 47 项（新增 Poster 移动端用例）、企业 9/9、访问/程序 2/2、真实中断停止 1/1、ACL 2/2、真实 WorkspaceIdle 1/1、exit 0；静态 1045/1045（140 文件）、8 个既有 lint 警告、types/contract/format/docs/secret 通过；Linux 4 Go 模块 exit 0；企业 opt-in 3/3（`R/formal-enterprise-extra-26cb3dd.log`）；双 worker 停机独立 1/1（`R/formal-worker-outage-26cb3dd.log`）；05:08 `728a620` 第二次独立 soak（一次尝试、234 字节产物 owner 200、同租户非 owner 404、跨租户 403、一次模拟扣费/一条关联通知、`R/current-soak-due-proof-728a620.json`、05:08:00.053→00.522；监控至约 08:44，较早 7 小时 soak 跨 07:00）；`2e5ed38` 导航窗口 14/14、`01de365` 只读通知简报下载；05:30 附记：`2d4bfda` 交付可见性+显式清除 390/1440、`928e6c3` 现场演示实际 `01de365` dry-run E1–E3、干净安装 419 包、ledger 已整合 `f5f33ef`（scoped 11 tests）、HEAD `f5f33ef` 精确组合已启动与干净 lockfile 离线安装成功、`6290e396` stock dialog 一次原生对话成功/持久化零工具与 8+4 假 token 一次 reserve/一次 charge、held 0、`.tools/expired-lease-gate` 见 05:30 行；`26cb3dd` 仍为最强完整直到更新 SHA 收口；不宣称成功的真实商品销售；真实包/最终精确全量/备份恢复/商业就绪未完成 |
| 上一检查点（04:50，历史） | HEAD `728a620`；最强同 SHA 完整 `b2610f4`（短 SHA，本地证明）：真实 Linux AMD64/PostgreSQL/Chrome 正式 44/44（对应 47）、企业 9/9、访问切换/程序/回滚 2、真实中断停止 1、账号与团队撤销 2、exit 0；静态 1017/1017（139 文件）、8 个既有 lint 警告、契约/types/format/doc/secret 干净；Linux 4 Go 模块 exit 0；手动原始恢复 1/1（一次请求、原始回执/产物、无模型/扣费）；`b2610f4` 不含较新 UI；日志 `full-release-b2610f4.log`/`candidate-static-b2610f4.log`/`candidate-linux-go-b2610f4.log`/`formal-manual-lost-response-b2610f4.log`；04:45 soak（产物 ACL 2 owner 200/异租户 403、`baseline-soak-due-artifact-acl.json` 回读精确 SHA、旧 fixture 无简报通知）、`7adccc2` 跨入口运行恢复、`728a620`、UI 设计、Idle 普通 2/2+定时 4/4 已整合 `0661b37`、夜间移动端 390 实测 y911→483 与 4/4 本地+Chrome 2/2（topic 提交稍后，范围检查，不计入 HEAD `728a620`）见 04:50 段；最终同 SHA 发布/包+归档恢复/07:00 soak/09:00 交接待做 |
| 历史检查点（04:25） | 04:25 整合 `b2610f4`；最强完整已证仍为精确 `90f50c8294101ebd172b09d838338ffe7dce7144`（正式 44/44 对 47、企业 9/9、访问切换/程序/单写者/回滚 2/2、真实中断停止 1/1、2 撤销、静态 907、Linux 4 Go 模块）；精确 `fa3808e` 正式浏览器/运行时套件 exit 0（应用 44/44 对应 47、企业 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2，含精确 live 共享 KB 授权正向/撤销），其归档静态运行 lint 失败已由 `018dc3f`、`938bbef` 修复对应行；精确 `9e2de41` 静态 exit 0（前端 981/981、138 文件、既有 8 lint 警告，契约/兼容性/format/docs/secret 通过）；以上为不同 SHA 的限定证据，不代表 04:25 同一 SHA 全部组合，最终同 SHA 重放仍待；E1 晚到订单/E2 停机/video 已合并待最终 SHA 重放；T16 `e4639d6`、`51b1372`、容量 `9af8de57f`、DeepSeek `9e2de41`、租约 `f04b1ee` 见 04:25 段；最终 47 全量仍待 |
| 历史检查点（03:40） | 精确 `90f50c8` 正式 `full-release-90f50c8.log` exit 0：44/44 官方用例对应 47、企业 9/9（含 390 resize 通过）、访问切换/程序/单写者/回滚 2/2、中断停止 1/1、2 撤销；静态 907/907、8 个既有 lint 警告、route/OAS/format/docs/secret 干净、四个 Linux Go 模块 exit 0、真实 PG expectedPlan/owner transfer 通过、v0.47→0.48 OASDiff 无 breaking；较早 51 仅保留 44 + 8/9 窄根因，不宣称全绿 |
| 当前集成 | 05:20 HEAD `01de365`；05:30 附记集成 HEAD `928e6c3`；最强同 SHA 完整 `26cb3dd`（45/45 映射 47、企业 9/9、访问/程序 2、中断 1、ACL 2、WorkspaceIdle 1、静态 1045/1045、Linux 4 Go exit 0、企业 opt-in 3/3、双 worker 停机独立 1/1）；`2e5ed38` 导航窗口、`01de365` 只读通知简报下载、`2d4bfda` 交付可见性、`928e6c3` 干净安装与现场演示为不同 SHA 增量证据；04:50 历史：HEAD `728a620`，最强同 SHA 完整 `b2610f4`（不含较新 UI）；`7adccc2` 跨入口运行恢复、`728a620` 显式取消、`d3984f7` 预热、`6290e39` 市场/网络/同栈 dialog worker 为不同 SHA 的 UI 证据；夜间移动端 390 y911→483 与 4/4 本地+Chrome 2/2 属 topic 提交稍后的范围检查；04:25 及更早 `90f50c8`、`fa3808e`、`9e2de41` 保留为历史；不同 SHA 不表示同一 SHA 全部组合 |
| 当前分支 | `docs/qiyao-proof-checkpoint`（本轮文档） |
| 冻结时间 | 2026-12-05 09:00（Asia/Shanghai，本地交付冻结；本轮 09:00 停止） |
| 并行上限 | 15 个 Claude，隔离 worktree / 分支；09:00 后另行授权，不计入本轮 |
| 本次文档补丁写入范围 | 05:20 本轮仅文档：本文件、`2026-12-04-qiyao-release-overnight.md` 与 `qiyao-release-acceptance-matrix.md`；不更新巡星文档；本次文档补丁不执行网络、shell、密钥、git 或代码操作；05:30 附记仍仅编辑同三文件，不执行网络/shell/密钥/git/代码操作，不提交 |
| 证据原则 | 只写实际已证事实；计划项必须标注“计划”，不得以部分证据宣称完成 |

**状态图例**

- ✅ 已验收：证据完整，可复现，验收人已复核。
- 🟡 部分完成：已有代码或单点证据，但任务卡验收未全部通过。
- ⬜ 计划：尚未实现或尚未开始验收。
- 🧪 验证中：已有运行中的验证，但结论未冻结。
- ⛔ 阻塞：依赖失败或触发终态失败条件。

**复选框规则**：仅当任务卡全部验收证据通过、复核完成、证据归档后，才可勾选。部分完成一律保持 `[ ]`。

---

## 1. 目标与范围

### 1.1 目标

构建“企业云端桌面”：数字员工在云端 7×24 运行，不依赖用户浏览器常开；计算可空闲回收，身份、记忆、授权与审计持久；日程、事件、连接器、审批、通知、检索和运维形成可观测闭环；所有高风险副作用在持久审批之后执行，所有未知副作用进入明确复核态。

### 1.2 明确非目标（硬边界）

以下事项**不做真实动作**，违反即终态失败：

- 不真实推送（push）、不真实部署（deploy）。
- 不接入真实商品模型，不执行真实数据外发。
- 不发起真实支付、真实发货、真实短信/邮件外发到真实客户。
- 不把硬件/供应商集成直接接入生产；必须有书面批准、范围、期限，无批准只允许 mock。
- 不宣称尚未具备的能力：enterprise-qa 目前是“用户自存、关键词引用文档”，不是 org-wide ACL/RAG；collaboration room 目前是“人 + 代理 UI”，不是多角色工作流自动化；order-tracker 目前是手工流程。
- 不把本地候选证据写成生产就绪报告；TLS、真实 vendor、硬件、生产 CI、XFS 硬配额与跨节点恢复等未验证项必须单列。
- 不复制参考产品的界面、文案、代码或参数；不引用任何来源的统计数字。本文所有阈值均为本项目内部验收目标。

---

## 2. 现状：实际（actual）vs 计划（planned）

### 2.1 已存在代码与能力（actual）

| 能力 | 现有位置 | 实际状态 | 说明 |
| --- | --- | --- | --- |
| PostgreSQL 队列 claim / lease | `apps/control-plane/internal/cloudagent/queue` | 已存在 | 含 PG claim、lease、guards、bounded retry、checkpoint、daily plan |
| 日程 cron 与员工调度 | `apps/control-plane/internal/schedule/cron.go`、`apps/control-plane/internal/employee/scheduler.go` | 已存在 | 基本日历与调度入口；复杂日历语义未验收 |
| 代理工具 broker / files / mail | `apps/control-plane/internal/cloudagent/tools/broker.go`、`files.go`、`mail.go` | 已存在 | 工具调用与文件/邮件能力基础 |
| 通知与确认 HTTP API | 现有 notifications / confirmations HTTP handler | 已存在 | 作为 inbox、outbox、approval 的扩展基础 |
| 真实 gateways、account budget、mapping | 现有对应模块（路径以仓库为准） | 已存在 | 后续任务必须复用，不新建平行计费或影子网关 |
| Node workspace idle 与 generation fence | 现有 Node workspace 模块 | 已存在 | 用于空闲回收与代际隔离，防止旧代际写入 |
| 显式 allowlist 工具/权限与 scoped artifacts | 现有权限与产物模块 | 已存在 | 后续连接器、角色图、文件所有权必须沿用 |
| policy 应用 CSS/cron viewer | 现有 policy 应用 | 已存在 | 可展示 cron 与策略视图 |
| enterprise-qa 用户自存关键词引用文档 | 现有 enterprise-qa 应用 | 已存在 | 尚无 org-wide ACL/RAG，仅有用户自存文档与关键词引用 |
| order-tracker 手工流程 | 现有 order-tracker 应用 | 已存在 | 手工操作，无自动夜间订单闭环 |
| collaboration room 人 + 代理 UI | 现有协作房间 | 已存在 | 尚不是多角色工作流自动化 |
| 生产 worker both-mode opt-in | 生产 worker 配置 | 🧪 验证中 | 生产主机合成 POSIX 26/26、compose 渲染 2/2（默认与 opt-in）；尚待跨集成候选复跑 |

### 2.2 计划新增（planned）

签名事件收件箱、用户记忆、逐步审计/回放/配额、通知 outbox、持久审批、角色委派图、ACL 引用检索、未知副作用复核、长跑运维、契约同步与文件所有权、系统化 UX 审查、三条端到端场景、47 应用同候选全量回归。对应任务见第 4、5 节。

### 2.3 当前验收事实（不得夸大）

| 证据集 | 范围 | 当前事实 |
| --- | --- | --- |
| 原产品单应用 Chrome | 47/47，分别播种的 cohort 工作区 | 47 个应用均有逐项结果；合成模型、真实 PostgreSQL、真实 nerdctl |
| 26cb3dd 同 SHA 完整（05:20 当前） | 精确 `26cb3dd`；真实 Linux AMD64/PostgreSQL/Chrome；`full-release-26cb3dd.log`；企业 opt-in `R/formal-enterprise-extra-26cb3dd.log` | exit 0：45/45 官方浏览器用例映射全部 47 项（新增 Poster 移动端用例）、企业 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2、真实 WorkspaceIdle 1/1；静态 1045/1045（140 文件）、8 个既有 lint 警告、types/contract/format/docs/secret 通过；Linux 四个 Go 模块 exit 0；同 SHA 企业 opt-in 3/3（E3 scoped owner 访问及撤销/peer/其他租户拒绝；E1 晚到事件 replay/tamper 仅一份 CSV/报告、零模型/扣费；E2 网络策略安全失败 retry 3、零模型/扣费）；同 SHA 双 worker 停机独立 1/1（`R/formal-worker-outage-26cb3dd.log`：两 worker 跨越 05:23 到期均停止，恢复后恰一次 run/调用/结算/文件/通知；除已记录 3 个额外项外无新增）。 |
| 05:20 增量证据（不同 SHA） | `728a620` soak；`2e5ed38` 导航窗口；`01de365` 通知简报；`.tools/policy-delivery-visibility`、`.tools/ledger-page-export`、`.tools/live-demo-steps` | 05:08 精确 `728a620` 第二次独立 soak：交互停止且 Chrome 缺席、一次尝试、234 字节产物 owner 200、同租户非 owner 404、跨租户 403、一次模拟扣费/一条关联通知、`R/current-soak-due-proof-728a620.json`、05:08:00.053→00.522；监控至约 08:44，较早 7 小时 soak 跨 07:00。`2e5ed38` 导航窗口精确草稿 390/1440 实际 Chrome 14/14（Market 新建/已打开、首次自然 Tab 到 Topic、保留先前前景控件与标题栏/dock、冷启动 catalog 回归已修正）。`01de365`（05:20 集成 HEAD）owned 只读精确定时通知简报下载，真实 Chrome 正向精确字节、无额外运行/扣费，21 focused/test static 含 late body guard 与不可信路径，未扩大发布范围。`.tools/policy-delivery-visibility`（`2d4bfda`）交付可见性/显式清除 390/1440、`policy-delivery-real-proof.json`、76 focused；`.tools/ledger-page-export` 已整合 `f5f33ef`（scoped 11 tests；390/1440 原生 Chrome、合成 HTTP、clean ready 稳定过滤；仅登记页行并中和公式）；`.tools/live-demo-steps` 实际 `01de365` dry-run E1–E3 经 Chrome 通过。T2 missed-run/backfill 与 T5 取消仅研究公开模式，不宣称供应商已实现。 |
| 05:30 附记证据（不同 SHA） | 精确 `928e6c3` 集成；`2d4bfda`；ledger `f5f33ef` 已整合；`.tools/expired-lease-gate` | `2d4bfda` 交付可见性+显式清除浏览器 390/1440：既有收件人掩码、toggle/撤销零写入、手动运行前必须保存、恰一次 owner PUT、返回体/PG 收件人键确实缺席、UTC/掩码/topic/sourcePath/disabled 保留、零 run/meter/调用/历史影响、无 SMTP。`928e6c3` 现场演示沿用既有 runbook，实际 `01de365` dry-run E1–E3 均经 Chrome 通过：E2 05:26 浏览器关闭/一条关联通知/精确文件下载与扣费（viewer 404/异组织 403）；E3 引用本地证据并另行核验安全转移预览/房间/其他拒绝；E1 原生 viewer 批准同一草稿、owner 重开并重链批准零重复 POST、一次持久演练放行。精确 `928e6c3` 干净 detached、无既有 `node_modules`，离线缓存 `npm ci` 安装 419 包且构建成功（`local-clean-install-928e6c3.log`，保留既有 npm 警告）。ledger 导出已整合 `f5f33ef`（scoped 11 tests；390/1440 原生 Chrome、合成 HTTP、clean ready 稳定过滤；仅登记页行并中和公式；导出无 HTTP）。HEAD `f5f33ef` 精确组合已启动，干净 lockfile 离线安装成功；`26cb3dd` 仍为最强完整，直到更新 SHA 收口。精确 `6290e396` stock dialog 一次原生对话成功并持久化、零工具；8+4 假 token 一次 reserve 与一次 charge、held 0；JSON/SSE 模型路由探针分离且不计费；dialog-only 模式 planner 503，计划调度使用专属节点；证据 `same-stack-dialog-turn-proof.json` SHA256 `0FBF92134D46A4A27B4FD0517403909F2FF9CF59A48BEC83A7E20AFEDBE0174A`。`.tools/expired-lease-gate` 为可选本地集成：合成持久化过期租约+真实 worker terminal 对安全恢复，不宣称实际崩溃。真实包、最终精确全量、备份/恢复与商业就绪未完成；当前文档不宣称成功的真实商品销售。 |
| 同候选 sweep | `7dfa7d0` 历史 sweep `qiyao-scheduled-b6974d75af03`（44 用例）；01:37 精确 `35b6291`（夹具 `qiyao-scheduled-4ab01242eaf3`）；01:54 候选 `73c29df`；02:15 精确 `73c29df910f2e6a0e7edfdb99a485daac6f30acf` 正式 `qiyao-scheduled-2e52e8a09b96` | 历史 `7dfa7d0` 43/44，唯一失败为 `whiteboard-app` setup。`35b6291` 在真实 Docker Desktop Linux nerdctl/containerd、PG16 与 Chrome 中通过 44/44 官方浏览器用例（对应 47 项矩阵）与 5/5 企业演示（`full-release-enterprise.log`）。01:54 历史：`73c29df` 组合运行中，完成前不宣称通过。02:15 当前：精确 `73c29df` 正式 `qiyao-scheduled-2e52e8a09b96` exit 0，approved47 44/44 官方浏览器用例、企业演示 6/6（含 weekly）、访问切换单写者回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销；日志 `full-release-weekly-rc-browser-output.log` 与 `full-release-weekly-rc.log`。该结果仍不等同于同候选 47 全绿之外的生产就绪；不得写成生产就绪。 |
| 51 独立构建与 canary（03:13 历史） | 精确 `51b1372`；三 OCI；隔离六服务（5 healthy + 已迁移 PG）本地 canary exit 0；两个 Caddy 配置离线通过 | 全量构建产出三个 OCI 身份；隔离六服务（5 healthy + 已迁移 PG）本地 canary exit 0；两个 Caddy 配置离线校验通过；Web 0 high/critical（含未修复），services 83 high/1 critical、PG 91 high/3 critical（不含所列修复）；high/critical 零已知可修复项/secret；无真实 TLS/部署；证据为外部本地 `release-canary-51b1372-4ee8` footer。 |
| 51 验证与企业 interim（03:13 历史） | 精确 51 前端 907/907；契约、fmt/diff/secret/docs；原 Chrome 44/44；企业 interim | 前端 907/907、契约、fmt/diff/secret/docs 通过；原 Chrome 用例 44/44 通过；03:10 `night-order-390` 在 resize 后 forced launchpad 短暂位于 viewport 之外，企业 interim 未全绿；独立修复分支 `.tools/dock-viewport-transition`；不宣称完整 51 组合，`a1d6` 上一回退保留。 |
| 51 PG/queue/FK/scoped HTTP（03:13 历史） | 精确 51 独立验证 | fresh PG 升级、queue/FK、scoped HTTP 3/3 独立通过；private clone API cutover 仍单独进行中。 |
| 90f50c8 全量验证（03:40 历史） | 精确 `90f50c8`；`full-release-90f50c8.log` | exit 0：44/44 官方用例对应 47、企业 9/9（含 390 resize 通过）、访问切换/程序/单写者/回滚 2/2、中断停止 1/1、2 撤销；静态 907/907、8 个既有 lint 警告、route/OAS/format/docs/secret 干净、四个 Linux Go 模块 exit 0、真实 PG expectedPlan/owner transfer 通过、v0.47→0.48 OASDiff 无 breaking。 |
| 51 镜像与克隆（03:40 历史） | 独立 51 生产镜像；离线克隆后实际 HTTP WebOS | 镜像精确并归档；owner 200 且 hash/ID/generation 正确，同组织 404、异组织 403、匿名 401；同 SHA 最终 repack/恢复待进行；51 仅保留 44 + 8/9 窄根因，不宣称全绿。 |
| staged 订单/停机（03:40 历史） | `.tools/order-event-integrated`、`.tools/worker-outage-proof`，base `90f50c8` | 订单：一次真实晚到合成到达、工作区停止、replay 一份报告/一个 run、tamper 失败、真实事件零 ledger/balance/reserve/counters、Chrome 1440 重开「已完成」无变更；停机：world-clock 两 worker 在 03:35 到期均停、原 ID/DB/卷保留、恢复一次 accepted run/模型调用/扣费/文件/通知并进入下一 UTC 日；v2 日志。两项 opt-in 测试 review/format，未合并。 |
| 相邻证据（03:40 历史） | 巡星、租约、知识、视频、手动恢复 | 巡星 `0c6dcb9` 41/41 + 390/1440 精确 hash（单独显式重发）；租约 `f04b1ee` 真实 PG 计数无敏感 ID（不宣称系统级告警）；知识 72 定向测试、长引用第 65 行与晚到旧响应 390/1440 通过、租户 v2 到达授权但 viewer 阻断、owner 安装 v3 进行中；视频 terminal/HTTP 502 两宽度已证、typed 修复进行中；手动同 tab 52 UI 测试通过、实际 lost-response 待做。 |
| 90f50c8 最强完整（04:25 历史） | 精确 `90f50c8294101ebd172b09d838338ffe7dce7144`；04:25 整合 `b2610f4` | 正式 44/44（对应 47 项应用）、企业 9/9、访问切换/程序/单写者/回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销、静态 907、Linux 4 Go 模块；04:25 时最强完整已证；最终 T15 全部 47 精确 + Linux 测试 + 包 + 恢复与本地集成待做；不代表 04:25 同一 SHA 全部组合。 |
| fa3808e E3 授权（04:25 历史） | 真实 PostgreSQL/nerdctl/Chrome；lint `018dc3f`、`938bbef` | 正式浏览器/运行时套件 exit 0：应用 44/44（对应 47）、企业 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2；精确 live 共享 KB 授权正向/撤销；owner 200、未受邀 viewer 404、受邀 200、撤销后 404、异租户 403、错 scope 404；撤销后无元数据/body/cite；private save 未复制共享文本/ID；其归档静态运行 lint 失败已由 `018dc3f`、`938bbef` 修复对应行；不同 SHA 不表示全部组合。 |
| E1/E2 staged v2（04:25 历史） | E1 `.tools/order-event-integrated`：`dd8401c` + `018dc3f`，base `90f50c8`；E2 `.tools/worker-outage-proof`：`9af8de5` | E1：浏览器关闭/工作区停止后晚到事件，replay/tamper 无额外 run/report，1 CSV/run/receipt，无 charge/metering/notification，`formal-local-order-arrival-v2.log`。E2：两个实际 worker 在 03:35 到期期间均停，workspace/DB/volume 稳定，1 attempt/call/charge/artefact/notice 并进入下一 UTC 日，`formal-worker-outage-v2.log`。两项 opt-in 测试已合并，待最终 SHA 重放。 |
| 视频/租约/T16/51（04:25 历史） | `92b2ce4`/`938bbef`；`f04b1ee`；`e4639d6`；`51b1372` | 视频 Chrome 390/1440：terminal 需显式新动作与唯一 key，generic 502 仅轮询 prior；已合并，待最终 SHA 重放。租约：真实 PG 提交后计数，无 ID。T16：生产同栈镜像支持可选 dialog worker；计划调度由独立 Linux node-host 运行，需 nerdctl/containerd；stock both-mode 因无 runtime socket 早期拒绝；POSIX 26 + Compose 2。51：打包 node worker 字节在自有正式节点 `.139`，节点重启后 Chrome 1/1、1 call/charge/notice 与 owner 文件；精确最终 repack/恢复待做；较早 51 配对克隆 HTTP owner 200、同租户非 owner 404、异租户 403、匿名 401，volume/workload/file 精确。 |
| 容量/模型/手动/DST（04:25 历史） | `9af8de57f`；DeepSeek `9e2de41`；`.tools/manual-run-resume`；`.tools/schedule-wall-time` | 容量：2CPU/2048MiB 无 swap Docker cgroup 三轮，1/2/4/8 p95 581/1132/2202/4307ms，45/45 实际工作流，900 terminal 样本零 OOM/重启；8 超 3s、物理主机待证。DeepSeek：本地 catalog Chrome 390/1440 8/8，canonical 胜出，上游仅候选时保留 native temporary alias，legacy/compatible 手动保守；仅禁用草稿、无 probes/vendors；64 focused strict。手动策略 v3 实际 Chrome/Linux 通过（`formal-manual-lost-response-v3.log`）：自动采用原始历史 + 全程一次 POST、原始产物、零 mock/模型扣费；`b2610f4` 上 59 focused/strict/lint/format 与正式精确综合重放仍待；通用巡星 `.tools/xunxing-planned-run-resume` 进行中。DST `9e570fa`：范围限四个 Linux 包，真实 PG 7 项 recurrence/guard/notification 通过；已发布 runbook 记录 legacy 已持久化 due 保留及运行后果；future date-once 延后到显式 contract/catchup。 |
| 原生桌面（04:25 历史） | `v1.0.0` 标签 `2d9ce5e`；`desktop-048-proof.json` SHA256 `8AE49F7E4A07137FA3E81ECDB72475B4258B15FCE12FAA4D7F18006205E5B68C` | 实际对精确 `9e2de413` API 0.48，自有测试环境（DPAPI 隔离配置，本地合成 PKCE）：2 次原生续签、原生任务列表 + 模型设置、流式假模型 1 次、1 reserve/1 settle、剩余 0；无 cloud plan/notice 消费方；无默认浏览器交互。 |
| Weekday 语义 | weekly 证明；`b5e5eca` 整合 | 1/1 Chrome 精确 worktree，含 `0063` 与 additive `0.46` ISO weekday arrays，旧式 PUT/[] 已测；提交整合至 `b5e5eca`，默认企业 runner 已包含（`3283b7b`）。DST/overlap/catchup 等 T2 项仍待验。 |
| 访问切换附加套件 | `.tools/rc-enterprise-sweep`；01:54 重跑；02:15 正式组合 | 在 `qiyao-scheduled-a93fa92761f8` 通过精确一次定时（Chrome 关闭）、两项访问切换/回滚、节点中断停止恢复与 2 个撤销用例（终端 24ms、禁用账号 11ms、团队 websocket 23ms），前提为测试守卫接受精确 `qiyao-scheduled` 前缀；守卫已合并 `2249494`。01:37 历史：曾在过时实例名校验处中止，停止/恢复与撤销未执行。02:15 当前：正式 `qiyao-scheduled-2e52e8a09b96` 在同一 exit 0 组合中通过访问切换单写者回滚 2/2、真实中断停止 1/1 与 2 个账号/团队撤销，日志为 `full-release-weekly-rc-browser-output.log` 与 `full-release-weekly-rc.log`。 |
| 浏览器关闭 + 工作区休眠正式用例 | 历史 1 次，`qiyao-scheduled-b6974d75af03`，run `a39655d6-770d-4574-a153-5d3811253d7b`；01:37 E2；01:54 `7dfa7d0` 7h 观察；02:15 本地 TLS 503 重试 | 历史：单 worker claim/upstream/charge、节点重启后仍存活、许可分享成功。01:37：关闭 Chrome、两个调度 worker、一次请求/一次结算、持久产物与一条应用内通知、节点真实重启后仍可读且交互工作区停止；刻意注入 503（`formal-scheduled-retry.log`）run `b829fa58-18c9-47f7-92d1-8d1e3801018e` failed、attempts 3、仅 1 次供应商调用且无成功结果。01:54：01:45 首次因种子合成主题不匹配 fixture RSS，源检查点无匹配、0 次模型调用计数（fixture 在计数前拒绝）、3 次通用失败尝试且无产物/无扣费；01:50 修正后首次成功，用户浏览器与交互工作负载均停止（run `3f48a626-cf0c-4028-aa56-71203f438fd8`），attempts 1、一次扣费、持久 MD 精确；04:45 第二次仍已计划。02:15 当前：真实本地 TLS 503 重试 `69915d95…` 为一次 claim、两次上游调用（一次拒绝、一次成功）、一笔结算、一条应用内通知与 MD；无打开浏览器或活跃交互工作负载；已整合 `66f3f0a`。重试仍默认关闭，仅批准 mock 证明；真实路由需供应商 no-acceptance/no fee 合同。 |
| 企业演示（E1–E3） | `35b6291` 的 5/5 企业演示与历史独立证据；01:54 增量；02:15 6/6 含 weekly | E1：模拟付费市场结账不涉及；同源重复事件只消费一次；库存检查/告警；草稿与已拥有分离且其他组织不可见；人工审计与角色检查后一次演练放行；每草稿应用与 DB 去重守卫并行不同文件，01:54 为 21 个单元测试，桌面待续；每草稿多订单重放修复在 `.tools/night-approval-ledger`，未证明。E2：关闭 Chrome、两个调度 worker、一次请求/一次结算、持久产物与一条应用内通知、真实节点重启后仍可读；01:45/01:50 观察见上；零匹配修复在 `.tools/empty-brief`。E3：真实账号范围文档与人工升级；精确 5 个浏览器用例含首用、知识库与 3 条夜间订单测试断言；窄屏 focus/reveal clipped 问题待修；live permission source reader worker 已隔离，未写共享房间。02:15 当前：精确 `73c29df` 正式组合的企业演示为 6/6（含 weekly）；E1 后端去重 `870d3d7` 通过 7 个 Go 测试（含真实 PG 并发），一次审批/审计；草稿分支 standalone 3 项通过，第四项暴露误导性 post-release 文案，已修正，`78eb077` 组合待进行。E3 共享 KB 来源选择器为 scoped ephemeral 且 bounded，当前账号粘贴证据已确认，真实上游数据待进行。租户/组织级 RAG、真实 BI/ERP/信号、物理外设与外部通知仍待办。 |
| PostgreSQL 16.16 升级 | `TestQiyaoReleaseUpgradePreservesLegacyDataAndIsolation`；01:54 精确 `73c29df`；02:15 离线 Linux 四模块与精确 fresh PG | 01:37 历史：`2a0124b` 前核实旧数据保留、47 个新应用、租户与 owner 负例、重复迁移幂等。01:54 历史：精确 `73c29df` 真实 PostgreSQL 升级通过，保留旧数据与测试角色（`candidate-pg-upgrade-73c29df.log`）；桌面 `aa5a15b` 不调用这些 OS 路由，仅本地 `WorkflowChecks` 通过，原生二进制实时互操作待验。02:15 当前：离线 Linux Go 四个模块通过，精确 fresh PostgreSQL 升级通过；桌面原生二进制实时互操作仍待验。 |
| 配对快照恢复 | 本地实际产品 `c2756d6`；01:54 精确 `bade473`（`smoke-01a242205740`） | `c2756d6`：源 generation 2 可写；隔离数据库正常关闭；归档 `state` `b66935f1…`、`db` `06767432…`；PG16.16 克隆与源在 workspace/workload/volume UUID、generation、owner、tenant、文件哈希、UID/GID/mode 上一致；fence generation 2；源重启无损坏，API 双哈希一致，同组织非 owner 404、跨租户 403，start/stop 保持相同 ID 至 generation 3/4；临时克隆卷已删除；仅 soft-quota 元数据，无 live XFS。01:54：`bade473` 克隆离线 PG/state 身份、文件 SHA/模式与 fence 5 一致；源重启 API 为 owner 200、同组织非 owner 404、异组织 403 且 ID 不变，有效生命周期内 generation 5→6→7；克隆 API 未运行，快照本地启动仍待实际数据，不涉及真实支付或网络写入。 |
| 桌面与快照本地启动 | Desktop `aa5a15b`；克隆 `bade473` | Desktop `aa5a15b` 不调用这些 OS 路由，仅本地 `WorkflowChecks` 通过，原生二进制实时互操作待验；配对克隆的 API 未运行，快照本地启动仍待实际数据，不涉及真实支付或网络写入。03:40 历史：桌面源码 `aa5a15b`/`v1.0.0` 无 scope 消费方，不得声称 0.48 上已有真实二进制。 |
| 生产主机合成 | POSIX 与 compose；01:37 `3378a8b`；01:54 三镜像演练 | POSIX 26/26；compose 渲染 2/2（默认与 opt-in）；尚待跨集成候选复跑。01:37：`3378a8b` Windows Docker Desktop 生产 Dockerfile 六服务本地核验（全新迁移、公共 shell 就绪、匿名 401、无外部发布）；Trivy 0.76.2 三镜像 0 个可修复 high/critical（未修复项有意排除）；Docker 审计为按 SHA 键控的单独导出日志。01:54：`3378a8b` 三镜像演练助手在本机 Windows 源 `D9DCF92D` 通过 33 个单元测试、命名管道上六个服务及精确索引/平台 manifest 检查；正常本地 CLI 已并入 `73c29df`；无真实生产或 Linux 独立运行。 |
| 浏览器生命周期 | 旧路径与 orphan 补丁；02:15 `66f3f0a` | 旧嵌套用例 12.99s 通过；orphan 补丁独立复验仍在运行；`66f3f0a` 静态浏览器逻辑/契约通过，一个测试格式警告仍在隔离分支；不写最终通过 |
| 视觉 QA | 1440×900、390×844；02:15 `66` 移动端多维表格 | 截图已由 lead 与 reviewer 检查；policy reader `y=757` 超出 `clip=753`，3D slider `y=1013`（canvas `y=323…601`）；设计修复进行中；02:15 `66` 视觉验证移动端 AI 多维表格首批操作位于高级设置下方，宽屏适配，修复方向记录在 `.tools/table-mobile-start`；不写最终精确通过 |
| 性能 | 较早程序，`7dfa7d0`；01:37 检查点 8-level-start；02:15 诊断分支 | `npm run test:perf` 1/1；entry 511 ms（刻意设定的 5000 ms 参数另记）、cold open 757 ms / warm 436 ms；8-level-start 实测 4219ms p95，高于 3000ms 目标；已拒绝不安全的并发补丁，单启动夹具别名改进另立范围；02:15 当前 failure categories 与可选 cold-start stage diagnostics 分支不宣称性能改进；不据此宣称最终性能 |
| Soak | 短 soak 与实际观察；02:15 继续 | 短 soak 5/5 通过；实际 7h 观察在 `qiyao-scheduled-soak-dec05` 上以精确 `7dfa7d0` 约 00:00 CST 启动。01:54 历史：01:45 首次运行因 fixture 主题不匹配无匹配、0 次模型调用计数（fixture 在计数前拒绝）、3 次通用失败尝试且无产物/无扣费；01:50 修正后首次成功，用户浏览器与交互工作负载均停止（run `3f48a626-cf0c-4028-aa56-71203f438fd8`），04:45 第二次仍已计划，观察继续。02:15 当前：基线 `7dfa7d0` 自 00:00 起观察，01:50 修正后的任务已成功，第二次 04:45 仍待进行。03:13 历史：最新 sample 193/421 ok，04:45 第二次仍待观察；03:40 历史：最新 sample ≥217 ok，04:45 第二次仍待观察。04:50 历史：04:45 旧构建 `7dfa7d0` 第二独立账号/独立组织成功（attempts 1、恰一产物/模拟扣费、产物 ACL 2 owner 200/异租户 403、旧 fixture 无简报通知）。05:20 当前：精确 `728a620` 第二次独立 soak 05:08 成功（交互停止/Chrome 缺席、一次尝试、234 字节产物 owner 200、同租户非 owner 404、跨租户 403、一次模拟扣费/一条关联通知、`R/current-soak-due-proof-728a620.json`、05:08:00.053→00.522）；监控至约 08:44，较早 7 小时 soak 跨 07:00 仍在进行。**不得写已跑满完整时长或 7×24 已验收** |
| 生产就绪 | 全局 | **尚未形成生产就绪报告**；当前仅是本地候选证据；默认生产 opt-in 关闭，待供应商预验收契约，仅 mock 证据 |

**结论（02:15 历史）**：47 个应用全部保留；原产品在分别播种的 cohort 工作区为 47/47；同候选 `7dfa7d0` 为 43/44，唯一已知失败是 whiteboard 的 setup 前置条件；01:37 精确 `35b6291` 通过 44/44 官方用例与 5/5 企业演示；01:54 候选 `73c29df` 组合此前运行中；02:15 精确 `73c29df910f2e6a0e7edfdb99a485daac6f30acf` 正式 `qiyao-scheduled-2e52e8a09b96` exit 0，approved47 44/44、企业演示 6/6（含 weekly）、访问切换单写者回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销；weekly 证明已并入 `b5e5eca`；离线 Linux Go 四模块与精确 fresh PG 升级通过；配对恢复保留 01:54 证据。完整时长 soak 仍缺，第二次 04:45 待进行。任何报告必须分开陈述这些事实，且不得把本地候选写成生产就绪或完整商业就绪。

**02:52 检查点（历史，北京时间）**：精确 `a1d6e1bb2221a2fa84e288e5da2956df6eb353e0` 正式 `qiyao-scheduled-25578cfd102b` exit 0 并已停止（`full-release-notice-rc-a1d6e1b.log`）：47 项矩阵对应官方浏览器 44/44、企业演示 7/7、访问切换/程序/单写者/回滚 2/2、真实中断停止恢复 1/1、2 个账号/团队撤销。`a1d6` 选择集 3/3：通知打开返回 EXACT run 且返回焦点；503 场景单 worker claim、2 次供应商调用/1 笔扣费/一条已投递；无匹配 RSS 0 供应商/0 扣费。v0.46→0.47 OASDiff `[]` breaking；真实 PG 队列/API 通知、旧 PAT 403、owner+tenant、fenced cancel 通过；精确 `0064` 旧库升级 PASSED；配对离线克隆审计 `notice-paired-rescue-a1d6e1b.json` 证明 3 个运行/通知/产物、一个 owner 读取且 peer/跨租户被拒，无 live clone API。原生 73 精确 idle + network PASS，数据保留且禁用出口时新的授权入站仍可访问。

Node trace 分支 `a4fb4d4`：真实 45/45 上传/mock task/0 OOM，1/2/4/8 并发 p95 572/1065/2211/4306ms；8-stage lock p95 3122.86ms，仍高于 3s 阈值；无启动行为变化。Chrome 视觉样本精确 `66f3f0a`：17 个官方应用加 shell；窄表格 `e34d7f0`、合同保存 `8d213a2`、流程图 `ee239f1` 修复在桌面/窄屏验证；任务栏五窗口固定控件修复待真实截图。E1 `78eb077` 组合 4/4 独立发布分支，原子去重真实 PG `870d3d7`。精确隔离断网定时安全失败 `f26d1256…` 通过：固定中文原因、attempts 3、0 供应商/0 扣费；cleanup recheck 仍在 premerge。应用共享来源 bounded/revoked 原型尚未接线。仅本地一次合成订单到达试点，enqueue 预期计划快照守卫 `0.48` 待做；无外部事件、ERP 或真实财务。Soak `7dfa7d0` 02:52 sample 172 ok，01:50 修正后成功，04:45 待观察。生产精确 `3378` 全 high 扫描未含所列修复（services 83H/1C、web 1H、PG 91H/3C），MiniZip 不在 vendor 证据中；PostgreSQL 链接 libxml2 未解决，SQLite 未链接进主可执行文件。Web Caddy 隔离复核 `9033b17` 构建通过，未链接 go-jose/v3，两个 Caddy 配置离线校验通过（上游 [PR 8368](https://github.com/caddyserver/caddy/pull/8368)、libxml2 [CVE-2026-6653](https://security-tracker.debian.org/tracker/CVE-2026-6653)）；完整三镜像最终版未做。最新安全工作仅本地，无 push/deploy/真实费用。

**03:13 检查点（历史，北京时间）**：独立精确 `51b1372` 全量构建产出三个 OCI 身份；隔离六服务（5 healthy + 已迁移 PG）本地 canary exit 0；两个 Caddy 配置离线校验通过。精确 Web 0 high/critical（含未修复），services 83 high/1 critical、PG 91 high/3 critical（不含所列修复）；high/critical 中零已知可修复项、零 secret；无真实 TLS/部署；证据为外部本地 `release-canary-51b1372-4ee8` footer。精确 51 前端 907/907，契约、fmt/diff/secret/docs 通过；原 Chrome 用例 44/44 通过。企业 interim 未全绿：03:10 `night-order-390` 在 resize 后 forced launchpad 短暂位于 viewport 之外；按原样记录该失败，独立修复分支 `.tools/dock-viewport-transition`。不宣称完整 51 组合通过；上一回退 `a1d6` 保留。51 精确 fresh PG 升级、queue/FK、scoped HTTP 3/3 均独立通过；private clone API cutover 仍单独进行中。Soak 最新 sample 193/421 ok，04:45 第二次仍待观察。测试数据均为本地 mock/安全夹具，无真实支付、TLS、部署、远端副作用或供应商调用。

**03:40 检查点（历史，北京时间）**：最新完整验证精确 `90f50c8`，正式日志 `full-release-90f50c8.log` exit 0：47 项矩阵对应官方浏览器 44/44、企业演示 9/9（含 390 resize 通过）、访问切换/程序/单写者/回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销。静态前端 907/907，8 个既有 lint 警告（非新增）；route/OAS/format/docs/secret 干净；四个 Linux Go 模块 exit 0；真实 PG expectedPlan/owner transfer 测试在已合并 `90f50c8` 全部通过；v0.47→0.48 OASDiff 无 breaking。较早精确 `51b1372` 不得写成全绿组合：保留官方浏览器 44/44 与企业 8/9，未通过项根因收窄至 390 resize 后 forced launchpad 短暂超出 viewport。独立 51 生产镜像精确并已归档；克隆离线配对后实际 HTTP WebOS 为 owner 200 且 hash/ID/generation 正确，同组织 404、异组织 403、匿名 401；同 SHA 最终 repack/恢复仍待进行。`.tools/order-event-integrated` 基于 `90f50c8` 的 staged 订单证明：一次真实晚到合成到达、工作区停止、replay 仅一份报告/一个 run、tamper 失败、真实事件零 ledger/balance/reserve/counters，实际 Chrome 1440 重开后状态「已完成」且无变更，v2 日志留证。`.tools/worker-outage-proof` 基于 `90f50c8` 的 staged 停机证明：world-clock 两 worker 在到期（03:35）期间均停止，原 ID/DB/卷保留，恢复后一次 accepted run、一次模型调用/扣费、文件与通知，并推进到下一个 UTC 日，`formal-worker-outage-v2.log` 留证。两项 opt-in 测试均处于 review/format，尚不宣称已合并。巡星复用输入精确 `0c6dcb9` 41/41，390/1440 Chrome 精确 hash 证明，需单独显式重发。租约恢复 `f04b1ee` 在真实 PG 与计数上通过，无敏感 ID，不宣称系统级告警。知识 72 个定向测试，长引用第 65 行与晚到旧响应在 390/1440 实际本地浏览器通过；真实租户用例 v2 到达授权但安装被 viewer 阻断，owner 安装 v3 进行中。视频 terminal 与 HTTP 502 已在两个 Chrome 宽度证明，typed 修复进行中。手动同 tab 恢复 52 个 UI 测试通过，实际 lost-response 用例仍计划。T16 精确 services 镜像缺少本地运行时 CLI/socket，两者为 prime bug；不存在打包安全绕过，修复在 `.tools/production-worker-runtime` 并保留 standalone node-host 支持；临时结论，不宣称正式部署。桌面源码 `aa5a15b`/`v1.0.0` 无 scope 消费方，不得声称 0.48 上已有真实二进制。Soak 最新 sample ≥217 ok，04:45 第二次仍待观察。测试数据均为本地 mock/安全夹具，无真实支付、TLS、部署、远端副作用或供应商调用。

**04:25 检查点（历史，北京时间；04:25 整合 `b2610f4`）**：最强完整已证仍为精确 `90f50c8294101ebd172b09d838338ffe7dce7144`：正式 44/44（对应 47 项应用）、企业演示 9/9、访问切换/程序/单写者/回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销、静态前端 907、Linux 四个 Go 模块。以下证据来自不同精确 SHA，不代表 04:25 同一 SHA 全部组合，最终同 SHA 重放仍待：精确 `fa3808e` 正式浏览器/运行时套件 exit 0：应用 44/44（对应 47）、企业 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2，含精确 live 共享 KB 授权正向/撤销；其归档静态运行 lint 失败，`018dc3f`、`938bbef` 修复对应行。精确 `9e2de41` 静态 exit 0：前端 981/981（138 文件）、既有 8 个 lint 警告，契约/兼容性/format/docs/secret 通过。E1 晚到订单、E2 停机与 typed video `92b2ce4`/`938bbef` 已合并，待最终 SHA 重放。手动策略 v3 实际 Chrome/Linux 通过（`formal-manual-lost-response-v3.log`）：自动采用原始历史 + 全程一次 POST、原始产物、零 mock/模型扣费；`b2610f4` 上 59 focused/strict/lint/format 与正式精确综合重放仍待；通用巡星 `.tools/xunxing-planned-run-resume` 进行中。DST `9e570fa`：范围限四个 Linux 包，真实 PG 7 项 recurrence/guard/notification 通过；已发布 runbook 记录 legacy 已持久化 due 保留及运行后果；future date-once 延后到显式 contract/catchup。原生桌面 `v1.0.0` 标签 `2d9ce5e`，产物证明 `desktop-048-proof.json` SHA256 `8AE49F7E4A07137FA3E81ECDB72475B4258B15FCE12FAA4D7F18006205E5B68C`：实际对精确 `9e2de413` API 0.48，自有测试环境（DPAPI 隔离配置，本地合成 PKCE）；2 次原生续签、原生任务列表 + 模型设置、流式假模型 1 次、1 reserve/1 settle、剩余 0；无 cloud plan/notice 消费方，无默认浏览器交互。T14 I3 新增键盘市场初始/catalog503 focus + 行内详情重试，以及可选桌面应用 chunk 预热且不改变契约 5 秒动画；owner `.tools/market-keyboard`、`.tools/desktop-entry-preload`，Chrome 390/1440 验收待做。其余 04:15 证据保留：T16 `e4639d6`（生产同栈镜像支持可选 dialog worker；计划调度由独立 Linux node-host 运行，仍需 nerdctl/containerd；stock both-mode 因无 runtime socket 早期拒绝；POSIX 26 + Compose 2）、`51b1372`、容量 `9af8de57f`、DeepSeek `9e2de41`、租约 `f04b1ee`。较早 7 小时 `7dfa7d0` soak 的 01:50 结果稳定，04:45 第二次仍待观察。最终 T15 仍待全部 47 精确 + Linux 测试 + 包 + 恢复与本地集成。本次文档补丁仅编辑本文件、夜间 TODO 与 47 项验收矩阵，不执行网络、shell、密钥、git 或代码操作。

**04:50 检查点（历史，北京时间；HEAD `728a620`）**：最强同 SHA 完整组合为 `b2610f4`（短 SHA，本地证明）：真实 Linux AMD64/PostgreSQL/Chrome 正式 44/44（对应 47）、企业 9/9、访问切换/程序/回滚 2、真实中断停止 1、账号与团队撤销 2、exit 0；静态 1017/1017（139 文件）、8 个既有 lint 警告、契约/types/format/doc/secret 干净；Linux 4 Go 模块 exit 0；精确手动原始恢复 1/1（一次请求、原始回执/产物、无模型/扣费）；`b2610f4` 不含较新 UI。日志 `full-release-b2610f4.log`、`candidate-static-b2610f4.log`、`candidate-linux-go-b2610f4.log`、`formal-manual-lost-response-b2610f4.log`。04:45 soak 精确旧构建 `7dfa7d0`：第二独立账号 `other@deos.local`、独立组织，交互停止且浏览器关闭，run `18600d27…` 04:45:00 到期、04:45:01 成功、attempts 1、恰一产物与模拟扣费；01:50 早先成功，01:45 首次 fixture 不匹配安全失败且无扣费；`baseline-soak-due-run-proof.json`；产物 ACL 2 个 owner 200、异租户 403，以 `baseline-soak-due-artifact-acl.json` 回读精确 SHA；旧 fixture 无简报通知；健康样本 285+/421，七小时观察仍在进行，07:00 soak 待；不得为旧构建宣称通知证明（旧 fixture 无简报通知）。`7adccc2` 跨入口运行恢复：真实 Chrome/PG/nerdctl 3/3、policy→same 及双向巡星、真实 202 丢失后 GET 采用同一 scoped ID、无 POST 重发/零扣费、113 稳定单测（`formal-manual-cross-v1.log`），更窄 policy 原子 CAS 复用同一加锁 helper。`728a620` 显式取消 390/1440 实际：Back 恢复焦点且零 POST、Confirm 恰一 owner 200、未来计划不变、非 owner 404/跨 403/禁用 401、两 worker 恢复后 PG attempt 0/audit 1/无产物或扣费（`policy-cancel-real-proof.json`，scoped 64 tests）；焦点浏览器测试精确草稿（仅后置 format），terminal/未知副作用 PG 测试。UI 证据为不同 SHA：`d3984f7` 既有五秒门内预热、浏览器 4/4、1.2s 合成延迟门后实际节省约 920/934ms、20 负向路由（local-only）；`6290e39` 市场真实 11 focus/retry 检查 390/1440 + 80 计时（自有夹具）、18 Tabs→max1、catalog/details 同一 GET/焦点；同 SHA 网络/同栈 dialog worker 真实 Chrome+nerdctl 网络部署→仅 RFC1918→关闭、ID/文件与授权入站保留 1/1，同栈 dialog worker 以精确 Linux/amd64 服务健康启动、localhost 合成 node/gateway、无 runtime socket/port、5 个真实 config validator 结果，仅启动未执行对话，PG/Web 用较早 base。可选 idle smoke 普通 2/2（基础 workspace+idle）与定时 4/4（3 daily+idle）均实际通过，真实 terminal/WebSocket 保留文件/卷；已整合 `0661b37`。精确 `6290e39` 设计审计新增三个独立 P1 TODO：`.tools/night-mobile-action`（夜间移动端操作在折叠下方；390 实测 y911→483、4/4 本地+Chrome 2/2，topic 提交稍后，范围检查，不计入 pinned HEAD `728a620`）、`.tools/poster-first-action`（海报首操作错误在折叠下方）、`.tools/window-entry-keyboard`（打开后焦点留在页面主体，需 26–27 次 Tab 才进入应用），owner C12/复核 C11，安全窄验收见下表。最终同 SHA 发布、精确包+归档恢复、07:00 soak 与 09:00 实际交接仍待；不宣称生产就绪或完整商业就绪。

**05:20 检查点（当前，北京时间；HEAD `01de365`）**：最强同 SHA 完整组合为 `26cb3dd`（短 SHA，本地证明）：真实 Linux AMD64/PostgreSQL/Chrome 正式 45/45 官方浏览器用例并映射全部 47 项（新增 Poster 移动端用例）、企业演示 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2、真实 WorkspaceIdle 1/1、正式 exit 0，日志 `full-release-26cb3dd.log`；静态 1045/1045（140 文件）、8 个既有 lint 警告（非新增）、types/contract/format/docs/secret 通过；Linux 四个 Go 模块全部 exit 0。同精确 `26cb3dd` 企业 opt-in 3/3（`R/formal-enterprise-extra-26cb3dd.log`）：E3 scoped owner 访问及撤销/peer/其他租户拒绝，E1 晚到事件 replay/tamper 仅一份 CSV/报告且零模型/扣费，E2 网络策略安全失败 retry 3 且零模型/扣费；同 SHA 双 worker 停机独立证明待做。05:08 较新精确 `728a620` 第二次独立 soak 在交互停止且 Chrome 缺席下运行：一次尝试、234 字节产物 owner 200、同租户非 owner 404、跨租户 403、一次模拟扣费与一条关联通知；正向 `R/current-soak-due-proof-728a620.json`；实际 05:08:00.053→00.522；监控保留至约 08:44，较早 7 小时 soak 跨 07:00 仍在进行。`2e5ed38` 导航窗口精确草稿在 390/1440 实际 Chrome 14/14：从 Market 新建与已打开窗口、首次自然 Tab 到 Topic、保留先前选择的前景控件及标题栏/dock；冷启动保存的 Settings/Policy 延迟 catalog 启动回归已修正并验证。`01de365`（05:20 集成 HEAD；按已知上下文核验）新增 owned 只读精确定时通知简报下载：真实 Chrome 正向精确字节、无额外运行或扣费；21 focused/test static 含 late body guard 与不可信路径；未扩大发布范围。`.tools/policy-delivery-visibility` 范围限旧不可编辑 email 的既有可见性/显式移除且仅保存计划；76 单元就绪；真实 PG narrow/wide 运行中；无真实通知。`.tools/ledger-page-export` 已整合 `f5f33ef`：显式过滤的单个当前页，复用既有 CSV helper、无外部请求；scoped 11 tests，390/1440 原生 Chrome、合成 HTTP、clean ready 稳定过滤，仅登记页行并中和公式。`.tools/live-demo-steps` 在只读真实 dry-run 下提供手动说明；最终同 SHA 待做。已研究公开模式供后续 T2 missed-run/backfill 与 T5 取消参考（主链接 [Temporal docs source](https://github.com/temporalio/documentation/blob/main/docs/encyclopedia/workflow/schedule.mdx) 与 [GitHub Actions run cancellation](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/cancel-a-workflow-run)）；不宣称这些供应商已实现。47 项映射保留；本检查点无生产/远程/供应商动作，不宣称生产就绪或完整商业就绪。

**02:52 归属与待证（历史）**：T15/C15 正式组合（本文件，`.tools/proof-checkpoint`）；I1（T7/T6）C12（`.tools/notice-run-contract`、`.tools/notice-run-view`）；E1 C13（`.tools/night-approval-ledger`）；T14 C12（`.tools/table-mobile-start`）；T16 C15（`feat/qiyao-production-wiring`）；T1 C01 soak；E2 C14 / T11 C05（`.tools/empty-brief`）；配对克隆 T12 C10。剩余证明：同候选 47 全绿（44/44 官方用例仅对应 47 矩阵）、04:45 soak、`f26d1256…` cleanup recheck、任务栏真实截图、共享来源接线、计划快照守卫 `0.48`、live clone API/本地启动、8-stage p95≤3s、生产所列修复与完整三镜像、真实生产/Linux 独立运行。优先级变化：仅新增 `f26d1256…` cleanup recheck 与 04:45 soak 为冻结前收尾项，其余按原优先级保留。本块为 02:52 时点状态；正文 02:15 行/结论保留为历史。

**03:13 归属与待证（历史）**：T15/C15 与本轮文档仍为 `.tools/proof-checkpoint`；390 修复在 `.tools/dock-viewport-transition`；plan guard 在 `.tools/expected-agent-plan`；本地订单到达在 `.tools/local-order-arrival`；KB 在 `.tools/kb-shared-input`、`.tools/kb-shared-proof`；video 失败态恢复在 `.tools/video-failed-recovery`；巡星复用提示在 `.tools/xunxing-reuse-input`；手动同 tab 继续在 `.tools/manual-run-resume`。以下为下一步行；未通过前不勾选。

| 优先级 | 下一步 / worktree | Owner（复核） | 价值 | 依赖 | 验收 |
| --- | --- | --- | --- | --- | --- |
| P0 | 390 修复并重跑；`.tools/dock-viewport-transition` | C13（E1；C14） | 恢复企业 interim 全绿；为完整 51 组合复跑提供前提 | 03:10 失败复现；精确 51 构建 | resize 后 forced launchpad 保持在 viewport；`night-order-390` 通过；enterprise interim 重跑全绿 |
| P0 | scoped replay 与 original-plan ownership guard；`.tools/expected-agent-plan` | C11（T13；C12） | 防止后续执行偏离授权计划与 OAS drift | 精确 51 基线 | 四个真实 PG 测试先于 follow-on 通过；OAS 0.47→0.48 `[]` breaking |
| P1 | 真实本地订单到达；`.tools/local-order-arrival` | C13（E1；C14） | 从合成试点推进到真实本地到达证据 | `.tools/expected-agent-plan` guard | 7 个 direct owned Node 测试通过；guard 前不宣称真实 watcher，guard 后补真实 watcher 证据 |
| P1 | permission-aware KB；`.tools/kb-shared-input`、`.tools/kb-shared-proof` | C09（T10、E3；C10） | 共享 KB 输入与授权/撤销证明 | T10/E3 ACL 范围 | 47 UI/type 测试通过；prompt fix stale metadata；same-SHA manual viewer revoke proof |
| P1 | video 具体失败态恢复；`.tools/video-failed-recovery` | C12（T14；C11） | 失败态可恢复而非仅提示 | T14 失败态范围 | 具体失败态恢复用例通过并留证；未通过前不写完成 |
| P1 | 巡星复用提示；`.tools/xunxing-reuse-input` | C12（T14；C11） | 复用输入提示可验证 | T14/T10 流程 | 复用提示在目标流程通过并留证；不宣称真实上游 |
| P1 | 手动同 tab 继续；`.tools/manual-run-resume` | C12（T14；C11） | 无需新开 tab 的手动恢复 | helper 进行中；`.tools/expected-agent-plan` guard | helper 完成；同 tab resume 用例通过；guard 依赖满足 |

**03:40 归属与待证（历史）**：T15/C15 与本轮文档在 `.tools/proof-checkpoint`；`90f50c8` 全量已 exit 0，以下仅列冻结前剩余下一步；未通过前不勾选，不以单点通过代替同 SHA 闭环。

| 优先级 | 下一步 / worktree | Owner（复核） | 价值 | 依赖 | 验收 |
| --- | --- | --- | --- | --- | --- |
| P0 | 同 SHA 最终 repack/恢复；精确 `90f50c8` | C15（C01） | 闭合 51 镜像与同 SHA 恢复 | `90f50c8` 全量 exit 0；51 镜像已归档 | 同一 SHA repack 与恢复通过并留证；未完成前不写闭环 |
| P0 | order-event / worker-outage opt-in 测试 review/format；`.tools/order-event-integrated`、`.tools/worker-outage-proof` | C13/C14（互审；C15） | 将 staged 证明转为可合并测试 | base `90f50c8`；v2 日志 | review/format 通过；合并前不得宣称已合并 |
| P0 | 04:45 soak 第二次观察；`.tools/proof-checkpoint` | C01（C15） | 完成冻结前 soak 收尾 | `7dfa7d0` 观察 | 04:45 第二次实际结果留证；未到点不写完成 |
| P1 | 巡星显式重发；`.tools/xunxing-reuse-input` | C12（T14；C11） | 复用输入证明落地 | `0c6dcb9` 41/41；390/1440 精确 hash | 单独显式重发并留证；不宣称真实上游 |
| P1 | video typed 修复；`.tools/video-failed-recovery` | C12（T14；C11） | 失败态可恢复 | terminal/HTTP 502 两宽度已证 | typed 修复用例通过；未通过不写完成 |
| P1 | 手动同 tab 实际 lost-response；`.tools/manual-run-resume` | C12（T14；C11） | 完成手动恢复 | 52 UI 测试通过 | 实际 lost-response 用例通过；计划项不勾选 |
| P1 | knowledge owner 安装 v3；`.tools/kb-shared-input`、`.tools/kb-shared-proof` | C09（T10、E3；C10） | 解除 viewer 阻断 | 72 定向测试；v2 到达授权 | owner 安装 v3 通过并留证；不宣称 org-wide RAG |
| P1 | T16 runtime 修复；`.tools/production-worker-runtime` | C15（C01） | 补齐镜像本地运行时 | 精确 services 镜像缺 CLI/socket | 保留 standalone node-host；不宣称正式部署 |
| P1 | lease 恢复证据归档；`f04b1ee` | C05（C06） | 租约接管与计数 | 真实 PG | 计数与日志留证；不宣称系统级告警 |
| P1 | 桌面真实二进制互操作；`aa5a15b`/`v1.0.0` 来源 | C15（C01） | 验证 0.48 桌面 | 源码无 scope 消费方 | 实际二进制证据前不写已通过 |

**04:25 归属与待证（历史）**：T15/C15 与本轮文档在 `.tools/proof-checkpoint`；04:25 整合 `b2610f4`，最强完整已证仍为 `90f50c8294101ebd172b09d838338ffe7dce7144`。下表区分已证的精确/限定证据与仍需收口的新工作；未通过前不勾选，不以限定证据代替同 SHA 全量，也不表示 04:25 同一 SHA 全部组合。

| 优先级 | 用户价值 | 依赖 | Owner（复核）/ worktree | 验收 | 状态 | 精确新证据 |
| --- | --- | --- | --- | --- | --- | --- |
| P0 | 冻结前锁定最强完整候选与同 SHA 恢复，避免把限定证据写成全量 | `90f50c8` 全量 exit 0；51 镜像已归档 | C15（C01）/ `.tools/proof-checkpoint`、51 repack | 同 SHA repack/恢复通过；最终 47 精确 + Linux 测试 + 包 + 恢复 + 本地集成 | ✅ 最强完整已证；⬜ 收口待做 | `90f50c8294101ebd172b09d838338ffe7dce7144`：正式 44/44（对应 47）、企业 9/9、访问切换/程序/单写者/回滚 2/2、真实中断停止 1/1、2 撤销、静态 907、Linux 4 Go 模块；04:25 整合 `b2610f4`；最终 T15 全部 47 精确 + Linux 测试 + 包 + 恢复与本地集成仍待 |
| P0 | 证明 E3 授权/撤销不泄漏，闭合私有问答安全边界 | `fa3808e`；lint `018dc3f`、`938bbef` | C09（C10）/ `.tools/kb-shared-input`、`.tools/kb-shared-proof` | 正式浏览器/运行时套件 exit 0；撤销后无元数据/正文/引用；同 SHA 静态/全组合重放 | ✅ 正式套件 exit 0；⬜ 同 SHA 收口 | 真实 PostgreSQL/nerdctl/Chrome：正式套件 exit 0，应用 44/44（对应 47）、企业 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2，含精确 live 共享 KB 授权正向/撤销；owner 200、未受邀 viewer 404、受邀 200、撤销 404、异租户 403、错 scope 404；撤销后无元数据/body/cite；private save 未复制共享文本/ID；归档静态 lint 失败已由 `018dc3f`、`938bbef` 修复；不同 SHA 不表示全部组合 |
| P0 | 真实晚到订单只执行一次且不产生额外扣费/通知 | `dd8401c`、`018dc3f`、base `90f50c8` | C13（C14）/ `.tools/order-event-integrated` | v2 日志 + 已合并 + 最终 SHA 重放 | ✅ 限定已证；✅ 已合并；⬜ 最终 SHA 重放 | synthetic standalone listener `dd8401c` + lint `018dc3f`；staged v2 base `90f50c8`，浏览器关闭/工作区停止后晚到事件；replay/tamper 无额外 run/report；1 CSV/run/receipt；无 charge/metering/notification；`formal-local-order-arrival-v2.log` |
| P0 | 证明停机跨越到期点不重复执行 | `9af8de5` | C14（C05）/ `.tools/worker-outage-proof` | v2 日志 + 已合并 + 最终 SHA 重放 | ✅ 限定已证；✅ 已合并；⬜ 最终 SHA 重放 | 两个实际 worker 在 03:35 到期期间均停；workspace/DB/volume 稳定；1 attempt/call/charge/artefact/notice；进入下一 UTC 日；`formal-worker-outage-v2.log` |
| P0 | 完成长时运行收尾 | `7dfa7d0` 观察 | C01（C15）/ `.tools/proof-checkpoint` | 04:45 第二次实际结果 | 🧪 01:50 稳定；04:45 待观察 | 较早 7 小时 `7dfa7d0` soak 的 01:50 结果稳定，04:45 第二次仍待 |
| P1 | 失败态可恢复且不重复请求 | `92b2ce4`、`938bbef` | C12（C11）/ `.tools/video-failed-recovery` | typed 修复已合并 + 最终 SHA 重放 | ✅ 390/1440 已证；✅ 已合并；⬜ 最终 SHA 重放 | Chrome 390/1440：terminal 需显式新动作与唯一 key；generic 502 仅轮询 prior |
| P1 | 浏览器丢失响应后可继续而不新开 tab | `.tools/manual-run-resume` | C12（C11）/ `.tools/manual-run-resume` | v3 实际 Chrome/Linux 通过；`b2610f4` 59 focused/strict/lint/format 与正式精确综合重放 | ✅ v3 实际通过；⬜ 最终重放 | v3 实际 Chrome/Linux 通过（`formal-manual-lost-response-v3.log`）：自动采用原始历史 + 全程一次 POST、原始产物、零 mock/模型扣费；`b2610f4` 上 59 focused/strict/lint/format 与正式精确综合重放仍待；通用巡星 `.tools/xunxing-planned-run-resume` 进行中 |
| P1 | 民生日历时区行为可审计 | `9e570fa` | C01（C15）/ `.tools/schedule-wall-time` | 四个 Linux 包范围；真实 PG recurrence/guard/notification；runbook 记录 legacy due | ✅ 真实 PG 7 项通过；⬜ future date-once | DST `9e570fa`：范围限四个 Linux 包；真实 PG 7 项 recurrence/guard/notification 通过；已发布 runbook 记录 legacy 已持久化 due 保留及运行后果；future date-once 延后到显式 contract/catchup |
| P1 | 原生桌面可对 0.48 实际互操作 | `v1.0.0`/`2d9ce5e` | C15（C01）/ 桌面发布标签 | 实际对精确 `9e2de413` API 0.48；产物证明 | ✅ 实际已证 | `desktop-048-proof.json` SHA256 `8AE49F7E4A07137FA3E81ECDB72475B4258B15FCE12FAA4D7F18006205E5B68C`；2 次原生续签、原生任务列表 + 模型设置、流式假模型 1 次、1 reserve/1 settle、剩余 0；无 cloud plan/notice 消费方，无默认浏览器交互 |
| P1 | 键盘可用且错误态可恢复 | `.tools/market-keyboard` | C12（C11）/ `.tools/market-keyboard` | 市场初始/catalog503 focus + 行内详情重试；Chrome 390/1440 | ⬜ 待做 | T14 I3 键盘市场初始/catalog503 focus + 行内详情重试；Chrome 390/1440 验收待做 |
| P1 | 首屏可更快且不改变契约动画 | `.tools/desktop-entry-preload` | C12（C11）/ `.tools/desktop-entry-preload` | 可选桌面应用 chunk 预热；不改变契约 5 秒动画；Chrome 390/1440 | ⬜ 待做 | T14 I3 可选桌面应用 chunk 预热，不改变契约 5 秒动画；Chrome 390/1440 验收待做 |
| P1 | 补齐全量发布收口 | `90f50c8` + 修复候选 | C15（C01）/ `.tools/proof-checkpoint` | 全部 47 精确 + Linux 测试 + 包 + 恢复 + 本地集成 | ⬜ 待做 | 当前最强完整仅 `90f50c8`；`fa3808e` 正式套件 exit 0、`9e2de41` 静态 exit 0，但为不同 SHA；04:25 整合 `b2610f4`；同 SHA 全组合仍待 |
| P1 | 生产 worker 镜像具备可运行运行时 | `e4639d6` | C15（C01）/ `.tools/production-worker-runtime` | 生产同栈镜像支持可选 dialog worker；计划调度由独立 Linux node-host 运行 | ✅ 限定已证；⬜ 独立节点待做 | `e4639d6`：生产同栈镜像支持可选 dialog worker；计划调度由独立 Linux node-host 运行，需 nerdctl/containerd；stock both-mode 因无 runtime socket 早期拒绝；POSIX 26 + Compose 2 |
| P1 | 验证打包 node worker 可跨重启执行 | `51b1372` | C15（C01）/ 51 repack | 精确最终 repack/恢复 | ✅ 限定已证；⬜ repack/恢复待做 | `51b1372` 打包 node worker 字节在自有正式节点 `.139`，节点重启后 Chrome 1/1、1 call/charge/notice 与 owner 文件；较早 51 真实配对克隆 HTTP owner 200、同租户非 owner 404、异租户 403、匿名 401，volume/workload/file 精确 |
| P1 | 约束资源下容量可预测 | `9af8de57f` | C01（C15）/ `.tools/proof-checkpoint` | 8 并发与物理主机 | ✅ 限定已证；⬜ 8/物理主机待做 | 2CPU/2048MiB 无 swap Docker cgroup 三轮；1/2/4/8 p95 581/1132/2202/4307ms；45/45 实际工作流；900 terminal 样本零 OOM/重启；8 超 3s、物理主机待证 |
| P1 | 本地模型目录选择可解释且不误接供应商 | `9e2de41` | C05（C06）/ `feat/qiyao-model-inspector` | 8/8 两宽度 + strict；disabled drafts 无 probes/vendors | ✅ 限定已证 | DeepSeek `9e2de41` 本地 catalog Chrome 390/1440 8/8；canonical 胜出；上游仅候选时保留 native temporary alias；legacy/compatible 手动保守；仅禁用草稿、无 probes/vendors；64 focused strict |
| P1 | 租约指标可审计且不泄漏 ID | `f04b1ee` | C05（C06）/ `f04b1ee` | 真实 PG 提交后计数留证 | ✅ 限定已证 | 实际 PG 提交后计数，无 IDs；不宣称系统级告警 |

**04:50 归属与待证（历史）**：HEAD `728a620`；最强同 SHA 完整 `b2610f4`（不含较新 UI）。下表仅列 04:50 新增/仍需收口项；04:25 及更早表保留为历史。未通过前不勾选，不同 SHA 不表示同一组合。

| 优先级 | 用户价值 | 依赖 | Owner（复核）/ worktree | 验收 | 状态 | 04:50 精确证据 |
| --- | --- | --- | --- | --- | --- | --- |
| P0 | 冻结前形成最终同 SHA 发布与精确恢复 | `b2610f4` 已同 SHA exit 0 | C15（C01）/ `.tools/proof-checkpoint`、打包 | 最终同 SHA 发布；精确包+归档恢复；09:00 实际交接 | ✅ 最强同 SHA 完整已证；⬜ 发布/恢复/交接待做 | `b2610f4`（短 SHA）：真实 Linux AMD64/PostgreSQL/Chrome 正式 44/44=47、企业 9/9、访问/程序/回滚 2、中断 1、账号/团队撤销 2、exit 0；静态 1017/1017、139 文件、8 既有 lint；契约/types/format/doc/secret 干净；Linux 4 Go exit 0；手动原始恢复 1/1（一次请求、原始回执/产物、无模型/扣费）；日志 `full-release-b2610f4.log`/`candidate-static-b2610f4.log`/`candidate-linux-go-b2610f4.log`/`formal-manual-lost-response-b2610f4.log`；不含较新 UI |
| P0 | 完成长时运行收尾且不误报通知 | 精确旧构建 `7dfa7d0` | C01（C15）/ `.tools/proof-checkpoint` | 04:45 实际结果留证；07:00 soak | 🧪 04:45 已成功；⬜ 07:00 待观察 | 第二独立账号 `other@deos.local`、独立组织、交互停止且浏览器关闭；run `18600d27…` 04:45:00 到期、04:45:01 成功、attempts 1、恰一产物与模拟扣费；01:50 早先成功；01:45 首次 fixture 不匹配安全失败且无扣费；产物 ACL 2 个 owner 200、异租户 403，以 `baseline-soak-due-artifact-acl.json` 回读精确 SHA；旧 fixture 无简报通知；`baseline-soak-due-run-proof.json`，健康样本 285+/421；七小时仍在进行；不得为旧构建宣称通知证明 |
| P1 | 跨入口运行恢复不重复提交/扣费 | `7adccc2` | C12（C11）/ `.tools/manual-run-resume` | 真实 Chrome/PG/nerdctl 3/3；202 丢失后 GET 采用同一 scoped ID；无 POST 重发/零扣费 | ✅ 已证；⬜ 更窄 policy CAS 进行中 | policy→same 及双向巡星；真实 202 丢失后 GET 采用同一 scoped ID；113 稳定单测；`formal-manual-cross-v1.log` |
| P1 | 显式取消只执行一次且保留未来计划 | `728a620` | C12（C11）/ `.tools/manual-run-resume` | 390/1440 实际；Back 零 POST；Confirm 恰一 owner；负例 404/403/401；两 worker 恢复后无产物/扣费 | ✅ 已证 | Back 恢复焦点且零 POST；Confirm 恰一 owner 200；未来计划不变；非 owner 404/跨 403/禁用 401；PG attempt 0/audit 1/无产物或扣费；焦点浏览器测试精确草稿（仅后置 format）；terminal/未知副作用 PG 测试；`policy-cancel-real-proof.json`；scoped 64 tests |
| P1 | 预热不改变五秒契约门 | `d3984f7` | C12（C11）/ `.tools/desktop-entry-preload` | 既有门内；浏览器 4/4；负向路由 | ✅ local-only | 1.2s 合成延迟门后实际节省约 920/934ms；20 负向路由；不宣称生产性能 |
| P1 | 市场键盘/焦点与计时 | `6290e39` | C12（C11）/ `.tools/market-keyboard` | 390/1440 自有夹具；18 Tabs→max1；catalog/details 同一 GET/焦点 | ✅ 自有夹具已证 | 11 focus/retry 检查 + 80 计时；仅自有夹具 |
| P1 | 网络与同栈 dialog worker 启动边界 | `6290e39` | C15（C01）/ 生产接线 | 真实 Chrome+nerdctl 网络部署→仅 RFC1918→关闭；dialog worker 仅启动 | ✅ 1/1；⬜ 对话执行未做 | ID/文件与授权入站保留；精确 Linux/amd64 服务健康，localhost 合成 node/gateway，无 runtime socket/port；5 个真实 config validator 结果；PG/Web 较早 base；仅启动不执行对话 |
| P1 | Idle 定时与每日应用保留文件/卷 | opt-in | C01（C15）/ `.tools/formal-idle-gate` | 可选 idle smoke：普通 2/2（基础 workspace+idle）、定时 4/4（3 daily+idle）；真实 terminal/WebSocket 保留文件/卷 | ✅ 普通 2/2 + 定时 4/4；已整合 `0661b37` | 最新可选 idle smoke 实际通过普通 2/2（基础 workspace+idle）与定时 4/4（3 daily+idle）；真实 terminal/WebSocket 保留文件/卷；已整合 `0661b37` |
| P1 | 夜间移动端主操作首屏可达 | 精确 `6290e39` 审计 | C12（C11）/ `.tools/night-mobile-action` | 仅 390：首个主操作在首屏且可聚焦 | 🧪 范围检查（topic 提交稍后） | 实际设计审计：夜间移动端操作位于折叠下方；390 实测 y911→483；4/4 实际本地 + Chrome 2/2（topic 提交稍后）；范围检查，不计入 pinned HEAD `728a620`；不改变既有布局/契约 |
| P1 | 海报错误首操作首屏可见 | 精确 `6290e39` 审计 | C12（C11）/ `.tools/poster-first-action` | 仅审计场景：错误首操作在首屏可见且语义明确 | ⬜ 待做 | 实际设计审计：海报首个操作错误位于折叠下方；不宣称整套错误处理通过 |
| P1 | 窗口入口键盘可达 | 精确 `6290e39` 审计 | C12（C11）/ `.tools/window-entry-keyboard` | 仅窗口入口：Tab 顺序可见，26–27 次后不落 BODY | ⬜ 待做 | 实际设计审计：打开后焦点留在页面主体，需 26–27 次 Tab 才进入应用；不宣称全站键盘通过 |
| P1 | 补齐全量发布收口 | `b2610f4` + 新增 UI | C15（C01）/ `.tools/proof-checkpoint` | 全部 47 精确 + Linux 测试 + 包 + 恢复 + 本地集成 | ⬜ 待做 | `b2610f4` 同 SHA 完整但无较新 UI；UI 证据属不同 SHA |

**05:20 归属与待证（当前；含 05:30 附记）**：05:20 HEAD `01de365`，05:30 集成 HEAD `928e6c3`；最强同 SHA 完整 `26cb3dd`。下表仅列 05:20 新增/仍需收口项并含 05:30 补充行；04:50 及更早表保留为历史。未通过前不勾选，不同 SHA 不表示同一组合。

| 优先级 | 用户价值 | 依赖 | Owner（复核）/ worktree | 验收 | 状态 | 05:20 / 05:30 精确证据 |
| --- | --- | --- | --- | --- | --- | --- |
| P0 | 冻结前闭合同 SHA 交付与精确恢复 | `26cb3dd` 已同 SHA exit 0；停机独立 1/1 | C15（C01）/ `.tools/proof-checkpoint`、打包 | 最终同 SHA 发布；精确包+归档恢复；09:00 实际交接 | ✅ 最强同 SHA 完整 + 停机独立 1/1；⬜ 发布/恢复/交接待做 | `26cb3dd`：45/45 映射 47（新增 Poster 移动端用例）、企业 9/9、访问/程序 2、中断 1、ACL 2、WorkspaceIdle 1、exit 0；静态 1045/1045、140 文件、8 既有 lint、types/contract/format/docs/secret 通过；Linux 4 Go exit 0；企业 opt-in 3/3 `R/formal-enterprise-extra-26cb3dd.log`；同 SHA 双 worker 停机独立 1/1（`R/formal-worker-outage-26cb3dd.log`：跨越 05:23 到期停止、恢复恰一次 run/调用/结算/文件/通知；除已记录 3 个额外项外无新增） |
| P0 | 完成长时运行收尾且不误报通知 | 精确 `728a620` | C01（C15）/ `.tools/proof-checkpoint` | 05:08 实际结果留证；监控至约 08:44 | 🧪 05:08 已成功；⬜ 监控继续 | 交互停止且 Chrome 缺席；一次尝试、234 字节产物 owner 200、同租户非 owner 404、跨租户 403、一次模拟扣费与一条关联通知；`R/current-soak-due-proof-728a620.json`；05:08:00.053→00.522；较早 7 小时 soak 跨 07:00；不宣称通知外推 |
| P1 | 只读简报可下载且无额外运行/扣费 | `01de365` | C15（C01）/ `.tools/proof-checkpoint` | 真实 Chrome 正向精确字节；21 focused/test static | ✅ 已证 | 精确 `01de365` owned 只读定时通知简报下载；含 late body guard 与不可信路径；未扩大发布范围 |
| P1 | 新开/已打开窗口键盘可达且保留前景选择 | `2e5ed38` | C12（C11）/ `.tools/window-entry-keyboard` | 390/1440 实际 Chrome 14/14；Market 新建/已打开；首次自然 Tab 到 Topic | ✅ 精确草稿已证 | 保留先前前景控件与标题栏/dock；冷启动 Settings/Policy 延迟 catalog 启动回归已修正并验证 |
| P1 | 旧不可编辑 email 既有可见性/显式移除可验证 | `2d4bfda` | C15（C01）/ `.tools/policy-delivery-visibility` | 390/1440 浏览器；掩码既有收件人；toggle/撤销零写入；手动运行前必须保存；恰一次 owner PUT；返回体/PG 收件人键缺席；UTC/掩码/topic/sourcePath/disabled 保留；零 run/meter/调用/历史影响；无 SMTP | ✅ 已证 | `policy-delivery-real-proof.json`；76 focused；无真实通知 |
| P1 | 显式过滤单页可导出 | `f5f33ef`（已整合） | C15（C01）/ `.tools/ledger-page-export` | 390/1440 原生 Chrome、合成 HTTP；第二页过滤；CSV 公式中和/负 micros；clean ready 稳定过滤；仅登记页行；导出无 HTTP | ✅ 已整合 `f5f33ef`；scoped 11 tests | `f5f33ef` 整合；scoped 11 tests；原生 Chrome 与合成 HTTP |
| P1 | 只读演示步骤可复现 | `928e6c3`；既有 runbook；实际 `01de365` dry-run | C15（C01）/ `.tools/live-demo-steps` | E1–E3 均经 Chrome 通过 | ✅ 已证 | E2 05:26 浏览器关闭/一条关联通知/精确文件下载与扣费（viewer 404/异组织 403）；E3 引用本地证据并另行核验安全转移预览/房间/其他拒绝；E1 原生 viewer 批准同一草稿、owner 重开并重链批准零重复 POST、一次持久演练放行 |
| P1 | 精确干净安装可复现 | `928e6c3`；无既有 `node_modules` | C15（C01）/ `.tools/proof-checkpoint` | detached 离线缓存 `npm ci` 安装 419 包且构建成功 | ✅ 已证 | `local-clean-install-928e6c3.log`（保留既有 npm 警告） |
| P2 | 过期租约恢复可窄验证 | 合成持久化过期租约；真实 worker | C05（C06）/ `.tools/expired-lease-gate` | 可选本地集成：真实 worker terminal 对安全恢复 | 🧪 可选通道 | 不宣称实际崩溃 |
| P0 | 真实包/最终精确全量/备份恢复 | 以上证据；最终候选 | C15（C01）/ `.tools/proof-checkpoint` | 真实包、最终精确全量、备份/恢复与商业就绪 | ⬜ 未完成 | 均不得宣称 |

**05:30 附记（补充 05:20 检查点，当前）**：05:30 集成 HEAD `928e6c3`；上表 05:20 行凡含 05:30 证据者为新增本地证据，不同 SHA 不并作同一全量。ledger 导出已整合 `f5f33ef`（scoped 11 tests；390/1440 原生 Chrome、合成 HTTP、clean ready 稳定过滤；仅登记页行并中和公式）。HEAD `f5f33ef` 精确组合已启动，干净 lockfile 离线安装成功；`26cb3dd` 仍为最强完整，直到更新 SHA 收口。精确 `6290e396` stock dialog 一次原生对话成功并持久化、零工具；8+4 假 token 一次 reserve 与一次 charge、held 0；JSON/SSE 模型路由探针分离且不计费；dialog-only 模式 planner 503，计划调度使用专属节点；证据 `same-stack-dialog-turn-proof.json` SHA256 `0FBF92134D46A4A27B4FD0517403909F2FF9CF59A48BEC83A7E20AFEDBE0174A`。真实包、最终精确全量、备份/恢复与商业就绪仍未完成，不得宣称；当前文档不宣称成功的真实商品销售；本附记仅文档，不提交、不改代码。

相关证据与操作边界：[夜间发布候选检查表](2026-12-04-qiyao-release-overnight.md)、[工作区备份恢复](../../runbooks/workspace-backup-restore.md)、[真实 Linux 工作区本地验收](../../runbooks/linux-workspace-local-acceptance.md)、[工作区运营信号](../../runbooks/workspace-ops.md)、[完整设计](../specs/2026-12-04-qiyao-os-full-design.md)。

---

## 3. 全局约束

| 编号 | 约束 | 执行要求 |
| --- | --- | --- |
| G1 | HTTP 变更契约同步 | 每个新增或修改的 HTTP mutation 必须同步 OpenAPI，生成类型/客户端，CI 做 schema diff；未同步不得合并 |
| G2 | 文件所有权围绕队列串行化 | 每个文件路径登记唯一 owner；同一路径同一时刻仅一个 owner 可写；跨 owner 变更进入队列等待，禁止并行直写 |
| G3 | 硬件/供应商集成需显式批准 | 任务卡记录批准人、范围、期限；无书面批准只允许 mock；批准前不得发起真实调用 |
| G4 | 不做真实高风险动作 | 不真实推送、部署、商品模型接入、数据外发、支付、发货、客户触达 |
| G5 | 证据诚实 | 区分 actual / planned；证据必须可复现；不得手写结果；不得引用无来源统计 |
| G6 | 本次文档补丁边界 | 04:50 本轮仅写本文件、`2026-12-04-qiyao-release-overnight.md` 与 `qiyao-release-acceptance-matrix.md`；不写巡星文档；本次文档补丁不执行 shell、不访问网络、不读取密钥、不执行 git、不改代码 |
| G7 | 终态失败即停止 | 任一任务触发其终态失败条件，立即停止并标记 ⛔，不得以部分证据宣称完成；需回滚或降级并记录 |

**证据目录约定**：`evidence/2026-12-05/<task-id>/<case-id>/`，至少包含 `README.md`（SHA、环境、actual/planned、结论）、`run.json`（run/step/approval ID 与时间）、`db-snapshot.sha256`、`nerdctl-images.txt`（镜像 digest）、`audit-export.json`（脱敏）、必要的截图或 Chrome trace。禁止写入密钥、真实个人信息、真实客户数据。

---

## 4. 任务总表

> 47 个应用清单以设计文档为准，本文件不重复列出，避免形成第二份 47 项任务表。以下任务均为“能力/验收”任务，不替代 47 应用清单。

| 复选框 | ID | 任务 | 依赖 | 主责 | 复核 | 当前状态 |
| --- | --- | --- | --- | --- | --- | --- |
| [ ] | T1 | 常驻调度、空闲计算与持久身份 | 无（复用现有 queue） | C01 | C15 | 🟡 部分 |
| [ ] | T2 | 日历语义：日/周/日期/时区、重叠、catchup、DST、截止与缓存 | T1 | C01 | C15 | 🟡 部分 |
| [ ] | T3 | 签名事件收件箱与 per-org + source + event 去重 | T1、T13 | C02 | C01 | ⬜ 计划 |
| [ ] | T4 | 安全连接器：feeds、search、files、connector API、allowlist/intranet 浏览 | T1、T3 | C03 | C04 | 🟡 部分 |
| [ ] | T5 | 用户记忆：scope、删除、导出、存储与保留 | T1、T13 | C04 | C03 | ⬜ 计划 |
| [ ] | T6 | 观测审计：逐步结果、回放、成本、配额 | T1 | C05 | C06 | 🟡 部分 |
| [ ] | T7 | 通知收件箱与 app 批准后的 email/WeCom/SMS outbox | T6、T8、T13 | C06 | C05 | 🟡 部分 |
| [ ] | T8 | 持久审批：payload/approver/expiry/revocation 绑定 | T1、T13 | C07 | C08 | 🟡 部分 |
| [ ] | T9 | 角色委派图：显式权限与产物范围 | T8 | C08 | C07 | ⬜ 计划 |
| [ ] | T10 | ACL 感知的引用检索与无来源升级 | T5、T13 | C09 | C10 | 🟡 部分 |
| [ ] | T11 | 重试安全：稳定去重与未知副作用 needs-review | T1、T6 | C05 | C06 | 🟡 部分 |
| [ ] | T12 | 长跑运维：告警、恢复、备份/升级、测试/canary | T1、T6、T7、T11 | C10 | C09 | 🟡 部分 |
| [ ] | T13 | OpenAPI 契约同步与文件所有权队列串行化 | 无 | C11 | C12 | ⬜ 计划 |
| [ ] | T14 | UX 审查：1440/390、tab/focus、状态、窗口 API、首用与记忆负荷 | T7、T10、E1–E3 | C12 | C11 | ⬜ 计划 |
| [ ] | T15 | 47 应用全量回归 + 相邻用例 | `7dfa7d0` 基线；`35b6291` 精确复跑 | C15 | C01 | 🟡 部分 |
| [ ] | T16 | 生产 worker both-mode opt-in 验证 | T1、T12 | C15 | C01 | 🧪 验证中 |
| [ ] | E1 | 夜间订单：签名合成输入 + 库存 + 发货草稿 + 审批后真实变更 | T3、T4、T6、T8、T11、T13 | C13 | C14 | 🟡 部分 |
| [ ] | E2 | 竞品/政策源监控：捕获 + diff + 可追溯摘要 | T2、T3、T4、T10、T13 | C14 | C13 | 🟡 部分 |
| [ ] | E3 | 私有问答：摄入 + 授权引用 + 未授权空结果/升级 | T5、T10、T13 | C09 | C10 | 🟡 部分 |

**相邻用例不占 47 名额**：日常任务、内容、财务、跨团队作为附加回归 cohort，见第 7 节。

---

## 5. 任务卡

### T1 · 常驻调度、空闲计算与持久身份

- **文件范围**：`apps/control-plane/internal/schedule/cron.go`（现有）、`apps/control-plane/internal/employee/scheduler.go`（现有）、`apps/control-plane/internal/cloudagent/queue/`（现有 claim/lease/checkpoint）、拟新增 `apps/control-plane/internal/schedule/daemon.go`、拟新增 `apps/control-plane/internal/cloudagent/identity/`、拟新增 `apps/control-plane/internal/cloudagent/runtime/idle.go`、部署配置 `deploy/`（具体文件在分支内定位）。
- **依赖**：无；复用现有 queue 与员工账号映射。
- **所有权**：主 C01；复核 C15。文件 owner：C01。
- **当前状态**：🟡 部分。cron 与 employee scheduler 已存在；正式用例 `qiyao-scheduled-b6974d75af03`（run `a39655d6-770d-4574-a153-5d3811253d7b`）证明浏览器与工作区关闭时单 worker claim/upstream/charge、节点重启后存活且许可分享成功；实际 7h 观察在 `qiyao-scheduled-soak-dec05` 上以精确 `7dfa7d0` 约 00:00 CST 启动。01:54 历史：01:45 首次运行因 fixture 主题不匹配无匹配、0 次模型调用计数（fixture 在计数前拒绝）、3 次通用失败尝试且无产物/无扣费；01:50 修正后首次成功，用户浏览器与交互工作负载均停止（run `3f48a626-cf0c-4028-aa56-71203f438fd8`），04:45 第二次仍已计划。02:15 当前：基线 `7dfa7d0` 自 00:00 起观察，01:50 修正后的任务已成功，第二次 04:45 仍待进行；尚无完整 7 天 soak，尚无进程被杀后的租约接管证据。03:40 历史：soak 最新 sample ≥217 ok，04:45 第二次仍待观察。不得把当前观察写成已跑满完整时长。04:25 历史：较早 7 小时 `7dfa7d0` soak 的 01:50 结果稳定，04:45 第二次仍待观察。04:50 历史：04:45 旧构建 `7dfa7d0` 第二独立账号 `other@deos.local`（独立组织）在浏览器关闭/交互停止下 run `18600d27…` 04:45:00 到期、04:45:01 成功、attempts 1、恰一产物与模拟扣费；01:45 fixture 不匹配安全失败无扣费；健康样本 285+/421，七小时仍在进行，07:00 soak 待；不得为旧构建宣称通知证明。05:20 当前：精确 `728a620` 第二次独立 soak 05:08 成功（交互停止/Chrome 缺席、一次尝试、234 字节产物 owner 200、同租户非 owner 404、跨租户 403、一次模拟扣费/一条关联通知、`R/current-soak-due-proof-728a620.json`、05:08:00.053→00.522）；监控至约 08:44，较早 7 小时 soak 跨 07:00 仍在进行。主责 C01，复核 C15。
- **计划**：调度守护进程常驻 control-plane；worker 以持久员工身份 claim；空闲计算按策略停止/回收，唤醒后身份、记忆、配额不变；现有 Node workspace idle 与 generation fence 必须参与，防止旧代际写入。
- **验收证据**：
  - EV-T1-01：7 天 soak，浏览器全程关闭、交互工作区按计划休眠，逐日 run 记录齐全，missed run = 0（按日历允许的 catchup 除外）。
  - EV-T1-02：运行中 kill worker，lease 到期后另一 worker 从 checkpoint 接管，审批与副作用不重复。
  - EV-T1-03：空闲超过阈值后计算停止；唤醒后 employee identity、account mapping、memory scope 不变。
  - EV-T1-04：审计与进程清单证明调度不依赖浏览器进程；generation fence 拒绝旧代际写。
- **终态失败**：TF-T1-01 任何调度只有在浏览器打开时推进；TF-T1-02 重启后身份或账号映射变化；TF-T1-03 空闲计算不回收或回收即丢状态；TF-T1-04 接管导致重复副作用。

### T2 · 日历语义

- **文件范围**：`apps/control-plane/internal/schedule/cron.go`（现有）、拟新增 `apps/control-plane/internal/schedule/calendar.go`、`calendar_test.go`、schedule migration（`apps/control-plane/migrations/`，按仓库实际目录）、policy 应用现有 CSS/cron viewer 的读取接口。
- **依赖**：T1。
- **所有权**：主 C01；复核 C15。文件 owner：C01。
- **当前状态**：🟡 部分。已有 cron 基础；overlap、catchup、DST、deadline、cache 未系统验收；policy viewer 仍以现有展示为准。01:37 历史：每周工作日 typed/OpenAPI/真实 PG 已在 worker 完成，测试专用状态属性修复后原生浏览器证明复跑中，未合并。01:54 历史：weekly 证明 1/1 Chrome 精确 worktree，含 `0063` 与 additive `0.46` ISO weekday arrays，旧式 PUT/[] 已测；提交整合至 `b5e5eca`，默认企业 runner 已包含（`3283b7b`）。02:15 当前：精确 `73c29df` 正式 `qiyao-scheduled-2e52e8a09b96` 企业演示 6/6 含 weekly，日志 `full-release-weekly-rc-browser-output.log` 与 `full-release-weekly-rc.log`；weekly 部分计入通过，T2 其余日历语义（overlap/catchup/deadline/cache）仍待验收。04:25 历史：DST `9e570fa` 范围限四个 Linux 包，真实 PG 7 项 recurrence/guard/notification 通过；已发布 runbook 记录 legacy 已持久化 due 保留及运行后果；future date-once 延后到显式 contract/catchup。主责 C01，复核 C15。
- **计划**：支持 daily / weekly / specific date / timezone；每个 schedule 显式声明 overlap 策略（skip / queue / replace）；停机后按 catchup window 补跑；DST 春进秋退有明确行为；支持最大运行时长与绝对 deadline；缓存 next-run 与日历展开结果并带 TTL。
- **验收证据**：
  - EV-T2-01：表驱动测试覆盖 `Asia/Shanghai` 与 `America/New_York` 的 DST 春进/秋退。
  - EV-T2-02：overlap 三策略逐项有测试与运行证据，不产生隐式并发。
  - EV-T2-03：停机 3 个周期后按 catchup window 补跑，超出窗口标记 missed 并可审计。
  - EV-T2-04：deadline 到达后运行停止，不再产生新的高风险副作用。
  - EV-T2-05：缓存 TTL 生效，policy viewer 展示的 next-run 与实际一致。
- **终态失败**：TF-T2-01 DST 秋退重复执行或春进静默漏跑；TF-T2-02 catchup 风暴压垮队列；TF-T2-03 忽略时区；TF-T2-04 超过 deadline 仍继续变更；TF-T2-05 缓存过期后仍展示旧计划。

### T3 · 签名事件收件箱与去重

- **文件范围**：拟新增 `apps/control-plane/internal/events/inbox.go`、`signature.go`、`http.go`；事件 migration 与唯一索引；现有 notifications/confirmations 同层 HTTP 路由；OpenAPI 源文件。
- **依赖**：T1、T13。
- **所有权**：主 C02；复核 C01。文件 owner：C02。
- **当前状态**：🟡 部分。现有通知 API 不是签名事件收件箱；E2 定时运行已写入一条持久应用内通知；签名事件收件箱全量、重放/篡改/跨 org 去重未系统验收；终端收件箱独立验证在 `feat/qiyao-cloud-task-inbox`。外部投递的验签与去重路线图参考 [Shopify delivery verification](https://shopify.dev/docs/apps/build/events/verify-deliveries)（只读机制对照，不复制实现，不声称已接入）。主责 C02，复核 C01。
- **计划**：按 org + source 配置 HMAC 密钥；校验签名、时间窗、事件 ID；持久化 `(org_id, source, event_id)` 唯一约束；收件状态 received / processed / rejected 带原因；拒绝路径不回显密钥。
- **验收证据**：
  - EV-T3-01：同一事件重放 100 次，只产生 1 次处理效果。
  - EV-T3-02：篡改 payload、伪造签名、过期时间戳均被拒绝并记录。
  - EV-T3-03：不同 org 使用相同 event_id 均被独立处理，不发生跨 org 合并。
  - EV-T3-04：HTTP mutation 已同步 OpenAPI，生成类型通过。
- **终态失败**：TF-T3-01 接受无签名或伪造事件；TF-T3-02 重放产生第二个副作用；TF-T3-03 跨 org 去重碰撞；TF-T3-04 密钥进入日志或响应。

### T4 · 安全连接器与浏览边界

- **文件范围**：`apps/control-plane/internal/cloudagent/tools/broker.go`、`files.go`、`mail.go`（现有）；拟新增 `tools/feeds.go`、`tools/search.go`、`tools/connector.go`、`tools/browse.go`；拟新增连接器 allowlist 配置目录（`apps/control-plane/config/connectors/`，按仓库实际路径）；现有权限/allowlist 与 scoped artifacts 模块。
- **依赖**：T1、T3。
- **所有权**：主 C03；复核 C04。文件 owner：C03。
- **当前状态**：🟡 部分。broker/files/mail 与显式 allowlist 工具/权限已存在；feeds、search、connector API、浏览 allowlist/intranet 兼容、preflight 未齐。
- **计划**：feed（RSS/JSON）与 connector 按 org 配置 allowlist；search 与 files 沿用 scoped artifacts；浏览默认拒绝，显式允许公网域名与 intranet 主机；SSRF、DNS rebinding、重定向到非 allowlist 均阻断；凭据不进入 prompt、日志或产物。
- **验收证据**：
  - EV-T4-01：allowlist 矩阵测试，默认拒绝，允许项成功。
  - EV-T4-02：内网主机在显式策略下可访问；metadata/loopback/link-local 默认阻断。
  - EV-T4-03：30x 重定向到非 allowlist 被阻断；DNS rebinding 测试失败关闭。
  - EV-T4-04：文件产物按 scope 隔离，跨用户/跨任务读取失败。
  - EV-T4-05：连接器 preflight 在启用前检查 DNS、allowlist、认证、配额。
- **终态失败**：TF-T4-01 访问 allowlist 之外的目标；TF-T4-02 需要的内网目标被误杀；TF-T4-03 SSRF 可达 metadata；TF-T4-04 凭据泄漏到 prompt/日志/产物；TF-T4-05 跨 scope 读文件。

### T5 · 用户记忆

- **文件范围**：拟新增 `apps/control-plane/internal/memory/`（store、scope、export、delete、retention）、memory migration、HTTP API 与 OpenAPI。
- **依赖**：T1、T13。
- **所有权**：主 C04；复核 C03。文件 owner：C04。
- **当前状态**：⬜ 计划。现有能力未提供完整用户记忆 scope/删除/导出/保留。
- **计划**：记忆按 user / org / task scope 授权读写；导出 JSON 可携带来源与时间；删除覆盖主存、索引、缓存与派生物；设置存储配额与 retention TTL；保留策略不得删除审批与审计必需记录。
- **验收证据**：
  - EV-T5-01：导出 schema 校验，包含 scope、来源、创建/更新时间。
  - EV-T5-02：删除请求在约定 SLA 内清除主存、索引与缓存；残留扫描为 0。
  - EV-T5-03：跨 user / 跨 org 读取被拒绝。
  - EV-T5-04：配额拒绝路径与 retention job dry-run 有记录。
- **终态失败**：TF-T5-01 跨用户读取；TF-T5-02 删除后索引/备份仍可检索；TF-T5-03 导出缺项；TF-T5-04 retention 删除审批/审计记录。

### T6 · 观测审计、回放、成本与配额

- **文件范围**：拟新增 `apps/control-plane/internal/audit/`（step record、replay、cost rollup、quota）；`cloudagent/queue/` checkpoint 集成；现有 gateways、account budget、mapping（必须复用）；OpenAPI 回放接口。
- **依赖**：T1。
- **所有权**：主 C05；复核 C06。文件 owner：C05。
- **当前状态**：🟡 部分。checkpoint、bounded retry、account budget/mapping 已存在；逐步结果、回放、按 run 成本、配额 API 未系统验收；模型路由产品化待 `feat/qiyao-model-inspector` 独立验证。
- **计划**：每一步记录输入/输出哈希、工具、结果、耗时、成本、run/step/parent ID；支持从 checkpoint 回放（dry-run 与真实两种模式）；回放使用稳定去重；配额按 org/user/app 生效；复用现有真实 gateways 与 budget/mapping，不新建平行计费。
- **验收证据**：
  - EV-T6-01：一次真实 run 的每一步均有审计记录，缺口为 0。
  - EV-T6-02：回放同一 run 结果可复现；真实回放不产生重复副作用。
  - EV-T6-03：成本按 run/org/app 汇总可追溯；配额超限被拒绝或排队。
  - EV-T6-04：回放的分歧被记录，不静默覆盖原结果。
- **终态失败**：TF-T6-01 回放重复副作用；TF-T6-02 审计缺步骤；TF-T6-03 配额不生效；TF-T6-04 成本不可追溯。

### T7 · 通知收件箱与 outbox

- **文件范围**：现有 notifications HTTP API；拟新增 `apps/control-plane/internal/outbox/`、`email.go`、`wecom.go`、`sms.go`；拟新增 `internal/redact/`；outbox migration；OpenAPI。
- **依赖**：T6、T8、T13。
- **所有权**：主 C06；复核 C05。文件 owner：C06。
- **当前状态**：🟡 部分。通知 API 已存在；E2 定时运行写入一条持久应用内通知；outbox、审批门禁、重试、去重、脱敏未系统验收；终端收件箱待 `feat/qiyao-cloud-task-inbox` 独立验证。01:54 历史：实际 modeled 503 的同 hold 修正处于初审；真实零匹配 → 确定性无模型/无扣费修复在 `.tools/empty-brief` 进行中，尚未证明。02:15 当前：真实本地 TLS 503 重试 `69915d95…` 为一次 claim、两次上游调用（一次拒绝、一次成功）、一笔结算、一条应用内通知与 MD，无打开浏览器或活跃交互工作负载，已整合 `66f3f0a`；重试仍默认关闭，仅批准 mock 证明，真实路由需供应商 no-acceptance/no fee 合同。真实 no-match 用例 `2cc83d12…` 已读取全部 fixture RSS，确定性回执为零供应商调用/零扣费，`.tools/empty-brief` 整合待进行。主责 C06，复核 C05。
- **计划**：先写入应用内通知收件箱，再由 app 批准进入 email/WeCom/SMS outbox；每条带幂等键、模板版本、审批 ID；重试退避与 DLQ；敏感字段脱敏；投递回执必须来自 provider ack；无批准不发送。
- **验收证据**：
  - EV-T7-01：无审批的 outbox 记录被阻断。
  - EV-T7-02：重试与并发下同一幂等键只投递一次。
  - EV-T7-03：脱敏扫描无 PII/密钥；日志与 outbox payload 一致脱敏。
  - EV-T7-04：持续失败进入 DLQ，告警触发，可人工重放。
  - EV-T7-05：provider 未 ack 不得标记 delivered。
- **终态失败**：TF-T7-01 未审批发送；TF-T7-02 重复投递；TF-T7-03 敏感 payload 外泄；TF-T7-04 重试风暴或无 DLQ；TF-T7-05 无 ack 标记成功。

### T8 · 持久审批

- **文件范围**：现有 confirmations HTTP API；拟新增 `apps/control-plane/internal/approvals/`（record、binding、expiry、revocation、gate）；approval migration；queue/tools 风险门禁；OpenAPI。
- **依赖**：T1、T13。
- **所有权**：主 C07；复核 C08。文件 owner：C07。
- **当前状态**：🟡 部分。confirmations API 已存在；持久 payload 绑定、approver 身份、expiry、revocation、一次性消费未系统验收。01:37 历史：E1 记录人工审计与角色检查后一次演练放行；完整审批门禁仍未验收。01:54 历史：E1 每草稿应用与 DB 去重守卫并行不同文件，当前 21 个单元测试，桌面待续。02:15 当前：E1 后端去重 `870d3d7` 通过 7 个 Go 测试（含真实 PG 并发），一次审批/审计；草稿分支 standalone 3 项通过，第四项暴露误导性 post-release 文案，已修正，`78eb077` 组合待进行；03:40 历史：`.tools/order-event-integrated` 基于 `90f50c8` 的 staged 订单证明一次真实晚到合成到达、工作区停止、replay 一份报告/一个 run、tamper 失败、真实事件零 ledger/balance/reserve/counters、Chrome 1440 重开「已完成」无变更，v2 日志；该 opt-in 测试处于 review/format，未合并。04:25 历史：E1 合成 standalone listener `dd8401c` + lint `018dc3f`；实际 staged v2 base `90f50c8`，浏览器关闭/工作区停止后晚到事件，replay/tamper 无额外 run/report，1 CSV/run/receipt，无 charge/metering/notification，`formal-local-order-arrival-v2.log`；已合并，待最终 SHA 重放。持久审批全链路仍未验收。主责 C07，复核 C08。
- **计划**：审批记录绑定 payload 哈希、approver、角色、expiry、revocation、scope；高风险副作用执行前原子校验；payload 变化即失效；一次性消费；撤销立即生效；审批与审计、通知关联。
- **验收证据**：
  - EV-T8-01：修改 payload 后原审批拒绝执行。
  - EV-T8-02：过期、撤销、approver 不匹配均拒绝。
  - EV-T8-03：两个 worker 竞争同一审批，仅一个副作用成功。
  - EV-T8-04：每个高风险副作用都能反查审批 ID 与审计步骤。
- **终态失败**：TF-T8-01 审批前产生副作用；TF-T8-02 payload 替换仍通过；TF-T8-03 过期/撤销仍执行；TF-T8-04 审批重放；TF-T8-05 approver 身份伪造。

### T9 · 角色委派图

- **文件范围**：拟新增 `apps/control-plane/internal/roles/graph.go`、`internal/artifacts/scope.go`；roles/artifacts migration；现有协作房间 UI 仅作为消费端，不改为多角色自动化。
- **依赖**：T8。
- **所有权**：主 C08；复核 C07。文件 owner：C08。
- **当前状态**：⬜ 计划。collaboration room 现有“人 + 代理 UI”，尚不是多角色工作流自动化；不得在本任务中宣称已具备。
- **计划**：角色图节点/边、显式 permission、artifact scope、委派约束；默认拒绝；无显式授予不得传递提权；撤销沿图传播；产物可见性按 scope 矩阵。
- **验收证据**：
  - EV-T9-01：权限矩阵测试，默认拒绝。
  - EV-T9-02：传递路径不产生未授予权限。
  - EV-T9-03：artifact 可见性矩阵通过，跨 scope 不可见。
  - EV-T9-04：撤销后新请求立即失败，在途请求按策略中止。
- **终态失败**：TF-T9-01 无授予提权；TF-T9-02 artifact 泄漏；TF-T9-03 隐式允许；TF-T9-04 撤销不生效。

### T10 · ACL 感知的引用检索与升级

- **文件范围**：现有 enterprise-qa 应用（用户自存文档、关键词引用）；拟新增 `apps/control-plane/internal/retrieval/acl.go`、`citations.go`、`escalation.go`；ingest 元数据与 migration；OpenAPI。
- **依赖**：T5、T13。
- **所有权**：主 C09；复核 C10。文件 owner：C09。
- **当前状态**：🟡 部分。enterprise-qa 已有用户自存、关键词引用文档；尚无 org-wide ACL/RAG，尚无授权引用与无来源升级闭环。01:37 历史：真实账号范围文档与人工升级流程；精确 5 个浏览器用例含首用、知识库与 3 条夜间订单测试断言。01:54 历史：窄屏 focus/reveal clipped 问题待修；live permission source reader worker 已隔离，未写共享房间；租户/组织级 RAG 仍待办。02:15 当前：共享 KB 来源选择器为 scoped ephemeral 且 bounded，当前账号粘贴证据已确认，真实上游数据待进行；窄屏 focus/reveal clipped 仍待修。03:40 历史：知识 72 个定向测试，长引用第 65 行与晚到旧响应在 390/1440 实际本地浏览器通过；真实租户用例 v2 到达授权但安装被 viewer 阻断，owner 安装 v3 进行中。04:25 历史：`fa3808e` 正式浏览器/运行时套件 exit 0（应用 44/44 对应 47、企业 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2，含精确 live 共享 KB 授权正向/撤销）；owner 200、未受邀 viewer 404、受邀 200、撤销 404、异租户 403、错 scope 404；撤销后无元数据/body/cite；private save 未复制共享文本/ID；其归档静态 lint 失败已由 `018dc3f`、`938bbef` 修复；不同 SHA 不表示全部组合。查询时按文档/用户 ACL 过滤的路线图参考 [Microsoft document-level access](https://learn.microsoft.com/en-us/AZURE/search/search-document-level-access-overview)（只读机制对照，不复制实现，不声称已接入）。主责 C09，复核 C10。
- **计划**：仅对用户自存文档与显式连接源做 ACL 感知检索；引用必须带文档 ID、版本、片段定位；未授权返回空结果且不泄漏片段；无来源时升级给人工/负责人；关键词检索作为回退；界面明确标注能力边界。
- **验收证据**：
  - EV-T10-01：3 用户 × 2 文档矩阵，授权用户得到引用，未授权用户得到空结果。
  - EV-T10-02：每条引用可解析到文档 ID、版本、片段；无引用答案判失败。
  - EV-T10-03：无来源问题触发升级，有升级记录与负责人。
  - EV-T10-04：UI/接口文案明确“用户自存文档”，不宣称 org-wide RAG。
- **终态失败**：TF-T10-01 未授权片段泄漏；TF-T10-02 无引用断言；TF-T10-03 无来源仍编造；TF-T10-04 虚称 org-wide ACL/RAG。

### T11 · 重试安全与未知副作用复核

- **文件范围**：`apps/control-plane/internal/cloudagent/queue/`（现有 bounded retry/checkpoint）；拟新增 `internal/sideeffects/ledger.go`、needs-review 状态机、人工解决 API；OpenAPI。
- **依赖**：T1、T6。
- **所有权**：主 C05；复核 C06。文件 owner：C05。
- **当前状态**：🟡 部分。bounded retry 与 checkpoint 已存在；稳定去重与“未知副作用 → needs-review”未系统验收。01:54 历史：真实零匹配 → 确定性无模型/无扣费修复在 `.tools/empty-brief` 进行中；实际 modeled 503 的同 hold 修正处于初审；均未证明。02:15 当前：真实 no-match 用例 `2cc83d12…` 已读取全部 fixture RSS，确定性回执为零供应商调用/零扣费，`.tools/empty-brief` 整合待进行；真实本地 TLS 503 重试 `69915d95…` 为一次 claim、两次上游调用（一次拒绝、一次成功）、一笔结算、一条应用内通知与 MD，已整合 `66f3f0a`；重试仍默认关闭，仅批准 mock 证明；03:40 历史：`.tools/worker-outage-proof` 基于 `90f50c8` 的 staged 停机证明 world-clock 两 worker 在 03:35 到期期间均停、原 ID/DB/卷保留、恢复一次 accepted run/模型调用/扣费/文件/通知并进入下一 UTC 日，`formal-worker-outage-v2.log`；租约恢复 `f04b1ee` 真实 PG 计数无敏感 ID；该 opt-in 测试处于 review/format，未合并；不宣称系统级告警。04:25 历史：E2 停机 `9af8de5` 证明两个实际 worker 在 03:35 到期期间均停，workspace/DB/volume 稳定，1 attempt/call/charge/artefact/notice 并进入下一 UTC 日，`formal-worker-outage-v2.log`；租约指标 `f04b1ee` 为提交后真实 PG 计数、无 ID；已合并，待最终 SHA 重放；不宣称系统级告警。needs-review 状态机仍未验收。主责 C05，复核 C06。
- **计划**：跨进程稳定 dedup key；外部调用前写 side-effect ledger；结果未知时禁止盲重试，进入 needs-review；明确展示已发生/未发生/未知；人工解决后才可继续；支持补偿或确认。
- **验收证据**：
  - EV-T11-01：外部调用后、ack 前故障注入，进入 needs-review，不自动重试。
  - EV-T11-02：重启后 dedup key 稳定，不产生第二副作用。
  - EV-T11-03：needs-review 有负责人、证据、解决动作与审计。
  - EV-T11-04：未知状态不得标记成功。
- **终态失败**：TF-T11-01 盲重试；TF-T11-02 重复副作用；TF-T11-03 未知标记成功；TF-T11-04 无 needs-review 队列。

### T12 · 长跑运维

- **文件范围**：拟新增 `ops/alerts/`、`ops/runbooks/`、`ops/backup/`、`ops/canary/`；升级/迁移文档；队列与审批备份集成；现有监控栈（路径以仓库为准）。
- **依赖**：T1、T6、T7、T11。
- **所有权**：主 C10；复核 C09。文件 owner：C10。
- **当前状态**：🟡 部分。03:40 历史：租约恢复 `f04b1ee` 在真实 PG 与计数上通过，日志无敏感 ID；不宣称系统级告警；告警、恢复演练、canary 与升级期间 lease 连续性仍未系统验收。04:25 历史：租约指标 `f04b1ee` 为提交后真实 PG 计数、无 ID；告警、恢复演练、canary 与升级期间 lease 连续性仍未系统验收；不宣称系统级告警。主责 C10，复核 C09。
- **计划**：队列停滞、lease 过期、DLQ 增长、missed run、审批积压、成本/配额告警；恢复 runbook；备份/恢复覆盖审批、审计、outbox、记忆；升级与迁移兼容 lease；canary 与回滚；项目内部 RPO/RTO 目标，不引用外部统计。
- **验收证据**：
  - EV-T12-01：告警演练逐项触发，含静默与升级路径。
  - EV-T12-02：恢复演练后审批、审计、outbox 完整，RPO/RTO 达标。
  - EV-T12-03：canary 小流量运行与一键回滚。
  - EV-T12-04：升级期间 lease 不丢、不重复。
- **终态失败**：TF-T12-01 队列停滞无告警；TF-T12-02 恢复丢失审批/审计；TF-T12-03 canary 无法回滚；TF-T12-04 升级破坏 lease。

### T13 · OpenAPI 契约同步与文件所有权串行化

- **文件范围**：仓库现有 OpenAPI 源文件与生成产物（分支内先定位）；CI schema diff；拟新增 `apps/control-plane/internal/fileownership/registry.go`；queue 租约集成；文件所有权登记表。
- **依赖**：无；但所有 HTTP mutation 任务依赖本任务。
- **所有权**：主 C11；复核 C12。文件 owner：C11。
- **当前状态**：⬜ 计划。
- **计划**：OpenAPI 作为唯一契约源，所有 HTTP mutation 同步；生成 server/client 类型；CI 阻止 drift；文件路径登记唯一 owner；队列租约串行化同路径写入；跨 owner 变更排队；冲突检测与审计。
- **验收证据**：
  - EV-T13-01：schema diff 在缺失同步时使构建失败。
  - EV-T13-02：mutation 端点覆盖率报告 100%。
  - EV-T13-03：两个 worker 并发写同一路径，被串行化或拒绝，无交错写。
  - EV-T13-04：文件所有权表与实际 owner 一致，跨 owner 变更走队列。
- **终态失败**：TF-T13-01 HTTP mutation 不在 OpenAPI；TF-T13-02 契约 drift 通过 CI；TF-T13-03 两 owner 并发写同一文件；TF-T13-04 绕过队列租约。

### T14 · UX 审查

- **文件范围**：47 应用前端与通知中心/审批/异常视图（现有应用目录）；拟新增 `docs/superpowers/reviews/2026-12-05-ux-review.md` 与截图/指标证据；不修改后端契约。
- **依赖**：T7、T10、E1–E3（审查已具备的界面）；早期启发式审查可并行。
- **所有权**：主 C12；复核 C11。文件 owner：C12。
- **当前状态**：🟡 部分。1440×900 与 390×844 截图已由 lead 与 reviewer 检查；policy reader `y=757` 超出 `clip=753`，3D slider `y=1013`（canvas `y=323…601`），真实设计修复进行中；01:37 企业演示 5/5 含首用浏览器用例；01:54 历史：E3 窄屏 focus/reveal clipped 问题待修；系统化键盘、状态、窗口 API 与记忆负荷审查仍未完成。02:15 当前：`66` 视觉验证移动端 AI 多维表格首批操作位于高级设置下方，宽屏适配，修复方向记录在 `.tools/table-mobile-start`；03:40 历史：视频 terminal 与 HTTP 502 已在两个 Chrome 宽度证明，typed 修复进行中；手动同 tab 恢复 52 个 UI 测试通过，实际 lost-response 仍计划；巡星精确 `0c6dcb9` 41/41 与 390/1440 精确 hash，需单独显式重发。04:25 历史：typed video `92b2ce4`/`938bbef` 在 Chrome 390/1440 已证 terminal 需显式新动作与唯一 key，generic 502 仅轮询 prior，已合并待最终 SHA 重放；手动 v3 实际 Chrome/Linux 通过（`formal-manual-lost-response-v3.log`）：自动采用原始历史 + 全程一次 POST、原始产物、零 mock/模型扣费，`b2610f4` 上 59 focused/strict/lint/format 与正式精确综合重放仍待；通用巡星 `.tools/xunxing-planned-run-resume` 进行中。T14 I3 新增键盘市场初始/catalog503 focus + 行内详情重试（`.tools/market-keyboard`）与可选桌面应用 chunk 预热（`.tools/desktop-entry-preload`，不改变契约 5 秒动画），Chrome 390/1440 验收待做；不得写最终通过。04:50 历史：`6290e39` 市场真实 11 focus/retry 检查 390/1440 + 80 计时（自有夹具）、18 Tabs→max1、catalog/details 同一 GET/焦点；`d3984f7` 既有五秒门内预热、浏览器 4/4、1.2s 合成延迟门后节省约 920/934ms、20 负向路由（local-only）；`6290e39` 设计审计新增三个独立 P1：`.tools/night-mobile-action`（夜间移动端操作在折叠下方；390 实测 y911→483、4/4 本地+Chrome 2/2，topic 提交稍后，范围检查，不计入 pinned HEAD `728a620`）、`.tools/poster-first-action`（海报首操作错误在折叠下方）、`.tools/window-entry-keyboard`（打开后焦点留在页面主体，需 26–27 次 Tab 才进入应用），owner C12/复核 C11。05:20 当前：`2e5ed38` 导航窗口精确草稿在 390/1440 实际 Chrome 14/14（从 Market 新建与已打开窗口、首次自然 Tab 到 Topic、保留先前选择的前景控件及标题栏/dock；冷启动保存的 Settings/Policy 延迟 catalog 启动回归已修正并验证）；`.tools/poster-first-action` 与 `.tools/window-entry-keyboard` 仍待。主责 C12，复核 C11。
- **计划**：
  - 桌面 1440×900、窄屏 390×844 两档；47/47 轻量截图与清单，≥12 个代表应用深审。
  - Tab 顺序、可见 focus、模态 focus trap 与 Esc、关闭后焦点恢复；无键盘陷阱。
  - 状态清晰：运行中、等待审批、需复核、失败、成功、已跳过，均用文字 + 图标 + 颜色，不仅靠颜色。
  - 窗口 API：最小化/最大化/还原/关闭、深链、多窗口状态恢复。
  - 每个应用有领域化首屏与操作路径，不得通用 CRUD 模板换皮。
  - 首用指标：从打开应用到首个主任务成功的时长，5 次会话记录中位数/P95；内部目标 ≤60 秒中位数、≤120 秒 P95。
  - 记忆负荷：首屏字段数、决策点数、完成主任务步骤数 + 自建 5 级负荷问卷；内部目标为较基线下降，不以外部统计背书。
- **验收证据**：
  - EV-T14-01：47/47 两宽度截图与状态/焦点清单；≥12 深审记录。
  - EV-T14-02：键盘全路径脚本通过；无 focus trap；Esc 与焦点恢复通过。
  - EV-T14-03：六种状态在浅色/深色与色盲模拟下可区分。
  - EV-T14-04：窗口 API 与深链/恢复测试通过。
  - EV-T14-05：首用与记忆负荷原始记录、计算方式、结论。
- **终态失败**：TF-T14-01 键盘陷阱或焦点丢失；TF-T14-02 状态含义不清；TF-T14-03 窗口 API 失效；TF-T14-04 通用模板换皮；TF-T14-05 首用/记忆负荷未测或伪造。

### T15 · 47 应用全量回归与相邻用例

- **文件范围**：`tests/e2e/`（现有/新增）、`evidence/2026-12-05/T15/`；47 应用清单仅引用设计文档，不在此重复；生产代码改动仅通过对应 owner 修复。
- **依赖**：候选 `7dfa7d0` 固定；不依赖新任务完成，但回归结论必须标注候选 SHA。
- **所有权**：主 C15；复核 C01。文件 owner：C15（仅测试/证据，生产文件不改）。
- **当前状态**：🟡 部分。原产品 47/47 单应用 Chrome 工作流在分别播种的 cohort 工作区通过（合成模型、真实 PostgreSQL、真实 nerdctl）；同候选 `7dfa7d0` sweep `qiyao-scheduled-b6974d75af03` 为 43/44，唯一失败为 `whiteboard-app` setup：期望在已安装的人机协作室上执行全新安装，单独 whiteboard 用例此前为 green。01:37 历史：精确候选 `35b6291` 在夹具 `qiyao-scheduled-4ab01242eaf3` 通过 44/44 官方浏览器用例（对应 47 项矩阵）与 5/5 企业演示（`full-release-enterprise.log`）；`953b631` 早前为 44/44 加 4 个 Go 模块通过；`bade473` 仅格式化浏览器脚本并通过固定 GET 测试；访问切换附加套件曾在过时实例名校验处中止。01:54 历史：`.tools/rc-enterprise-sweep` 在 `qiyao-scheduled-a93fa92761f8` 通过精确一次定时（Chrome 关闭）、两项访问切换/回滚、节点中断停止恢复与 2 个撤销用例（终端 24ms、禁用账号 11ms、团队 websocket 23ms），守卫接受精确 `qiyao-scheduled` 前缀后通过并已合并 `2249494`；weekly 证明 1/1 Chrome 精确 worktree 已整合至 `b5e5eca`，默认企业 runner 包含（`3283b7b`）；`73c29df` 组合运行中。02:15 当前：精确 `73c29df910f2e6a0e7edfdb99a485daac6f30acf` 正式 `qiyao-scheduled-2e52e8a09b96` exit 0，approved47 44/44、企业演示 6/6（含 weekly）、访问切换单写者回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销，日志 `full-release-weekly-rc-browser-output.log` 与 `full-release-weekly-rc.log`；离线 Linux Go 四个模块与精确 fresh PG 升级通过。较早 `73` Windows Vitest 1/887 失败于 handoff mount race，`a248b8f` 修复后原 7 个测试重复 6 次均成功；citation 修复 `97091fd` 分别在 390 与 1440 证明。`66f3f0a` 静态浏览器逻辑/契约通过，03:40 历史：精确 `90f50c8` 正式 `full-release-90f50c8.log` exit 0，44/44 官方用例对应 47、企业 9/9（含 390 resize 通过）、访问切换/程序/单写者/回滚 2/2、中断停止 1/1、2 撤销；静态 907/907、8 个既有 lint 警告、四个 Linux Go 模块 exit 0、真实 PG expectedPlan/owner transfer 通过、v0.47→0.48 OASDiff 无 breaking。04:25 历史：04:25 整合 `b2610f4`；最强完整已证仍为精确 `90f50c8294101ebd172b09d838338ffe7dce7144`（正式 44/44 对 47、企业 9/9、附加 2/2 + 1/1 + 2 撤销、静态 907、Linux 4 Go 模块）；精确 `fa3808e` 正式套件 exit 0（应用 44/44 对 47、企业 9/9、访问切换/程序 2/2、中断停止 1/1、ACL 2/2；不同 SHA），`9e2de41` 静态 exit 0；最终 T15 全部 47 精确 + Linux 测试 + 包 + 恢复与本地集成仍待。一个测试格式警告仍在隔离分支。04:50 历史：HEAD `728a620`；最强同 SHA 完整为 `b2610f4`（短 SHA；44/44=47、企业 9/9、访问/程序/回滚 2、中断 1、账号/团队撤销 2、exit 0；静态 1017/1017、139 文件、8 既有 lint；契约/types/format/doc/secret 干净；Linux 4 Go exit 0；手动原始恢复 1/1、一次请求、原始回执/产物、无模型/扣费）；`b2610f4` 不含较新 UI，最终同 SHA 发布/包+归档恢复/09:00 交接待做。05:20 当前：最强同 SHA 完整 `26cb3dd`（45/45 官方浏览器用例映射全部 47（新增 Poster 移动端用例）、企业 9/9、访问/程序 2、中断 1、ACL 2、WorkspaceIdle 1、exit 0；静态 1045/1045、140 文件、8 既有 lint、types/contract/format/docs/secret 通过；Linux 4 Go exit 0；企业 opt-in 3/3 `R/formal-enterprise-extra-26cb3dd.log`；同 SHA 双 worker 停机独立证明待做）；最终同 SHA 发布/包+归档恢复仍待。主责 C15，复核 C01。
- **计划**：在 `7dfa7d0` 上复跑 47/47 全量，并在当前集成候选上单独复跑 `whiteboard-app` setup；逐应用记录 app ID、cohort、模型、PG 快照、nerdctl 镜像 digest、Chrome 结果；附加日常任务、内容、财务、跨团队相邻用例；P0 清零才可勾选。
- **验收证据**：
  - EV-T15-01：47/47 全量结果，逐项可追溯，无 mock DB/容器替代。
  - EV-T15-02：同候选 `7dfa7d0` 全量报告，含失败重跑记录。
  - EV-T15-03：相邻用例 cohort 结果，不占 47 名额。
  - EV-T15-04：P0 = 0；P1 有明确 owner 与截止。
- **终态失败**：TF-T15-01 少于 47；TF-T15-02 使用 mock PostgreSQL/nerdctl；TF-T15-03 缺同候选全量 run；TF-T15-04 P0 未清。

### T16 · 生产 worker both-mode opt-in 验证

- **文件范围**：生产 worker 配置、feature flag、canary 配置、审计与回滚脚本；现有 worker 代码（按仓库实际路径）。
- **依赖**：T1、T12。
- **所有权**：主 C15；复核 C01。文件 owner：C15（配置/证据）；worker 代码变更需 C01 复核。
- **当前状态**：🧪 验证中。生产主机合成 POSIX 26/26、实际 Docker compose 渲染 2/2（默认模式与 opt-in）；尚待跨集成候选复跑；默认行为未改变。独立分支 `feat/qiyao-production-wiring`。01:37 历史：精确 `3378a8b` 的 Windows Docker Desktop 生产 Dockerfile 六服务本地核验（全新迁移、公共 shell 就绪、匿名 401、无外部发布）；Trivy 0.76.2 三镜像 0 个可修复 high/critical（未修复项有意排除）。01:54 历史：`3378a8b` 三镜像演练助手在本机 Windows 源 `D9DCF92D` 通过 33 个单元测试、命名管道上六个服务及精确索引/平台 manifest 检查；正常本地 CLI 已并入 `73c29df`；无真实生产或 Linux 独立运行。02:15 当前：离线 Linux Go 四个模块通过；生产镜像演练与配对恢复证据保持 01:54 记录，无新增真实生产部署或独立 Linux 运行。桌面 `aa5a15b` 不调用这些 OS 路由，仅本地 `WorkflowChecks` 通过，原生二进制实时互操作待验。both-mode canary、kill switch 与回滚仍未验收；03:40 历史：精确 services 镜像缺少本地运行时 CLI/socket，两者为 prime bug；不存在打包安全绕过；修复在 `.tools/production-worker-runtime`，将保留 standalone node-host 支持；临时结论，不宣称正式部署。04:25 历史：`e4639d6` 证明生产同栈镜像支持可选 dialog worker；计划调度由独立 Linux node-host 运行，仍需 nerdctl/containerd；stock both-mode 因无 runtime socket 早期拒绝；POSIX 26 + Compose 2。实际 `51b1372` 打包 node worker 字节在自有正式节点 `.139` 运行，节点重启后 Chrome 1/1、1 call/charge/notice 与 owner 文件；精确最终 repack/恢复待做。跨候选复跑前不得写“已通过集成候选”。04:50 历史：`6290e39` 真实 Chrome+nerdctl 网络部署→仅 RFC1918→关闭，ID/文件与授权入站保留 1/1；同 SHA 同栈 dialog worker 以精确 Linux/amd64 服务健康启动，localhost 合成 node/gateway，无 runtime socket/port，5 个真实 config validator 结果，仅启动未执行对话，PG/Web 较早 base；可选 idle smoke 普通 2/2（基础 workspace+idle）与定时 4/4（3 daily+idle）均实际通过，真实 terminal/WebSocket 保留文件/卷；已整合 `0661b37`。05:20 当前：同精确 `26cb3dd` 企业 opt-in 3/3（`R/formal-enterprise-extra-26cb3dd.log`）覆盖 E3 scoped owner 访问及撤销/peer/其他租户拒绝、E1 晚到事件 replay/tamper 仅一份 CSV/报告且零模型/扣费、E2 网络策略安全失败 retry 3 且零模型/扣费；同 SHA 双 worker 停机独立证明待做。主责 C15，复核 C01。
- **计划**：both-mode 只能显式 opt-in；默认关闭；canary 观测；kill switch；回滚；审计记录模式与开关人。
- **验收证据**：
  - EV-T16-01：默认配置下 both-mode 关闭。
  - EV-T16-02：opt-in 后 canary 指标与审计完整。
  - EV-T16-03：kill switch 与回滚演练通过。
  - EV-T16-04：未批准的生产数据不外发、不写入真实外部系统。
- **终态失败**：TF-T16-01 默认开启；TF-T16-02 未 opt-in 进入生产；TF-T16-03 无回滚/kill switch；TF-T16-04 生产数据泄漏。

---

## 6. 三条端到端场景

> “真实变更”指验收环境真实 PostgreSQL 中的状态写入；不触发真实支付、真实发货、真实客户触达。

### E1 · 夜间订单闭环

- **文件范围**：`tests/e2e/scenarios/night-order/`（fixtures、runner、assertions）；消费现有 order-tracker 手工流程、T3 事件、T4 工具、T6 审计、T8 审批、T11 副作用 ledger、T13 契约。
- **依赖**：T3、T4、T6、T8、T11、T13。
- **所有权**：主 C13；复核 C14。文件 owner：C13（仅测试/fixtures/证据）。
- **当前状态**：🟡 部分。模拟付费市场结账不涉及；同源重复事件只消费一次；库存检查/告警；草稿与已拥有分离且其他组织不可见；人工审计与角色检查后一次演练放行；01:54 历史：每草稿应用与 DB 去重守卫并行不同文件，当前 21 个单元测试，桌面待续；每草稿多订单重放修复在 `.tools/night-approval-ledger`，未证明部分如实披露。02:15 当前：E1 后端去重 `870d3d7` 通过 7 个 Go 测试（含真实 PG 并发），一次审批/审计；草稿分支 standalone 3 项通过，第四项暴露误导性 post-release 文案，已修正，`78eb077` 组合待进行。03:40 历史：`.tools/order-event-integrated` 基于 `90f50c8` 的 staged 订单证明一次真实晚到合成到达、工作区停止、replay 一份报告/一个 run、tamper 失败、真实事件零 ledger/balance/reserve/counters、Chrome 1440 重开「已完成」无变更，v2 日志；opt-in 测试 review/format，未合并。04:25 历史：合成 standalone listener `dd8401c` + lint `018dc3f`；实际 staged v2 base `90f50c8`，浏览器关闭/工作区停止后晚到事件，replay/tamper 无额外 run/report，1 CSV/run/receipt，无 charge/metering/notification，`formal-local-order-arrival-v2.log`；已合并，待最终 SHA 重放。持久审批全链路、真实支付/物流/客户触达仍在本场景之外。主责 C13，复核 C14。
- **场景**：
  1. 签名合成输入事件进入收件箱，按 org + source + event 去重。
  2. 读取库存（合成数据，真实 PostgreSQL），生成发货草稿。
  3. 草稿进入持久审批，绑定 payload、approver、expiry。
  4. 审批通过后，在验收 PostgreSQL 中执行订单/发货草稿状态的真实变更；不调用真实物流/支付。
  5. 审计逐步记录；通知进入应用内收件箱；不自动外发客户。
- **验收证据**：EV-E1-01 事件仅处理一次；EV-E1-02 库存与草稿正确；EV-E1-03 无审批不写入；EV-E1-04 payload 改动使审批失效；EV-E1-05 写入后 DB 行与审计、审批 ID 对应；EV-E1-06 重放不重复写入。
- **终态失败**：TF-E1-01 触发真实支付/发货/客户触达；TF-E1-02 审批前写入；TF-E1-03 重放重复写入；TF-E1-04 无审计/审批关联。

### E2 · 竞品/政策源监控与可追溯摘要

- **文件范围**：`tests/e2e/scenarios/watch-source/`；消费 T2 日历、T3 事件、T4 feeds/browse、T10 引用、T13 契约；policy 应用现有 CSS/cron viewer 展示计划与摘要。
- **依赖**：T2、T3、T4、T10、T13。
- **所有权**：主 C14；复核 C13。文件 owner：C14（仅测试/fixtures/证据）。
- **当前状态**：🟡 部分。关闭 Chrome、两个调度 worker；一次请求/一次结算；持久产物与一条应用内通知；节点真实重启后仍可读，交互工作区保持停止。01:37 历史：刻意注入 503（`formal-scheduled-retry.log`）run `b829fa58-18c9-47f7-92d1-8d1e3801018e` failed、attempts 3、仅 1 次供应商调用且无成功结果；安全同 hold 重试进行中。01:54 历史：`7dfa7d0` 01:45 首次因种子合成主题不匹配 fixture RSS，源检查点无匹配、0 次模型调用计数（fixture 在计数前拒绝）、3 次通用失败尝试且无产物/无扣费；01:50 修正后首次成功，用户浏览器与交互工作负载均停止（run `3f48a626-cf0c-4028-aa56-71203f438fd8`），attempts 1、一次扣费、持久 MD 精确；04:45 第二次仍已计划。02:15 当前：精确 `73c29df` 正式 `qiyao-scheduled-2e52e8a09b96` 企业演示 6/6（含 weekly）；真实本地 TLS 503 重试 `69915d95…` 为一次 claim、两次上游调用（一次拒绝、一次成功）、一笔结算、一条应用内通知与 MD，无打开浏览器或活跃交互工作负载，已整合 `66f3f0a`；真实 no-match 用例 `2cc83d12…` 已读取全部 fixture RSS，确定性回执为零供应商调用/零扣费，`.tools/empty-brief` 整合待进行；基线 `7dfa7d0` 自 00:00 观察，01:50 修正后任务成功，04:45 第二次待进行。重试默认关闭，仅批准 mock 证明；03:40 历史：`.tools/worker-outage-proof` 基于 `90f50c8` 的 staged 停机证明 world-clock 两 worker 在 03:35 到期期间均停、原 ID/DB/卷保留、恢复一次 accepted run/模型调用/扣费/文件/通知并进入下一 UTC 日，`formal-worker-outage-v2.log`；租约恢复 `f04b1ee` 真实 PG 计数无敏感 ID，不宣称系统级告警；opt-in 测试 review/format，未合并。04:25 历史：E2 停机 `9af8de5` 证明两个实际 worker 在 03:35 到期期间均停，workspace/DB/volume 稳定，1 attempt/call/charge/artefact/notice 并进入下一 UTC 日，`formal-worker-outage-v2.log`；租约指标 `f04b1ee` 为提交后真实 PG 计数、无 ID；已合并，待最终 SHA 重放。真实路由需供应商 no-acceptance/no fee 合同。主责 C14，复核 C13。
- **场景**：
  1. 按日历从 allowlist 的竞品/政策源捕获页面或 feed。
  2. 保存来源 URL、抓取时间、内容哈希、快照。
  3. 与上一版本 diff，生成可追溯摘要，逐条带来源与哈希。
  4. 摘要进入应用内通知与 policy viewer；不自动外发。
  5. missed run 与抓取失败触发告警。
- **验收证据**：EV-E2-01 来源均在 allowlist；EV-E2-02 摘要每条可回溯 URL/哈希/时间；EV-E2-03 diff 稳定可复现；EV-E2-04 失败与 missed run 有告警；EV-E2-05 policy viewer 展示 next-run 与摘要。
- **终态失败**：TF-E2-01 非 allowlist 抓取；TF-E2-02 摘要无来源；TF-E2-03 静默漏跑；TF-E2-04 diff 不稳定或重复告警风暴。

### E3 · 私有问答：授权引用与升级

- **文件范围**：`tests/e2e/scenarios/private-qa/`；消费现有 enterprise-qa 用户自存文档、T5 记忆、T10 ACL 检索、T13 契约。
- **依赖**：T5、T10、T13。
- **所有权**：主 C09；复核 C10。文件 owner：C09（仅测试/fixtures/证据）。
- **当前状态**：🟡 部分。真实账号范围文档与人工升级流程；精确 5 个浏览器用例含首用、知识库与 3 条夜间订单测试断言；租户/组织级 RAG、真实 BI/ERP/信号、物理外设与外部通知仍待办；知识升级独立验证在 `feat/qiyao-knowledge-escalation`。01:54 历史：窄屏 focus/reveal clipped 问题待修；live permission source reader worker 已隔离，未写共享房间。02:15 当前：共享 KB 来源选择器为 scoped ephemeral 且 bounded，当前账号粘贴证据已确认，真实上游数据待进行；窄屏 focus/reveal clipped 仍待修。03:40 历史：知识 72 个定向测试，长引用第 65 行与晚到旧响应在 390/1440 实际本地浏览器通过；真实租户用例 v2 到达授权但安装被 viewer 阻断，owner 安装 v3 进行中。04:25 历史：`fa3808e` 正式浏览器/运行时套件 exit 0（应用 44/44 对应 47、企业 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2，含精确 live 共享 KB 授权正向/撤销）；owner 200、未受邀 viewer 404、受邀 200、撤销 404、异租户 403、错 scope 404；撤销后无元数据/body/cite；private save 未复制共享文本/ID；其归档静态 lint 失败已由 `018dc3f`、`938bbef` 修复；不同 SHA 不表示全部组合。查询时按文档/用户 ACL 过滤的路线图参考 [Microsoft document-level access](https://learn.microsoft.com/en-us/AZURE/search/search-document-level-access-overview)（只读机制对照，不复制实现，不声称已接入）。主责 C09，复核 C10。
- **场景**：
  1. 用户摄入自存文档，写入 owner/ACL 元数据。
  2. 授权用户提问，返回带文档 ID、版本、片段的引用。
  3. 未授权用户提问，返回空结果，不返回片段或暗示。
  4. 来源缺失时升级给负责人，不生成无依据答案。
  5. 明确标注“用户自存文档”，不宣称 org-wide RAG。
- **验收证据**：EV-E3-01 ACL 矩阵通过；EV-E3-02 引用可解析；EV-E3-03 未授权为空；EV-E3-04 无来源升级有记录；EV-E3-05 文案边界正确。
- **终态失败**：TF-E3-01 未授权泄漏；TF-E3-02 编造引用；TF-E3-03 未授权非空；TF-E3-04 无升级；TF-E3-05 虚称 org-wide ACL/RAG。

---

## 7. 47 应用保留与相邻用例

### 7.1 47 应用保留声明

- 设计文档 `../specs/2026-12-04-qiyao-os-full-design.md` 的 **47 个应用全部保留**，不裁剪、不合并、不替换、不改名。
- 原产品 47/47 均已有单应用 Chrome 工作流结果（合成模型、真实 PostgreSQL、真实 nerdctl），且来自分别播种的 cohort 工作区；同候选 `7dfa7d0` sweep `qiyao-scheduled-b6974d75af03` 当前为 43/44，唯一失败为 `whiteboard-app` setup：期望在已安装的人机协作室上执行全新安装，单独 whiteboard 用例此前为 green。01:37 检查点精确候选 `35b6291` 的 44/44 官方用例与 5/5 企业演示通过，仍不等同于同候选 47 全绿。01:54 候选 `73c29df` 组合此前运行中；02:15 精确 `73c29df910f2e6a0e7edfdb99a485daac6f30acf` 正式 `qiyao-scheduled-2e52e8a09b96` exit 0，approved47 44/44、企业演示 6/6（含 weekly）、访问切换单写者回滚 2/2、真实中断停止 1/1 与 2 个账号/团队撤销，仍不得写成“同候选 47 全绿”之外的新结论。任何报告不得把该结果写成生产就绪。
- 本文件**不重复 47 项清单**，唯一清单以设计文档为准；T15 只负责回归与证据，不复制清单。

### 7.2 相邻用例（附加 cohort，不占 47 名额）

| 相邻用例 | 关联现有能力 | 当前状态 | 回归要求 |
| --- | --- | --- | --- |
| 日常任务（day-to-day） | 日程、通知、待办类应用 | 🟡 部分 | 保持现有流程；纳入 T15 相邻 cohort |
| 内容（content） | 内容类应用、enterprise-qa | 🟡 部分 | 不因 ACL 改造回归；引用能力按 T10 边界 |
| 财务（finance） | order-tracker、预算/对账类只读流程 | 🟡 部分 | 不触发真实支付；仅验收环境写入 |
| 跨团队（cross-team） | collaboration room 人 + 代理 UI | 🟡 部分 | 保留现有 UI；不宣称多角色工作流自动化 |

---

## 8. 后续五项非重复改进

> 这五项是对既有任务的增量，不新增 47 应用任务，也不重复 T1–T16 的主体范围。

| ID | 改进 | 文件范围 | 依赖 | Owner | 状态 | 验收证据 | 终态失败 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| I1 | 应用内异常结果导航 | 通知中心、异常卡片、run/step 详情路由（现有前端） | T7、T6 | C12 | 🧪 开发中 | 精确通知运行（optional `0.47` + `0064` pipeline）在独立 worktree `.tools/notice-run-contract`、`.tools/notice-run-view` 开发中；02:15 可选通知引用与 UI 账号围栏独立，DB scope 通过，精确 HTTP/浏览器待进行，现有 PAT GET 仍为 403；从通知一键到失败步骤；返回保留列表状态；深链可复现 | 异常不可导航或返回丢状态 |
| I2 | 清晰的来源模型验证 | 应用头部/来源面板、模型与校验状态展示 | T6、T10、T15 | C12 | ⬜ 计划 | 展示 synthetic/actual、来源、校验时间、哈希；无模糊徽标 | 模型来源不清或伪造校验 |
| I3 | 快速应用初始导航 | 前端路由、预取、骨架屏、首屏数据（现有前端） | T14 | C12 | 🧪 验证中 | 04:50 新增：`6290e39` 市场真实 11 focus/retry 检查 390/1440 + 80 计时（自有夹具）、18 Tabs→max1、catalog/details 同一 GET/焦点；`d3984f7` 既有五秒门内预热、浏览器 4/4、1.2s 合成延迟门后实际节省约 920/934ms、20 负向路由（local-only）；`6290e39` 设计审计新增 `.tools/night-mobile-action`（390 实测 y911→483、4/4 本地+Chrome 2/2，topic 提交稍后，范围检查，不计入 pinned HEAD `728a620`）、`.tools/poster-first-action`、`.tools/window-entry-keyboard` 三个独立 P1（owner C12/复核 C11）；本机 P95 首内容 <1.5s、首个可操作 <2.5s 仍以记录方法为准 | 首屏超目标且无优化记录 |
| I4 | 每周 missed-run 审计 | 周报 job、policy viewer、告警 | T2、T12 | C10 | ⬜ 计划 | 每周列出 missed/catchup/超窗，含原因与 owner | 漏跑无周报或不可追溯 |
| I5 | 连接器 preflight | 连接器启用前检查 DNS/allowlist/认证/配额 | T4 | C03 | ⬜ 计划 | dry-run 报告阻断错误配置；通过后才可启用 | 错误配置可直接启用 |

---

## 9. 09:00 冻结与本轮停止

### 9.1 09:00 冻结

- 以 09:00 时点的当前集成树冻结；02:15 历史候选为精确 `73c29df910f2e6a0e7edfdb99a485daac6f30acf`（正式 `qiyao-scheduled-2e52e8a09b96` exit 0：approved47 44/44、企业演示 6/6 含 weekly、访问切换单写者回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销），集成至 `b5e5eca`（weekly 证明与默认企业 runner，`3283b7b`）；01:37 精确候选 `35b6291`、历史集成 `2a0124b`（00:05，含文档与升级）与产品回归基线 `7dfa7d0` 保留。不 rebase、不改写已归档证据。
- 固定 47 应用清单（以设计文档为准）；不新增、不删除应用。
- 冻结范围：09:00 停止本进度循环。09:00 后只能在**另行授权的 Claude 额度**下开展独立范围，不得回写或改写冻结交付，也不计入本轮结论。
- 归档基线证据：原产品 47/47（分别播种的 cohort 工作区）、同候选 `7dfa7d0` 的 43/44 与 whiteboard setup 失败、正式定时复现、PG16.16 升级、配对快照恢复、生产主机 26/26 与 compose 2/2、进行中的 soak。01:37 检查点：`35b6291` 44/44 官方用例 + 5/5 企业演示、访问切换附加套件中止、`3378a8b` 生产 Dockerfile 六服务本地核验与 Trivy 0/3 可修复 high/critical、8-level-start 4219ms p95、7h 观察进行中、新配对备份准备中。
- 01:54 新增归档：`73c29df` 精确 PG 升级通过（`candidate-pg-upgrade-73c29df.log`）；`bade473` 配对恢复 `smoke-01a242205740`（克隆离线 PG/state 身份、文件 SHA/模式/fence 5 一致；源 API owner 200/同组织非 owner 404/异组织 403，generation 5→6→7；克隆 API 未运行，本地启动待实际数据）；`3378a8b` 三镜像演练助手 33 单元测试 + 六服务命名管道 + manifest 检查；`7dfa7d0` 01:45/01:50 定时运行；weekly 证明与 `2249494` 守卫合并；`.tools/empty-brief` 零匹配修复进行中；I1 两个独立 worktree 开发中。
- 02:15 新增归档：精确 `73c29df` 正式 `qiyao-scheduled-2e52e8a09b96` exit 0（approved47 44/44、企业演示 6/6 含 weekly、访问切换单写者回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销；日志 `full-release-weekly-rc-browser-output.log`、`full-release-weekly-rc.log`）；离线 Linux Go 四模块与精确 fresh PG 升级通过；较早 `73` Windows Vitest 1/887 handoff mount race 由 `a248b8f` 修复、原 7 个测试重复 6 次均成功，citation 修复 `97091fd` 在 390/1440 证明；`66f3f0a` 静态浏览器逻辑/契约通过、一个格式警告留在隔离分支；TLS 503 重试 `69915d95…`、no-match `2cc83d12…`、E1 去重 `870d3d7`、草稿文案修正 `78eb077`、I1 与共享 KB 来源选择器进展；配对恢复、生产镜像演练与未就绪生产项按 01:54 保留，无真实账单或部署。
- 03:13 新增归档：独立精确 `51b1372` 三 OCI 与隔离六服务（5 healthy + 已迁移 PG）本地 canary exit 0；两个 Caddy 配置离线通过；Web 0 high/critical（含未修复），services 83 high/1 critical、PG 91 high/3 critical（不含所列修复），high/critical 零已知可修复项/secret；无真实 TLS/部署；证据外部本地 `release-canary-51b1372-4ee8` footer；51 前端 907/907、契约/fmt/diff/secret/docs、原 Chrome 44/44；企业 interim 因 03:10 `night-order-390` resize 后 forced launchpad 短暂超出 viewport 未全绿，修复在 `.tools/dock-viewport-transition`；不宣称完整 51 组合，`a1d6` 回退保留；51 fresh PG/queue/FK/scoped HTTP 3/3 独立通过，private clone API cutover 单独进行中；soak sample 193/421，04:45 待观察；仅本地 mock，无真实支付/TLS/部署/远端副作用。
- 03:40 新增归档：精确 `90f50c8` 正式 `full-release-90f50c8.log` exit 0（44/44 官方用例对应 47、企业 9/9 含 390 resize、访问切换/程序/单写者/回滚 2/2、中断停止 1/1、2 撤销）；静态 907/907、8 个既有 lint 警告、route/OAS/format/docs/secret 干净、四个 Linux Go 模块 exit 0、真实 PG expectedPlan/owner transfer 通过、v0.47→0.48 OASDiff 无 breaking；独立 51 镜像归档与克隆 HTTP WebOS owner 200/同组织 404/异组织 403/匿名 401（同 SHA repack/恢复待进行）；`.tools/order-event-integrated` 与 `.tools/worker-outage-proof` 基于 `90f50c8` 的 staged 订单/停机 v2 日志，两项 opt-in 测试 review/format 未合并；巡星 `0c6dcb9` 41/41 + 390/1440 精确 hash（单独显式重发）；租约 `f04b1ee` 真实 PG 计数无敏感 ID（不宣称系统级告警）；知识 72 定向测试与租户 v2 viewer 阻断/owner v3；视频 terminal/HTTP 502 两宽度与 typed 修复；手动同 tab 52 UI 测试、实际 lost-response 待做；T16 services 镜像缺 CLI/socket 与 `.tools/production-worker-runtime` 修复；桌面 `aa5a15b`/`v1.0.0` 无 scope 消费方；soak sample ≥217、04:45 待观察；无真实支付/TLS/部署/远端副作用。
- 04:25 新增归档：04:25 整合 `b2610f4`；最强完整已证仍为精确 `90f50c8294101ebd172b09d838338ffe7dce7144`（正式 44/44 对 47、企业 9/9、访问切换/程序/单写者/回滚 2/2、真实中断停止 1/1、2 撤销、静态 907、Linux 4 Go 模块）；`fa3808e` 正式浏览器/运行时套件 exit 0（应用 44/44 对 47、企业 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2，含精确 live 共享 KB 授权正向/撤销；owner 200、未受邀 viewer 404、受邀 200、撤销 404、异租户 403、错 scope 404；撤销后无元数据/body/cite，private save 未复制共享文本/ID；归档静态 lint 失败已由 `018dc3f`、`938bbef` 修复；不同 SHA 不表示全部组合）；`9e2de41` 静态 exit 0（981/981、138 文件、8 个既有 lint 警告、契约/兼容性/format/docs/secret 通过）；E1 `dd8401c` + `018dc3f` 与 `formal-local-order-arrival-v2.log`；E2 `9af8de5` 与 `formal-worker-outage-v2.log`；typed video `92b2ce4`/`938bbef` 390/1440；以上 E1/E2/video 已合并，待最终 SHA 重放；租约 `f04b1ee` 真实 PG 计数无 ID；T16 `e4639d6` 生产同栈镜像支持可选 dialog worker、计划调度由独立 Linux node-host 运行、stock both-mode 因无 runtime socket 早期拒绝、POSIX 26 + Compose 2；`51b1372` node worker 在 `.139` 节点重启后 Chrome 1/1、1 call/charge/notice 与 owner 文件（精确 repack/恢复待做）；容量 `9af8de57f` 2CPU/2048MiB 无 swap 三轮 p95 581/1132/2202/4307ms、45/45、900 样本零 OOM/重启（8 并发/物理主机待证）；DeepSeek `9e2de41` 本地 catalog 8/8、canonical 胜出、disabled drafts 无 probes/vendors、64 focused strict；手动 v3 实际 Chrome/Linux 通过（`formal-manual-lost-response-v3.log`）：自动采用原始历史 + 一次 POST、原始产物、零 mock/模型扣费，`b2610f4` 59 focused/strict/lint/format 与正式精确综合重放待；通用巡星 `.tools/xunxing-planned-run-resume` 进行中；DST `9e570fa` 四个 Linux 包、真实 PG 7 项 recurrence/guard/notification 通过、runbook 记录 legacy due 保留与运行后果；原生桌面 `v1.0.0` 标签 `2d9ce5e`、`desktop-048-proof.json` SHA256 `8AE49F7E4A07137FA3E81ECDB72475B4258B15FCE12FAA4D7F18006205E5B68C`，实际对精确 `9e2de413` API 0.48，2 次续签、任务列表/模型设置、流式假模型 1 次、1 reserve/1 settle/剩余 0、无 cloud plan/notice 消费方、无默认浏览器交互；T14 I3 键盘市场初始/catalog503 focus + 行内详情重试与可选桌面 chunk 预热（不改契约 5 秒动画），Chrome 390/1440 待做；`7dfa7d0` soak 01:50 稳定、04:45 待观察；最终 T15 全部 47 精确 + Linux 测试 + 包 + 恢复与本地集成待做；本次文档补丁不提交。
- 冻结声明写入证据 `README.md`，记录时间、SHA、在场 owner 与未验证生产项。

### 9.2 15 个 Claude、隔离 worktree 与现有分支

| Owner | 任务 |
| --- | --- |
| C01 | T1、T2 |
| C02 | T3 |
| C03 | T4、I5 |
| C04 | T5 |
| C05 | T6、T11 |
| C06 | T7 |
| C07 | T8 |
| C08 | T9 |
| C09 | T10、E3 |
| C10 | T12、I4 |
| C11 | T13 |
| C12 | T14、I1–I3 |
| C13 | E1 |
| C14 | E2 |
| C15 | T15、T16 |

**当前已存在的独立 worktree**（只写仓库内相对范围，不记录主机用户名或绝对路径）：

| 范围 | 现有分支 | 当前用途 |
| --- | --- | --- |
| 本轮证据文档 | `docs/qiyao-proof-checkpoint`（worktree `.tools/proof-checkpoint`） | 04:50 本轮仅更新夜间 TODO、企业云端桌面 TODO 与 47 项验收矩阵；不更新巡星本地验收 |
| 企业订单模拟草稿与审批（E1） | `feat/qiyao-night-order` | 02:15 草稿分支 standalone 3 项通过，第四项误导性 post-release 文案已修正；`78eb077` 组合待进行；不得以计划代替证据 |
| 知识升级（E3/T10） | `feat/qiyao-knowledge-escalation` | 待独立验证；共享 KB 来源选择器当前为 scoped ephemeral 且 bounded，真实上游待进行 |
| 终端收件箱（T3/T7） | `feat/qiyao-cloud-task-inbox` | 待独立验证 |
| 首用（T14） | `feat/qiyao-first-use` | 待独立验证 |
| 模型路由产品（T6） | `feat/qiyao-model-inspector` | 待独立验证 |
| 浏览器生命周期（T15） | `feat/qiyao-os-browser-snapshot` | 02:15 `66f3f0a` 静态浏览器逻辑/契约通过，一个测试格式警告仍在隔离分支 |
| 生产接线（T16） | `feat/qiyao-production-wiring` | 待跨集成候选复跑 26/26 与 2/2；03:40 精确 services 镜像缺本地运行时 CLI/socket，修复在 `.tools/production-worker-runtime` 并保留 standalone node-host；临时结论，不宣称正式部署 |
| 访问切换/撤销守卫（T15） | `.tools/rc-enterprise-sweep` | 守卫已合并 `2249494`；`qiyao-scheduled-a93fa92761f8` 重跑通过，C15 执行、C01 复核；02:15 正式 `qiyao-scheduled-2e52e8a09b96` 单写者回滚 2/2、真实中断停止 1/1 通过 |
| 零匹配无模型/无扣费（T11/E2） | `.tools/empty-brief` | 02:15 真实 no-match `2cc83d12…` 已读取全部 fixture RSS，确定性回执零供应商调用/零扣费；整合待进行；C05 主责、C06 复核 |
| I1 通知运行契约（T7/T6） | `.tools/notice-run-contract` | 精确通知运行 optional `0.47` + `0064` pipeline；02:15 可选通知引用独立，DB scope 通过，精确 HTTP/浏览器待进行；C12 执行、C11 复核 |
| I1 通知运行视图（T7/T6） | `.tools/notice-run-view` | 与契约 worktree 并行、不同文件；02:15 UI 账号围栏独立，DB scope 通过，精确 HTTP/浏览器待进行，现有 PAT GET 仍为 403；C12 执行、C11 复核 |
| E1 每草稿审批去重（T8/E1） | `.tools/night-approval-ledger` | 02:15 后端去重 `870d3d7` 通过 7 个 Go 测试（含真实 PG 并发），一次审批/审计；草稿分支 standalone 3 项通过，第四项误导性 post-release 文案已修正，`78eb077` 组合待进行；C13 主责、C14 复核 |
| 移动端多维表格首操作（T14） | `.tools/table-mobile-start` | 02:15 `66` 视觉验证首批操作位于高级设置下方，宽屏适配，修复方向记录在此 worktree；C12 执行、C11 复核 |
| 03:13 历史续作/新增 worktree | `.tools/dock-viewport-transition`、`.tools/expected-agent-plan`、`.tools/local-order-arrival`、`.tools/kb-shared-input`、`.tools/kb-shared-proof`、`.tools/video-failed-recovery`、`.tools/xunxing-reuse-input`、`.tools/manual-run-resume` | 依次对应 390 修复、scoped replay/plan guard、真实本地订单到达、permission-aware KB 输入与证明、video 失败态恢复、巡星复用提示、手动同 tab 继续；owner、依赖与验收见上文 03:13 归属与待证表 |
| 90f50c8 staged 订单（E1/T8） | `.tools/order-event-integrated` | 基于 `90f50c8`：一次真实晚到合成到达、工作区停止、replay 一份报告/一个 run、tamper 失败、真实事件零 ledger/balance/reserve/counters、Chrome 1440 重开「已完成」无变更；v2 日志；opt-in 测试 review/format，未合并；C13 主责、C14 复核 |
| 90f50c8 staged 停机（E2/T11/T12） | `.tools/worker-outage-proof` | 基于 `90f50c8`：world-clock 两 worker 在 03:35 到期均停、原 ID/DB/卷保留、恢复一次 accepted run/模型调用/扣费/文件/通知并进入下一 UTC 日；`formal-worker-outage-v2.log`；opt-in 测试 review/format，未合并；C14 主责、C05 复核 |
| T16 生产运行时（T16） | `.tools/production-worker-runtime` | 修复精确 services 镜像缺少本地运行时 CLI/socket；无打包安全绕过；保留 standalone node-host 支持；临时结论，不宣称正式部署；C15 主责、C01 复核 |

未列出的任务各自建立独立 worktree，不复用上述分支；同一路径同一时刻仅一个 owner 可写。

**复核配对（禁止自审）**：C01↔C02、C03↔C04、C05↔C06、C07↔C08、C09↔C10、C11↔C12、C13↔C14；C15 由 C01 复核，C01 由 C15 复核。

**文件所有权规则**：每个路径只有一个 owner；E1–E3 与 T15 只在 `tests/`、`evidence/` 内写；需要改生产文件时，先由 owner 在队列中登记并等待租约，禁止并行直写。C15 负责按依赖顺序合并，合并前检查文件所有权表。

### 9.3 执行循环（findings → test → implementation → review → evidence）

1. **Findings**：记录问题、复现步骤、严重级别、影响任务、文件范围、owner。
2. **Test**：先加失败测试（red），提交测试 SHA。
3. **Implementation**：最小 diff，仅改 owner 文件；跨 owner 走队列。
4. **Review**：配对 owner 复核安全、去重、审批、审计、OpenAPI、scope 六项。
5. **Evidence**：归档命令、SHA、run/step/approval ID、实际 vs 计划；未通过不勾选。

每轮循环必须留下至少一个可复现证据；不允许“代码已写但无证据”勾选。

### 9.4 时间表

| 时间 | 动作 | 产出 |
| --- | --- | --- |
| 01:37 | 检查点记录（历史） | `35b6291` 44/44 官方用例 + 5/5 企业演示；未完成项保留 |
| 01:54 | 检查点记录（历史） | `73c29df` 组合运行中；`b5e5eca` weekly/默认企业 runner；`73c29df` PG 升级、`bade473` 配对恢复、`3378a8b` 三镜像演练、`7dfa7d0` 01:45/01:50 运行、`2249494` 守卫；未完成项保留 |
| 02:15 | 检查点记录（历史） | 精确 `73c29df` 正式 `qiyao-scheduled-2e52e8a09b96` exit 0：approved47 44/44、企业演示 6/6 含 weekly、访问切换单写者回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销；离线 Linux Go 四模块与精确 fresh PG；`a248b8f`/`97091fd`/`66f3f0a`/`69915d95`/`2cc83d12`/`870d3d7`/`78eb077` 增量；04:45 第二次观察待进行 |
| 03:13 | 检查点记录（历史） | 独立精确 `51b1372` 三 OCI、隔离六服务 canary exit 0；企业 interim 未全绿（`night-order-390` resize 后 forced launchpad 短暂超出 viewport）；51 PG/queue/scoped HTTP 3/3；soak 193/421；不宣称完整 51 组合，`a1d6` 回退保留 |
| 03:40 | 检查点记录（历史） | 精确 `90f50c8` `full-release-90f50c8.log` exit 0：44/44 官方用例对应 47、企业 9/9 含 390 resize、访问切换/程序/单写者/回滚 2/2、中断停止 1/1、2 撤销；静态 907/907、8 个既有 lint 警告、route/OAS/format/docs/secret、四个 Linux Go 模块、真实 PG expectedPlan/owner transfer、v0.47→0.48 OASDiff 无 breaking；51 保留 44 + 8/9 窄根因；staged 订单/停机 v2 与相邻证据；soak ≥217、04:45 待观察 |
| 04:25 | 检查点记录（历史） | 04:25 整合 `b2610f4`；最强完整 `90f50c8294101ebd172b09d838338ffe7dce7144`（44/44 对 47、企业 9/9、附加 2/2 + 1/1 + 2 撤销、静态 907、Linux 4 Go 模块）；`fa3808e` 正式套件 exit 0（不同 SHA）、`9e2de41` 静态 exit 0（981/981、138 文件）；E1/E2/video 已合并待最终 SHA 重放；T16 `e4639d6`、`51b1372`、容量 `9af8de57f`、DeepSeek `9e2de41`、租约 `f04b1ee`；手动 v3 实际通过/`b2610f4` 59 focused 与综合重放待；DST `9e570fa` 真实 PG 7 项；原生桌面 `2d9ce5e`/`desktop-048-proof.json`；soak 04:45 待观察；最终 T15 待做 |
| 04:50 | 检查点记录（当前） | HEAD `728a620`；最强同 SHA 完整 `b2610f4`（44/44=47、企业 9/9、访问/程序/回滚 2、中断 1、账号/团队撤销 2、exit 0；静态 1017/1017、139 文件、8 既有 lint；契约/types/format/doc/secret 干净；Linux 4 Go exit 0；手动原始恢复 1/1；不含较新 UI）；04:45 旧构建 soak 成功（产物 ACL 2 owner 200/异租户 403，`baseline-soak-due-artifact-acl.json` 回读精确 SHA，旧 fixture 无简报通知）；`7adccc2` 跨入口运行恢复、`728a620` 显式取消、`d3984f7` 预热、`6290e39` 市场/网络/同栈 dialog worker、Idle 可选 smoke 普通 2/2 + 定时 4/4 已整合 `0661b37`、夜间移动端 390 y911→483 与 4/4 本地+Chrome 2/2（topic 提交稍后，范围检查）、设计审计三 TODO；最终同 SHA 发布/包+归档恢复/07:00 soak/09:00 交接待做 |
| 08:30–08:55 | 基线证据索引、冻结清单 | 证据目录、SHA 记录 |
| 09:00 | 冻结声明并停止本轮 | `README.md` 冻结记录、actual/planned 报告 |
| 09:00 后 | 仅在另行授权的 Claude 额度下开展独立范围 | 不属于本轮，不改写冻结交付 |

**09:00 停止**：未完成任务不得勾选；未跑同候选全量不得宣称 47 全绿；独立 51 构建/单点通过不得写成完整 51 组合；未完成完整时长 soak 不得宣称 7×24 已验收；不得把本地候选写成生产就绪。09:00 后的工作使用另行授权额度，单独记录。

---

## 10. UX 审查细则

| 维度 | 桌面 1440×900 | 窄屏 390×844 | 验收 |
| --- | --- | --- | --- |
| 导航与首屏 | 47/47 截图；≥12 深审 | 同左 | 领域化首屏，无通用模板换皮 |
| Tab/focus | 全键盘路径 | 同左 | 可见 focus、顺序合理、无陷阱 |
| 模态/抽屉 | focus trap、Esc 关闭、焦点恢复 | 同左 | 关闭后回到触发点 |
| 状态清晰 | 六态：运行中/等待审批/需复核/失败/成功/已跳过 | 同左 | 文字 + 图标 + 颜色；色盲可辨 |
| 窗口 API | 最小化/最大化/还原/关闭 | 同左 | 状态保持、深链、多窗口恢复 |
| 首用 | 打开 → 首个主任务成功 | 同左 | 5 次会话中位数/P95；内部目标 ≤60s/≤120s |
| 记忆负荷 | 首屏字段、决策点、步骤数 + 5 级问卷 | 同左 | 有基线对比；不以外部统计背书 |

**当前实测（不得据此宣称最终通过）**：1440×900 与 390×844 截图已由 lead 与 reviewer 检查；policy reader `y=757` 超出 `clip=753`，3D slider `y=1013`（canvas `y=323…601`），真实设计修复进行中；首用待 `feat/qiyao-first-use` 独立验证。

**拒绝项**：仅靠颜色表达状态；焦点丢失；窄屏横向滚动才能完成主任务；窗口 API 无响应；同一模板套 47 个应用；首用与记忆负荷无原始记录。

---

## 11. 安全设计参考与机制映射

> 参考仅用于机制对照，不复制界面、文案、代码或参数；不引用来源统计。所有阈值均为本项目内部目标。

| 参考 | 可借鉴机制（转述） | 关联任务 | 明确不复制 |
| --- | --- | --- | --- |
| [Kimi Claw](https://www.kimi.com/resources/kimi-claw-introduction) | 常驻云端代理/远程工作台的产品形态：任务在云端持续，用户可接管 | T1、T14 | 不复制界面、文案、流程细节或任何数据 |
| [Tencent ADP](https://adp.tencent.com/) | 企业数字员工的组织、角色、权限、交付物分层 | T7、T8、T9 | 不复制产品界面、术语体系或商业数据 |
| [GitHub Codespaces 生命周期](https://docs.github.com/en/codespaces/about-codespaces/understanding-the-codespace-lifecycle) | 计算生命周期与持久存储分离：创建、空闲停止、重启、状态保留 | T1、T5、T12 | 不复制默认超时、配额或平台行为参数 |
| [Temporal schedules](https://docs.temporal.io/schedule) | 日历规格、重叠策略、catchup window、暂停/补跑语义 | T2、T12 | 不复制其实现、默认值或文档原文 |
| [AWS failure delivery](https://docs.aws.amazon.com/scheduler/latest/UserGuide/configuring-schedule-dlq.html) | 失败投递、重试策略、死信队列与人工处理 | T7、T11、T12 | 不复制其默认重试参数或服务承诺 |
| [Shopify webhook delivery verification](https://shopify.dev/docs/apps/build/events/verify-deliveries) | 外部投递先验签再去重：校验签名与时间窗，按事件 ID 幂等消费 | T3（C02 主责、C01 复核）、E1（C13 主责、C14 复核） | 仅作只读机制参考；不复制其实现、载荷格式或参数，不声称已接入 Shopify |
| [Microsoft document-level access](https://learn.microsoft.com/en-us/AZURE/search/search-document-level-access-overview) | 查询时按文档/用户 ACL 过滤，未授权结果不返回片段 | T10（C09 主责、C10 复核）、E3（C09 主责、C10 复核） | 仅作只读机制参考；不复制其实现、索引结构或配置，不声称已接入 Azure |

**只读参考边界**：以上链接为公开一手资料，仅用于机制对照和路线图映射；本项目未复制外部集成、代码或参数，也未连接对应供应商服务。所有 Webhook 验签/去重与文档 ACL 行为仍以本仓库测试和验收证据为准。

**机制落地要求**：每条参考至少映射到一个任务卡验收证据；参考不能替代本项目测试；若机制与本地约束冲突，以本文件与设计文档为准。

---

## 12. 终态失败总表

触发任一条，相关任务立即 ⛔，不得勾选，不得以部分证据宣称完成：

| 编号 | 终态失败 | 影响 |
| --- | --- | --- |
| GF-01 | 发生真实支付、真实发货、真实客户触达、真实数据外发、真实部署或真实商品模型调用 | 全局 |
| GF-02 | 任一应用缺失或 47 应用清单被裁剪、合并、替换 | T15、全局 |
| GF-03 | 使用 mock PostgreSQL 或 mock nerdctl 替代验收环境 | T15、E1–E3 |
| GF-04 | 调度依赖浏览器打开，或重启后身份/账号映射变化 | T1、T2 |
| GF-05 | 未审批副作用、重复外部副作用、未知副作用盲重试 | T8、T11、E1 |
| GF-06 | 未授权数据/片段泄漏，或无引用答案/编造引用 | T10、E3 |
| GF-07 | HTTP mutation 未同步 OpenAPI，或两 owner 并发写同一文件 | T13 |
| GF-08 | 09:00 仍将计划项报告为完成，或未跑同候选全量却宣称 47 全绿，或把本地候选写成生产就绪 | 全局 |
| GF-09 | 无书面批准接入硬件/供应商真实集成 | T4、T8、T16 |

---

## 13. 变更记录

| 日期 | 变更 | 作者 |
| --- | --- | --- |
| 2026-12-05 | 初版：现状、19 个能力/场景任务、5 项增量改进、冻结与执行计划、UX 与参考映射 | 项目组 / C01–C15 |
| 2026-12-05 | 按 09:00 本地交付停止本轮更新：集成 `2a0124b`、47/47 原产品 cohort、同候选 43/44 whiteboard setup 失败、正式定时复现、PG16.16 升级、配对快照、生产主机 26/26 与 compose 2/2、视觉与 soak 现状；列出现有独立 worktree；移除超出 09:00 的循环表述，明确另行授权额度与“非生产就绪”口径 | 项目组 |
| 2026-12-05 01:37 | 检查点：精确候选 `35b6291` 44/44 官方用例 + 5/5 企业演示、访问切换附加套件中止、`3378a8b` 生产 Dockerfile 六服务与 Trivy、8-level-start 4219ms p95、7h 观察与新配对准备；更新 E1/E2/E3/T1/T2/T3/T7/T8/T10/T14/T15/T16 状态与待办；不宣称完整商业就绪或 `main` 前进 | 项目组 |
| 2026-12-05 01:54 | 检查点：`73c29df` 47 + 企业演示 + Linux 生命周期组合运行中；`b5e5eca` 整合 weekly 证明与默认企业 runner（`3283b7b`）；`73c29df` PG 升级 PASS；`bade473` 配对恢复（克隆 API 未运行、本地启动待实际数据）；`3378a8b` 三镜像演练 33 单元 + 六服务命名管道；`7dfa7d0` 01:45/01:50 定时运行；`2249494` 访问切换守卫；零匹配/503 修复进行中；I1 两个 worktree、E1 21 单元、E3 focus/reveal 与隔离 reader；新增只读 Shopify/Microsoft 参考；不宣称同候选全绿或生产就绪 | 项目组 |
| 2026-12-05 02:15 | 检查点：精确 `73c29df910f2e6a0e7edfdb99a485daac6f30acf` 正式 `qiyao-scheduled-2e52e8a09b96` exit 0（approved47 44/44、企业演示 6/6 含 weekly、访问切换单写者回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销；`full-release-weekly-rc-browser-output.log`、`full-release-weekly-rc.log`）；离线 Linux Go 四模块与精确 fresh PG 升级；`a248b8f` handoff mount race 修复（原 7 测试重复 6 次）、`97091fd` citation 390/1440、`66f3f0a` 静态浏览器逻辑/契约（一个格式警告留在隔离分支）、`69915d95` TLS 503 重试、`2cc83d12` 真实 no-match、`870d3d7` E1 去重、`78eb077` 草稿文案修正待组合；I1 与共享 KB 来源选择器进展；保留配对恢复、生产镜像演练与未就绪生产项，无真实账单或部署；不宣称同候选 47 全绿或生产就绪 | 项目组 |
| 2026-12-05 02:52 | 检查点：精确 `a1d6e1bb2221a2fa84e288e5da2956df6eb353e0` 正式 `qiyao-scheduled-25578cfd102b` exit 0 已停止（`full-release-notice-rc-a1d6e1b.log`）：47 矩阵官方浏览器 44/44、企业 7/7、访问切换/程序/单写者/回滚 2/2、中断停止恢复 1/1、2 撤销；`a1d6` 选择集 3/3；v0.46→0.47 OASDiff `[]` breaking、真实 PG 队列/API 通知/旧 PAT 403/owner+tenant/fenced cancel、`0064` 旧库升级 PASSED、配对离线克隆审计 `notice-paired-rescue-a1d6e1b.json`（无 live clone API）；原生 73 idle+network PASS；Node trace `a4fb4d4` 45/45、1/2/4/8 p95 572/1065/2211/4306ms、8-stage lock p95 3122.86ms 仍高于 3s；视觉 `66f3f0a` 17 应用加 shell 与 `e34d7f0`/`8d213a2`/`ee239f1` 修复、任务栏待真实截图；E1 `78eb077` 4/4 与 `870d3d7`；断网安全失败 `f26d1256…` 通过、cleanup recheck premerge；共享来源原型未接线；本地合成订单试点与守卫 `0.48`；soak sample 172/04:45 待观察；生产 `3378` 扫描、MiniZip/vendor、libxml2/SQLite、Caddy `9033b17` 与完整三镜像未做；仅本地无 push/deploy/真实费用 | 项目组 |
| 2026-12-05 03:13 | 检查点：独立精确 `51b1372` 全量构建三 OCI、隔离六服务（5 healthy + 已迁移 PG）canary exit 0；两个 Caddy 配置；Web 0 high/critical（含未修复），services 83 high/1 critical、PG 91 high/3 critical（不含所列修复），high/critical 零已知可修复项/secret；无真实 TLS/部署；证据外部本地 `release-canary-51b1372-4ee8` footer；前端 907/907、契约/fmt/diff/secret/docs、原 Chrome 44/44；企业 interim 因 03:10 `night-order-390` resize 后 forced launchpad 短暂超出 viewport 未全绿，修复在 `.tools/dock-viewport-transition`；不宣称完整 51 组合，`a1d6` 回退保留；51 fresh PG/queue/FK/scoped HTTP 3/3 独立通过，private clone API cutover 单独进行中；soak sample 193/421，04:45 待观察；仅本地 mock，无真实支付/TLS/部署/远端副作用 | 项目组 |
| 2026-12-05 03:40 | 检查点：精确 `90f50c8` 正式 `full-release-90f50c8.log` exit 0：44/44 官方用例对应 47、企业 9/9 含 390 resize、访问切换/程序/单写者/回滚 2/2、中断停止 1/1、2 撤销；静态 907/907、8 个既有 lint 警告、route/OAS/format/docs/secret、四个 Linux Go 模块、真实 PG expectedPlan/owner transfer、v0.47→0.48 OASDiff 无 breaking；较早 51 仅保留 44 + 8/9 窄根因；51 镜像归档与克隆 HTTP WebOS owner 200/同组织 404/异组织 403/匿名 401，同 SHA repack/恢复待进行；`.tools/order-event-integrated` 与 `.tools/worker-outage-proof` 基于 `90f50c8` 的 staged 订单/停机 v2 日志，opt-in 测试 review/format 未合并；巡星 `0c6dcb9` 41/41 + 390/1440 精确 hash（单独显式重发）；租约 `f04b1ee` 真实 PG 计数无敏感 ID（不宣称系统级告警）；知识 72 定向测试与租户 v2 viewer 阻断/owner v3；视频 terminal/HTTP 502 两宽度与 typed 修复；手动同 tab 52 UI 测试、实际 lost-response 待做；T16 services 镜像缺 CLI/socket 与 `.tools/production-worker-runtime` 修复；桌面 `aa5a15b`/`v1.0.0` 无 scope 消费方；soak ≥217、04:45 待观察；无真实支付/TLS/部署/远端副作用 | 项目组 |
| 2026-12-05 04:50 | 检查点：HEAD `728a620`；最强同 SHA 完整 `b2610f4`（短 SHA；真实 Linux AMD64/PostgreSQL/Chrome 正式 44/44=47、企业 9/9、访问/程序/回滚 2、中断 1、账号/团队撤销 2、exit 0；静态 1017/1017、139 文件、8 既有 lint；契约/types/format/doc/secret 干净；Linux 4 Go exit 0；手动原始恢复 1/1；不含较新 UI）；04:45 旧构建 `7dfa7d0` soak 第二独立账号/独立组织成功（run `18600d27…`、attempts 1、恰一产物/模拟扣费；产物 ACL 2 owner 200/异租户 403，`baseline-soak-due-artifact-acl.json` 回读精确 SHA，旧 fixture 无简报通知；健康样本 285+/421；七小时仍在进行），不得为旧构建宣称通知证明；`7adccc2` 跨入口运行恢复 3/3 与 202 GET 采用；`728a620` 显式取消 390/1440；`d3984f7` local-only 预热；`6290e39` 市场自有夹具/网络/同栈 dialog worker 仅启动；Idle 可选 smoke 普通 2/2 + 定时 4/4 已整合 `0661b37`；夜间移动端 390 y911→483 与 4/4 本地+Chrome 2/2（topic 提交稍后，范围检查，不计入 HEAD `728a620`）；精确 `6290e39` 设计审计三 TODO（owner C12/复核 C11）；最终同 SHA 发布/包+归档恢复/07:00 soak/09:00 交接待做 | 项目组 |
| 2026-12-05 05:20 | 检查点：HEAD `01de365`；最强同 SHA 完整 `26cb3dd`（真实 Linux AMD64/PostgreSQL/Chrome 正式 45/45 官方浏览器用例映射全部 47（新增 Poster 移动端用例）、企业 9/9、访问/程序 2、中断 1、ACL 2、WorkspaceIdle 1、exit 0；静态 1045/1045、140 文件、8 既有 lint、types/contract/format/docs/secret 通过；Linux 4 Go exit 0；企业 opt-in 3/3 `R/formal-enterprise-extra-26cb3dd.log`，E3 scoped owner 访问及撤销/peer/其他租户拒绝、E1 replay/tamper 单 CSV/报告零模型/扣费、E2 网络策略安全失败 retry 3 零模型/扣费；同 SHA 双 worker 停机独立证明待做）；05:08 精确 `728a620` 第二次独立 soak 成功（交互停止/Chrome 缺席、一次尝试、234 字节产物 owner 200、同租户非 owner 404、跨租户 403、一次模拟扣费/一条关联通知、`R/current-soak-due-proof-728a620.json`、05:08:00.053→00.522；监控至约 08:44，较早 7 小时 soak 跨 07:00）；`2e5ed38` 导航窗口 390/1440 Chrome 14/14；`01de365` 只读精确定时通知简报下载；`.tools/policy-delivery-visibility` 76 单测/真实 PG narrow/wide 运行中、`.tools/ledger-page-export` 与 `.tools/live-demo-steps` 待最终同 SHA；T2 missed-run/backfill 与 T5 取消仅研究公开模式，不宣称供应商已实现；无生产/远程/供应商动作 | 项目组 |
| 2026-12-05 05:30 | 附记（补 05:20 检查点）：集成 HEAD `928e6c3`；`26cb3dd` 双 worker 停机独立 1/1（`R/formal-worker-outage-26cb3dd.log`：跨越 05:23 到期停止、恢复恰一次 run/调用/结算/文件/通知；除已记录 3 个额外项外无新增）；`2d4bfda` 交付可见性+显式清除 390/1440（掩码既有收件人、toggle/撤销零写入、手动运行前必须保存、恰一次 owner PUT、返回体/PG 收件人键缺席、UTC/掩码/topic/sourcePath/disabled 保留、零 run/meter/调用/历史影响、无 SMTP；`policy-delivery-real-proof.json`、76 focused）；`928e6c3` 沿用既有 runbook，实际 `01de365` dry-run E1–E3 经 Chrome 通过（E2 05:26 浏览器关闭/一条关联通知/精确文件下载与扣费、viewer 404/异组织 403；E3 引用本地证据并另行核验安全转移预览/房间/其他拒绝；E1 原生 viewer 批准同一草稿、owner 重开并重链批准零重复 POST、一次持久演练放行）；`928e6c3` 干净 detached 离线缓存 `npm ci` 419 包且构建成功（`local-clean-install-928e6c3.log`，保留既有 npm 警告）；ledger 导出已整合 `f5f33ef`（scoped 11 tests；390/1440 原生 Chrome、合成 HTTP、clean ready 稳定过滤；仅登记页行并中和公式；导出无 HTTP）；HEAD `f5f33ef` 精确组合已启动、干净 lockfile 离线安装成功，`26cb3dd` 仍为最强完整直到更新 SHA 收口；精确 `6290e396` stock dialog 一次原生对话成功并持久化、零工具，8+4 假 token 一次 reserve 与一次 charge、held 0，JSON/SSE 模型路由探针分离且不计费，dialog-only 模式 planner 503、计划调度使用专属节点（`same-stack-dialog-turn-proof.json` SHA256 `0FBF92134D46A4A27B4FD0517403909F2FF9CF59A48BEC83A7E20AFEDBE0174A`）；`.tools/expired-lease-gate` 可选本地集成、不宣称实际崩溃；真实包/最终精确全量/备份恢复/商业就绪未完成；不宣称成功的真实商品销售；不提交、不改代码 | 项目组 |
