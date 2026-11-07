/**
 * 真实 GLM 运行验证（与冒烟隔离：冒烟框架强制走 Mock，本脚本对开发 API 发起真实调用）。
 * 前置：.env 配置 GLM_API_KEY；API 运行于 http://localhost:3000。
 * 流程：注册 → 登录 → 创建 PRIVATE 工作流商品 → 以属主身份直接运行（无需发布）→ 打印输出与用量。
 */
const BASE = process.env.GLM_VERIFY_BASE_URL ?? 'http://localhost:3000/v1';

const j = async (res) => {
  const body = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body)}`);
  return body;
};

const email = `glm-verify-${Date.now()}@example.com`;
const password = 'dev-password-123';

const me = await j(
  await fetch(`${BASE}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, display_name: 'GLM Verify' }),
  }),
);
console.log(`注册 ${me.email}（role=${me.role}）`);

const login = await j(
  await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  }),
);
const H = { 'content-type': 'application/json', authorization: `Bearer ${login.access_token}` };

const manifest = {
  schema_version: 'agenthub.manifest.v1',
  slug: `glm-verify-practice-${Date.now()}`,
  display_name: 'GLM Verify: Weekly Practice Plan',
  artifact_type: 'DECLARATIVE_WORKFLOW',
  summary: '真实 GLM 验证用：为学员生成一周练习计划',
  task_categories: ['education', 'music'],
  inputs: [
    { name: 'instrument', type: 'string', required: true },
    { name: 'student_level', type: 'string', required: true },
    { name: 'available_minutes', type: 'integer', required: true },
  ],
  outputs: [{ name: 'practice_plan', type: 'markdown', required: true }],
  model_compatibility: [{ provider: 'glm', models: ['glm-5.3-flash'], status: 'declared' }],
  runtime: { kind: 'agenthub_hosted', network: 'none' },
  workflow: {
    steps: [
      {
        type: 'llm',
        name: 'practice_plan',
        prompt_template:
          '请为学习{{input.instrument}}的{{input.student_level}}学员制定一份 {{input.available_minutes}} 分钟的单次练习计划，分热身、主项、放松三部分，用简体中文，不超过 300 字。',
        input_mapping: {},
      },
    ],
  },
  license: {
    mode: 'personal_modification',
    can_download: true,
    can_modify: true,
    can_commercialize_output: 'creator_defined',
  },
  pricing: { mode: 'free' },
  demo: { safe_inputs_only: true },
  risk: { data_sensitivity: 'low', financial_or_medical_advice: false, requires_human_review: false },
};

const agent = await j(
  await fetch(`${BASE}/agents`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ manifest }),
  }),
);
console.log(`创建商品 ${agent.slug}（版本 ${agent.currentVersion.version}）`);

console.log('发起真实 GLM 运行（glm-5.3-flash，thinking 常开，可能需要 10-40 秒）…');
const started = Date.now();
const run = await j(
  await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: agent.currentVersion.id,
      input: { instrument: '钢琴', student_level: '零基础成人', available_minutes: 30 },
    }),
  }),
);
const wall = ((Date.now() - started) / 1000).toFixed(1);

console.log(`\n状态: ${run.status}（${wall}s）  provider=${run.provider}  model=${run.model}`);
if (run.status !== 'succeeded') {
  console.log('错误:', run.errorCode, run.errorMessage);
  process.exitCode = 1;
} else {
  console.log('\n===== practice_plan 输出 =====\n');
  console.log(run.outputJson?.practice_plan);
  console.log('\n===== 用量 =====');
  for (const u of run.usageEvents) {
    console.log(
      `step=${u.stepName} provider=${u.provider}/${u.model} in=${u.inputTokens} out=${u.outputTokens} ${u.durationMs}ms`,
    );
  }
}
