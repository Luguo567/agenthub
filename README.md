# AgentHub

AI Agent 能力市场 MVP。设计依据：`C:\Users\Administrator\Documents\ChatGPT\bussiness\AgentHub_程序设计文档_供其他模型执行_2026-11-07.md`（v0.2）。

## 当前状态

阶段 A（基础能力）进行中：monorepo、身份与 API Key、商品/版本/Manifest、审计日志。

## 结构

```
apps/api        NestJS + Fastify REST API（/v1 前缀）
packages/domain Manifest Schema、统一错误、枚举、权限规则
packages/db     Prisma schema 与客户端
packages/config 环境变量校验
tests/contract  契约测试（vitest）
docs/adr        架构决策记录
```

## 本地开发（Windows）

1. 安装 Node LTS、Git、PostgreSQL 16（本机已用 winget 安装）。
2. `cp .env.example .env` 并修改 JWT_SECRET。
3. 创建数据库：`createdb -U postgres agenthub`（密码见安装参数）。
4. `pnpm install && pnpm db:migrate && pnpm dev:api`。
5. 测试：`pnpm test`。

## 隔离运行冒烟测试（Windows PowerShell）

在本机 PostgreSQL 一次性创建专用数据库 `agenthub_smoke`。使用有该库迁移权限的测试账户，按本机设置填入连接串。启动命令在仓库根目录运行。

```powershell
$env:SMOKE_DATABASE_URL = 'postgresql://<user>:<password>@localhost:5432/agenthub_smoke'
node scripts/smoke.mjs
```

脚本为每次运行创建独立的临时 schema，执行迁移并从当前源码构建测试 API。API 只在本机回环地址监听，默认端口 3300，且使用 Mock 模型。结束后脚本关闭自己的 API，并清理自己创建的 schema。端口被占用时，用 `SMOKE_API_PORT` 指定另一个空闲端口。请先安装依赖，并在首次安装或 Prisma schema 变更后运行 `pnpm db:generate`。如果 Windows 上 Prisma 引擎被运行中的开发 API 占用，在自己的工作树中生成客户端。

旧参数 `SMOKE_RESET_DB=1` 和 `SMOKE_BASE_URL` 已停用。浏览器端到端验证另外执行。
