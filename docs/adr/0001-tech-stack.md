# 0001 技术栈与运行形态

- 状态：Accepted
- 日期：2026-11-23

## 背景

产品形态是"数字员工 OS + 应用市场"：Web 桌面重前端、租户容器轻后端、AI 治理与计费独立。团队需要快速迭代，同时保证 4C8G 单机 30–40 容器的密度。

## 决策

- **桌面 Shell**：React 19 + Vite 5 + TypeScript + Zustand。
- **控制面**：Go 模块化单体，单二进制部署。
- **AI 网关**：Go 独立服务，负责流式、路由、计量。
- **租户容器**：Go 静态编译的 `agentd`，配合 containerd/crun。
- **数据层**：Postgres（RLS、pgvector）、Redis、MinIO/S3。
- **包管理**：npm workspaces；Go 使用 go.work。
- **MVP 不上 Kubernetes**：Docker Compose 起步，后续按指标演进。
- **不引入**：Kafka、Service Mesh、微前端框架、图数据库。

## 后果

- 前端与后端语言分离，需要同时维护 Node 与 Go 工具链。
- 模块化单体降低部署复杂度，但必须用包边界约束模块，避免变成大泥球。
- AI 网关独立部署增加一次网络跳转，但能独立扩容、独立限流、独立计费。
- 不上 K8s 降低控制面开销，但容器编排、滚动升级需要自研或使用 Nomad。

## 备选方案

- **Node.js 控制面**：开发快，但常驻内存高，不利于密度。
- **Java 控制面**：生态成熟，但启动与内存成本高。
- **一开始上 K8s**：能力强，但 kubelet/控制面会吃掉 4C8G 的密度红利。
- **Serverless**：冷启动与供应商锁定不适合长任务和容器常驻。
