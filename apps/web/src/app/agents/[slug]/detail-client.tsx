'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch, HttpError } from '@/lib/api';

interface Manifest {
  display_name: string;
  summary: string;
  task_categories: string[];
  inputs: { name: string; type: string; required: boolean; description?: string }[];
  outputs: { name: string; type: string; required: boolean; description?: string }[];
  runtime?: {
    kind: string;
    network: string;
    environment?: {
      variables: { name: string; required: boolean; secret: boolean; description?: string }[];
      setup?: string;
    };
  };
  dependencies?: {
    dependency_type: string;
    name: string;
    version_constraint?: string;
    required_scope?: string;
    notes?: string;
  }[];
  pricing: { mode: string; currency?: string };
  risk: { data_sensitivity: string; financial_or_medical_advice: boolean; requires_human_review: boolean };
  demo: { safe_inputs_only: boolean };
}

interface DetailAgent {
  id: string;
  slug: string;
  title: string;
  summary: string;
  artifactType: string;
  visibility: string;
  moderationStatus: string;
  owner: { displayName: string };
  createdAt: string;
  /** 服务端给出的可用性（规格 §3/§7）；can_run_owner=属主可试运行草稿（非属主恒 false） */
  capabilities: {
    can_run: boolean;
    can_run_owner: boolean;
    can_download: boolean;
    can_modify: boolean;
    can_install: boolean;
  };
  versions: { id: string; version: string; status: string; releaseNotes?: string; createdAt: string; publishedAt?: string }[];
  currentVersion: {
    id: string;
    version: string;
    /** 公共视图为白名单子集；属主视图为完整 Manifest */
    manifest: Manifest;
    license: {
      mode: string;
      canDownload: boolean;
      canModify: boolean;
      canExport: boolean;
      canCommercializeOutput: string;
      termsMarkdown?: string;
    } | null;
    compatibilityClaims: { provider: string; model: string; status: string; testedAt?: string; failureNotes?: string }[];
    dependencies: {
      dependencyType: string;
      name: string;
      versionConstraint?: string | null;
      requiredScope?: string | null;
      allowlisted: boolean;
      notes?: string | null;
    }[];
    demos: { id: string; inputSchema: unknown; safeInputJson: unknown; outputJson?: unknown; status: string }[];
  } | null;
}

interface AgentPackageResponse {
  package_version: string;
  integrity: { manifest_sha256: string };
}

function CompatibilityBadge({ status }: { status: string }) {
  if (status === 'declared') {
    return <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">创作者声明 · 未验证</span>;
  }
  if (status === 'deprecated') {
    return <span className="rounded bg-red-50 px-1.5 py-0.5 text-xs text-red-600">已弃用</span>;
  }
  return <span className="rounded bg-green-50 px-1.5 py-0.5 text-xs text-green-700">平台验证</span>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function DistributionPanel({ agent }: { agent: DetailAgent }) {
  const router = useRouter();
  const manifest = agent.currentVersion?.manifest;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function install() {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const result = await apiFetch<{ already_installed: boolean }>(`/agents/${agent.id}/install`, {
        method: 'POST',
        body: {},
      });
      setMessage(result.already_installed ? '这个 Agent 已经在你的工作台中。' : '已安装到你的工作台，可以直接试运行。');
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        router.push('/login');
        return;
      }
      setError(err instanceof HttpError ? err.body.error.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const pkg = await apiFetch<AgentPackageResponse>(`/agents/${agent.id}/download`);
      const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${agent.slug}-${agent.currentVersion?.version ?? 'latest'}.agenthub.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setMessage('配置包已下载，请在安装前核对版本和校验值。');
    } catch (err) {
      setError(err instanceof HttpError ? err.body.error.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function copyShareLink() {
    setError(null);
    try {
      await navigator.clipboard.writeText(window.location.href);
      setMessage('分享链接已复制，可以发给学生、同事或客户。');
    } catch {
      setError('浏览器未允许访问剪贴板，请直接复制当前页面地址。');
    }
  }

  if (!manifest) return null;
  const hosted = manifest.runtime?.kind === 'agenthub_hosted';

  return (
    <section className="mt-6 rounded-xl border bg-white p-4">
      <div className="flex flex-wrap items-center gap-3">
        {agent.capabilities.can_install && hosted ? (
          <button
            type="button"
            onClick={install}
            disabled={busy}
            className="rounded-lg bg-gray-900 px-4 py-2 text-sm text-white hover:bg-gray-700 disabled:opacity-50"
          >
            {busy ? '处理中…' : '一键安装到工作台'}
          </button>
        ) : (
          <span className="rounded-lg border px-4 py-2 text-sm text-gray-500">
            桌面安装器待签名
          </span>
        )}
        {agent.capabilities.can_download && (
          <button
            type="button"
            onClick={download}
            disabled={busy}
            className="rounded-lg border px-4 py-2 text-sm hover:border-gray-500 disabled:opacity-50"
          >
            下载配置包
          </button>
        )}
        <button
          type="button"
          onClick={copyShareLink}
          className="rounded-lg border px-4 py-2 text-sm hover:border-gray-500"
        >
          复制分享链接
        </button>
        {!agent.capabilities.can_download && (
          <span className="text-xs text-gray-500">当前许可不允许下载</span>
        )}
      </div>
      {message && <p className="mt-3 text-sm text-green-700">{message}</p>}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      <p className="mt-3 text-xs text-gray-500">
        托管安装只保存版本引用，不会在你的电脑上静默执行未知代码。
      </p>
    </section>
  );
}

/** 免费商品的试运行面板：按 manifest.inputs 动态生成表单 */
function TrialPanel({ agent }: { agent: DetailAgent }) {
  const router = useRouter();
  // 公共视图为白名单子集、属主视图为完整 Manifest——两者都包含 inputs/pricing，试运行够用
  const manifest = agent.currentVersion?.manifest;
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // can_run：已发布版本对所有人可运行（弃用后自动关闭）；
  // can_run_owner：属主可试运行自己的草稿——由服务端按视图判定，非属主恒为 false
  const isOwnerDraft =
    agent.capabilities?.can_run_owner === true && agent.capabilities?.can_run !== true;
  const canTrial =
    (agent.capabilities?.can_run === true || agent.capabilities?.can_run_owner === true) &&
    manifest?.pricing?.mode === 'free';
  if (!canTrial || !manifest) return null;

  async function run() {
    if (!manifest) return; // 提升的函数声明不继承外层窄化，独立守卫
    setBusy(true);
    setError(null);
    setFieldErrors({});
    // json 类型字段：前端 JSON.parse 后再提交。此前直接发字符串，后端必拒（前后端不一致，已修复）
    const input: Record<string, unknown> = {};
    for (const f of manifest.inputs) {
      const raw = values[f.name];
      if (f.type === 'json') {
        const text = typeof raw === 'string' ? raw.trim() : '';
        if (!text) {
          if (f.required) {
            setFieldErrors({ [f.name]: '必填字段' });
            setBusy(false);
            return;
          }
          continue;
        }
        try {
          input[f.name] = JSON.parse(text);
        } catch {
          setFieldErrors({ [f.name]: '不是合法 JSON' });
          setBusy(false);
          return;
        }
        continue;
      }
      if (raw === undefined || raw === '') continue;
      input[f.name] = raw;
    }
    try {
      const res = await apiFetch<{ id: string }>('/runs', {
        body: { agent_version_id: agent.currentVersion?.id, input },
      });
      router.push(`/run/${res.id}`);
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status === 401) setError('请先登录再试运行。');
        else if (err.status === 402) setError('该商品非免费，购买功能上线后开放运行。');
        else setError(err.body.error.message);
      } else {
        setError(String(err));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title={isOwnerDraft ? '试运行（属主预览 · 仅自己可见）' : '试运行（免费）'}>
      <div className="space-y-3 rounded-xl border bg-white p-4">
        {manifest.inputs.map((f) => {
          const v = values[f.name];
          if (f.type === 'boolean') {
            return (
              <label key={f.name} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={v === true}
                  onChange={(e) => setValues({ ...values, [f.name]: e.target.checked })}
                />
                <span className="font-mono text-xs">{f.name}</span>
                {f.required && <span className="text-xs text-red-500">*</span>}
              </label>
            );
          }
          const common =
            'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-gray-900';
          if (f.type === 'json') {
            return (
              <div key={f.name}>
                <label className="mb-1 block text-xs text-gray-600">
                  <span className="font-mono">{f.name}</span>
                  <span className="ml-1 text-gray-400">(json 对象或数组)</span>
                  {f.required && <span className="ml-1 text-red-500">*</span>}
                </label>
                <textarea
                  className={`${common} font-mono`}
                  rows={4}
                  spellCheck={false}
                  placeholder='{"key": "value"}'
                  value={(v as string) ?? ''}
                  onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                />
                {fieldErrors[f.name] && (
                  <p className="mt-1 text-xs text-red-600">{fieldErrors[f.name]}</p>
                )}
              </div>
            );
          }
          return (
            <div key={f.name}>
              <label className="mb-1 block text-xs text-gray-600">
                <span className="font-mono">{f.name}</span>
                <span className="ml-1 text-gray-400">({f.type})</span>
                {f.required && <span className="ml-1 text-red-500">*</span>}
              </label>
              {f.type === 'markdown' || (f.type === 'string' && typeof v === 'string' && v.length > 60) ? (
                <textarea
                  className={common}
                  rows={3}
                  maxLength={20000}
                  value={(v as string) ?? ''}
                  onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                />
              ) : (
                <input
                  className={common}
                  type={f.type === 'integer' || f.type === 'number' ? 'number' : 'text'}
                  maxLength={f.type === 'string' ? 20000 : undefined}
                  value={(v as string) ?? ''}
                  onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                />
              )}
            </div>
          );
        })}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={run}
            disabled={busy}
            className="rounded-lg bg-gray-900 px-5 py-2 text-sm text-white hover:bg-gray-700 disabled:opacity-50"
          >
            {busy ? '运行中…' : '运行'}
          </button>
        </div>
      </div>
    </Section>
  );
}

export default function DetailClient({ slug }: { slug: string }) {
  const [agent, setAgent] = useState<DetailAgent | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<DetailAgent>(`/agents/by-slug/${encodeURIComponent(slug)}`)
      .then((res) => !cancelled && setAgent(res))
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof HttpError && err.status === 404) {
          setError('商品不存在或尚未发布。');
        } else {
          setError(err instanceof Error ? err.message : '加载失败');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  if (error) return <p className="rounded-xl border border-dashed p-10 text-center text-gray-500">{error}</p>;
  if (!agent) return <p className="text-gray-500">加载中…</p>;

  const manifest = agent.currentVersion?.manifest;
  const license = agent.currentVersion?.license;
  const claims = agent.currentVersion?.compatibilityClaims ?? [];
  const demos = agent.currentVersion?.demos ?? [];
  const risk = manifest?.risk;

  return (
    <article>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">{agent.title}</h1>
          <p className="mt-1 text-sm text-gray-500">
            {agent.owner.displayName} · {agent.artifactType} · v{agent.currentVersion?.version}
          </p>
        </div>
        <div className="flex gap-2 text-xs">
          <span className="rounded bg-blue-50 px-2 py-1 text-blue-700">{agent.moderationStatus}</span>
          {risk?.requires_human_review && (
            <span className="rounded bg-amber-50 px-2 py-1 text-amber-700">需人工复核</span>
          )}
        </div>
      </div>
      <p className="mt-3 text-gray-700">{agent.summary}</p>
      {manifest?.task_categories?.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {manifest.task_categories.map((c) => (
            <span key={c} className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs text-gray-600">
              {c}
            </span>
          ))}
        </div>
      ) : null}

      <DistributionPanel agent={agent} />

      <TrialPanel agent={agent} />

      <Section title="实际功能">
        <div className="rounded-xl border bg-white p-4 text-sm">
          <p className="text-gray-700">{manifest?.summary ?? agent.summary}</p>
          {manifest?.task_categories?.length ? (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {manifest.task_categories.map((category) => (
                <span key={category} className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs text-gray-600">
                  {category}
                </span>
              ))}
            </div>
          ) : null}
          <p className="mt-3 text-xs text-gray-500">
            功能边界由下面的输入、输出和安全演示共同定义；实际输出仍应经过人工复核。
          </p>
        </div>
      </Section>

      <Section title="输入">
        <table className="w-full text-sm">
          <thead className="text-left text-gray-500">
            <tr>
              <th className="py-1.5">名称</th>
              <th>类型</th>
              <th>必填</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            {manifest?.inputs.map((f) => (
              <tr key={f.name} className="border-t">
                <td className="py-1.5 font-mono text-xs">{f.name}</td>
                <td>{f.type}</td>
                <td>{f.required ? '是' : '否'}</td>
                <td className="text-gray-600">{f.description ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="输出">
        <table className="w-full text-sm">
          <thead className="text-left text-gray-500">
            <tr>
              <th className="py-1.5">名称</th>
              <th>类型</th>
              <th>必填</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            {manifest?.outputs.map((f) => (
              <tr key={f.name} className="border-t">
                <td className="py-1.5 font-mono text-xs">{f.name}</td>
                <td>{f.type}</td>
                <td>{f.required ? '是' : '否'}</td>
                <td className="text-gray-600">{f.description ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="模型兼容性">
        {claims.length === 0 ? (
          <p className="text-sm text-gray-500">未声明任何模型兼容性。</p>
        ) : (
          <ul className="space-y-1.5 text-sm">
            {claims.map((c, i) => (
              <li key={i} className="flex items-center gap-2">
                <span className="font-mono text-xs">
                  {c.provider}/{c.model}
                </span>
                <CompatibilityBadge status={c.status} />
                {c.failureNotes && <span className="text-xs text-red-600">{c.failureNotes}</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-gray-400">
          「创作者声明」未经平台测试；「平台验证」表示平台用固定测试集完成过验证。
        </p>
      </Section>

      <Section title="运行环境与配置">
        <div className="rounded-xl border bg-white p-4 text-sm">
          <div className="flex flex-wrap gap-4 text-gray-700">
            <span>运行方式：{manifest?.runtime?.kind ?? '未声明'}</span>
            <span>网络策略：{manifest?.runtime?.network ?? '未声明'}</span>
          </div>
          {manifest?.runtime?.environment?.variables?.length ? (
            <div className="mt-4">
              <p className="mb-2 text-xs font-semibold text-gray-500">所需配置（仅元数据）</p>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-left text-gray-500">
                    <tr>
                      <th className="py-1.5">变量名</th>
                      <th>必填</th>
                      <th>敏感值</th>
                      <th>用途</th>
                    </tr>
                  </thead>
                  <tbody>
                    {manifest.runtime.environment.variables.map((variable) => (
                      <tr key={variable.name} className="border-t">
                        <td className="py-1.5 font-mono">{variable.name}</td>
                        <td>{variable.required ? '是' : '否'}</td>
                        <td>{variable.secret ? '是' : '否'}</td>
                        <td className="text-gray-600">{variable.description ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-xs text-gray-500">该商品没有声明额外环境变量。</p>
          )}
          {agent.currentVersion?.dependencies?.length ? (
            <div className="mt-4">
              <p className="mb-2 text-xs font-semibold text-gray-500">依赖</p>
              <ul className="space-y-1 text-xs text-gray-600">
                {agent.currentVersion.dependencies.map((dependency, index) => (
                  <li key={`${dependency.name}-${index}`}>
                    <span className="font-mono">{dependency.name}</span>
                    {dependency.versionConstraint ? ` ${dependency.versionConstraint}` : ''}
                    {dependency.requiredScope ? ` · 权限：${dependency.requiredScope}` : ''}
                    <span className="ml-2 text-amber-600">平台审核状态：{dependency.allowlisted ? '已允许' : '待审核'}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </Section>

      <Section title="许可证与价格">
        {license ? (
          <div className="rounded-xl border bg-white p-4 text-sm">
            <p>
              许可模式：<span className="font-semibold">{license.mode}</span>
              <span className="ml-4">价格模式：{manifest?.pricing?.mode ?? '未知'}</span>
            </p>
            <p className="mt-2 flex flex-wrap gap-3 text-gray-600">
              {license.canDownload && <span>可下载</span>}
              {license.canModify && <span>可修改</span>}
              {license.canExport && <span>可导出</span>}
              <span>商用输出：{license.canCommercializeOutput}</span>
            </p>
            {risk?.financial_or_medical_advice && (
              <p className="mt-2 rounded bg-amber-50 p-2 text-xs text-amber-700">
                该商品输出涉及金融/医疗建议，使用前请咨询专业人士。
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-gray-500">未设置许可证。</p>
        )}
      </Section>

      {demos.length > 0 && (
        <Section title="演示（安全样例）">
          <div className="space-y-3">
            {demos.map((d) => (
              <div key={d.id} className="rounded-xl border bg-white p-4">
                <p className="mb-1 text-xs font-semibold text-gray-500">示例输入</p>
                <pre className="overflow-x-auto rounded bg-gray-50 p-3 text-xs">
                  {JSON.stringify(d.safeInputJson, null, 2)}
                </pre>
                {d.outputJson ? (
                  <>
                    <p className="mb-1 mt-2 text-xs font-semibold text-gray-500">示例输出</p>
                    <pre className="overflow-x-auto rounded bg-gray-50 p-3 text-xs">
                      {JSON.stringify(d.outputJson, null, 2)}
                    </pre>
                  </>
                ) : null}
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section title="版本历史">
        <table className="w-full text-sm">
          <thead className="text-left text-gray-500">
            <tr>
              <th className="py-1.5">版本</th>
              <th>状态</th>
              <th>发布时间</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            {agent.versions.map((v) => (
              <tr key={v.id} className="border-t">
                <td className="py-1.5 font-mono text-xs">{v.version}</td>
                <td>{v.status}</td>
                <td>{v.publishedAt ? new Date(v.publishedAt).toLocaleString('zh-CN') : '—'}</td>
                <td className="text-gray-600">{v.releaseNotes ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </article>
  );
}
