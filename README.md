# AgentHub

AI Agent 能力市场 MVP。设计依据：`C:\Users\Administrator\Documents\ChatGPT\bussiness\AgentHub_程序设计文档_供其他模型执行_2026-11-07.md`（v0.2）。

## 当前状态

阶段 A/B（基础能力与市场 MVP）进行中：身份与 API Key、商品/版本/Manifest、审计日志、搜索、配置包下载、免费托管 Agent 一键安装和创作者账号入口。

## 结构

```
apps/api        NestJS + Fastify REST API（/v1 前缀）
packages/domain Manifest Schema、统一错误、枚举、权限规则
packages/db     Prisma schema 与客户端
packages/config 环境变量校验
tests/contract  契约测试（vitest）
docs/adr        架构决策记录
docs/product    产品需求与安装器安全边界
```

## 本地开发（Windows）

1. 安装 Node LTS、Git、PostgreSQL 16（本机已用 winget 安装）。
2. `cp .env.example .env` 并修改 JWT_SECRET。
3. 创建数据库：`createdb -U postgres agenthub`（密码见安装参数）。
4. `pnpm install && pnpm db:migrate && pnpm dev:api`。
5. 测试：`pnpm test`。

## 手动设置管理员

公开注册的账户一律为普通用户，不再自动将首个注册者设为管理员。已有管理员不会因更新而被改变。请先确认目标数据库及已注册用户 ID，再由拥有数据库写入权限的可信运维人员单独执行以下操作；不要将数据库连接串或密钥发到聊天中。

```powershell
# 在当前 PowerShell 会话中自行设置 AGENTHUB_ADMIN_DATABASE_URL（不要将密码写入命令历史或脚本）。
# psql 必须在 PATH 中；否则设置 AGENTHUB_PSQL_BIN 为 psql 可执行文件路径。
node scripts/admin-promote.mjs --user-id <用户ID> --operator <操作人标识> --confirm-promote
```

连接地址必须显式提供，支持 PostgreSQL URL 和 `schema`、`sslmode` 参数；schema 只接受小写 ASCII 字母、数字和下划线，须以字母或下划线开头，避免大小写折叠导致操作错误目标。远程数据库必须使用 `sslmode=verify-full` 并配置 libpq 信任的 CA。命令不会提供 HTTP 提权接口。提权与审计记录处于同一数据库事务；账户不存在或已停用则不提权。操作人标识由执行者自行填写，不代表经过独立身份认证，应依靠数据库访问控制及运维流程确保可信。命令限制数据库连接、锁和语句等待以及 psql 运行时间；如超时或操作结果未确认，事务可能已经提交，应先检查目标账户及审计记录再重试。用户需要重新登录才能获得包含新角色的令牌。公开部署之前，还需审查现有管理员账户并完成其他安全加固。

## 隔离运行冒烟测试（Windows PowerShell）

在本机 PostgreSQL 一次性创建专用数据库 `agenthub_smoke`。使用有该库迁移权限的测试账户，按本机设置填入连接串。启动命令在仓库根目录运行。

```powershell
$env:SMOKE_DATABASE_URL = 'postgresql://<user>:<password>@localhost:5432/agenthub_smoke'
node scripts/smoke.mjs
```

脚本为每次运行创建独立的临时 schema，执行迁移并从当前源码构建测试 API。API 只在本机回环地址监听，默认端口 3300，且使用 Mock 模型。结束后脚本关闭自己的 API，并清理自己创建的 schema。端口被占用时，用 `SMOKE_API_PORT` 指定另一个空闲端口。请先安装依赖，并在首次安装或 Prisma schema 变更后运行 `pnpm db:generate`。如果 Windows 上 Prisma 引擎被运行中的开发 API 占用，在自己的工作树中生成客户端。

旧参数 `SMOKE_RESET_DB=1` 和 `SMOKE_BASE_URL` 已停用。浏览器端到端验证另外执行。

生产启动还要求设置 `CORS_ORIGINS`（逗号分隔的精确 Web 来源）；API 不再反射任意来源。只有在可信反向代理正确覆盖客户端地址时才设置 `TRUST_PROXY=1`。生产环境未配置 `GLM_API_KEY` 时会拒绝以 Mock 适配器启动，避免把开发配置误当成真实模型服务。

`RUN_GLOBAL_DAILY_QUOTA` 是跨账号的滚动 24 小时运行次数上限，用于限制平台工作量。它不等同于供应商账单上限；真实模型费用仍需按供应商用量和账单进行对账。

执行器租约会在启动时回收已过期的运行。滚动升级期间，如果仍有旧版本 API 进程未支持租约，应先设置 `RUN_RECOVER_STALE=0`，待所有执行器升级后再启用恢复，避免旧进程的任务被误判为过期。

登录和注册包含单进程的基础速率限制。多实例生产部署仍需在网关或共享限流服务中配置跨实例规则，不能只依赖 API 进程内计数。

浏览器登录使用 `HttpOnly` 会话 Cookie，前端不会把访问令牌保存到 `localStorage`；机器客户端仍可使用 `Authorization: Bearer`。带 Cookie 的修改请求必须来自允许的 Origin。

## 市场 MVP 能力

- `GET /v1/search/agents`：游客搜索公开商品。
- `GET /v1/agents/:agentId/download`：按发布状态和许可证下载 `agenthub.package.v1` 配置包；包内只包含配置元数据和 Manifest，不包含真实密钥。
- `POST /v1/agents/:agentId/install`：免费、托管运行的商品可幂等安装到当前用户工作台。
- `GET /v1/studio/installed`：查看当前用户已安装的托管商品。
- 注册时传 `account_type=creator` 可创建创作者账号；创作者仍不能绕过审核成为 REVIEWER/ADMIN。

当前“一键安装”只代表托管 Agent 加入工作台。Windows EXE 需要完成签名、沙箱、网络 allowlist、权限确认、升级回滚和撤回机制后才允许公开发布，详见 `docs/product/requirements-v2.md`。
