# 0004 应用清单驱动扩展

- 状态：Accepted
- 日期：2026-11-23

## 背景

桌面要承载标讯、商机、财报、外呼、Web PPT、审批、知识库等大量能力。如果每个功能都改 Shell，桌面会变成不可维护的巨石；如果每个应用都自带账号、权限、UI、计费，又会形成孤岛。

## 决策

- Shell 只做桌面、窗口、通知、应用目录、权限入口和 AI 入口，不内置业务。
- 每个能力以 **App Manifest** 注册，Shell 按 manifest 加载。
- 应用类型：
  - `native`：一方 React 模块，Shell 内懒加载。
  - `remote`：第三方独立部署，独立域名 iframe + postMessage。
  - `agent`：数字员工的可视化窗口。
  - `widget`：桌面小组件/KPI 卡片。
  - `command`：命令面板动作/工作流入口。
- manifest 必须声明：`id`、`name`、`version`、`type`、`entry`、`permissions`、`window`、`aiActions`。
- 一方应用走统一 Shell SDK；第三方只能通过受控 postMessage API。
- 应用版本可灰度、可回滚；新增 scope 必须重新授权。

## 后果

- 新增功能不需要改 Shell，扩展成本低。
- 必须维护 manifest Schema、应用审核、权限模型和版本兼容。
- 第三方应用需要沙箱、CSP、origin 校验和上架审核。
- 应用过多会稀释质量，必须有应用准入标准和下架机制。

## 备选方案

- **硬编码路由**：开发快，但无法扩展，不采用。
- **把第三方代码直接打进 Shell**：安全风险高，不采用。
- **全部 iframe**：隔离好，但内存和通信成本高，一方应用不采用。
