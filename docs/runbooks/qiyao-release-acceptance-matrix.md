# 七曜 OS 47 项发布验收矩阵

准备时点：**2026-12-05 00:04**。本文是发布验收准备稿；最终结果保留在文末「任务收尾结果」字段，任务结束时回填。

## 依据与口径

- 权威清单：[完整本地交付设计 · 逐项验收](../superpowers/specs/2026-12-04-qiyao-os-full-design.md#逐项验收)。47 个 ID 与中文名称逐字沿用，不增删、不改写。
- 主候选文档：[本地整版验收手册](./xunxing-local-acceptance.md)、[夜间发布候选计划](../superpowers/plans/2026-12-04-qiyao-release-overnight.md)、[Linux 工作区验收](./linux-workspace-local-acceptance.md)、[个人应用与巡星验收](../qiyao-xunxing-personal-apps.md)。
- 「通过」仅指对应隔离实例中的实际 Playwright 用例；本地 Chrome 产品行为通过，不等于真实硬件、真实供应商或生产环境通过。
- 表中「已交付行为」只写用例实际断言的最小结果，不外推规格中未被该用例覆盖的子功能；物理摄像头/麦克风、真实支付、真实供应商与生产部署不在本地 Chrome 证据内。

### 夹具代号

- **L**：隔离正式实例（`DEOS_FORMAL_SCHEDULED_INSTANCE` 或 `DEOS_FORMAL_INSTANCE`）；真实本地 PostgreSQL、nerdctl/containerd、Linux 节点、本地 Chrome；从真实应用市场安装；模型经 `formal_local` 本地替身。
- **S**：`scheduled-brief.spec.ts` 专用实例；两调度 worker、关闭 WebOS、节点重启与 Docker 检查。
- **C**：`DEOS_FORMAL_COLLABORATION_INSTANCE`；真实 Linux 节点与协作卷、同组织及异组织种子账号。
- **W**：白板双浏览器上下文；真实房间/白板 API 与 PostgreSQL。
- **L-V / L-T**：L 加本地视频/转写夹具。
- **M**：合成 `getDisplayMedia` 画布；真实 Chromium 解码 WebM/MP4。

### 标准夹具与模拟路由

- 应用市场与应用入口为实际本地市场，不是模拟页面；账号为隔离 PostgreSQL 种子账号 `demo`、`viewer`、`other`。
- 模型调用走 `formal_local` 本地网关，上游为 `deos-formal-fixture` 本地 TLS 替身；视频与转写分别挂本地 MP4 与合成 WAV。
- 定时简报来源为 `http://deos-formal-fixture:8080/feed.xml`，简报中的原文链接是合成地址。
- 奶茶菜单路由 `/formal-fixture/milk-tea` 先返回 `503`，再返回 JSON 菜单。
- 录屏使用合成画布 `getDisplayMedia`；口语使用合成 `getUserMedia` 振荡器；均未接触物理设备。

## 47 项逐项矩阵

| # | ID / 项目 | 实际 Playwright 用例（文件:行） | 已交付行为（本地 Chrome） | 夹具 | 未验外部依赖 |
| --- | --- | --- | --- | --- | --- |
| 1 | `official-handoff` 工作交接助手 | [knowledge-apps.spec.ts:12](../../tests/formal-workspace/knowledge-apps.spec.ts) | 对照两份例会原文，在第 2 行标注同一事项；确认决定、保存重开，导出接手人与被替代决定。 | L | 真实上游项目记录系统；生产环境 |
| 2 | `official-collaboration` 人机协作室 | [collaboration-room.spec.ts:8](../../tests/formal-workspace/collaboration-room.spec.ts)、[whiteboard-app.spec.ts:43](../../tests/formal-workspace/whiteboard-app.spec.ts) | 创建任务房间、成员消息幂等、工作区文件分享副本、节点重启后仍可读、移除成员后返回 `404`。 | C；W/S 复用房间流程 | 真实跨组织协作与消息投递；生产环境 |
| 3 | `official-expert-distill` 专家经验蒸馏器 | [workflow-apps.spec.ts:187](../../tests/formal-workspace/workflow-apps.spec.ts) | 从访谈摘录追问，形成判断条件、例外与反例，标记复核，保存并导出经验手册。 | L | 真实访谈音视频、真实模型质量；生产环境 |
| 4 | `official-employee-training` 数字员工训练场 | [practice-apps.spec.ts:18](../../tests/formal-workspace/practice-apps.spec.ts) | 加载样例场景，回放差异后用实际夹具修正期望，达到 2/2 步一致并保存复核报告。 | L | 真实工具端点与训练模型；生产环境 |
| 5 | `official-enterprise-qa` 企业知识问答助手 | [knowledge-apps.spec.ts:58](../../tests/formal-workspace/knowledge-apps.spec.ts) | 导入制度文本，回答定位原文行；移除证据后转为「没有找到直接相关的条款」并保留知识库。 | L | 真实检索/嵌入模型；生产环境 |
| 6 | `official-tender` 招标助手 | [team-apps.spec.ts:46](../../tests/formal-workspace/team-apps.spec.ts) | 导入招标原文，保留资格原文，登记证据状态与负责人，保存并导出响应 CSV。 | L | 真实招标文件 OCR/解析；生产环境 |
| 7 | `official-order-tracker` 订单追踪助手 | [operations-apps.spec.ts:26](../../tests/formal-workspace/operations-apps.spec.ts) | 导入订单与物流，按核查日期筛出逾期异常，保存跟进人与记录，导出承运轨迹清单。 | L | 真实承运商接口；生产环境 |
| 8 | `official-ad-operations` 电商投流数字员工 | [creative-apps.spec.ts:185](../../tests/formal-workspace/creative-apps.spec.ts) | 导入投放明细，生成「有费用无成交」待办，保存复盘并导出 HTML 报告。 | L | 真实投放平台数据；生产环境 |
| 9 | `official-content` 内容员工 | [team-apps.spec.ts:67](../../tests/formal-workspace/team-apps.spec.ts) | 按品牌资料生成三渠道草稿，编辑标题后保存，重开保留并导出 HTML。 | L | 真实配图/图片模型、品牌审批；生产环境 |
| 10 | `official-geo` GEO 员工 | [team-apps.spec.ts:154](../../tests/formal-workspace/team-apps.spec.ts) | 载入审计样例，展开问题证据（180/90 天、ISO 27001），保存并导出审核报告。 | L | 真实搜索引擎与站点抓取；生产环境 |
| 11 | `official-campaign` 投放员工 | [practice-apps.spec.ts:70](../../tests/formal-workspace/practice-apps.spec.ts) | 记录同意范围与渠道，校验短信手机号与下次动作时间，记录「未发送」邀约，保存并导出跟进任务。 | L | 真实短信/邮件投递；生产环境 |
| 12 | `official-support` 客服员工 | [team-apps.spec.ts:109](../../tests/formal-workspace/team-apps.spec.ts) | 载入知识库与订单样例，引用原文答复，记录模拟发送，保存重开仍保留答复。 | L | 真实客服渠道/工单系统；生产环境 |
| 13 | `official-customer-success` 增值服务员工 | [team-apps.spec.ts:92](../../tests/formal-workspace/team-apps.spec.ts) | 查服务范围与证据，未填证据按未核实处理，符合后生成办理建议，保存并导出。 | L | 真实业务目录/权益系统；生产环境 |
| 14 | `official-contract-review` 法务与合同审阅助手 | [practice-apps.spec.ts:128](../../tests/formal-workspace/practice-apps.spec.ts) | 载入双版本合同，定位付款条款差异，记录风险、处理动作与原文行，保存并导出审阅清单。 | L | 真实合同 OCR/法务模型；生产环境 |
| 15 | `official-finance` 财务 AI 数字员工 | [operations-apps.spec.ts:59](../../tests/formal-workspace/operations-apps.spec.ts) | 分笔回款对齐 0.30 元，拒绝 0.001 元精度，保留 0.05 元差异与复核记录，导出差异报告。 | L | 真实银行/ERP 对账源；生产环境 |
| 16 | `official-data-analysis` 企业数据分析数字员工 | [operations-apps.spec.ts:95](../../tests/formal-workspace/operations-apps.spec.ts) | 导入门店表，按平均值与低于阈值找异常，下钻来源行，保存并导出含无效值的分析。 | L | 真实数据仓库与大数据量；生产环境 |
| 17 | `official-policy-intelligence` 政策、情报员工 | [scheduled-brief.spec.ts:66](../../tests/formal-workspace/scheduled-brief.spec.ts) | 关闭 WebOS 后按计划只触发一次，生成含原文链接的简报并分享到协作室；节点重启后字节与账本均不重复。精确定时通知简报下载用例另验证 owned 只读下载返回真实 Chrome 精确字节，无额外运行或扣费。 | S | 真实 RSS/网页、真实模型、SMTP、生产调度 |
| 18 | `official-government-writing` AI 公文协作助手 | [practice-apps.spec.ts:106](../../tests/formal-workspace/practice-apps.spec.ts) | 按场景起草、修改并记录版本，导出转义正确的清稿 HTML，重开保留正文。 | L | 真实公文模板/审批系统；生产环境 |
| 19 | `official-presentation` PPT 生成器 | [document-apps.spec.ts:40](../../tests/formal-workspace/document-apps.spec.ts) | 生成初稿，编辑页面与备注，覆盖保存回执丢失重试和并发冲突保护，重开并导出 PPTX。 | L | 真实 PowerPoint/LibreOffice 打开；生产环境 |
| 20 | `official-meeting` AI 会议纪要 | [meeting-app.spec.ts:34](../../tests/formal-workspace/meeting-app.spec.ts) | 上传合成 WAV 经离线网关转写，预览两位发言人，采用后保存；只产生一笔转写结算。 | L-T | 物理麦克风/真实会议音频、真实 ASR 供应商；生产环境 |
| 21 | `official-multidimensional-table` AI 多维表格 | [workflow-apps.spec.ts:67](../../tests/formal-workspace/workflow-apps.spec.ts) | 载入记录，输入数量重算小计，按状态分组，安全导出 CSV，重开保留视图与值。 | L | 真实大数据量/多人协作编辑；生产环境 |
| 22 | `official-survey` AI 问卷 | [team-apps.spec.ts:17](../../tests/formal-workspace/team-apps.spec.ts) | 载入问卷，区分样例与实收，校验必答，导出防公式注入 CSV，重开保留问卷。 | L | 真实问卷分发与受访者渠道；生产环境 |
| 23 | `official-whiteboard` 共享白板 | [whiteboard-app.spec.ts:43](../../tests/formal-workspace/whiteboard-app.spec.ts) | 绘制便签与节点并连线，保存修订 1、导出 SVG；双账号读取；冲突保留本地草稿；移除成员后隐藏。 | W；专用批次通过；prefreeze f5 全量 #34 通过（不宣称最终证明） | 真实跨网络并发与生产部署 |
| 24 | `official-diagram` 架构流程图生成器 | [practice-apps.spec.ts:43](../../tests/formal-workspace/practice-apps.spec.ts) | 文本生成 4 节点 3 连线，键盘移动节点，保存重开同坐标，导出可解析 SVG。 | L | 真实 draw.io/Visio 互操作；生产环境 |
| 25 | `official-kanban` 项目任务看板 | [team-apps.spec.ts:127](../../tests/formal-workspace/team-apps.spec.ts) | 建任务与负责人，设置依赖显示受阻，保存看板，导出含依赖 JSON，重开保留。 | L | 真实项目系统同步；生产环境 |
| 26 | `official-sop` SOP 规范过滤器 | [knowledge-apps.spec.ts:77](../../tests/formal-workspace/knowledge-apps.spec.ts) | 载入两版规范，修改核对项后重算符合/差异，保存修订意见，导出含原文行的清单。 | L | 真实文档解析与知识源；生产环境 |
| 27 | `official-customer-profile` 客户画像分析器 | [creative-apps.spec.ts:42](../../tests/formal-workspace/creative-apps.spec.ts) | 从会话原文标注需求与依据，保存画像，导出 HTML 保留逐字原句，重开保留客户。 | L | 真实 CRM/会话来源；生产环境 |
| 28 | `official-quote` 方案报价生成器 | [document-apps.spec.ts:13](../../tests/formal-workspace/document-apps.spec.ts) | 输入服务项、数量与单价，拒绝三位小数，保存重开，预览与 HTML 均为 59.97 元。 | L | 真实报价系统与税价；生产环境 |
| 29 | `official-poster` AI 海报设计 | [creative-apps.spec.ts:70](../../tests/formal-workspace/creative-apps.spec.ts)、[creative-apps.spec.ts:116](../../tests/formal-workspace/creative-apps.spec.ts) | 生成并编辑海报文案，保存设置，导出可解码 1200×1500 PNG，重开保留主题。新增窄屏用例在 390 宽度验证海报首操作可见；桌面导出仍断言可解码 1200×1500 PNG。 | L | 真实图片模型/印刷输出；生产环境 |
| 30 | `official-video-generation` AI 视频生成 | [video-generation-app.spec.ts:9](../../tests/formal-workspace/video-generation-app.spec.ts) | 提交固定画面描述，刷新后继续取结果，播放并下载与本地 MP4 字节一致，只结算一次。 | L-V | 真实 MiniMax 视频供应商；生产环境 |
| 31 | `official-music` AI 音乐生成 | [creative-apps.spec.ts:149](../../tests/formal-workspace/creative-apps.spec.ts) | 生成并采用变奏，命名版本保存，导出可解码且非静音 PCM WAV，重开保留名称。 | L | 真实音乐模型/版权；生产环境 |
| 32 | `official-screen-recorder` 画板录屏 | [media-interoperability.spec.ts:142](../../tests/formal-workspace/media-interoperability.spec.ts) | 合成画布录制、暂停、继续，WebM 可播放且暂停不计时；拒绝再次共享不丢前段录像。 | M | 真实屏幕/窗口捕获、物理麦克风；生产环境 |
| 33 | `official-video-editor` 视频剪辑 | [media-interoperability.spec.ts:142](../../tests/formal-workspace/media-interoperability.spec.ts) | 导入 WebM，设入点/出点裁剪，保存重开，重新关联源文件后导出可播放 MP4。 | M | 真实大文件、外部播放器；生产环境 |
| 34 | `official-hr` 人事管理系统 | [team-apps.spec.ts:173](../../tests/formal-workspace/team-apps.spec.ts) | 载入并保存人事样例，按员工筛选，导出仅含所选员工的 CSV。 | L | 真实考勤机、HRIS、工卡设备；生产环境 |
| 35 | `official-expenses` 发票报销工具 | [workflow-apps.spec.ts:28](../../tests/formal-workspace/workflow-apps.spec.ts) | 导入两张票据，合计 722.50 元，审批需确认，登记本地报销，保存导出后重开保留。 | L | 真实发票 OCR、财务审批/支付；生产环境 |
| 36 | `official-tower-rpg` 魔塔题材游戏 | [final-apps.spec.ts:167](../../tests/formal-workspace/final-apps.spec.ts) | 开始爬塔，键盘取得攻击宝石，保存并重开同一层与攻击值。 | L；SwiftShader | 无外部服务；生产环境 |
| 37 | `official-spoken-english` 天天口语 | [final-apps.spec.ts:187](../../tests/formal-workspace/final-apps.spec.ts) | 合成麦克风录音与回放，保存口述文本和自评，重开查看练习历史与反馈。 | L；合成麦克风 | 物理麦克风、真实 ASR/发音评分；生产环境 |
| 38 | `official-campus-food` 北理工园区吃什么 | [daily-apps.spec.ts:11](../../tests/formal-workspace/daily-apps.spec.ts) | 导入菜单，按园区与预算筛选推荐，收藏并保存，重开保留预算、收藏与选择记录。 | L | 真实校园菜单源/支付；生产环境 |
| 39 | `official-accompaniment` 赛博伴奏器 | [daily-apps.spec.ts:90](../../tests/formal-workspace/daily-apps.spec.ts) | 拒绝越界速度，设 112 BPM 与 6/8 拍播放停止，保存重开保留配置。 | L | 真实音频设备/MIDI；生产环境 |
| 40 | `official-desktop-pet` 桌宠模拟器 | [final-apps.spec.ts:270](../../tests/formal-workspace/final-apps.spec.ts) | 导入本地 PNG，显示 3D 立牌与桌面悬浮层，互动显示留言，保存重开保留配置。 | L | 真实操作系统桌面悬浮层；生产环境 |
| 41 | `official-milk-tea` 奶茶选择器 | [daily-apps.spec.ts:37](../../tests/formal-workspace/daily-apps.spec.ts) | 菜单 API 先 503 保留原候选，重试返回 JSON，收藏配方，保存重开保留价格与选项。 | L；菜单路由 503→JSON | 真实菜单 API/支付；生产环境 |
| 42 | `official-sleep` 睡眠监测器 | [workflow-apps.spec.ts:93](../../tests/formal-workspace/workflow-apps.spec.ts) | 导入两晚 CSV，按来源筛选趋势，保存重开保留来源与一晚统计。 | L | 真实穿戴设备接口；生产环境 |
| 43 | `official-match-three` 豌豆消消乐 | [creative-apps.spec.ts:215](../../tests/formal-workspace/creative-apps.spec.ts) | 64 格棋盘按提示消除得分，保存进度，重开保留分数。候选 `8ef4bbc` 已合并；定向正式通过，15/15 focused static；原生实测 64/64（390/1440，scrollTop 0、末格可用）。该检查特定于 `8ef4bbc`，属独立布局证明；f5 为冻结前基线，最终候选待定。 | L | 真实素材授权；生产环境 |
| 44 | `official-gesture-tree` 手势交互圣诞树 | [workflow-apps.spec.ts:129](../../tests/formal-workspace/workflow-apps.spec.ts) | 模拟相机拒绝后转键盘装饰，保存布局，导出含铃铛的 SVG，重开不重复请求相机。候选 `e1e2db5` 已合并；定向正式通过，14/14 focused static；原生 320/390/1440 铃铛与相机可见/可点，键盘放置 1/36，模拟单次权限仅由显式动作触发。该检查特定于 `e1e2db5`，属独立布局证明；f5 为冻结前基线，最终候选待定。 | L；模拟相机拒绝 | 物理摄像头、真实手势识别；生产环境 |
| 45 | `official-research-writing` 一站式论文写作平台 | [final-apps.spec.ts:94](../../tests/formal-workspace/final-apps.spec.ts) | 维护题目、章节与文献，插入文内引用，保存并导出 HTML，引文链接到参考文献。 | L | 真实文献库/查重；生产环境 |
| 46 | `official-three-kingdoms` 重生之我在三国当皇帝 | [final-apps.spec.ts:138](../../tests/formal-workspace/final-apps.spec.ts) | 以藩王开局，处理有后果的朝堂事件进入第 2 回合，重开同一 seed 与进度。 | L | 无外部服务；生产环境 |
| 47 | `official-product-3d` 3D 产品动画 | [final-apps.spec.ts:44](../../tests/formal-workspace/final-apps.spec.ts) | 加载本地 3D 模型，调整爆炸视图到 100，保存场景，导出 PNG，重开保留角度。 | L；SwiftShader WebGL | 真实 GPU/外部模型文件；生产环境 |

## 当前证据状态（00:04）

| 项目 | 状态 |
| --- | --- |
| 权威 ID/名称 | 47/47 与设计文档逐字一致 |
| 市场实库目录 | 47/47；PostgreSQL 实库；同组织 `viewer` 账号读取同一目录 |
| 历史实际工作流 | 47/47 通过；分散于隔离批次，累计至 `c2756d6` |
| 统一整版精确候选 `7dfa7d0` | 43/44 通过，1 项失败；白板 setup 的市场安装等待受同实例中 scheduled-brief 先前安装房间影响 |
| 白板专项 | 专用白板批次此前实际通过；修复在独立 PR；统一 7dfa 的精确候选重跑待进行 |
| 最终候选结论 | 未完成精确重跑前，不宣称统一整版通过 |

## 当前证据状态（01:37 检查点，历史）

| 项目 | 状态 |
| --- | --- |
| 精确候选 `35b6291` | 夹具 `qiyao-scheduled-4ab01242eaf3`：真实 Docker Desktop Linux nerdctl/containerd、PG16、Chrome；44/44 官方浏览器用例（对应 47 项矩阵）与 5/5 企业演示通过（`full-release-enterprise.log`） |
| 历史候选 `7dfa7d0` | 43/44，唯一失败为 `whiteboard-app` setup；历史结论不变 |
| 早前 `953b631` | 44/44 加 4 个 Go 模块通过 |
| `bade473` | 仅格式化浏览器脚本；固定 GET 测试通过；尚未精确全量 sweep |
| 访问切换附加套件 | 在过时的实例名校验处中止，早于 API 调用；停止/恢复与撤销未在该次执行；修复在 `.tools/rc-enterprise-sweep`，修复后重跑 |
| 企业演示 5/5 | 覆盖首用、知识库升级与 3 条夜间订单测试断言；E1 模拟付费市场结账不涉及、同源重复只消费一次、库存检查/告警、草稿与自有分离且其他组织不可见、人工审计与角色检查后一次演练放行；E2 关闭 Chrome 双调度、一次请求/结算、持久产物与一条应用内通知、真实节点重启后仍可读；每草稿多订单重放修复在 `.tools/night-approval-ledger`，未证明 |
| 仍待验 | 租户/组织级 RAG、真实 BI/ERP/信号、物理外设、外部通知、weekly weekday 原生浏览器证明（未合并）、7h soak 完成、新配对备份、8-level-start p95≤3000ms |

## 当前证据状态（01:54 检查点，历史）

| 项目 | 状态 |
| --- | --- |
| 当前候选 `73c29df` | 47 + 企业演示 + Linux 生命周期组合正在运行；完成前不宣称通过 |
| 集成 | weekly 证明与默认企业 runner 已整合至 `b5e5eca`（`3283b7b`）；weekly 1/1 Chrome 精确 worktree，含 `0063` 与 additive `0.46` ISO weekday arrays，旧式 PUT/[] 已测 |
| 访问切换/撤销 | `.tools/rc-enterprise-sweep` 在 `qiyao-scheduled-a93fa92761f8` 通过精确一次定时（Chrome 关闭）、两项访问切换/回滚、节点中断停止恢复与 2 个撤销用例（终端 24ms、禁用账号 11ms、团队 websocket 23ms）；守卫接受精确 `qiyao-scheduled` 前缀后通过，已合并 `2249494` |
| PostgreSQL 16.16 | 精确 `73c29df` 真实 PostgreSQL 升级通过，保留旧数据与测试角色（`candidate-pg-upgrade-73c29df.log`）；桌面 `aa5a15b` 不调用这些 OS 路由，仅本地 `WorkflowChecks` 通过，原生二进制实时互操作待验 |
| 配对快照恢复 | 精确 `bade473`（`smoke-01a242205740`）克隆离线 PG/state 身份、文件 SHA/模式与 fence 5 一致；源重启 API owner 200、同组织非 owner 404、异组织 403 且 ID 不变，generation 5→6→7；克隆 API 未运行，快照本地启动仍待实际数据，不涉及真实支付或网络写入 |
| 生产镜像演练 | 精确 `3378a8b` 三镜像演练助手在本机 Windows 源 `D9DCF92D` 通过 33 个单元测试、命名管道上六个服务及精确索引/平台 manifest 检查；正常本地 CLI 已并入 `73c29df`；无真实生产或 Linux 独立运行 |
| `7dfa7d0` 7h 观察 | 01:45 首次因种子合成主题不匹配 fixture RSS，源检查点无匹配、0 次模型调用计数（fixture 在计数前拒绝）、3 次通用失败尝试且无产物/无扣费；01:50 修正后首次成功，用户浏览器与交互工作负载均停止（run `3f48a626-cf0c-4028-aa56-71203f438fd8`），attempts 1、一次扣费、持久 MD 精确；04:45 第二次仍已计划 |
| 修复进行中 | 真实零匹配 → 确定性无模型/无扣费在 `.tools/empty-brief`；实际 modeled 503 同 hold 修正初审；生产默认 opt-in 关闭，待供应商预验收契约，仅 mock |
| 企业演示增量 | E1 每草稿应用与 DB 去重守卫并行不同文件，当前 21 个单元测试，桌面待续；I1 精确通知运行（optional `0.47` + `0064` pipeline）在 `.tools/notice-run-contract`、`.tools/notice-run-view` 开发中；E3 窄屏 focus/reveal clipped 待修，live permission source reader worker 已隔离且未写共享房间 |
| 只读参考 | 外部投递验签/去重参考 [Shopify](https://shopify.dev/docs/apps/build/events/verify-deliveries)，文档级 ACL 参考 [Microsoft](https://learn.microsoft.com/en-us/AZURE/search/search-document-level-access-overview)；仅机制对照，未复制或接入 |
| 仍待验 | 同候选 47 全绿、weekly 之外的日历语义、7h soak 完成、E1 桌面/持久审批全链路、E3 租户/组织级 RAG、真实 BI/ERP/信号、物理外设、外部通知、克隆快照本地启动、8-level-start p95≤3000ms、真实生产与 Linux 独立运行 |

## 当前证据状态（02:52 检查点，历史，北京时间）

| 项目 | 02:52 事实 |
| --- | --- |
| 正式候选 `a1d6e1b` | 精确 `a1d6e1bb2221a2fa84e288e5da2956df6eb353e0` 正式 `qiyao-scheduled-25578cfd102b` exit 0 并已停止（`full-release-notice-rc-a1d6e1b.log`）：47 项矩阵对应官方浏览器 44/44、企业演示 7/7、访问切换/程序/单写者/回滚 2/2、真实中断停止恢复 1/1、2 个账号/团队撤销 |
| `a1d6` 选择集 3/3 | 通知打开返回 EXACT run 且返回焦点；503 场景单 worker claim、2 次供应商调用/1 笔扣费/一条已投递；无匹配 RSS 0 供应商/0 扣费 |
| 契约/队列/升级/克隆 | v0.46→0.47 OASDiff `[]` breaking；真实 PG 队列/API 通知、旧 PAT 403、owner+tenant、fenced cancel 通过；精确 `0064` 旧库升级 PASSED；配对离线克隆审计 `notice-paired-rescue-a1d6e1b.json` 证明 3 个运行/通知/产物、一个 owner 读取且 peer/跨租户被拒，无 live clone API |
| 原生/性能 | 原生 73 精确 idle + network PASS，数据保留且禁用出口时新的授权入站仍可访问；Node trace 分支 `a4fb4d4` 真实 45/45 上传/mock task/0 OOM，1/2/4/8 并发 p95 572/1065/2211/4306ms；8-stage lock p95 3122.86ms 仍高于 3s 阈值，无启动行为变化 |
| 视觉/E1 | Chrome 视觉样本精确 `66f3f0a` 覆盖 17 个官方应用加 shell；窄表格 `e34d7f0`、合同保存 `8d213a2`、流程图 `ee239f1` 修复在桌面/窄屏验证；任务栏五窗口固定控件修复待真实截图；E1 `78eb077` 组合 4/4 独立发布分支，原子去重真实 PG `870d3d7` |
| 安全失败/试点 | 精确隔离断网定时安全失败 `f26d1256…` 通过：固定中文原因、attempts 3、0 供应商/0 扣费；cleanup recheck 仍在 premerge；应用共享来源 bounded/revoked 原型尚未接线；仅本地一次合成订单到达试点，enqueue 预期计划快照守卫 `0.48` 待做；无外部事件、ERP 或真实财务 |
| Soak/生产扫描/Caddy | Soak `7dfa7d0` 02:52 sample 172 ok，01:50 修正后成功，04:45 待观察；生产精确 `3378` 全 high 扫描未含所列修复（services 83H/1C、web 1H、PG 91H/3C），MiniZip 不在 vendor 证据中，PostgreSQL 链接 libxml2 未解决，SQLite 未链接进主可执行文件；Web Caddy 隔离复核 `9033b17` 构建通过、未链接 go-jose/v3、两个配置离线校验通过（上游 [PR 8368](https://github.com/caddyserver/caddy/pull/8368)、libxml2 [CVE-2026-6653](https://security-tracker.debian.org/tracker/CVE-2026-6653)），完整三镜像最终版未做 |
| 归属/待证/优先级 | T15/C15 正式组合（`docs/qiyao-proof-checkpoint`）；I1（T7/T6）C12（`.tools/notice-run-contract`、`.tools/notice-run-view`）；E1 C13（`.tools/night-approval-ledger`）；T14 C12（`.tools/table-mobile-start`）；T16 C15（`feat/qiyao-production-wiring`）；T1 C01 soak；E2 C14 / T11 C05（`.tools/empty-brief`）；配对克隆 T12 C10。剩余证明：同候选 47 全绿（44/44 官方用例仅对应 47 矩阵）、04:45 soak、`f26d1256…` cleanup recheck、任务栏真实截图、共享来源接线、计划快照守卫 `0.48`、live clone API/本地启动、8-stage p95≤3s、生产所列修复与完整三镜像、真实生产/Linux 独立运行。优先级变化：仅新增 `f26d1256…` cleanup recheck 与 04:45 soak 为冻结前收尾项，其余按原优先级保留。本块为 02:52 时点状态；01:54 及更早表格保留为历史。 |

## 当前证据状态（03:40 检查点，历史，北京时间）

| 项目 | 03:40 事实 |
| --- | --- |
| 最新完整验证 `90f50c8` | 精确 `90f50c8` 正式 `full-release-90f50c8.log` exit 0：47 项矩阵对应官方浏览器 44/44、企业演示 9/9（含 390 resize 通过）、访问切换/程序/单写者/回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销 |
| 静态/契约/Go/PG | 前端 907/907；8 个既有 lint 警告（非新增）；route/OAS/format/docs/secret 干净；四个 Linux Go 模块 exit 0；真实 PG expectedPlan/owner transfer 在已合并 `90f50c8` 全部通过；v0.47→0.48 OASDiff 无 breaking |
| 较早精确 `51b1372` | 不得写成全绿组合：保留官方浏览器 44/44 与企业 8/9，未通过项根因收窄至 390 resize 后 forced launchpad 短暂超出 viewport |
| 51 镜像与克隆 | 独立 51 生产镜像精确并已归档；克隆离线配对后实际 HTTP WebOS owner 200 且 hash/ID/generation 正确，同组织 404、异组织 403、匿名 401；同 SHA 最终 repack/恢复仍待进行 |
| staged 订单 `.tools/order-event-integrated` | base `90f50c8`：一次真实晚到合成到达、工作区停止、replay 仅一份报告/一个 run、tamper 失败、真实事件零 ledger/balance/reserve/counters，实际 Chrome 1440 重开状态「已完成」且无变更，v2 日志；opt-in 测试 review/format，未合并 |
| staged 停机 `.tools/worker-outage-proof` | base `90f50c8`：world-clock 两 worker 在到期（03:35）期间均停止，原 ID/DB/卷保留，恢复后一次 accepted run、一次模型调用/扣费、文件与通知，并推进到下一个 UTC 日，`formal-worker-outage-v2.log`；opt-in 测试 review/format，未合并 |
| 巡星/租约 | 巡星 `0c6dcb9` 41/41 + 390/1440 Chrome 精确 hash 证明，需单独显式重发；租约恢复 `f04b1ee` 真实 PG 与计数通过，无敏感 ID，不宣称系统级告警 |
| 知识/视频/手动恢复 | 知识 72 个定向测试，长引用第 65 行与晚到旧响应在 390/1440 实际本地浏览器通过；真实租户用例 v2 到达授权但安装被 viewer 阻断，owner 安装 v3 进行中。视频 terminal 与 HTTP 502 已在两个 Chrome 宽度证明，typed 修复进行中。手动同 tab 恢复 52 个 UI 测试通过，实际 lost-response 仍计划 |
| T16/桌面 | 精确 services 镜像缺少本地运行时 CLI/socket，两者为 prime bug；不存在打包安全绕过，修复在 `.tools/production-worker-runtime` 并保留 standalone node-host 支持；临时结论，不宣称正式部署。桌面源码 `aa5a15b`/`v1.0.0` 无 scope 消费方，不得声称 0.48 上已有真实二进制 |
| Soak | 最新 sample ≥217 ok；04:45 第二次仍待观察；不得写已跑满完整时长或 7×24 已验收 |
| 仍待验 | 同 SHA 最终 repack/恢复、order-event/worker-outage opt-in 测试合并、04:45 soak、巡星显式重发、video typed 修复、手动同 tab 实际 lost-response、knowledge owner 安装 v3、T16 runtime、桌面真实二进制、真实生产/Linux 独立运行；仅本地 mock，无真实支付/TLS/部署/远端副作用 |

## 任务收尾结果（01:54 检查点，历史）

- 状态：01:54 检查点已记录；未到 09:00 冻结，不宣称完整商业就绪。
- 更新时间：2026-12-05 01:54 CST
- 当前候选：`73c29df` 的 47 + 企业演示 + Linux 生命周期组合正在运行，完成前不宣称同候选 47 全绿；weekly 证明与默认企业 runner 已整合至 `b5e5eca`（`3283b7b`）。
- 新增证据：`qiyao-scheduled-a93fa92761f8` 访问切换/回滚/节点中断恢复/2 个撤销用例通过（守卫 `2249494`）；`73c29df` PG 升级 PASS（`candidate-pg-upgrade-73c29df.log`）；`bade473` 配对恢复 `smoke-01a242205740`（克隆 API 未运行）；`3378a8b` 三镜像演练 33 单元 + 六服务命名管道 + manifest；`7dfa7d0` 01:45/01:50 定时运行（run `3f48a626-cf0c-4028-aa56-71203f438fd8`）。
- 仍待验：同候选全量、weekly 之外的日历语义、7h soak 完成、E1 桌面/持久审批、E3 租户/组织级 RAG、克隆快照本地启动、8-level-start p95≤3000ms、真实生产与 Linux 独立运行。
- 01:37 历史：`35b6291` 在夹具 `qiyao-scheduled-4ab01242eaf3` 通过 44/44 官方浏览器用例与 5/5 企业演示；访问切换附加套件中止，停止/恢复与撤销未执行；weekly weekday 原生证明未合并、新配对备份准备中。
- 说明：00:04 准备态与历史批次结果保留原样；47 行名称与顺序不变；本检查点不等同于同候选 47 全绿或生产就绪。

## 任务收尾结果（03:40 检查点，历史）

- 状态：03:40 检查点已记录；未到 09:00 冻结，不宣称完整商业就绪。
- 更新时间：2026-12-05 03:40 CST
- 当前完整验证：精确 `90f50c8` 正式 `full-release-90f50c8.log` exit 0：47 项矩阵对应官方浏览器 44/44、企业演示 9/9（含 390 resize 通过）、访问切换/程序/单写者/回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销。
- 静态与契约：前端 907/907；8 个既有 lint 警告（非新增）；route/OAS/format/docs/secret 干净；四个 Linux Go 模块 exit 0；真实 PG expectedPlan/owner transfer 在已合并 `90f50c8` 全部通过；v0.47→0.48 OASDiff 无 breaking。
- 较早精确 `51b1372`：不得写成全绿组合，保留官方浏览器 44/44 与企业 8/9，根因收窄至 390 resize 后 forced launchpad 短暂超出 viewport；独立 51 生产镜像精确归档，克隆 HTTP WebOS owner 200/同组织 404/异组织 403/匿名 401，同 SHA 最终 repack/恢复待进行。
- staged/相邻证据：`.tools/order-event-integrated` 与 `.tools/worker-outage-proof` 基于 `90f50c8` 的 v2 订单/停机日志；两项 opt-in 测试 review/format，未合并。巡星 `0c6dcb9` 41/41 + 390/1440 精确 hash（单独显式重发）；租约 `f04b1ee` 真实 PG 计数无敏感 ID；知识 72 定向测试与租户 v2 viewer 阻断/owner v3；视频 terminal/HTTP 502 两宽度与 typed 修复；手动同 tab 52 UI 测试、实际 lost-response 待做；T16 services 镜像缺 CLI/socket 与 `.tools/production-worker-runtime` 修复；桌面 `aa5a15b`/`v1.0.0` 无 scope 消费方。
- 仍待验：同 SHA 最终 repack/恢复、order-event/worker-outage 合并、04:45 soak 第二次观察（最新 sample ≥217 ok）、巡星显式重发、video typed 修复、手动同 tab 实际 lost-response、knowledge owner 安装 v3、T16 runtime、桌面真实二进制、真实生产与 Linux 独立运行。
- 边界：仅本地 mock 与安全夹具；无真实支付、TLS、部署、远端副作用或供应商调用；不宣称 51 全绿、生产就绪或完整商业就绪。

## 当前证据状态（04:25 检查点，历史，北京时间）

04:25 整合 `b2610f4`。压缩表：已接受（accepted）为可复用的精确事实；重放/限定（replay/limited）为不等于同 SHA 全量的证据；待办（pending）为未完成项；不同 SHA 的限定证据不表示 04:25 同一 SHA 全部组合。

| 项目 | 已接受（accepted） | 重放/限定（replay/limited） | 证据 | 待办（pending） |
| --- | --- | --- | --- | --- |
| 最强完整候选 | 精确 `90f50c8294101ebd172b09d838338ffe7dce7144`：官方浏览器 44/44（对应 47 项）、企业演示 9/9、访问切换/程序/单写者/回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销、静态前端 907、Linux 四个 Go 模块 | 不替代最终 47 全量；04:25 整合 `b2610f4`；`fa3808e` 正式套件与 `9e2de41` 静态为不同 SHA 限定证据 | `full-release-90f50c8.log` exit 0 | 同 SHA repack/恢复；最终 47 精确 + Linux 测试 + 包 + 恢复 + 本地集成 |
| E3 授权/撤销 | `fa3808e` 真实 PostgreSQL/nerdctl/Chrome：正式浏览器/运行时套件 exit 0，应用 44/44（对应 47）、企业 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2，含精确 live 共享 KB 授权正向/撤销；owner 200、未受邀 viewer 404、受邀 200、撤销后 404、异租户 403、错 scope 404；撤销后无元数据/正文/引用；private save 未复制共享文本/ID | 归档静态 lint 失败已由 `018dc3f`、`938bbef` 修复；不同 SHA 不表示全部组合 | 授权/撤销与正式套件运行记录 | 同 SHA 静态/全组合重放 |
| E1 晚到订单 | `dd8401c` + `018dc3f`，base `90f50c8`：浏览器关闭/工作区停止后晚到事件；replay/tamper 无额外 run/report；1 CSV/run/receipt；无扣费/计量/通知 | staged v2，限定已证 | `formal-local-order-arrival-v2.log` | 已合并；最终 SHA 重放 |
| E2 停机 | `9af8de5`：两个实际 worker 在 03:35 到期期间均停；workspace/DB/volume 稳定；1 attempt/call/charge/artefact/notice；进入下一 UTC 日 | staged v2，限定已证 | `formal-worker-outage-v2.log` | 已合并；最终 SHA 重放 |
| typed video | `92b2ce4`/`938bbef` Chrome 390/1440：terminal 需显式新动作与唯一 key；generic 502 仅轮询 prior | 两宽度已证 | 视频用例记录 | 已合并；最终 SHA 重放 |
| 租约 | `f04b1ee` 真实 PG 提交后计数，无 ID | 不宣称系统级告警 | 计数日志 | 归档 |
| T16 运行时 | `e4639d6`：生产同栈镜像支持可选 dialog worker；计划调度由独立 Linux node-host 运行；stock both-mode 因无 runtime socket 早期拒绝；POSIX 26 + Compose 2 | 限定已证 | 单元与 compose 记录 | 独立 Linux 节点 both scheduling（需 nerdctl/containerd） |
| 51 node worker | `51b1372` 打包 node worker 字节在自有正式节点 `.139`，节点重启后 Chrome 1/1、1 call/charge/notice 与 owner 文件；较早 51 配对克隆 HTTP owner 200、同租户非 owner 404、异租户 403、匿名 401 | 限定已证；volume/workload/file 精确 | 节点与克隆记录 | 精确最终 repack/恢复 |
| 容量 | `9af8de57f` 2CPU/2048MiB 无 swap Docker cgroup 三轮；1/2/4/8 p95 581/1132/2202/4307ms；45/45 实际工作流；900 terminal 样本零 OOM/重启 | 限定已证 | 三轮容量日志 | 8 并发≤3s、物理主机 |
| DeepSeek catalog | `9e2de41` 本地 catalog Chrome 390/1440 8/8；canonical 胜出；上游仅候选时保留 native temporary alias；legacy/compatible 手动保守；仅禁用草稿、无 probes/vendors；64 focused strict | 限定已证 | catalog 用例记录 | 收口 |
| 手动恢复 | 此前 56 focused；v3 实际 Chrome/Linux 通过（`formal-manual-lost-response-v3.log`）：自动采用原始历史 + 全程一次 POST、原始产物、零 mock/模型扣费 | `b2610f4` 上 59 focused/strict/lint/format 与正式精确综合重放待；通用巡星 `.tools/xunxing-planned-run-resume` 进行中 | v3 运行记录 | 最终重放 |
| DST | `9e570fa` 范围限四个 Linux 包；真实 PG 7 项 recurrence/guard/notification 通过；已发布 runbook 记录 legacy 已持久化 due 保留及运行后果 | future date-once 延后到显式 contract/catchup | 真实 PG 与 runbook 记录 | future date-once 合同/catchup |
| 原生桌面 | `v1.0.0` 标签 `2d9ce5e`；`desktop-048-proof.json` SHA256 `8AE49F7E4A07137FA3E81ECDB72475B4258B15FCE12FAA4D7F18006205E5B68C`：实际对精确 `9e2de413` API 0.48，自有测试环境（DPAPI 隔离配置，本地合成 PKCE）；2 次原生续签、原生任务列表 + 模型设置、流式假模型 1 次、1 reserve/1 settle、剩余 0；无 cloud plan/notice 消费方，无默认浏览器交互 | 限定已证 | 产物证明 | 同 SHA 归档 |
| T14 I3 键盘市场 | 计划：市场初始/catalog503 focus + 行内详情重试；`.tools/market-keyboard` | — | 待做 | Chrome 390/1440 验收 |
| T14 I3 首屏预热 | 计划：可选桌面应用 chunk 预热，不改变契约 3 秒动画；`.tools/desktop-entry-preload` | — | 待做 | Chrome 390/1440 验收 |
| Soak | `7dfa7d0` 01:50 结果稳定 | 04:45 第二次仍待观察 | 观察日志 | 04:45 实际结果；不得写跑满 7h 或 7×24 |
| 最终 T15 | — | — | — | 全部 47 精确 + Linux 测试 + 包 + 恢复 + 本地集成 |

## 任务收尾结果（04:25 检查点，历史）

- 状态：04:25 检查点已记录；未到 09:00 冻结，不宣称完整商业就绪。
- 更新时间：2026-12-05 04:25 CST
- 当前最强完整：精确 `90f50c8294101ebd172b09d838338ffe7dce7144` 正式 `full-release-90f50c8.log` exit 0：官方浏览器 44/44（对应 47 项）、企业演示 9/9、访问切换/程序/单写者/回滚 2/2、真实中断停止 1/1、2 个账号/团队撤销、静态前端 907、Linux 四个 Go 模块；04:25 整合 `b2610f4`；不同 SHA 的限定证据不表示同一 SHA 全部组合。
- 限定证据：`fa3808e` 正式浏览器/运行时套件 exit 0（44/44 对 47、企业 9/9、访问切换/程序 2/2、中断停止 1/1、ACL 2/2，含精确 live 共享 KB 授权正向/撤销；归档静态 lint 失败已由 `018dc3f`、`938bbef` 修复）；`9e2de41` 静态 exit 0（981/981、138 文件、8 个既有 lint 警告、契约/兼容性/format/docs/secret 通过）；E1 `dd8401c` + `018dc3f`（`formal-local-order-arrival-v2.log`）；E2 `9af8de5`（`formal-worker-outage-v2.log`）；typed video `92b2ce4`/`938bbef`（E1/E2/video 已合并，待最终 SHA 重放）；租约 `f04b1ee`；T16 `e4639d6`（生产同栈镜像支持可选 dialog worker；计划调度由独立 Linux node-host 运行）；`51b1372`；容量 `9af8de57f`；DeepSeek `9e2de41`；手动 v3 实际 Chrome/Linux 通过（`formal-manual-lost-response-v3.log`，一次 POST/原始产物/零 mock 与模型扣费），`b2610f4` 59 focused 与综合重放待；DST `9e570fa` 真实 PG 7 项与 runbook legacy due；原生桌面 `2d9ce5e`/`desktop-048-proof.json`；较早 `7dfa7d0` soak 01:50 稳定。
- 仍待验：最终 T15 全部 47 精确 + Linux 测试 + 包 + 恢复 + 本地集成；同 SHA repack/恢复；E1/E2/video 最终 SHA 重放；04:45 soak 第二次观察；手动 `b2610f4` 59 focused 与正式精确综合重放；DST future date-once 合同/catchup；T14 I3 键盘市场/桌面 chunk 预热 Chrome 390/1440；T16 独立 Linux 节点 both scheduling；容量 8 并发与物理主机；DeepSeek 收口；原生桌面同 SHA 归档；通用巡星 `.tools/xunxing-planned-run-resume`；真实生产/Linux 独立运行。
- 边界：仅本地 mock 与安全夹具；无真实支付、TLS、部署、远端副作用或供应商调用。本次文档补丁仅编辑本矩阵、夜间 TODO 与企业云端桌面 TODO，不提交，也不宣称 51 全绿、生产就绪或完整商业就绪。
- 说明：47 行名称与顺序不变；03:40 及更早证据保留为历史。

## 当前证据状态（04:50 检查点，历史，北京时间）

04:50 检查点。HEAD `728a620`。最强同 SHA 完整组合为 `b2610f4`（短 SHA，本地证明）：真实 Linux AMD64/PostgreSQL/Chrome 正式 44/44（对应 47 项）、企业 9/9、访问切换/程序/回滚 2、真实中断停止 1、账号与团队撤销 2、正式 exit 0；全量静态 1017/1017（139 文件）、8 个既有 lint 警告（非新增）、契约/types/format/doc/secret 干净；Linux 四个 Go 模块 exit 0；精确手动原始恢复 1/1（一次请求、原始回执/产物、无模型/扣费）。`b2610f4` 不含较新 UI；不同 SHA 的 UI 证据不并入同一 SHA。日志：`full-release-b2610f4.log`、`candidate-static-b2610f4.log`、`candidate-linux-go-b2610f4.log`、`formal-manual-lost-response-b2610f4.log`。

| 项目 | 04:50 事实 | 证据 | 待办 |
| --- | --- | --- | --- |
| 最强同 SHA 完整组合 | `b2610f4`：正式 44/44（对 47）、企业 9/9、访问切换/程序/回滚 2、中断停止 1、账号/团队撤销 2、exit 0；静态 1017/1017、139 文件、8 既有 lint 警告；契约/types/format/doc/secret 干净；Linux 4 Go 模块 exit 0；手动原始恢复 1/1（一次请求、原始回执/产物、无模型/扣费）；不含较新 UI | `full-release-b2610f4.log`、`candidate-static-b2610f4.log`、`candidate-linux-go-b2610f4.log`、`formal-manual-lost-response-b2610f4.log` | 最终同 SHA 发布、精确包+归档恢复、09:00 实际交接 |
| 04:45 soak | 精确旧构建 `7dfa7d0`；第二独立账号 `other@deos.local`、独立组织；交互停止且浏览器关闭；run `18600d27…` 04:45:00 到期、04:45:01 成功、attempts 1、恰一产物与模拟扣费；01:50 早先成功；01:45 首次 fixture 不匹配安全失败且无扣费；产物 ACL 2 个 owner 200、异租户 403，以 `baseline-soak-due-artifact-acl.json` 回读精确 SHA；旧 fixture 无简报通知；健康样本 285+/421；七小时观察仍在进行 | `baseline-soak-due-run-proof.json`、`baseline-soak-due-artifact-acl.json` | 不得为旧构建宣称通知证明（旧 fixture 无简报通知）；07:00 soak 仍待 |
| 跨入口运行恢复 `7adccc2` | 真实 Chrome/PG/nerdctl 3/3；policy→same 及双向巡星；真实 202 丢失后 GET 采用同一 scoped ID，无 POST 重发、零扣费；113 稳定单测 | `formal-manual-cross-v1.log` | 更窄 policy 原子 CAS 复用同一加锁 helper，进行中 |
| 显式取消 `728a620` | 390/1440 均实际：Back 恢复焦点且零 POST；Confirm 恰一 owner 200；未来计划不变；非 owner 404/跨租户 403/禁用 401；两 worker 恢复后 PG attempt 0、audit 1、无产物/扣费；焦点浏览器测试精确草稿（仅后置 format）；terminal/未知副作用 PG 测试 | `policy-cancel-real-proof.json` | scoped 64 tests |
| 预热 `d3984f7` | 既有五秒门内预热；浏览器套件 4/4；1.2s 合成延迟在门后实际节省约 920/934ms；20 个负向路由检查 | 本地日志 | local-only |
| 市场 `6290e39` | 真实 11 个 focus/retry 检查 390/1440 加 80 个计时（自有夹具）；18 Tabs→max1；catalog/details 同一 GET 与焦点 | 本地日志 | 仅自有夹具 |
| 网络/同栈 dialog worker `6290e39` | 真实 Chrome+nerdctl 网络部署→仅 RFC1918→关闭，ID/文件与授权入站保留 1/1；同栈 dialog worker 以精确 Linux/amd64 服务健康启动，localhost 合成 node/gateway，无 runtime socket/port；5 个真实 config validator 结果；PG/Web 使用较早 base；仅启动，未执行对话 | 本地日志 | 不宣称对话执行 |
| Idle opt-in | 最新可选 idle smoke 实际通过普通 2/2（基础 workspace+idle）与定时 4/4（3 daily+idle），真实 terminal/WebSocket 保留文件/卷；已整合 `0661b37` | 本地日志 | —（已整合 `0661b37`） |
| 设计审计 TODO | 精确 `6290e39` 实际设计审计：`.tools/night-mobile-action` 夜间移动端操作位于折叠下方；`.tools/poster-first-action` 海报首个操作错误位于折叠下方；`.tools/window-entry-keyboard` 打开后焦点留在页面主体，需 26–27 次 Tab 才进入应用；三项独立 | 审计记录 | 见下方 P1 验收 |

**04:50 新增 P1 TODO（owner C12，复核 C11；三项独立）**：

| TODO / worktree | 用户价值 | 安全窄验收 |
| --- | --- | --- |
| `.tools/night-mobile-action` | 夜间移动端首个主操作无需滚动即可见 | 仅 390 宽度：首个主操作在首屏且可聚焦；实测 y911→483；4/4 实际本地 + Chrome 2/2（topic 提交稍后）；范围检查，不计入 pinned HEAD `728a620`；不改变既有布局/契约 |
| `.tools/poster-first-action` | 海报应用错误态首操作可理解、可恢复 | 仅审计场景：错误首操作在首屏可见且语义明确；不宣称整套错误处理通过 |
| `.tools/window-entry-keyboard` | 窗口入口键盘可达、无焦点丢失 | 仅窗口入口：Tab 顺序可见，26–27 次 Tab 后不落 BODY；不宣称全站键盘通过 |

## 任务收尾结果（04:50 检查点，历史）

- 状态：04:50 检查点已记录；未到 09:00 冻结，不宣称完整商业就绪。
- 更新时间：2026-12-05 04:50 CST
- 最强同 SHA：`b2610f4`（短 SHA）正式 `full-release-b2610f4.log` exit 0：44/44（对应 47）、企业 9/9、访问切换/程序/回滚 2/2、中断停止 1/1、账号/团队撤销 2；静态 `candidate-static-b2610f4.log` 1017/1017、139 文件、8 个既有 lint 警告；契约/types/format/doc/secret 干净；`candidate-linux-go-b2610f4.log` 四个 Go 模块 exit 0；`formal-manual-lost-response-b2610f4.log` 精确手动原始恢复 1/1（一次请求、原始回执/产物、无模型/扣费）。`b2610f4` 不含较新 UI；不同 SHA 的 UI 证据不并入同一组合。
- 04:45 soak：精确旧构建 `7dfa7d0`，第二独立账号 `other@deos.local` 独立组织，交互停止且浏览器关闭；run `18600d27…` 04:45:00 到期、04:45:01 成功、attempts 1、恰一产物与模拟扣费；01:50 早先成功，01:45 首次 fixture 不匹配安全失败且无扣费；产物 ACL 2 个 owner 200、异租户 403，以 `baseline-soak-due-artifact-acl.json` 回读精确 SHA，旧 fixture 无简报通知；`baseline-soak-due-run-proof.json`，健康样本 285+/421；七小时观察仍在进行；不得为旧构建宣称通知证明。
- 相邻证据：`7adccc2` 跨入口运行恢复：真实 Chrome/PG/nerdctl 3/3、双向巡星、真实 202 丢失后 GET 采用同一 scoped ID、无 POST 重发/零扣费、113 稳定单测（`formal-manual-cross-v1.log`）；`728a620` 显式取消 390/1440 实际、Back 零 POST、Confirm 恰一 owner 200、未来计划不变、非 owner 404/跨 403/禁用 401、PG attempt 0/audit 1/无产物或扣费（`policy-cancel-real-proof.json`，scoped 64 tests）。
- UI/设计证据：`d3984f7` 五秒门内预热、浏览器 4/4、1.2s 合成延迟实际节省约 920/934ms、20 负向路由检查（local-only）；`6290e39` 市场 11 focus/retry + 80 计时（自有夹具）、18 Tabs→max1、catalog/details 同一 GET/焦点；同 SHA 网络/同栈 dialog worker 1/1，dialog worker 仅启动、未执行对话；Idle 可选 smoke 普通 2/2（基础 workspace+idle）与定时 4/4（3 daily+idle）均实际通过，已整合 `0661b37`；精确 `6290e39` 设计审计新增三个独立 P1 TODO（见上表），owner C12/复核 C11。
- 仍待：最终同 SHA 发布、精确包 + 归档恢复、07:00 soak、09:00 实际交接；不得以本地候选宣称生产就绪、完整商业就绪或 7×24 已验收。
- 说明：47 行名称与顺序不变；04:25 及更早证据保留为历史。

## 当前证据状态（05:20 检查点，历史，北京时间；含 05:30 附记）

05:20 检查点。HEAD `01de365`；最强同 SHA 完整 `26cb3dd`（短 SHA，本地证明）。47 行名称与顺序不变；04:50 及更早证据保留为历史。

| 项目 | 05:20 事实 | 证据 | 待办 |
| --- | --- | --- | --- |
| 最强同 SHA 完整 | `26cb3dd`：真实 Linux AMD64/PostgreSQL/Chrome 正式 45/45 官方浏览器用例映射全部 47 项（新增 Poster 移动端用例）、企业演示 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2、真实 WorkspaceIdle 1/1、正式 exit 0；静态 1045/1045（140 文件）、8 个既有 lint 警告（非新增）、types/contract/format/docs/secret 通过；Linux 四个 Go 模块全部 exit 0 | `full-release-26cb3dd.log` | 同 SHA 双 worker 停机 1/1（05:30 附记，`R/formal-worker-outage-26cb3dd.log`）、最终同 SHA 发布、精确包+归档恢复、09:00 实际交接 |
| 企业 opt-in | 同精确 `26cb3dd` 3/3：E3 scoped owner 访问及撤销/peer/其他租户拒绝；E1 晚到事件 replay/tamper 仅一份 CSV/报告、零模型/扣费；E2 网络策略安全失败 retry 3、零模型/扣费 | `R/formal-enterprise-extra-26cb3dd.log` | 同 SHA 双 worker 停机 1/1（05:30 附记，`R/formal-worker-outage-26cb3dd.log`） |
| 05:08 soak | 较新精确 `728a620` 第二次独立 soak：交互停止且 Chrome 缺席；一次尝试、234 字节产物 owner 200、同租户非 owner 404、跨租户 403、一次模拟扣费与一条关联通知；实际 05:08:00.053→00.522 | 正向 `R/current-soak-due-proof-728a620.json`；较早 7 小时 soak `7dfa7d0` 跨 07:00 仍在进行 | 监控保留至约 08:44；不宣称通知外推、跑满完整时长或 7×24 |
| 导航窗口 `2e5ed38` | 精确草稿在 390/1440 实际 Chrome 14/14：从 Market 新建与已打开窗口、首次自然 Tab 到 Topic、保留先前选择的前景控件及标题栏/dock；冷启动保存的 Settings/Policy 延迟 catalog 启动回归已修正并验证 | 实际 Chrome 记录 | 精确最终 SHA 归档 |
| 通知简报下载 `01de365` | 05:20 集成 HEAD（按已知上下文核验）；新增 owned 只读精确定时通知简报下载，真实 Chrome 正向精确字节、无额外运行或扣费；21 focused/test static 含 late body guard 与不可信路径；未扩大发布范围 | 本地运行与静态记录 | 最终同 SHA 收口 |
| 范围项 | `.tools/policy-delivery-visibility`（`2d4bfda`）：390/1440 交付可见性/显式清除，`policy-delivery-real-proof.json`、76 focused；`.tools/ledger-page-export`：已整合 `f5f33ef`，scoped 11 tests，390/1440 原生 Chrome、合成 HTTP、clean ready 稳定过滤，仅登记页行并中和公式，导出无 HTTP；`.tools/live-demo-steps`：`928e6c3` 沿用既有 runbook，实际 `01de365` dry-run 的 E1–E3 经 Chrome 通过 | 各 worktree 记录 | 最终同 SHA 收口 |
| 后续研究 | 已研究公开模式供 T2 missed-run/backfill 与 T5 取消参考：[Temporal docs source](https://github.com/temporalio/documentation/blob/main/docs/encyclopedia/workflow/schedule.mdx)、[GitHub Actions run cancellation](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/cancel-a-workflow-run) | 文档级检索 | 不宣称这些供应商已实现 |
| 最终 T15 | — | — | 全部 47 精确 + Linux 测试 + 包 + 恢复 + 本地集成；47 mapping 保留 |

**05:30 附记（补充 05:20 检查点，历史）**：05:30 集成 HEAD `928e6c3`；以下均为本地证据，47 行名称与顺序不变，不同 SHA 不并作同一全量；当前文档不宣称成功的真实商品销售。

| 优先级 | Owner（复核）/ worktree | 依赖 | 验收 / 05:30 证据 |
| --- | --- | --- | --- |
| P0 | C14（C05）/ `.tools/proof-checkpoint` | 精确 `26cb3dd`；world-clock 两 worker | 独立双 worker 停机 1/1（`R/formal-worker-outage-26cb3dd.log`）：两 worker 跨越 05:23 到期均停止，恢复后恰一次 run/调用/结算/文件/通知；除前文已记录的精确 3 个额外项外无新增 |
| P0 | C15（C01）/ `.tools/proof-checkpoint` | `928e6c3` 集成；`2d4bfda` | `2d4bfda` 交付可见性+显式清除浏览器 390/1440：既有收件人掩码；toggle/撤销零写入；手动运行前必须先保存；恰一次 owner PUT；返回体/PG 中收件人键确实缺席；UTC/掩码/topic/sourcePath/disabled 保留；零 run/meter/调用/历史影响；无 SMTP；`policy-delivery-real-proof.json`、76 focused |
| P1 | C15（C01）/ `.tools/live-demo-steps` | `928e6c3`；既有 runbook；实际 `01de365` dry-run | E1–E3 均经 Chrome 通过：E2 05:26 浏览器关闭、一条关联通知与精确文件下载/扣费，viewer 404/异组织 403；E3 引用本地证据并另行核验安全转移预览/房间/其他拒绝；E1 原生 viewer 批准同一草稿，owner 重开并重链批准零重复 POST、一次持久演练放行 |
| P1 | C15（C01）/ `.tools/proof-checkpoint` | 精确 `928e6c3`；无既有 `node_modules` | 干净 detached 离线缓存 `npm ci` 安装 419 包且构建成功；`local-clean-install-928e6c3.log`（保留既有 npm 警告） |
| P1 | C15（C01）/ `.tools/ledger-page-export` | 已整合 `f5f33ef`；原生 Chrome + 合成 HTTP | scoped 11 tests；390/1440 第二页过滤与 CSV 公式中和/负 micros；clean ready 稳定过滤；仅登记页行并中和公式；导出无 HTTP |
| P0 | C15（C01）/ `.tools/proof-checkpoint` | 精确 `f5f33ef`；stock dialog | HEAD `f5f33ef` 精确组合已启动；干净 lockfile 离线安装成功；`26cb3dd` 仍为最强完整，直到更新 SHA 收口 |
| P1 | C15（C01）/ `.tools/proof-checkpoint` | 精确 `6290e396`；stock dialog | stock dialog 一次原生对话成功并持久化、零工具；8+4 假 token 一次 reserve 与一次 charge、held 0；JSON/SSE 模型路由探针分离且不计费；dialog-only 模式 planner 503，计划调度使用专属节点；证据 `same-stack-dialog-turn-proof.json` SHA256 `0FBF92134D46A4A27B4FD0517403909F2FF9CF59A48BEC83A7E20AFEDBE0174A` |
| P2 | C05（C06）/ `.tools/expired-lease-gate` | 合成持久化过期租约；真实 worker | 可选本地集成：真实 worker terminal 对安全恢复；不宣称实际崩溃 |
| P0 | C15（C01）/ `.tools/proof-checkpoint` | 以上证据；最终候选 | 真实包、最终精确全量、备份/恢复与商业就绪均未完成，不得宣称 |

## 任务收尾结果（05:20 检查点，历史；含 05:30 附记）

- 状态：05:20 检查点已记录；未到 09:00 冻结，不宣称完整商业就绪。
- 更新时间：2026-12-05 05:20 CST
- 最强同 SHA：`26cb3dd` 正式 `full-release-26cb3dd.log` exit 0：45/45 官方浏览器用例映射全部 47 项（新增 Poster 移动端用例）、企业 9/9、访问切换/程序 2/2、真实中断停止 1/1、ACL 2/2、真实 WorkspaceIdle 1/1；静态 1045/1045、140 文件、8 个既有 lint 警告、types/contract/format/docs/secret 通过；Linux 四个 Go 模块 exit 0。
- 企业 opt-in：同精确 `26cb3dd` 3/3（`R/formal-enterprise-extra-26cb3dd.log`）：E3 scoped owner 访问及撤销/peer/其他租户拒绝；E1 晚到事件 replay/tamper 仅一份 CSV/报告、零模型/扣费；E2 网络策略安全失败 retry 3、零模型/扣费；同 SHA 双 worker 停机 1/1（`R/formal-worker-outage-26cb3dd.log`，05:30 附记）。
- 05:08 soak：精确 `728a620` 第二次独立 soak，交互停止且 Chrome 缺席；一次尝试、234 字节产物 owner 200、同租户非 owner 404、跨租户 403、一次模拟扣费/一条关联通知；`R/current-soak-due-proof-728a620.json`；05:08:00.053→00.522；监控至约 08:44，较早 7 小时 soak 跨 07:00。
- 增量证据：`2e5ed38` 导航窗口 390/1440 实际 Chrome 14/14；`01de365` owned 只读精确定时通知简报下载（真实 Chrome 精确字节、无额外运行/扣费，21 focused/test static 含 late body guard 与不可信路径）；`.tools/policy-delivery-visibility` 76 focused 与 `policy-delivery-real-proof.json`；`.tools/ledger-page-export` 已整合 `f5f33ef`（scoped 11 tests，390/1440 原生 Chrome、合成 HTTP、clean ready 稳定过滤，仅登记页行并中和公式，导出无 HTTP）；`.tools/live-demo-steps` E1–E3 经 Chrome dry-run 通过。
- 05:30 附记：集成 HEAD `928e6c3`；`26cb3dd` 双 worker 停机独立 1/1（跨越 05:23 到期停止、恢复恰一次 run/调用/结算/文件/通知；除已记录 3 个额外项外无新增）；`2d4bfda` 交付可见性+显式清除浏览器 390/1440（掩码既有收件人、toggle/撤销零写入、手动运行前必须保存、恰一次 owner PUT、返回体/PG 收件人键缺席、UTC/掩码/topic/sourcePath/disabled 保留、零 run/meter/调用/历史影响、无 SMTP）；`928e6c3` 现场演示沿用既有 runbook，实际 `01de365` dry-run E1–E3 经 Chrome 通过；`928e6c3` 干净 detached 离线缓存 `npm ci` 419 包且构建成功（`local-clean-install-928e6c3.log`，保留既有 npm 警告）；ledger 已整合 `f5f33ef`（scoped 11 tests，390/1440 原生 Chrome、合成 HTTP、clean ready 稳定过滤，仅登记页行并中和公式）；HEAD `f5f33ef` 精确组合已启动，干净 lockfile 离线安装成功，`26cb3dd` 仍为最强完整直到更新 SHA 收口；精确 `6290e396` stock dialog 一次原生对话成功并持久化、零工具，8+4 假 token 一次 reserve 与一次 charge、held 0，JSON/SSE 模型路由探针分离且不计费，dialog-only 模式 planner 503、计划调度使用专属节点（`same-stack-dialog-turn-proof.json` SHA256 `0FBF92134D46A4A27B4FD0517403909F2FF9CF59A48BEC83A7E20AFEDBE0174A`）；不宣称成功的真实商品销售；`.tools/expired-lease-gate` 为可选本地集成，合成持久化过期租约+真实 worker terminal 对安全恢复，不宣称实际崩溃。
- 仍待：真实包、最终精确全量、最终同 SHA 发布、精确包 + 归档恢复、09:00 实际交接、备份/恢复与商业就绪；T2 missed-run/backfill 与 T5 取消仅研究公开模式，不宣称供应商已实现。
- 边界：47 行名称与顺序不变；04:50 及更早证据保留为历史；本检查点无生产/远程/供应商动作，不宣称生产就绪或完整商业就绪；05:30 附记仅文档，不提交、不改代码。

## 当前证据状态（05:55 检查点，当前，北京时间）

05:55 检查点。精确 `f5f33ef07c9ee427ba0bd069a650aef8dd1fd76e`；47 行名称与顺序不变，05:20 及更早证据保留为历史。`R/` 为本轮本地证据目录（沿用既有 `R/...` 约定）；打包与安全证据在单独 scoped 目录 `pre-freeze-release-f5f33ef-6e06`（`native-rehearsal.log`、`offline-security-summary.json`），不在 `R/` 日志下。组合布局候选证明在检查点时进行中；须区分 `2ca5624` 的 initial 根与 latest 根，不混为同一 SHA 或最终证据。

| 项目 | 05:55 已证事实 | 证据 |
| --- | --- | --- |
| 最强已证冻结前候选 | f5 全量发布日志 exit 0：45/45 官方浏览器场景覆盖全部既有 47 行；企业 9/9；访问/程序/单写者/回滚 2/2；硬进程停止恢复 1/1；团队/账号撤销 2/2；Linux idle 1/1；独立终端撤销节点测试通过 | `R/full-release-f5f33ef.log` |
| 企业 opt-in | 3/3：E1 晚到事件仅接受一次（一份本地产物、replay 拒绝、零计数调用/扣费）；E2 网络阻断安全原因 attempts 3、零模型/扣费；E3 共享引用 live 授权/撤销无泄漏、无跨组织读取 | `R/formal-enterprise-extra-f5f33ef.log` |
| 静态/Linux Go | 前端 1073/1073（140 文件）；8 个既有 lint 警告；type/versioned-contract/compatibility/format/docs/secrets；真实 Linux Go 四模块通过 | `R/candidate-static-f5f33ef.log`、`R/candidate-linux-go-f5f33ef.log` |
| PG | 隔离实际 legacy 0047→latest 升级 1/1（独立日志）；legacy message reconcile 1/1；mixed runner 中 legacy 升级被跳过，随后在首个独立日志中通过 | `R/candidate-pg-upgrade-from-legacy-f5f33ef.log`、`R/candidate-pg-upgrade-f5f33ef.log` |
| OCI/Trivy | 精确 OCI 原生三镜像 48.101s 演练 PG 迁移/就绪、直连与代理、版本、WebOS、JS、匿名拒绝；离线 Trivy（12-04 13:10 UTC 缓存库）PG 91H/3C、services 83H/1C、Web 0/0，0 可修复、0 high/critical secret | `pre-freeze-release-f5f33ef-6e06/native-rehearsal.log`、`pre-freeze-release-f5f33ef-6e06/offline-security-summary.json` |
| Debian 安全 | PG libsqlite [CVE-2025-7458](https://security-tracker.debian.org/tracker/CVE-2025-7458) 影响 `3.40.1-2+deb12u2`（经 gpg 包），PG 主 ELF 无直接链接；PG libxml2 [CVE-2026-6653](https://security-tracker.debian.org/tracker/CVE-2026-6653) 影响 `2.9.14+dfsg-1.3~deb12u6` 且已链接；两项仍为发布阻断项，需处置；zlib [CVE-2023-45853](https://security-tracker.debian.org/tracker/CVE-2023-45853) 仅涉 MiniZip，两精确 Bookworm 镜像均缺失，不断言广泛不可达 | Debian tracker 链接 |
| 结论/冻结计划 | f5 为最强已知组合的冻结前回退；冻结时计划全量重放、精确 OCI/配对恢复（稳定 ID/ACL）、离线 PG 升级分别 fresh run、专用出口、现场/演示与本地 main 保留；不指定最终 SHA，待办不得写完成 | `pre-freeze-release-f5f33ef-6e06` |

**05:55 归属与待证（当前）**：05:20 及更早表保留为历史；未通过前不勾选。

| 优先级 | 待办 / worktree | Owner（复核） | 用户价值 | 依赖 | 验收 / 状态 / 证据 |
| --- | --- | --- | --- | --- | --- |
| P1 | Match-3 宽屏 48→64 首屏；`.tools/match-three-fit` | Claude CC + root | 宽屏首屏展示完整棋盘，无折叠操作 | `8ef4bbc` 已合并；定向正式通过；15/15 focused static | 原生 64/64（390/1440，scrollTop 0、末格可用）；测试特定于 `8ef4bbc`；f5 为冻结前基线，布局证明独立，最终候选待定；topic 复核与组合/冻结待，不写完成 |
| P1 | 手势树 390 编辑按钮与舞台入首屏；`.tools/gesture-tree-controls` | root | 390 首屏可编辑；显式拒绝相机仅 1 次请求且无自动请求 | `e1e2db5` 已合并；定向正式通过；14/14 focused static | 390 实测 y942→首屏；原生 320/390/1440 铃铛与相机可见/可点，键盘放置 1/36；模拟单次权限仅由显式动作触发；测试特定于 `e1e2db5`；f5 为冻结前基线，布局证明独立，最终候选待定；不写完成 |
| P1 | 全屏通知焦点与恢复；`.tools/notification-focus` | root | 320/390 Tab 不逃逸到被覆盖 dock；无触摸关闭；重试可回 body | 精确 `2ca5624` 原生审计；触摸关闭已在 Claude Code 中 | 保持待办；触摸关闭已在 Claude Code 中，待原生复测；需 320/390/1440 与真实键盘/恢复复验；未通过 |
| P2 | 过期租约通道 v3（test-only）；`.tools/expired-lease-gate` | root | 发生中断时继续安全的任务，对投递结果未知的任务暂停待核查 | test-only 已合并 `5c1894a` | 真实 worker/node 恢复 1/1 22.1s：A 同 id attempt2 一份精确 CSV；B effect-only sending/run blank → `needs_review` unknown attempt1 无重试（seeded sending effect 在本测试中不对外发送）；计数 1 requeue / 1 needs_review / 0 exhausted；两 seeded owner 零模型、新 ledger、预留金额与新通知；合成状态加真实进程重启；本 gate 未独立验证跨租户拒绝；最终 SHA 重放待；`R/formal-expired-lease-live-v3.log` |
| P0 | 冻结 SHA 全量重放与交付；`.tools/proof-checkpoint` | Claude CC + root | 冻结前闭合可复现交付 | 冻结 SHA；精确 OCI/配对恢复 | 全量重放、精确 OCI/配对恢复（稳定 ID/ACL）、离线 PG 升级分别 fresh、专用出口、现场/演示与本地 main 保留，全部待 |

**06:01 附记（补充 05:55 检查点，当前，北京时间）**：组合布局证明：精确 `e1e2db5` 原生 Chrome 正式 2/2，exit 0（`R/formal-layout-combined-e1e2db5.log`）；`8ef4bbc` 与 `e1e2db5` 为独立布局证明，f5 为冻结前基线，最终候选待定。精确 `f5f33ef` 真实两调度 worker 跨北京时间 06:00 到期均停止；恢复后恰一次 run，无重复运行、模型调用、结算、产物或通知；exit 0，1/1（`R/formal-worker-outage-f5f33ef.log`）。最终 SHA 重放仍待。06:04 复核：全屏通知 Focus/Tap 关闭仍待原生复测。47 行名称与顺序不变。

**06:13 附记（补充 05:55/06:01 检查点，当前，北京时间；精确产品合并 `476d045`）**：通知焦点定向已通过：`R/notification-focus-static-r2.log` 29 focused + strict types/format/ESLint；实际 Chrome 生产包 `index-APvcxana.js` 在 320/390/1440 的本地证据为 `notification-focus-final/notifications-proof.json`、`mark-read-focused.json`：compact Tab 双向不逃逸、可见 44×44 关闭恢复同一任务栏 opener、mark-all-read/retry 焦点留在面板内、嵌套两级 Esc 保留；1440 自然 Tab/指针点背景仍可用。独立 `R/formal-notice-focus-live.log` exit 0、1/1：精确 topic 源，真实关闭浏览器定时 E2，实际 PG/nerdctl/Chrome，一次合成模型调用/扣费，节点重启后恢复精确 Markdown，授权分享。包集成精确尚未运行。矩阵第 2、23 行白板引用已校正为 `whiteboard-app.spec.ts:43`；第 23 行 fixture 注释更新为 prefreeze f5 全量 #34 通过（不宣称最终证明）。47 行名称/顺序与历史结果不变；用户接受 local-only，商业门禁项仍按本矩阵；不新增应用、不删减范围。

**冻结前最终协议/队列（06:13，全部 P0，均待）**

| # | P0 项 | 价值 | 依赖 | Owner（复核） | 验收 / 状态 | 预期证据引用 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 源冻结：唯一精确 SHA + 独立 detached 本地夹具 | 冻结可复现基线 | 06:13 产品合并 `476d045`；最终 SHA 未指定 | Claude CC + root（C15/C01） | 单一 SHA、独立 detached 夹具；待 | 冻结 SHA 验证报告；既有 `R/` 与 `pre-freeze-release-*` 目录 |
| 2 | 检查：干净离线 lockfile 构建 + static/Go + 完整 45 映射 47 + 真实 E1–E3/ACL/lease/outage | 闭合完整交付面 | 第 1 项 | Claude CC + root（C15/C01） | 上述全部通过；待 | 冻结 SHA 的静态/Go/正式报告；既有 `R/` 证据 |
| 3 | fresh PostgreSQL 升级与 verifier 分开两次调用 | 升级/校验独立审计 | 第 1 项 | C15/C01（C05/C06） | 两次独立调用分别通过；待 | 冻结 SHA 的 PG 报告；既有 `pre-freeze-release-*` |
| 4 | 离线 OCI/canary/scanner | 打包与安全边界 | 第 1 项；镜像构建 | C15/C01 | 离线 OCI、canary、scanner 结果；待 | 既有 `pre-freeze-release-f5f33ef-6e06`（`native-rehearsal.log`、`offline-security-summary.json`）与冻结 SHA 报告 |
| 5 | DB+work 卷配对恢复 hash/ACL 与专用出口 | 恢复身份/权限与网络隔离 | 第 1、3 项 | C15/C01（T12 C10） | 配对恢复 hash/ACL 一致、专用出口通过；待 | 冻结 SHA 配对恢复报告；既有 `R/`、备份恢复 runbook |
| 6 | 原生桌面重放（就绪时） | 桌面互操作 | 第 1 项；桌面产物 | C15/C01 | 就绪则按冻结 SHA 重放；未就绪如实保留；待 | 既有 `desktop-048-proof.json` 与冻结 SHA 重放报告 |
| 7 | bench/soak 证明日期独立；本地 start/main 安全与交接 | 长时运行与交付边界 | 第 1 项；观察窗口 | C01/C15 | 日期独立不混同；本地 start/`main` 安全保留并交接；待 | 既有 soak 证明与交接记录 |
