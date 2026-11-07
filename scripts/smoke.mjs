import { withSmokeApi } from './smoke-api.mjs';

await withSmokeApi(runSmoke);

async function runSmoke(BASE) {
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

  // 7b. 草稿期创建演示样例（样例随版本一起过审；发布后版本冻结，见 8b）
  const demoRes = await fetch(`${BASE}/agent-versions/${versionId}/demos`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      input_schema: { type: 'object', properties: { instrument: { type: 'string' } } },
      safe_input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  });
  check('创建演示 201', demoRes.status === 201, await demoRes.json());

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

  // 8b. 已发布版本冻结：追加未审核样例必须走新版本（规格 §8）
  const demoFrozenRes = await fetch(`${BASE}/agent-versions/${versionId}/demos`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      input_schema: { type: 'object' },
      safe_input: { instrument: 'violin' },
    }),
  });
  const demoFrozen = await demoFrozenRes.json();
  check(
    '已发布版本禁加样例 409',
    demoFrozenRes.status === 409 && demoFrozen?.error?.code === 'CONFLICT',
    demoFrozen,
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

  const pricingRes = await fetch(`${BASE}/search/agents?pricing=free`);
  const pricing = await pricingRes.json();
  check(
    'pricing=free 筛选命中',
    pricingRes.status === 200 && pricing.items?.some((i) => i.id === agentId),
    pricing,
  );
  const pricingMissRes = await fetch(`${BASE}/search/agents?pricing=per_run`);
  const pricingMiss = await pricingMissRes.json();
  check(
    'pricing=per_run 排除不匹配商品',
    pricingMissRes.status === 200 && !pricingMiss.items?.some((i) => i.id === agentId),
    pricingMiss.items?.length,
  );

  // 11. 阶段 B：by-slug 详情 + 演示样例 + 工作台列表
  const slug = agent.slug;
  const bySlugRes = await fetch(`${BASE}/agents/by-slug/${slug}`, { headers: H_AUTH });
  const bySlug = await bySlugRes.json();
  check('by-slug 详情 200', bySlugRes.status === 200 && bySlug.id === agentId, bySlugRes.status);

  const bySlug2 = await fetch(`${BASE}/agents/by-slug/${slug}`, { headers: H_AUTH }).then((r) => r.json());
  check('详情包含演示样例', bySlug2.currentVersion?.demos?.length === 1, bySlug2.currentVersion?.demos);

  const studioRes = await fetch(`${BASE}/studio/agents`, { headers: H_AUTH });
  const studio = await studioRes.json();
  check(
    '工作台列出我的商品（含未发布）',
    studioRes.status === 200 && Array.isArray(studio) && studio.some((a) => a.id === agentId),
    studioRes.status,
  );

  // 12. 非属主无法给他人版本追加样例（规格 §10 A03）
  const otherEmail = `other-${Date.now()}@example.com`;
  await fetch(`${BASE}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: otherEmail, password, display_name: 'Other' }),
  });
  const otherLogin = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: otherEmail, password }),
  }).then((r) => r.json());
  const demoOtherRes = await fetch(`${BASE}/agent-versions/${versionId}/demos`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${otherLogin.access_token}` },
    body: JSON.stringify({ input_schema: { type: 'object' }, safe_input: { instrument: 'drum' } }),
  });
  check('非属主创建演示 403', demoOtherRes.status === 403, demoOtherRes.status);

  // 13. 规格 §10 A02：已发布商品走 v2 草稿 → 提审 → 驳回 → 再提审 → 发布；
  // 全程游客必须只能看到已发布的 v1，草稿内容与内部键不得出现在公共响应
  const v2Manifest = {
    ...manifest,
    display_name: 'Weekly Practice Plan Assistant v2',
    summary: 'v2 摘要：改进练习计划生成 v2-secret-draft-marker',
  };
  const v2Res = await fetch(`${BASE}/agents/${agentId}/versions`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ version: '0.2.0', manifest: v2Manifest }),
  });
  const v2 = await v2Res.json();
  check('v2 草稿创建 201', v2Res.status === 201, v2);
  const v2Id = v2.id;

  const v2SubmitRes = await fetch(`${BASE}/agent-versions/${v2Id}/submit-review`, {
    method: 'POST',
    headers: H_AUTH,
  });
  check(
    '已发布商品提审 v2 201（商品保持公开）',
    v2SubmitRes.status === 201,
    await v2SubmitRes.json(),
  );

  const anonV2Body = await fetch(`${BASE}/agents/${agentId}`).then((r) => r.json());
  const anonV2Str = JSON.stringify(anonV2Body);
  check(
    'v2 审核中游客仍见 v1 为当前版本',
    anonV2Body.currentVersion?.version === '0.1.0',
    anonV2Body.currentVersion?.version,
  );
  check(
    '游客版本列表不含 v2',
    !anonV2Body.versions?.some((v) => v.version === '0.2.0'),
    anonV2Body.versions?.map((v) => v.version),
  );
  check('游客响应不含 v2 草稿标记', !anonV2Str.includes('v2-secret-draft-marker'), null);
  check('游客响应不含 manifestJson 原始键', !anonV2Str.includes('manifestJson'), null);
  check('游客响应不含对象存储引用 mediaUrl', !anonV2Str.includes('mediaUrl'), null);

  const searchDuringV2 = await fetch(`${BASE}/search/agents?q=${encodeURIComponent('练习计划')}`).then((r) => r.json());
  check('v2 审核中搜索仍命中 v1', searchDuringV2.total === 1, searchDuringV2.total);

  const v2RejectRes = await fetch(`${BASE}/agent-versions/${v2Id}/reject`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ reason: '示例不足，请补充' }),
  });
  check('v2 驳回 201（商品状态不受影响）', v2RejectRes.status === 201, await v2RejectRes.json());
  const anonAfterReject = await fetch(`${BASE}/agents/${agentId}`).then((r) => r.json());
  check(
    'v2 驳回后游客仍见 v1',
    anonAfterReject.currentVersion?.version === '0.1.0',
    anonAfterReject.currentVersion?.version,
  );
  check(
    'v2 驳回后商品仍公开可搜索',
    (await fetch(`${BASE}/search/agents?q=${encodeURIComponent('练习计划')}`).then((r) => r.json())).total === 1,
  );

  await fetch(`${BASE}/agent-versions/${v2Id}/submit-review`, { method: 'POST', headers: H_AUTH });
  const v2PublishRes = await fetch(`${BASE}/agent-versions/${v2Id}/publish`, { method: 'POST', headers: H_AUTH });
  check('v2 发布 201', v2PublishRes.status === 201, await v2PublishRes.json());
  const anonFinal = await fetch(`${BASE}/agents/${agentId}`).then((r) => r.json());
  check(
    'v2 发布后游客看到新公开版本',
    anonFinal.currentVersion?.version === '0.2.0',
    anonFinal.currentVersion?.version,
  );
  check(
    'v2 发布后搜索仍命中（当前版本已发布）',
    (await fetch(`${BASE}/search/agents?q=${encodeURIComponent('练习计划')}`).then((r) => r.json())).total === 1,
  );

  // 14. 规格 §10 A08：弃用当前版本后，搜索不再展示，详情不可再运行
  const depRes = await fetch(`${BASE}/agent-versions/${v2Id}/deprecate`, { method: 'POST', headers: H_AUTH });
  check('v2 弃用 201', depRes.status === 201, await depRes.json());
  check(
    '弃用后搜索不再展示',
    (await fetch(`${BASE}/search/agents?q=${encodeURIComponent('练习计划')}`).then((r) => r.json())).total === 0,
  );
  const anonDep = await fetch(`${BASE}/agents/${agentId}`).then((r) => r.json());
  check(
    '弃用后详情可运行能力关闭',
    anonDep.currentVersion?.status === 'DEPRECATED' && anonDep.capabilities?.can_run === false,
    anonDep.capabilities,
  );

  // 15. 阶段 C：声明式工作流运行（未配 GLM_API_KEY 时走 Mock Provider）
  const workflowManifest = {
    ...manifest,
    slug: `workflow-practice-${Date.now()}`,
    workflow: {
      steps: [
        {
          type: 'llm',
          name: 'practice_plan',
          prompt_template: '为 {{input.instrument}} 初学者生成 {{input.available_minutes}} 分钟练习计划。',
          input_mapping: {},
        },
      ],
    },
  };
  const agent2Res = await fetch(`${BASE}/agents`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ manifest: workflowManifest, visibility: 'PUBLIC' }),
  });
  const agent2 = await agent2Res.json();
  const versionId2 = agent2.currentVersion?.id;
  check('创建工作流商品 201', agent2Res.status === 201, agent2);
  await fetch(`${BASE}/agent-versions/${versionId2}/submit-review`, { method: 'POST', headers: H_AUTH });
  await fetch(`${BASE}/agent-versions/${versionId2}/publish`, { method: 'POST', headers: H_AUTH });

  const runRes = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: versionId2,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  });
  const run = await runRes.json();
  check('运行 201 且同步完成', runRes.status === 201 && run.status === 'succeeded', run);
  check(
    '输出非空（真实模型或 Mock）',
    run.status === 'succeeded' &&
      typeof run.outputJson?.practice_plan === 'string' &&
      run.outputJson.practice_plan.trim().length > 10,
    run.outputJson,
  );
  check(
    'usage_events 已记录（tokens > 0）',
    (run.usageEvents ?? []).length === 1 && run.usageEvents[0].inputTokens > 0,
    run.usageEvents,
  );

  const runGetRes = await fetch(`${BASE}/runs/${run.id}`, { headers: H_AUTH });
  check('查询运行 200', runGetRes.status === 200, runGetRes.status);

  const cancelRes = await fetch(`${BASE}/runs/${run.id}/cancel`, { method: 'POST', headers: H_AUTH });
  check('取消已完成运行 409', cancelRes.status === 409, cancelRes.status);

  const badRunRes = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ agent_version_id: versionId2, input: { instrument: 'piano' } }),
  });
  const badRun = await badRunRes.json();
  check(
    '缺必填输入 400 + 字段定位',
    badRunRes.status === 400 &&
      JSON.stringify(badRun?.error?.details?.issues ?? []).includes('available_minutes'),
    badRun,
  );

  const paidManifest = { ...manifest, slug: `paid-agent-${Date.now()}`, pricing: { mode: 'one_time' } };
  const agent3 = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ manifest: paidManifest }),
    })
  ).json();
  const paidRunRes = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: agent3.currentVersion?.id,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  });
  check('付费商品运行 402 ENTITLEMENT_REQUIRED', paidRunRes.status === 402, paidRunRes.status);

  // 16. 越权：非属主查询他人运行 → 404（复用第 12 节注册的 other 账号）
  const otherRunRes = await fetch(`${BASE}/runs/${run.id}`, {
    headers: { authorization: `Bearer ${otherLogin.access_token}` },
  });
  check('他人查询运行 404', otherRunRes.status === 404, otherRunRes.status);

  process.exitCode = failed ? 1 : 0;
  console.log(failed ? `\n冒烟未通过：${failed} 项失败` : '\n冒烟全部通过');
}
