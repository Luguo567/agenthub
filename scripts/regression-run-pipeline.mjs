/**
 * 运行链路回归（独立于冒烟套件的定向回归，验收问题清单）：
 *   会话 1（正常 Mock）：
 *   S1 默认样例端到端：建品页默认 Manifest（含 workflow）→ 属主试运行草稿 → succeeded
 *   S2 DECLARATIVE_WORKFLOW 缺 workflow → 登记即 400，issue 指向 workflow
 *   S3 取消竞态 A（可观测屏障：running 且 0 用量 = 步骤1 在途）→ 中止在途调用，终态 cancelled
 *   S4 取消竞态 B（屏障：usage=1 且 running = 步骤2 在途）→ 终态 cancelled（旧代码被 succeeded 覆盖）
 *   S5 双重取消 409 / S6 完成态取消 409
 *   S7 JSON 输入契约 + S7b 模板 JSON 结构保留（嵌套对象/数组/中文经 JSON.stringify）
 *   S8 取消先于启动（executor gate 文件屏障）：queued 被取消 → 条件迁移 count=0 → 不复活、零调用
 *   S13 属主预览边界：弃用版本禁止新运行（owner 403 + can_run_owner=false；非属主 404）
 *   会话 2（MOCK_CHAT_FAIL=1）：S10a 失败路径证据；S10b 在途失败调用中取消 → cancelled 不被 failed 覆盖
 *   会话 3（MOCK_EXECUTOR_FAIL_STARTUP=1）：S12 启动阶段失败 → failed + INTERNAL（无 queued 僵尸）
 *
 * 屏障均为可观测状态/文件栅栏 + 超时上限 + executor_done 退出握手，不使用固定 sleep 代替同步点。
 * 隔离：withSmokeApi（agenthub_smoke 库 + 随机 schema + 随机回环端口 + 令牌预检 + 强制 Mock +
 * 测试前后内容级指纹），不触碰开发库 agenthub，不调用真实模型。
 *
 * 运行：node scripts/regression-run-pipeline.mjs
 */
import { readFileSync } from 'node:fs';
import { writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { withSmokeApi } from './smoke-api.mjs';
import { promoteTestAdmin } from './test-admin-fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const exampleManifest = JSON.parse(
  readFileSync(resolve(here, '../apps/web/src/app/studio/agents/new/example-manifest.json'), 'utf8'),
);

const smokeDbUrl = process.env.SMOKE_DATABASE_URL ?? '';

// 不向日志传播包含连接串的子进程异常或 stderr。
function runPsql(url, sql, options = '') {
  const parsed = new URL(url);
  // Keep credentials out of the child process command line and error messages;
  // do not inherit unrelated application secrets into the psql process.
  const childEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
  };
  if (parsed.username) childEnv.PGUSER = decodeURIComponent(parsed.username);
  if (parsed.password) childEnv.PGPASSWORD = decodeURIComponent(parsed.password);
  parsed.username = '';
  parsed.password = '';
  childEnv.PGOPTIONS = [options, '-c statement_timeout=5000', '-c lock_timeout=3000']
    .filter(Boolean).join(' ');
  try {
    return execFileSync(process.env.AGENTHUB_PSQL_BIN || 'psql', [
      '-X', '-v', 'ON_ERROR_STOP=1', '--dbname', parsed.href, '-tAc', sql,
    ], {
      encoding: 'utf8', env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], timeout: 12_000,
    });
  } catch {
    throw new Error('psql failed; check availability, isolated database access and SQL permissions');
  }
}

async function waitForBlocked(waiterPid, holderPid, timeoutMs = 10000) {
  if (![waiterPid, holderPid].every((pid) => Number.isInteger(pid) && pid > 0) || waiterPid === holderPid) {
    throw new Error('Invalid lock participant PID');
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const sql = `SELECT count(*) FROM pg_stat_activity WHERE datname = 'agenthub_smoke' AND pid = ${waiterPid} AND wait_event_type = 'Lock' AND ${holderPid} = ANY(pg_blocking_pids(pid))`;
    const result = runPsql(smokeDbUrl, sql).trim();
    if (result === '1') return;
    if (result !== '0') throw new Error('Unexpected lock-wait query result');
    await sleep(25);
  }
  throw new BarrierTimeoutError(
    `锁等待屏障超时：waiterPid=${waiterPid} holderPid=${holderPid}`,
  );
}

process.env.MOCK_CHAT_DELAY_MS ??= '2000';
const DELAY = Number(process.env.MOCK_CHAT_DELAY_MS);

// 执行器栅栏：默认放行（文件存在）。S8 临时删除以暂停执行器在 queued→running 前
const gateFile = resolve(tmpdir(), `agenthub-executor-gate-${randomUUID()}`);
process.env.MOCK_EXECUTOR_GATE_FILE = gateFile;
await writeFile(gateFile, 'release');

// 事件文件（会话 1）：mock 适配器 enter/abort/exit + 执行器阶段事件
const chatEvents1 = resolve(tmpdir(), `agenthub-chat-events-${randomUUID()}.log`);
process.env.MOCK_CHAT_EVENTS_FILE = chatEvents1;
const executorEvents1 = resolve(tmpdir(), `agenthub-executor-events-${randomUUID()}.log`);
process.env.MOCK_EXECUTOR_EVENTS_FILE = executorEvents1;
// catalog 事务栅栏/事件（会话 1）：S17 publish 中途回滚 + S15b 下架持锁
const catalogGate1 = resolve(tmpdir(), `agenthub-catalog-gate-${randomUUID()}`);
process.env.MOCK_CATALOG_TX_GATE_FILE = catalogGate1;
await writeFile(catalogGate1, 'release');
const catalogEvents1 = resolve(tmpdir(), `agenthub-catalog-events-${randomUUID()}.log`);
process.env.MOCK_CATALOG_EVENTS_FILE = catalogEvents1;
// delist 事务栅栏：默认放行。S15b 临时删除以保持 delist 事务持 agent 行锁
const delistGate1 = resolve(tmpdir(), `agenthub-delist-gate-${randomUUID()}`);
process.env.MOCK_DELIST_TX_GATE_FILE = delistGate1;
await writeFile(delistGate1, 'release');
// 成功写入前栅栏：默认放行（文件存在）。S4b 临时删除以保持"调用全部完成、succeeded 未写入"窗口
const successGate1 = resolve(tmpdir(), `agenthub-success-gate-${randomUUID()}`);
process.env.MOCK_EXECUTOR_SUCCESS_GATE_FILE = successGate1;
await writeFile(successGate1, 'release');
// createRun 事务栅栏：默认放行。S15a 临时删除以保持事务打开（持有 agent 行锁），复现"创建 vs 下架"
const runTxGate1 = resolve(tmpdir(), `agenthub-run-tx-gate-${randomUUID()}`);
process.env.MOCK_RUN_TX_GATE_FILE = runTxGate1;
await writeFile(runTxGate1, 'release');

let failed = 0;
function check(name, cond, extra) {
  if (cond) {
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''}`);
  }
}
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** 浮动 promise 护栏：挂 no-op catch，防止 unhandled rejection 掩盖首个屏障错误 */
function guarded(promise) {
  promise.catch(() => {});
  return promise;
}

class BarrierTimeoutError extends Error {}

const readEvents = (file) => {
  try {
    return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
};
const countKind = (file, kind) => {
  // 统一归一化：先去尾冒号再补恰好一个——调用方带不带尾冒号都能命中
  // （修复：waitForEvents 传 'enter:' 曾被拼成 'enter::' 匹配不到任何事件）
  const p = (kind.endsWith(':') ? kind.slice(0, -1) : kind) + ':';
  return readEvents(file).filter((l) => l.startsWith(p)).length;
};

/** 解析最后一类事件的字段（事件格式 kind:field1:field2:timestamp）；缺失返回 null */
function lastEventFields(file, prefix) {
  const lines = readEvents(file).filter((l) => l.startsWith(prefix));
  if (lines.length === 0) return null;
  return lines[lines.length - 1].slice(prefix.length).split(':');
}

/**
 * 面向本次隔离 schema 的 psql 执行：显式 search_path 限定到本次 schema（绝不回退 public），
 * 连接串剥离 ?schema= 查询参数（psql/libpq 不保证接受）但保留认证信息（不输出连接串本身）。
 * 失败即抛错（查询失败不得当作通过）。
 */
function psqlSchema(schemaUrl, sql) {
  const u = new URL(schemaUrl);
  const schemaName = u.searchParams.get('schema');
  if (!schemaName || !/^smoke_[0-9a-f]+$/.test(schemaName)) {
    throw new Error('refusing to run SQL without isolated smoke schema (got: ' + schemaName + ')');
  }
  // 不用 u.origin——非特殊协议（postgresql:）的 origin 为 "null"，且会丢失认证信息
  const auth = u.username ? u.username + (u.password ? ':' + u.password : '') + '@' : '';
  const bareUrl = u.protocol + '//' + auth + u.host + u.pathname;
  return runPsql(bareUrl, sql, '-c search_path=' + schemaName);
}

/** 事件屏障：等待事件数达标；超时抛错（屏障失败必须使本次会话失败，不得继续产出误导性结果）。
 * kind 允许带或不带尾冒号——内部统一归一化，避免双冒号匹配不到事件 */
async function waitForEvents(file, kind, target, timeoutMs = 10000) {
  const p = kind.endsWith(':') ? kind : kind + ':';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (countKind(file, p) >= target) return;
    await sleep(25);
  }
  throw new BarrierTimeoutError(
    `事件屏障超时：${p} >= ${target} 未达成（实际 ${countKind(file, p)}）`,
  );
}

/** 状态屏障：等待谓词命中；超时抛错 */
async function waitForState(BASE, headers, runId, predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await fetch(`${BASE}/runs/${runId}`, { headers }).then((r) => r.json());
    if (predicate(last)) return last;
    await sleep(25);
  }
  throw new BarrierTimeoutError(
    `状态屏障超时：last=${JSON.stringify(last).slice(0, 300)}`,
  );
}

/** 终态 + 执行器退出握手：executor_done 必须显式为 true（缺失不算完成）；超时抛错 */
async function pollRun(BASE, headers, runId, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await fetch(`${BASE}/runs/${runId}`, { headers }).then((r) => r.json());
    if (['succeeded', 'failed', 'cancelled'].includes(last.status) && last.executor_done === true) {
      return last;
    }
    await sleep(50);
  }
  throw new BarrierTimeoutError(
    `终态+握手轮询超时：last=${JSON.stringify(last).slice(0, 300)}`,
  );
}

async function registerAndLogin(BASE, email, password, displayName, adminSchemaUrl) {
  const registered = await fetch(`${BASE}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, display_name: displayName }),
  });
  const user = await registered.json();
  if (registered.status !== 201 || user.role !== 'USER' || !user.id) {
    throw new Error('Isolated test account registration failed');
  }
  if (adminSchemaUrl) promoteTestAdmin(adminSchemaUrl, user.id);
  const response = await fetch(`${BASE}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  if (response.status !== 201) throw new Error('Isolated test account login failed');
  const login = await response.json();
  return {
    H: { 'content-type': 'application/json', authorization: `Bearer ${login.access_token}` },
    H_AUTH: { authorization: `Bearer ${login.access_token}` },
  };
}

// ===== 会话 1：正常 Mock（S1–S8、S13–S17）=====
await withSmokeApi(async (BASE, schemaUrl) => {
  const stamp = Date.now();
  const password = 'dev-password-123';
  const { H, H_AUTH } = await registerAndLogin(
    BASE,
    `regression-${stamp}@example.com`,
    password,
    'Regression',
    schemaUrl,
  );

  // ---- S1 默认样例端到端（属主试运行草稿）----
  const s1 = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ manifest: { ...exampleManifest, slug: `regression-example-${stamp}` } }),
    })
  ).json();
  check('S1 默认样例创建 201', Boolean(s1.id) && Boolean(s1.currentVersion?.id), s1);

  const anonRes = await fetch(`${BASE}/agents/${s1.id}`);
  check('S1 草稿对匿名 404（隐藏存在性）', anonRes.status === 404, anonRes.status);

  // updatedAt 基线：createRun 的行锁不得改变业务时间（创作者工作台"最近修改"排序）
  const s1Before = await fetch(`${BASE}/agents/${s1.id}`, { headers: H_AUTH }).then((r) => r.json());
  const s1UpdatedAtBefore = s1Before.updatedAt;

  const s1Queued = await (
    await fetch(`${BASE}/runs`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        agent_version_id: s1.currentVersion.id,
        input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
      }),
    })
  ).json();
  check('S1 发起运行 202 + run id', s1Queued.id?.length > 10, s1Queued);
  const s1Run = await pollRun(BASE, H_AUTH, s1Queued.id);
  check(
    'S1 隔离约束：测试实例必须走 Mock（禁止真实付费模型）',
    s1Run?.provider === 'mock' && s1Run?.model === 'mock-chat-v1',
    { provider: s1Run?.provider, model: s1Run?.model },
  );
  check(
    'S1 属主试运行草稿 succeeded（默认样例可执行）',
    s1Run?.status === 'succeeded' &&
      typeof s1Run.outputJson?.practice_plan === 'string' &&
      s1Run.outputJson.practice_plan.trim().length > 10,
    { status: s1Run?.status, output: s1Run?.outputJson },
  );
  const s1After = await fetch(`${BASE}/agents/${s1.id}`, { headers: H_AUTH }).then((r) => r.json());
  check(
    'S1 运行前后 updatedAt 不变（FOR UPDATE 行锁不触碰业务时间）',
    s1After.updatedAt === s1UpdatedAtBefore,
    { before: s1UpdatedAtBefore, after: s1After.updatedAt },
  );

  const ownerView = await fetch(`${BASE}/agents/${s1.id}`, { headers: H_AUTH }).then((r) => r.json());
  check(
    'S1 属主视图 can_run_owner=true / can_run=false（草稿）',
    ownerView.capabilities?.can_run_owner === true && ownerView.capabilities?.can_run === false,
    ownerView.capabilities,
  );

  // ---- S2 DECLARATIVE_WORKFLOW 缺 workflow → 登记即拒 ----
  const { workflow: _omitted, ...withoutWorkflow } = exampleManifest;
  const s2Res = await fetch(`${BASE}/agents`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ manifest: { ...withoutWorkflow, slug: `regression-no-steps-${stamp}` } }),
  });
  const s2 = await s2Res.json();
  check(
    'S2 无步骤工作流登记 400 且指向 workflow',
    s2Res.status === 400 && JSON.stringify(s2?.error?.details?.issues ?? []).includes('workflow'),
    s2,
  );

  // ---- 竞态用例商品（两步工作流 + 慢调用）----
  const race = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        manifest: {
          ...exampleManifest,
          slug: `regression-race-${stamp}`,
          outputs: [
            { name: 'practice_plan', type: 'markdown', required: true },
            { name: 'feedback', type: 'markdown', required: false },
          ],
          workflow: {
            steps: [
              { type: 'llm', name: 'practice_plan', prompt_template: '步骤一 {{input.instrument}}', input_mapping: {} },
              { type: 'llm', name: 'feedback', prompt_template: '步骤二 {{steps.practice_plan}}', input_mapping: {} },
            ],
          },
        },
      }),
    })
  ).json();
  check('S3/S4/S8 竞态用例商品创建', Boolean(race.currentVersion?.id), race);
  const raceRun = (instrument) =>
    fetch(`${BASE}/runs`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        agent_version_id: race.currentVersion.id,
        input: { instrument, student_level: 'beginner', available_minutes: 30 },
      }),
    }).then((r) => r.json());

  // ---- S3 取消竞态 A：事件屏障确认适配器已进入步骤1调用（基线相对：enter≥基线+1）----
  const s3EnterBase = countKind(chatEvents1, 'enter');
  const s3Queued = await raceRun('piano');
  // 事件屏障超时即抛错中止本会话（不产出误导性后续结果）
  await waitForEvents(chatEvents1, 'enter', s3EnterBase + 1);
  const s3Cancel = await fetch(`${BASE}/runs/${s3Queued.id}/cancel`, { method: 'POST', headers: H_AUTH });
  const s3Cancelled = await s3Cancel.json();
  check(
    'S3 步骤1 在途中取消 200 + cancelled',
    s3Cancel.status === 200 && s3Cancelled.status === 'cancelled',
    { status: s3Cancel.status, body: s3Cancelled },
  );
  const s3Final = await pollRun(BASE, H_AUTH, s3Queued.id);
  check(
    'S3 终态保持 cancelled（未被成功覆盖、在途调用已中止）',
    s3Final?.status === 'cancelled' && s3Final.outputJson == null && (s3Final.usageEvents ?? []).length === 0,
    { status: s3Final?.status, output: s3Final?.outputJson, usage: s3Final?.usageEvents?.length },
  );

  // ---- S4 取消竞态 B：事件屏障确认适配器已进入步骤2调用（enter≥基线+2；旧代码在此窗口被 succeeded 覆盖）----
  const s4EnterBase = countKind(chatEvents1, 'enter');
  const s4Queued = await raceRun('violin');
  await waitForEvents(chatEvents1, 'enter', s4EnterBase + 2);
  const s4Cancel = await fetch(`${BASE}/runs/${s4Queued.id}/cancel`, { method: 'POST', headers: H_AUTH });
  const s4Cancelled = await s4Cancel.json();
  check(
    'S4 最后一步进行中取消 200 + cancelled',
    s4Cancel.status === 200 && s4Cancelled.status === 'cancelled',
    { status: s4Cancel.status, body: s4Cancelled },
  );
  const s4Final = await pollRun(BASE, H_AUTH, s4Queued.id);
  check(
    'S4 终态保持 cancelled（旧竞态窗口）+ 已完成步骤用量保留',
    s4Final?.status === 'cancelled' &&
      s4Final.outputJson == null &&
      (s4Final.usageEvents ?? []).length === 1 &&
      s4Final.usageEvents[0]?.stepName === 'practice_plan',
    { status: s4Final?.status, usage: s4Final?.usageEvents },
  );

  // ---- S4b 成功写入前竞争：栅栏保持"调用全部完成、succeeded 未写入"窗口，
  // 取消赢得 succeeded 条件迁移的 count=0 分支（该分支此前无确定性覆盖）----
  const s4bEnterBase = countKind(chatEvents1, 'enter');
  const s4bGateBase = countKind(executorEvents1, 'success-gate-reached');
  await rm(successGate1, { force: true });
  const s4bQueued = await raceRun('cello');
  await waitForEvents(chatEvents1, 'enter', s4bEnterBase + 2);
  await waitForEvents(executorEvents1, 'success-gate-reached', s4bGateBase + 1);
  const s4bCancel = await fetch(`${BASE}/runs/${s4bQueued.id}/cancel`, { method: 'POST', headers: H_AUTH });
  const s4bCancelled = await s4bCancel.json();
  check(
    'S4b 成功写入前取消 200 + cancelled（条件迁移 count=0 分支实证）',
    s4bCancel.status === 200 && s4bCancelled.status === 'cancelled',
    { status: s4bCancel.status, body: s4bCancelled },
  );
  await writeFile(successGate1, 'release');
  const s4bFinal = await pollRun(BASE, H_AUTH, s4bQueued.id);
  check(
    'S4b 放行后终态保持 cancelled（succeeded 未覆盖、两步用量保留）',
    s4bFinal?.status === 'cancelled' &&
      s4bFinal.outputJson == null &&
      (s4bFinal.usageEvents ?? []).length === 2,
    { status: s4bFinal?.status, usage: s4bFinal?.usageEvents?.length },
  );
  check(
    'S4b 直接分支证据：succeeded 条件迁移 count=0 分支被真实执行',
    readEvents(executorEvents1).some((l) => l.startsWith('success-write-skipped:')),
    readEvents(executorEvents1).filter((l) => l.startsWith('success')),
  );

  // ---- S5 双重取消 / S6 完成态取消 ----
  const s5Res = await fetch(`${BASE}/runs/${s4Queued.id}/cancel`, { method: 'POST', headers: H_AUTH });
  const s5 = await s5Res.json();
  check(
    'S5 双重取消 409 INVALID_STATUS_TRANSITION',
    s5Res.status === 409 && s5?.error?.code === 'INVALID_STATUS_TRANSITION',
    s5,
  );
  const s6Res = await fetch(`${BASE}/runs/${s1Queued.id}/cancel`, { method: 'POST', headers: H_AUTH });
  const s6 = await s6Res.json();
  check(
    'S6 取消已完成运行 409',
    s6Res.status === 409 && s6?.error?.code === 'INVALID_STATUS_TRANSITION',
    s6,
  );

  // ---- S7 JSON 输入契约 + S7b 模板 JSON 结构保留 ----
  const jsonAgent = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        manifest: {
          ...exampleManifest,
          slug: `regression-json-${stamp}`,
          inputs: [{ name: 'meta', type: 'json', required: true }],
          outputs: [{ name: 'out', type: 'markdown', required: true }],
          workflow: {
            steps: [{ type: 'llm', name: 'out', prompt_template: 'meta={{input.meta}}', input_mapping: {} }],
          },
        },
      }),
    })
  ).json();
  const runJson = async (meta) => {
    const res = await fetch(`${BASE}/runs`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ agent_version_id: jsonAgent.currentVersion.id, input: { meta } }),
    });
    const body = await res.json();
    if (res.status !== 202) return { httpStatus: res.status, body };
    const run = await pollRun(BASE, H_AUTH, body.id);
    return { httpStatus: 202, run };
  };

  const s7Obj = await runJson({ a: 1 });
  check('S7 JSON 对象通过', s7Obj.run?.status === 'succeeded', s7Obj);
  const s7Arr = await runJson([1, 2, 3]);
  check('S7 JSON 数组通过（前端 JSON.parse 行为对齐）', s7Arr.run?.status === 'succeeded', s7Arr);
  const s7Str = await runJson('not-json-object');
  check(
    'S7 标量字符串 400',
    s7Str.httpStatus === 400 && JSON.stringify(s7Str.body?.error?.details?.issues ?? []).includes('meta'),
    s7Str,
  );
  const s7Num = await runJson(5);
  check('S7 数字标量 400', s7Num.httpStatus === 400, s7Num);

  // S7b：嵌套对象/数组/中文经 renderTemplate 保留 JSON 结构（Mock 回显最后一条 user 消息）
  const s7b = await runJson({
    级别: '零基础成人',
    曲目: ['小星星', '欢乐颂'],
    乐器: { 名称: '钢琴', 类别: '键盘' },
  });
  const s7bOut = s7b.run?.outputJson?.out ?? '';
  check(
    'S7b 嵌套对象经模板保留 JSON 结构',
    s7b.run?.status === 'succeeded' && s7bOut.includes('"乐器":{"名称":"钢琴","类别":"键盘"}'),
    s7bOut.slice(0, 200),
  );
  check(
    'S7b 数组与中文经模板保留 JSON 结构',
    s7bOut.includes('"曲目":["小星星","欢乐颂"]') && s7bOut.includes('零基础成人'),
    s7bOut.slice(0, 200),
  );

  // ---- S8 取消先于启动（executor gate 文件屏障，确定性复现）----
  await rm(gateFile, { force: true });
  const s8Queued = await raceRun('gate');
  check('S8 发起运行 202（执行器被栅栏暂停）', s8Queued.id?.length > 10, s8Queued);

  const s8Observed = await waitForState(
    BASE,
    H_AUTH,
    s8Queued.id,
    (r) => r.status === 'queued',
    5000,
  );
  check('S8 栅栏生效：运行保持 queued（未被迁移为 running）', s8Observed?.status === 'queued', s8Observed?.status);

  const s8Cancel = await fetch(`${BASE}/runs/${s8Queued.id}/cancel`, { method: 'POST', headers: H_AUTH });
  const s8Cancelled = await s8Cancel.json();
  check('S8 启动前取消 200 + cancelled', s8Cancel.status === 200 && s8Cancelled.status === 'cancelled', {
    status: s8Cancel.status,
    body: s8Cancelled,
  });

  await writeFile(gateFile, 'release');
  const s8Final = await pollRun(BASE, H_AUTH, s8Queued.id);
  check(
    'S8 放行后终态保持 cancelled（未复活为 running、未发起调用、startedAt 为空）',
    s8Final?.status === 'cancelled' &&
      s8Final.startedAt === null &&
      (s8Final.usageEvents ?? []).length === 0,
    { status: s8Final?.status, startedAt: s8Final?.startedAt, usage: s8Final?.usageEvents?.length },
  );
  check(
    'S8 直接分支证据：queued→running 条件迁移 count=0 分支被真实执行',
    readEvents(executorEvents1).some((l) => l.startsWith('start-write-skipped:')),
    readEvents(executorEvents1),
  );

  // ---- S13 属主预览边界：弃用版本禁止新运行 ----
  // 先发布（DRAFT→IN_REVIEW→PUBLISHED），再弃用（PUBLISHED→DEPRECATED）
  const s13Submit = await fetch(`${BASE}/agent-versions/${race.currentVersion.id}/submit-review`, {
    method: 'POST',
    headers: H_AUTH,
  });
  check('S13 提审 201', s13Submit.status === 201, await s13Submit.json());
  const s13Publish = await fetch(`${BASE}/agent-versions/${race.currentVersion.id}/publish`, {
    method: 'POST',
    headers: H_AUTH,
  });
  check('S13 发布 201', s13Publish.status === 201, await s13Publish.json());
  const s13Dep = await fetch(`${BASE}/agent-versions/${race.currentVersion.id}/deprecate`, {
    method: 'POST',
    headers: H_AUTH,
  });
  check('S13 弃用当前版本 201', s13Dep.status === 201, await s13Dep.json());

  const s13RunRes = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: race.currentVersion.id,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  });
  const s13 = await s13RunRes.json();
  check(
    'S13 属主运行已弃用版本 403 FORBIDDEN',
    s13RunRes.status === 403 && s13?.error?.code === 'FORBIDDEN',
    s13,
  );

  const s13OwnerView = await fetch(`${BASE}/agents/${race.id}`, { headers: H_AUTH }).then((r) => r.json());
  check(
    'S13 弃用后属主视图 can_run_owner=false / can_run=false',
    s13OwnerView.capabilities?.can_run_owner === false && s13OwnerView.capabilities?.can_run === false,
    s13OwnerView.capabilities,
  );

  const other = await registerAndLogin(
    BASE,
    `regression-other-${stamp}@example.com`,
    password,
    'Other',
  );
  check(
    'S13 其他用户注册登录成功',
    typeof other.H_AUTH.authorization === 'string' && other.H_AUTH.authorization.split('.').length === 3,
    Boolean(other.H_AUTH.authorization),
  );
  const s13OtherRes = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: other.H_AUTH.authorization },
    body: JSON.stringify({
      agent_version_id: race.currentVersion.id,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  });
  check('S13 非属主运行已弃用版本 404（隐藏存在性）', s13OtherRes.status === 404, s13OtherRes.status);

  // ---- S14 安全下架：can_run/can_run_owner 归零，任何人不接受新运行 ----
  const delistAgent = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ manifest: { ...exampleManifest, slug: `regression-delist-${stamp}` } }),
    })
  ).json();
  await fetch(`${BASE}/agent-versions/${delistAgent.currentVersion.id}/submit-review`, {
    method: 'POST',
    headers: H_AUTH,
  });
  await fetch(`${BASE}/agent-versions/${delistAgent.currentVersion.id}/publish`, {
    method: 'POST',
    headers: H_AUTH,
  });
  const s14Delist = await fetch(`${BASE}/agents/${delistAgent.id}/delist`, {
    method: 'POST',
    headers: H_AUTH,
  });
  const s14Delisted = await s14Delist.json();
  check(
    'S14 下架 200 + DELISTED',
    s14Delist.status === 200 && s14Delisted.moderationStatus === 'DELISTED',
    { status: s14Delist.status, body: s14Delisted },
  );
  const s14OwnerView = await fetch(`${BASE}/agents/${delistAgent.id}`, {
    headers: H_AUTH,
  }).then((r) => r.json());
  check(
    'S14 下架后属主视图 can_run=false / can_run_owner=false（UI 能力与后端一致）',
    s14OwnerView.capabilities?.can_run === false && s14OwnerView.capabilities?.can_run_owner === false,
    s14OwnerView.capabilities,
  );

  const s14OwnerRun = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: delistAgent.currentVersion.id,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  });
  check(
    'S14 属主运行已下架商品 403 FORBIDDEN',
    s14OwnerRun.status === 403 && (await s14OwnerRun.json())?.error?.code === 'FORBIDDEN',
    s14OwnerRun.status,
  );

  const s14OtherRun = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: other.H_AUTH.authorization },
    body: JSON.stringify({
      agent_version_id: delistAgent.currentVersion.id,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  });
  check('S14 非属主运行已下架商品 404（隐藏存在性）', s14OtherRun.status === 404, s14OtherRun.status);

  // ---- S13b 并发迁移防护：重复提审 IN_REVIEW 版本 → 条件迁移 count=0 → 409 ----
  const s13bRes = await fetch(`${BASE}/agent-versions/${race.currentVersion.id}/submit-review`, {
    method: 'POST',
    headers: H_AUTH,
  });
  check(
    'S13b 重复提审已提审版本 409 INVALID_STATUS_TRANSITION',
    s13bRes.status === 409 && (await s13bRes.json())?.error?.code === 'INVALID_STATUS_TRANSITION',
    s13bRes.status,
  );

  // ---- S13c 下架封禁持久化：提审新版本不得解除旧版本封禁，审核员显式发布才恢复新版本 ----
  const s13cManifest = { ...exampleManifest, workflow: race.currentVersion.manifestJson.workflow };
  const s13cVersion = await (
    await fetch(`${BASE}/agents/${delistAgent.id}/versions`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ version: '0.2.0', manifest: s13cManifest }),
    })
  ).json();
  check('S13c 下架商品上创建新版本 201', s13cVersion.id?.length > 10, s13cVersion);
  const oldVersionId = delistAgent.currentVersion.id;

  const s13cSubmit = await fetch(`${BASE}/agent-versions/${s13cVersion.id}/submit-review`, {
    method: 'POST',
    headers: H_AUTH,
  });
  check(
    'S13c 提审新版本 201（商品 DELISTED → IN_REVIEW 再审核路径）',
    s13cSubmit.status === 201,
    await s13cSubmit.json(),
  );

  const s13cOldRun = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: oldVersionId,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  });
  check(
    'S13c 封禁持续：属主运行被下架旧版本 403（商品已回 IN_REVIEW 仍封禁）',
    s13cOldRun.status === 403 && (await s13cOldRun.json())?.error?.code === 'FORBIDDEN',
    s13cOldRun.status,
  );

  const s13cPublish = await fetch(`${BASE}/agent-versions/${s13cVersion.id}/publish`, {
    method: 'POST',
    headers: H_AUTH,
  });
  check('S13c 审核员显式批准新版本 201（解除封禁的唯一途径）', s13cPublish.status === 201, await s13cPublish.json());

  const s13cNewRun = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: s13cVersion.id,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  }).then((r) => r.json());
  const s13cNewFinal = await pollRun(BASE, H_AUTH, s13cNewRun.id);
  check(
    'S13c 审核员批准后新版本可运行（succeeded）',
    s13cNewFinal?.status === 'succeeded' && s13cNewFinal.provider === 'mock',
    { status: s13cNewFinal?.status, provider: s13cNewFinal?.provider },
  );

  const s13cOldRun2 = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: oldVersionId,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  });
  check(
    'S13c 旧版本再批准后仍被封禁（403 持续）',
    s13cOldRun2.status === 403,
    s13cOldRun2.status,
  );

  // ---- S15a 创建 vs 下架竞争（createRun 事务栅栏 + run-tx-locked 握手，确定性）----
  // 等到事件 run-tx-locked（事务已持 agent 行锁）再发 delist：delist 必然在锁上排队 →
  // 放行 → 先提交者赢：run 已创建并执行，下架随后完成并持久封禁版本
  const race2 = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ manifest: { ...exampleManifest, slug: `regression-race2-${stamp}` } }),
    })
  ).json();
  await fetch(`${BASE}/agent-versions/${race2.currentVersion.id}/submit-review`, {
    method: 'POST',
    headers: H_AUTH,
  });
  await fetch(`${BASE}/agent-versions/${race2.currentVersion.id}/publish`, {
    method: 'POST',
    headers: H_AUTH,
  });
  const s15aLockBase = countKind(executorEvents1, 'run-tx-locked:');
  await rm(runTxGate1, { force: true });
  // 浮动 promise 护栏：屏障抛错时这些请求仍可能被拒绝——挂 no-op catch 防止
  // unhandled rejection 掩盖首个屏障错误（后续 await 处仍会拿到真实错误）
  const s15aRunPromise = guarded(fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: race2.currentVersion.id,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  }));
  // 单一握手事件：等本次事务的 run-tx-locked:<pid>:<versionId>（基线相对），并校验目标标识
  await waitForEvents(executorEvents1, 'run-tx-locked:', s15aLockBase + 1);
  const s15aFields = lastEventFields(executorEvents1, 'run-tx-locked:');
  const s15aHolderPid = Number(s15aFields?.[0]);
  check(
    'S15a 握手事件含 PID 且目标版本匹配本次事务',
    Number.isInteger(s15aHolderPid) && s15aFields?.[1] === race2.currentVersion.id,
    { fields: s15aFields, expectedVersion: race2.currentVersion.id },
  );
  if (!Number.isInteger(s15aHolderPid) || s15aHolderPid <= 0 || s15aFields?.[1] !== race2.currentVersion.id) throw new Error('S15a holder identity mismatch');
  const s15aWaitBase = countKind(catalogEvents1, 'delist-tx-waiting');
  const s15aDelistPromise = guarded(fetch(`${BASE}/agents/${race2.id}/delist`, {
    method: 'POST',
    headers: H_AUTH,
  }));
  await waitForEvents(catalogEvents1, 'delist-tx-waiting', s15aWaitBase + 1);
  const s15aWaitFields = lastEventFields(catalogEvents1, 'delist-tx-waiting:');
  if (s15aWaitFields?.[1] !== race2.id) throw new Error('S15a waiter identity mismatch');
  await waitForBlocked(Number(s15aWaitFields?.[0]), s15aHolderPid);
  await writeFile(runTxGate1, 'release');
  const s15aRunResponse = await s15aRunPromise;
  const s15aRun = await s15aRunResponse.json();
  const s15aDelistResponse = await s15aDelistPromise;
  const s15aDelist = await s15aDelistResponse.json();
  check('S15a 竞争双方都成功（先提交者赢：run 202 已创建）', s15aRunResponse.status === 202 && s15aRun.id?.length > 10, s15aRun);
  check('S15a 下架 200 + DELISTED（在 run 事务提交后完成）', s15aDelistResponse.status === 200 && s15aDelist.moderationStatus === 'DELISTED', s15aDelist);
  const s15aFinal = await pollRun(BASE, H_AUTH, s15aRun.id);
  check(
    'S15a 已授权的运行正常执行完成（succeeded；下架不追溯已创建运行）',
    s15aFinal?.status === 'succeeded',
    { status: s15aFinal?.status },
  );
  const s15aVersionView = await fetch(`${BASE}/agents/${race2.id}`, {
    headers: H_AUTH,
  }).then((r) => r.json());
  check(
    'S15a 下架后版本封禁持久（can_run=false / can_run_owner=false）',
    s15aVersionView.capabilities?.can_run === false &&
      s15aVersionView.capabilities?.can_run_owner === false,
    s15aVersionView.capabilities,
  );
  const s15aLateRun = await fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: race2.currentVersion.id,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  });
  check(
    'S15a 下架后的新运行被拒绝（403）',
    s15aLateRun.status === 403,
    s15aLateRun.status,
  );

  // ---- S15b 相反顺序（delist 事务栅栏）：delist 先持 agent 行锁——
  // run 的 SELECT FOR UPDATE 在锁上排队（pg_blocking_pids 实证）→ 放行后
  // delist 提交（商品 DELISTED + 版本弃用）→ run 的锁后复查未下架不命中 → 403 ----
  const race3 = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ manifest: { ...exampleManifest, slug: `regression-race3-${stamp}` } }),
    })
  ).json();
  await fetch(`${BASE}/agent-versions/${race3.currentVersion.id}/submit-review`, {
    method: 'POST',
    headers: H_AUTH,
  });
  await fetch(`${BASE}/agent-versions/${race3.currentVersion.id}/publish`, {
    method: 'POST',
    headers: H_AUTH,
  });
  const s15bLockBase = countKind(catalogEvents1, 'delist-tx-locked');
  await rm(delistGate1, { force: true });
  const s15bDelistPromise = guarded(fetch(`${BASE}/agents/${race3.id}/delist`, {
    method: 'POST',
    headers: H_AUTH,
  }));
  // 单一握手事件：等本次 delist 事务的 delist-tx-locked:<pid>:<agentId>（基线相对）并校验目标标识
  await waitForEvents(catalogEvents1, 'delist-tx-locked:', s15bLockBase + 1);
  const s15bFields = lastEventFields(catalogEvents1, 'delist-tx-locked:');
  const s15bHolderPid = Number(s15bFields?.[0]);
  check(
    'S15b 握手事件含 PID 且目标商品匹配本次事务',
    Number.isInteger(s15bHolderPid) && s15bFields?.[1] === race3.id,
    { fields: s15bFields, expectedAgent: race3.id },
  );
  if (!Number.isInteger(s15bHolderPid) || s15bHolderPid <= 0 || s15bFields?.[1] !== race3.id) throw new Error('S15b holder identity mismatch');
  const s15bWaitBase = countKind(executorEvents1, 'run-tx-waiting');
  const s15bRunPromise = guarded(fetch(`${BASE}/runs`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      agent_version_id: race3.currentVersion.id,
      input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
    }),
  }));
  await waitForEvents(executorEvents1, 'run-tx-waiting', s15bWaitBase + 1);
  const s15bWaitFields = lastEventFields(executorEvents1, 'run-tx-waiting:');
  if (s15bWaitFields?.[1] !== race3.currentVersion.id) throw new Error('S15b waiter identity mismatch');
  await waitForBlocked(Number(s15bWaitFields?.[0]), s15bHolderPid);
  await writeFile(delistGate1, 'release');
  const s15bDelistResponse = await s15bDelistPromise;
  const s15bDelist = await s15bDelistResponse.json();
  const s15bRunResponse = await s15bRunPromise;
  const s15bRun = await s15bRunResponse.json();
  check(
    'S15b delist 先提交者赢 200 + DELISTED',
    s15bDelistResponse.status === 200 && s15bDelist.moderationStatus === 'DELISTED',
    { status: s15bDelistResponse.status, body: s15bDelist },
  );
  check(
    'S15b 锁后复查未下架不命中 → run 403 FORBIDDEN',
    s15bRunResponse.status === 403 && s15bRun?.error?.code === 'FORBIDDEN',
    { status: s15bRunResponse.status, body: s15bRun },
  );
  const s15bFinalAgent = await fetch(`${BASE}/agents/${race3.id}`, {
    headers: H_AUTH,
  }).then((r) => r.json());
  check(
    'S15b 终态自洽：DELISTED + 版本弃用 + 能力关闭',
    s15bFinalAgent.moderationStatus === 'DELISTED' &&
      s15bFinalAgent.capabilities?.can_run === false &&
      s15bFinalAgent.capabilities?.can_run_owner === false,
    s15bFinalAgent.capabilities,
  );
  // 版本状态直接断言（数据库直查）：被下架版本已 DEPRECATED
  const s15bVersionStatus = psqlSchema(
    schemaUrl, "SELECT status FROM agent_versions WHERE id = '" + race3.currentVersion.id + "'",
  ).trim();
  check('S15b 版本状态直接断言：DEPRECATED', s15bVersionStatus === 'DEPRECATED', s15bVersionStatus);

  // ---- S16 delist vs publish 竞争压力：统一锁序下无死锁/无 500；同一 agent 行上
  // 两者的条件更新串行化——恰好一方成功（另一方 409，绝不互相覆盖）；
  // 安全收敛属性：publish 赢则管理员重试下架一次必成功，终态恒 DELISTED+版本弃用+能力关闭 ----
  for (let i = 0; i < 6; i++) {
    const a = await (
      await fetch(`${BASE}/agents`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ manifest: { ...exampleManifest, slug: `regression-stress-${stamp}-${i}` } }),
      })
    ).json();
    await fetch(`${BASE}/agent-versions/${a.currentVersion.id}/submit-review`, {
      method: 'POST',
      headers: H_AUTH,
    });
    const [pRes, dRes] = await Promise.all([
      fetch(`${BASE}/agent-versions/${a.currentVersion.id}/publish`, {
        method: 'POST',
        headers: H_AUTH,
      }).then(async (r) => ({ status: r.status, body: await r.json() })),
      fetch(`${BASE}/agents/${a.id}/delist`, { method: 'POST', headers: H_AUTH }).then(
        async (r) => ({ status: r.status, body: await r.json() }),
      ),
    ]);
    const no500 = pRes.status !== 500 && dRes.status !== 500;
    // publish 返回 201（创建语义）、delist 返回 200（状态迁移语义）：以 2xx 计成功
    const pOk = pRes.status >= 200 && pRes.status < 300;
    const dOk = dRes.status >= 200 && dRes.status < 300;
    const exactlyOneWin = pOk !== dOk;
    // 失败方必须 409 + 业务错误码（不得以任意非 2xx/非 500 充数）
    const loserIs409WithCode = (() => {
      const loser = pOk ? dRes : pRes;
      return loser.status === 409 && loser.body?.error?.code === 'INVALID_STATUS_TRANSITION';
    })();
    check(
      `S16#${i} 竞争无 500、恰好一方成功（另一方 409 + INVALID_STATUS_TRANSITION）`,
      no500 && exactlyOneWin && loserIs409WithCode,
      { p: pRes.status, d: dRes.status, dCode: dRes.body?.error?.code, pCode: pRes.body?.error?.code },
    );

    // 下架可收敛：若 publish 赢了本次竞争，管理员重试下架一次必须成功
    if (!dOk) {
      const dRetry = await fetch(`${BASE}/agents/${a.id}/delist`, { method: 'POST', headers: H_AUTH });
      check(`S16#${i} 下架重试收敛 200`, dRetry.status === 200, dRetry.status);
    }

    const finalAgent = await fetch(`${BASE}/agents/${a.id}`, { headers: H_AUTH }).then((r) => r.json());
    const consistent =
      finalAgent.moderationStatus === 'DELISTED' &&
      finalAgent.capabilities?.can_run === false &&
      finalAgent.capabilities?.can_run_owner === false &&
      finalAgent.currentVersion?.status === 'DEPRECATED';
    check(
      `S16#${i} 终态自洽：DELISTED + 版本弃用 + 能力关闭`,
      consistent,
      { cap: finalAgent.capabilities, v: finalAgent.currentVersion?.status },
    );
  }

  // ---- S16b 非法状态下架在事务前被拒（409）——注意：这是事务前拒绝（requireVersion
  // 之后的读时校验），不是"事务中途回滚"证据；中途回滚由 S17 用 catalog 栅栏 + 直接状态写入实证 ----
  const rb = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ manifest: { ...exampleManifest, slug: `regression-rollback-${stamp}` } }),
    })
  ).json();
  await fetch(`${BASE}/agent-versions/${rb.currentVersion.id}/submit-review`, {
    method: 'POST',
    headers: H_AUTH,
  });
  const rbBefore = await fetch(`${BASE}/agents/${rb.id}`, { headers: H_AUTH }).then((r) => r.json());
  const rbDelist = await fetch(`${BASE}/agents/${rb.id}/delist`, { method: 'POST', headers: H_AUTH });
  const rbDelistBody = await rbDelist.json();
  check(
    'S16b 对 IN_REVIEW 商品下架 409 + INVALID_STATUS_TRANSITION',
    rbDelist.status === 409 && rbDelistBody?.error?.code === 'INVALID_STATUS_TRANSITION',
    rbDelistBody,
  );
  const rbAfter = await fetch(`${BASE}/agents/${rb.id}`, { headers: H_AUTH }).then((r) => r.json());
  check(
    'S16b 失败后状态原样（无部分提交：商品 IN_REVIEW、版本 IN_REVIEW 不变）',
    rbAfter.moderationStatus === 'IN_REVIEW' &&
      rbBefore.moderationStatus === 'IN_REVIEW' &&
      rbAfter.currentVersion?.status === 'IN_REVIEW' &&
      rbAfter.currentVersion?.id === rbBefore.currentVersion?.id,
    { before: rbBefore.moderationStatus, after: rbAfter.moderationStatus },
  );

  // ---- S17 publish 事务中途回滚（catalog 栅栏 + 对抗性直接状态写入，确定性）----
  // 前置：v0.1.0 已发布（current_version_id = v0.1.0）→ 创建 v0.2.0 并提审（IN_REVIEW）。
  // 事务内 agent 更新（含 currentVersionId=v0.2.0 切换）已执行 → 栅栏窗口内直接改 v0.2.0 状态
  // 使 version 条件未命中 → 事务内抛错 → 整体回滚：
  // 断言（数据库直查）：current_version_id 仍为 v0.1.0（≠ v0.2.0，指针未切换）、
  // moderation_status 仍 PUBLISHED、v0.2.0 状态 = DEPRECATED（对抗写入保留）
  const s17 = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ manifest: { ...exampleManifest, slug: `regression-s17-${stamp}` } }),
    })
  ).json();
  const s17V1 = s17.currentVersion.id;
  await fetch(`${BASE}/agent-versions/${s17V1}/submit-review`, { method: 'POST', headers: H_AUTH });
  await fetch(`${BASE}/agent-versions/${s17V1}/publish`, { method: 'POST', headers: H_AUTH });
  const s17V2 = await (
    await fetch(`${BASE}/agents/${s17.id}/versions`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        version: '0.2.0',
        manifest: { ...exampleManifest, display_name: 'S17 v2', workflow: s17.currentVersion.manifestJson.workflow },
      }),
    })
  ).json();
  await fetch(`${BASE}/agent-versions/${s17V2.id}/submit-review`, { method: 'POST', headers: H_AUTH });

  const s17GateBase = countKind(catalogEvents1, 'publish-gate-reached');
  await rm(catalogGate1, { force: true });
  const s17PublishPromise = guarded(fetch(`${BASE}/agent-versions/${s17V2.id}/publish`, {
    method: 'POST',
    headers: H_AUTH,
  }));
  await waitForEvents(catalogEvents1, 'publish-gate-reached', s17GateBase + 1);
  // 对抗性写入（绕过应用层，直改本次 schema 中的 v0.2.0 状态）：
  await psqlSchema(
    schemaUrl,
    "UPDATE agent_versions SET status = 'DEPRECATED' WHERE id = '" + s17V2.id + "'",
  );
  await writeFile(catalogGate1, 'release');
  const s17Response = await s17PublishPromise;
  const s17Res = await s17Response.json();
  check(
    'S17 version 条件未命中 → publish 409 INVALID_STATUS_TRANSITION',
    s17Response.status === 409 && s17Res?.error?.code === 'INVALID_STATUS_TRANSITION',
    { status: s17Response.status, body: s17Res },
  );
  // 数据库直查（本次 schema）：指针未切换 + 商品仍 PUBLISHED + v0.2.0 保持 DEPRECATED
  const s17Db = psqlSchema(
    schemaUrl,
    "SELECT current_version_id, moderation_status FROM agents WHERE id = '" + s17.id + "'",
  ).trim();
  const [s17Cur, s17Mod] = s17Db.split('|').map((s) => s.trim());
  check(
    'S17 整体回滚：current_version_id 仍为 v0.1.0（≠ v0.2.0，指针未切换）',
    s17Cur === s17V1 && s17Cur !== s17V2.id,
    { current_version_id: s17Cur, v1: s17V1, v2: s17V2.id },
  );
  check('S17 商品状态仍 PUBLISHED（无部分提交）', s17Mod === 'PUBLISHED', s17Mod);
  const s17V2Status = psqlSchema(
    schemaUrl,
    "SELECT status FROM agent_versions WHERE id = '" + s17V2.id + "'",
  ).trim();
  check('S17 版本状态直接断言：v0.2.0 = DEPRECATED（对抗性写入保留，publish 未覆盖）', s17V2Status === 'DEPRECATED', s17V2Status);
  const s17V1Status = psqlSchema(
    schemaUrl,
    "SELECT status FROM agent_versions WHERE id = '" + s17V1 + "'",
  ).trim();
  check('S17 v0.1.0 状态直接断言：PUBLISHED（未受影响）', s17V1Status === 'PUBLISHED', s17V1Status);

  await writeFile(runTxGate1, 'release');
  console.log(`[session-1] failed=${failed}`);
});

// ===== 会话 2：注入确定性失败（取消 vs 失败终态竞争，含终态写入前窗口）=====
process.env.MOCK_CHAT_FAIL = '1';
const chatEvents2 = resolve(tmpdir(), `agenthub-chat-events-${randomUUID()}.log`);
process.env.MOCK_CHAT_EVENTS_FILE = chatEvents2;
const executorEvents2 = resolve(tmpdir(), `agenthub-executor-events-${randomUUID()}.log`);
process.env.MOCK_EXECUTOR_EVENTS_FILE = executorEvents2;
// 失败终态写入前屏障：默认放行（文件存在）。S10c 临时删除以保持"失败已产生、终态未写入"窗口
const failGate2 = resolve(tmpdir(), `agenthub-fail-gate-${randomUUID()}`);
process.env.MOCK_EXECUTOR_FAIL_GATE_FILE = failGate2;
await writeFile(failGate2, 'release');

await withSmokeApi(async (BASE) => {
  const stamp = Date.now();
  const { H, H_AUTH } = await registerAndLogin(
    BASE,
    `regression-fail-${stamp}@example.com`,
    'dev-password-123',
    'Regression Fail',
  );
  const agent = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ manifest: { ...exampleManifest, slug: `regression-fail-${stamp}` } }),
    })
  ).json();

  // S10a 失败路径证据：调用在途后确定性失败 → failed + PROVIDER_ERROR
  const s10aQueued = await (
    await fetch(`${BASE}/runs`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        agent_version_id: agent.currentVersion.id,
        input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
      }),
    })
  ).json();
  const s10a = await pollRun(BASE, H_AUTH, s10aQueued.id);
  check(
    'S10a 确定性失败 → failed + PROVIDER_ERROR',
    s10a?.status === 'failed' && s10a.errorCode === 'PROVIDER_ERROR',
    { status: s10a?.status, code: s10a?.errorCode },
  );

  // S10b 取消 vs 失败终态竞争：事件屏障（基线相对）确认适配器已进入失败调用即取消
  const s10bEnterBase = countKind(chatEvents2, 'enter');
  const s10bQueued = await (
    await fetch(`${BASE}/runs`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        agent_version_id: agent.currentVersion.id,
        input: { instrument: 'violin', student_level: 'beginner', available_minutes: 30 },
      }),
    })
  ).json();
  // 事件屏障超时即抛错中止本会话
  await waitForEvents(chatEvents2, 'enter', s10bEnterBase + 1);
  const s10bCancel = await fetch(`${BASE}/runs/${s10bQueued.id}/cancel`, {
    method: 'POST',
    headers: H_AUTH,
  });
  const s10bCancelled = await s10bCancel.json();
  check(
    'S10b 在途失败调用中取消 200 + cancelled（取消先于失败终态）',
    s10bCancel.status === 200 && s10bCancelled.status === 'cancelled',
    { status: s10bCancel.status, body: s10bCancelled },
  );
  const s10bFinal = await pollRun(BASE, H_AUTH, s10bQueued.id);
  check(
    'S10b 终态保持 cancelled（不被 failed 覆盖，无用量）',
    s10bFinal?.status === 'cancelled' &&
      s10bFinal.errorCode === null &&
      (s10bFinal.usageEvents ?? []).length === 0,
    { status: s10bFinal?.status, code: s10bFinal?.errorCode, usage: s10bFinal?.usageEvents?.length },
  );

  // S10c 取消 vs 失败竞争：catch 屏障保持"失败已产生、failed 终态未写入"窗口。
  // 验证路径（如实）：窗口内取消 → catch 释放后检测到 cancelled → 早退保持取消状态；
  // failed 条件迁移的 count=0 分支（取消落在检测与写入之间的微窗口）无法用此栅栏确定性触达，不作宣称。
  const s10cFailBase = countKind(chatEvents2, 'fail');
  const s10cCatchBase = countKind(executorEvents2, 'catch-entered');
  await rm(failGate2, { force: true });
  const s10cQueued = await (
    await fetch(`${BASE}/runs`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        agent_version_id: agent.currentVersion.id,
        input: { instrument: 'gate', student_level: 'beginner', available_minutes: 30 },
      }),
    })
  ).json();
  await waitForEvents(chatEvents2, 'fail', s10cFailBase + 1);
  await waitForEvents(executorEvents2, 'catch-entered', s10cCatchBase + 1);
  const s10cCancel = await fetch(`${BASE}/runs/${s10cQueued.id}/cancel`, {
    method: 'POST',
    headers: H_AUTH,
  });
  const s10cCancelled = await s10cCancel.json();
  check(
    'S10c catch 窗口内取消 200 + cancelled（早退保持取消，failed 未写入）',
    s10cCancel.status === 200 && s10cCancelled.status === 'cancelled',
    { status: s10cCancel.status, body: s10cCancelled },
  );
  await writeFile(failGate2, 'release');
  const s10cFinal = await pollRun(BASE, H_AUTH, s10cQueued.id);
  check(
    'S10c 放行后终态保持 cancelled（errorCode 为空，failed 未写入）',
    s10cFinal?.status === 'cancelled' &&
      s10cFinal.errorCode === null &&
      (s10cFinal.usageEvents ?? []).length === 0,
    { status: s10cFinal?.status, code: s10cFinal?.errorCode, usage: s10cFinal?.usageEvents?.length },
  );

  console.log(`[session-2] failed=${failed}`);
});

// ===== 会话 3：启动阶段可控失败（202 已返回后的启动错误不再遗留 queued 僵尸）=====
delete process.env.MOCK_CHAT_FAIL;
process.env.MOCK_EXECUTOR_FAIL_STARTUP = '1';
await withSmokeApi(async (BASE) => {
  const stamp = Date.now();
  const { H, H_AUTH } = await registerAndLogin(
    BASE,
    `regression-startup-${stamp}@example.com`,
    'dev-password-123',
    'Regression Startup',
  );
  const agent = await (
    await fetch(`${BASE}/agents`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ manifest: { ...exampleManifest, slug: `regression-startup-${stamp}` } }),
    })
  ).json();

  const s12Queued = await (
    await fetch(`${BASE}/runs`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        agent_version_id: agent.currentVersion.id,
        input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 },
      }),
    })
  ).json();
  const s12 = await pollRun(BASE, H_AUTH, s12Queued.id);
  check(
    'S12 启动阶段可控失败 → failed + INTERNAL（无 queued 僵尸）',
    s12?.status === 'failed' && s12.errorCode === 'INTERNAL' && (s12.errorMessage ?? '').includes('injected'),
    { status: s12?.status, code: s12?.errorCode, msg: s12?.errorMessage },
  );
  check('S12 启动失败未发起任何模型调用（无用量）', (s12?.usageEvents ?? []).length === 0, s12?.usageEvents);

  console.log(`[session-3] failed=${failed}`);
});

// 清理本次测试的栅栏与事件文件
await rm(gateFile, { force: true });
await rm(successGate1, { force: true });
await rm(failGate2, { force: true });
await rm(chatEvents1, { force: true });
await rm(chatEvents2, { force: true });
await rm(executorEvents1, { force: true });
await rm(executorEvents2, { force: true });
await rm(catalogGate1, { force: true });
await rm(catalogEvents1, { force: true });
await rm(delistGate1, { force: true });
await rm(runTxGate1, { force: true });

console.log(failed ? `\n回归未通过：${failed} 项失败` : '\n回归全部通过');
process.exitCode = failed ? 1 : 0;
