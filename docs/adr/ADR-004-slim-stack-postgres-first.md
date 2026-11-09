# ADR-004 技术栈瘦身：Postgres 优先，接口位先行

日期：2026-11-07　状态：已接受

## 背景

原设计稿技术栈含 Redis+BullMQ、S3、OpenTelemetry、pgvector。单人 + AI 开发，每多一个常驻系统就多一份安装/运维/故障面。pgvector 在 Windows 上还需额外编译，且语义检索依赖 Provider Adapter 的 embedding 能力（原阶段顺序矛盾）。

## 决策（2026-11-07，已写入设计文档 v0.2）

| 能力 | MVP 实现 | 替换位 | 升级触发条件 |
|---|---|---|---|
| 队列 | Postgres 状态表 + 同步执行 | QueueService 接口 | 并发运行数或超时取消需要真正异步时，引入 Redis+BullMQ |
| 对象存储 | 本地磁盘 | StorageAdapter 接口 | 需要多机部署/大文件时换 S3 兼容存储 |
| 语义检索 | 不做（仅 PG 全文+结构化筛选） | SearchService 内部 | 阶段 C 接入 GLM embedding-3 后启用 pgvector |
| 可观测性 | 结构化日志 + request_id/trace_id 落库 | logger 接口 | 需要分布式追踪时上 OTel |
| 运行环境 | Windows 本机直装 Node/Git/PG16 | docker-compose.yml | 需要可复现部署时补 Compose |

## 后果

- 正面：首版少维护 3 个常驻系统，验证链路最快。
- 负面：同步执行意味着长任务会占用请求线程；因此 MVP 的 Run 都有服务端超时上限，超上限的场景本身就是引入队列的信号。

## 修订（2026-11-08）

`POST /runs` 从"请求内同步返回最终结果"改为 **202 + 后台执行 + 轮询**：设计文档 §9 本就要求长任务返回任务 ID；且同步返回下发起者拿不到 runId，取消功能形同虚设。执行仍在同一进程内（`void execute()`），并发上限/超时/取消语义不变；真正出现并发压力时再引入 Redis+BullMQ（触发条件不变）。
