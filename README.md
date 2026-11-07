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
