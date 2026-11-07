/**
 * 阶段 A 冒烟测试。前置：API 运行于 localhost:3000，数据库可用。
 * 运行：node scripts/smoke.mjs（可配 SMOKE_BASE_URL 覆盖目标）
 * 设 SMOKE_RESET_DB=1 先清空业务表，保证幂等（首个用户=ADMIN 的前提）。
 */
import { execFileSync } from 'node:child_process';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://postgres:agenthub_dev@localhost:5432/agenthub';

if (process.env.SMOKE_RESET_DB === '1') {
  // SQL 走 stdin，彻底避开 Windows 命令行引号拆分问题
  const out = execFileSync('psql', [DATABASE_URL], {
    input:
      'TRUNCATE audit_logs, api_keys, organization_members, organizations, licenses, demos, dependencies, compatibility_claims, agent_assets, agent_versions, agents, users CASCADE;',
  });
  console.log(`数据库已重置${out ? ' :: ' + out.toString().trim() : ''}`);
}

const BASE = process.env.SMOKE_BASE_URL ?? 'http://localhost:3000/v1';

let failed = 0;
function check(name, cond, extra) {
  if (cond) {
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''}`);
  }
}

const email = `owner-${Date.now()}@example.com`;
const password = 'dev-password-123';

// 1. 注册：首个用户应为 ADMIN
const registerRes = await fetch(`${BASE}/auth/register`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password, display_name: 'Owen' }),
});
const register = await registerRes.json();
check('register 201', registerRes.status === 201, register);
check('首个注册用户 role=ADMIN', register.role === 'ADMIN', register);

// 2. 登录
const loginRes = await fetch(`${BASE}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password }),
});
const login = await loginRes.json();
check('login 201', loginRes.status === 201, login);
const token = login.access_token;
check('返回 access_token', typeof token === 'string' && token.length > 20);
const H = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
// 无请求体的 POST 不能带 content-type: application/json，否则 Fastify 400
const H_AUTH = { authorization: `Bearer ${token}` };

// 3. 当前身份
const meRes = await fetch(`${BASE}/auth/me`, { headers: H });
const me = await meRes.json();
check('me 200 且 id 一致', meRes.status === 200 && me.id === register.id, me);

// 4. API Key：明文只出现一次
const keyRes = await fetch(`${BASE}/api-keys`, {
  method: 'POST',
  headers: H,
  body: JSON.stringify({ name: 'machine-client' }),
});
const key = await keyRes.json();
check('api key 创建 201 且明文以 ah_ 开头', keyRes.status === 201 && key.key?.startsWith('ah_'), key);
const listRes = await fetch(`${BASE}/api-keys`, { headers: H });
const list = await listRes.json();
check('api key 列表不泄露明文', listRes.status === 200 && Array.isArray(list) && list[0]?.key === undefined, list);

// 5. 创建商品（文档 §4.2 音乐教学样例）
const manifest = {
  schema_version: 'agenthub.manifest.v1',
  slug: `music-teacher-weekly-practice-${Date.now()}`,
  display_name: 'Weekly Practice Plan Assistant',
  artifact_type: 'DECLARATIVE_WORKFLOW',
  summary: '为音乐教师生成一周练习计划和反馈模板',
  task_categories: ['education', 'music', 'planning'],
  inputs: [
    { name: 'student_level', type: 'string', required: true },
    { name: 'instrument', type: 'string', required: true },
    { name: 'available_minutes', type: 'integer', required: true },
  ],
  outputs: [{ name: 'practice_plan', type: 'markdown', required: true }],
  model_compatibility: [{ provider: 'glm', models: ['glm-5.3-flash'], status: 'declared' }],
  runtime: { kind: 'agenthub_hosted', network: 'allowlisted' },
  license: {
    mode: 'personal_modification',
    can_download: true,
    can_modify: true,
    can_commercialize_output: 'creator_defined',
  },
  pricing: { mode: 'free' },
  demo: { safe_inputs_only: true },
  risk: { data_sensitivity: 'low', financial_or_medical_advice: false, requires_human_review: true },
};

const agentRes = await fetch(`${BASE}/agents`, {
  method: 'POST',
  headers: H,
  body: JSON.stringify({ manifest }),
});
const agent = await agentRes.json();
check('创建商品 201', agentRes.status === 201, agent);
const agentId = agent.id;
const versionId = agent.currentVersion?.id;
check('返回当前版本 id', typeof versionId === 'string' && versionId.length > 10, agent.currentVersion);

// 6. 无效 Manifest：400 + 逐字段 issues
const badRes = await fetch(`${BASE}/agents`, {
  method: 'POST',
  headers: H,
  body: JSON.stringify({ manifest: { ...manifest, slug: 'BAD SLUG!' } }),
});
const bad = await badRes.json();
check('无效 Manifest 400', badRes.status === 400, bad);
check('错误指向 slug 字段', JSON.stringify(bad?.error?.details?.issues ?? []).includes('slug'), bad);

// 7. 未发布商品：匿名 404（隐藏存在性）
const anonRes = await fetch(`${BASE}/agents/${agentId}`);
check('未发布商品匿名访问 404', anonRes.status === 404, anonRes.status);

// 8. 状态机：submit → publish → 重复 publish 409
const submitRes = await fetch(`${BASE}/agent-versions/${versionId}/submit-review`, {
  method: 'POST',
  headers: H_AUTH,
});
check('提交审核 201', submitRes.status === 201, await submitRes.json());

const publishRes = await fetch(`${BASE}/agent-versions/${versionId}/publish`, {
  method: 'POST',
  headers: H_AUTH,
});
check('ADMIN 发布 201', publishRes.status === 201, await publishRes.json());

const republishRes = await fetch(`${BASE}/agent-versions/${versionId}/publish`, {
  method: 'POST',
  headers: H_AUTH,
});
const republish = await republishRes.json();
check(
  '重复发布 409 INVALID_STATUS_TRANSITION',
  republishRes.status === 409 && republish?.error?.code === 'INVALID_STATUS_TRANSITION',
  republish,
);

// 9. 设为 PUBLIC 后匿名可见，且带许可证信息
await fetch(`${BASE}/agents/${agentId}`, {
  method: 'PATCH',
  headers: H,
  body: JSON.stringify({ visibility: 'PUBLIC' }),
});
const anon2 = await fetch(`${BASE}/agents/${agentId}`);
const anon2Body = await anon2.json();
check('发布+公开后匿名可见 200', anon2.status === 200 && anon2Body.moderationStatus === 'PUBLISHED', anon2Body);
check('详情包含许可证模式', anon2Body.currentVersion?.license?.mode === 'personal_modification', anon2Body.currentVersion?.license);

// 10. 阶段 B：搜索（可解释匹配 + 未验证声明标注）
const searchRes = await fetch(`${BASE}/search/agents?q=${encodeURIComponent('练习计划')}`);
const search = await searchRes.json();
check('搜索 200', searchRes.status === 200, search);
check('搜索命中 1 条', searchRes.status === 200 && search.total === 1, search);
check(
  '匹配理由可解释',
  searchRes.status === 200 &&
    search.items?.[0]?.match_reasons?.some((r) => ['标题匹配', '描述匹配', '任务类别匹配'].includes(r)),
  search.items?.[0]?.match_reasons,
);
check(
  '未验证声明被标注',
  searchRes.status === 200 &&
    search.items?.[0]?.unverified_claims?.some((c) => c.provider === 'glm' && c.model === 'glm-5.3-flash'),
  search.items?.[0]?.unverified_claims,
);

const filterRes = await fetch(`${BASE}/search/agents?can_modify=true`);
const filter = await filterRes.json();
check('结构化筛选 can_modify 命中', filterRes.status === 200 && filter.items?.some((i) => i.id === agentId), filter);
const wrongLicenseRes = await fetch(`${BASE}/search/agents?license=hosted_use`);
const wrongLicense = await wrongLicenseRes.json();
check(
  '许可证筛选排除不匹配商品',
  wrongLicenseRes.status === 200 && !wrongLicense.items?.some((i) => i.id === agentId),
  wrongLicense,
);

// 11. 阶段 B：by-slug 详情 + 演示样例 + 工作台列表
const slug = agent.slug;
const bySlugRes = await fetch(`${BASE}/agents/by-slug/${slug}`, { headers: H_AUTH });
const bySlug = await bySlugRes.json();
check('by-slug 详情 200', bySlugRes.status === 200 && bySlug.id === agentId, bySlugRes.status);

const demoRes = await fetch(`${BASE}/agent-versions/${versionId}/demos`, {
  method: 'POST',
  headers: H,
  body: JSON.stringify({
    input_schema: { type: 'object', properties: { instrument: { type: 'string' } } },
    safe_input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
  }),
});
check('创建演示 201', demoRes.status === 201, await demoRes.json());

const bySlug2 = await fetch(`${BASE}/agents/by-slug/${slug}`, { headers: H_AUTH }).then((r) => r.json());
check('详情包含演示样例', bySlug2.currentVersion?.demos?.length === 1, bySlug2.currentVersion?.demos);

const studioRes = await fetch(`${BASE}/studio/agents`, { headers: H_AUTH });
const studio = await studioRes.json();
check(
  '工作台列出我的商品（含未发布）',
  studioRes.status === 200 && Array.isArray(studio) && studio.some((a) => a.id === agentId),
  studioRes.status,
);

process.exitCode = failed ? 1 : 0;
console.log(failed ? `\n冒烟未通过：${failed} 项失败` : '\n冒烟全部通过');
