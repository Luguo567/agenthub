# Phase A API 示例

Base URL：`http://localhost:3000/v1`。所有响应带 `x-request-id` 响应头；错误统一为：

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "...", "request_id": "req-uuid", "details": {} } }
```

## 1. 注册（新注册用户均为 USER）

管理员由受控的离线运维流程设置，参见项目 README；公开注册接口不接受角色指定。

```bash
curl -X POST http://localhost:3000/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"owner@example.com","password":"dev-password-123","display_name":"Owen"}'
```

## 2. 登录，取 JWT

```bash
curl -X POST http://localhost:3000/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"owner@example.com","password":"dev-password-123"}'
# → { "access_token": "...", "token_type": "Bearer", "expires_in": 43200 }
TOKEN=<access_token>
```

## 3. 当前身份

```bash
curl http://localhost:3000/v1/auth/me -H "Authorization: Bearer $TOKEN"
```

## 4. 创建 API Key（明文 key 仅此一次返回，服务端只存 SHA-256 哈希）

```bash
curl -X POST http://localhost:3000/v1/api-keys \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"machine-client"}'
```

列出与撤销：

```bash
curl http://localhost:3000/v1/api-keys -H "Authorization: Bearer $TOKEN"
curl -X DELETE http://localhost:3000/v1/api-keys/<id> -H "Authorization: Bearer $TOKEN"
```

## 5. 创建商品（Manifest 校验失败会返回 400 + 逐字段 issues）

```bash
curl -X POST http://localhost:3000/v1/agents \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "visibility": "PRIVATE",
    "manifest": {
      "schema_version": "agenthub.manifest.v1",
      "slug": "music-teacher-weekly-practice",
      "display_name": "Weekly Practice Plan Assistant",
      "artifact_type": "DECLARATIVE_WORKFLOW",
      "summary": "为音乐教师生成一周练习计划和反馈模板",
      "task_categories": ["education", "music", "planning"],
      "inputs": [
        {"name": "student_level", "type": "string", "required": true},
        {"name": "instrument", "type": "string", "required": true},
        {"name": "available_minutes", "type": "integer", "required": true}
      ],
      "outputs": [
        {"name": "practice_plan", "type": "markdown", "required": true}
      ],
      "model_compatibility": [
        {"provider": "glm", "models": ["glm-5.3-flash"], "status": "declared"}
      ],
      "runtime": {"kind": "agenthub_hosted", "network": "allowlisted"},
      "license": {
        "mode": "personal_modification",
        "can_download": true,
        "can_modify": true,
        "can_commercialize_output": "creator_defined"
      },
      "pricing": {"mode": "free"},
      "demo": {"safe_inputs_only": true},
      "risk": {
        "data_sensitivity": "low",
        "financial_or_medical_advice": false,
        "requires_human_review": true
      }
    }
  }'
# 返回中包含 first version id（currentVersion.id），记为 VERSION_ID
```

## 6. 版本与审核状态机

```bash
# 提交审核（owner）：DRAFT/REJECTED -> IN_REVIEW
curl -X POST http://localhost:3000/v1/agent-versions/<VERSION_ID>/submit-review \
  -H "Authorization: Bearer $TOKEN"

# 发布（仅 REVIEWER/ADMIN）：IN_REVIEW -> PUBLISHED，并设为商品当前版本
curl -X POST http://localhost:3000/v1/agent-versions/<VERSION_ID>/publish \
  -H "Authorization: Bearer $TOKEN"

# 驳回（仅 REVIEWER/ADMIN）：IN_REVIEW -> REJECTED
curl -X POST http://localhost:3000/v1/agent-versions/<VERSION_ID>/reject \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"reason":"演示样例缺少输出"}'

# 弃用（owner 或审核员）：PUBLISHED -> DEPRECATED
curl -X POST http://localhost:3000/v1/agent-versions/<VERSION_ID>/deprecate \
  -H "Authorization: Bearer $TOKEN"
```

非法迁移返回 409 `INVALID_STATUS_TRANSITION`，附 `current`/`next`。

## 7. 商品读取与更新

```bash
curl http://localhost:3000/v1/agents/<AGENT_ID> -H "Authorization: Bearer $TOKEN"
curl -X PATCH http://localhost:3000/v1/agents/<AGENT_ID> \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"visibility":"PUBLIC"}'
```

非 owner 访问未发布商品得到 404（隐藏存在性）；未审核商品永远不可公开获取（§15.2）。
