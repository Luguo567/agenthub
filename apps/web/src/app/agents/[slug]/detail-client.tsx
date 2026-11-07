'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch, HttpError, getToken } from '@/lib/api';

interface Manifest {
  display_name: string;
  summary: string;
  task_categories: string[];
  inputs: { name: string; type: string; required: boolean; description?: string }[];
  outputs: { name: string; type: string; required: boolean; description?: string }[];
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
  /** 服务端给出的可用性（规格 §3/§7） */
  capabilities: { can_run: boolean; can_download: boolean; can_modify: boolean };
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
    demos: { id: string; inputSchema: unknown; safeInputJson: unknown; outputJson?: unknown; status: string }[];
  } | null;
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

/** 免费商品的试运行面板：按 manifest.inputs 动态生成表单 */
function TrialPanel({ agent }: { agent: DetailAgent }) {
  const router = useRouter();
  // 公共视图为白名单子集、属主视图为完整 Manifest——两者都包含 inputs/pricing，试运行够用
  const manifest = agent.currentVersion?.manifest;
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // can_run 由服务端给出（当前公开版本处于 PUBLISHED 才可运行，弃用后自动关闭）
  const canTrial = agent.capabilities?.can_run === true && manifest?.pricing?.mode === 'free';
  if (!canTrial || !manifest) return null;

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ id: string }>('/runs', {
        body: { agent_version_id: agent.currentVersion?.id, input: values },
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
    <Section title="试运行（免费）">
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
                  value={(v as string) ?? ''}
                  onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                />
              ) : (
                <input
                  className={common}
                  type={f.type === 'integer' || f.type === 'number' ? 'number' : 'text'}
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
          {!getToken() && (
            <span className="text-xs text-gray-500">
              未登录——<a href="/login" className="underline">先登录</a>后可运行。
            </span>
          )}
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

      <TrialPanel agent={agent} />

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
