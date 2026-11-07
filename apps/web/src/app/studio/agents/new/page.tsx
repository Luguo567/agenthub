'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch, HttpError, getToken } from '@/lib/api';

const EXAMPLE_MANIFEST = `{
  "schema_version": "agenthub.manifest.v1",
  "slug": "music-teacher-weekly-practice",
  "display_name": "Weekly Practice Plan Assistant",
  "artifact_type": "DECLARATIVE_WORKFLOW",
  "summary": "为音乐教师生成一周练习计划和反馈模板",
  "task_categories": ["education", "music", "planning"],
  "inputs": [
    { "name": "student_level", "type": "string", "required": true },
    { "name": "instrument", "type": "string", "required": true },
    { "name": "available_minutes", "type": "integer", "required": true }
  ],
  "outputs": [
    { "name": "practice_plan", "type": "markdown", "required": true }
  ],
  "model_compatibility": [
    { "provider": "glm", "models": ["glm-5.3-flash"], "status": "declared" }
  ],
  "runtime": { "kind": "agenthub_hosted", "network": "allowlisted" },
  "license": {
    "mode": "personal_modification",
    "can_download": true,
    "can_modify": true,
    "can_commercialize_output": "creator_defined"
  },
  "pricing": { "mode": "free" },
  "demo": { "safe_inputs_only": true },
  "risk": {
    "data_sensitivity": "low",
    "financial_or_medical_advice": false,
    "requires_human_review": true
  }
}`;

interface CreatedAgent {
  id: string;
  slug: string;
  currentVersion?: { id: string } | null;
}

export default function NewAgentPage() {
  const router = useRouter();
  const [manifestText, setManifestText] = useState(EXAMPLE_MANIFEST);
  const [visibility, setVisibility] = useState('PRIVATE');
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const [created, setCreated] = useState<CreatedAgent | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [authed, setAuthed] = useState(false);

  // 登录守卫放 effect 里，避免 SSR 预渲染期访问浏览器 API
  useEffect(() => {
    if (!getToken()) router.replace('/login');
    else setAuthed(true);
  }, [router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setIssues([]);
    let manifest: unknown;
    try {
      manifest = JSON.parse(manifestText);
    } catch {
      setError('Manifest 不是合法 JSON');
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<CreatedAgent>('/agents', { body: { manifest, visibility } });
      setCreated(res);
    } catch (err) {
      if (err instanceof HttpError) {
        setError(err.body.error.message);
        setIssues(err.issues);
      } else {
        setError(String(err));
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitReview() {
    if (!created?.currentVersion?.id) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/agent-versions/${created.currentVersion.id}/submit-review`, { body: {} });
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof HttpError ? err.body.error.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!authed) {
    return <p className="text-gray-500">检查登录状态…</p>;
  }

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-xl font-bold">创建商品</h1>
      <p className="mt-1 text-sm text-gray-500">
        填写 Manifest（JSON）。校验失败会返回逐字段错误，修正后重试。
      </p>

      <form onSubmit={submit} className="mt-6 space-y-3">
        <div className="flex items-center gap-3 text-sm">
          <label htmlFor="visibility" className="text-gray-600">
            可见性
          </label>
          <select
            id="visibility"
            value={visibility}
            onChange={(e) => setVisibility(e.target.value)}
            className="rounded border border-gray-300 px-2 py-1.5"
          >
            <option value="PRIVATE">PRIVATE（仅自己可见）</option>
            <option value="UNLISTED">UNLISTED（有链接可见）</option>
            <option value="PUBLIC">PUBLIC（可被搜索）</option>
          </select>
        </div>
        <textarea
          value={manifestText}
          onChange={(e) => setManifestText(e.target.value)}
          rows={24}
          spellCheck={false}
          className="w-full rounded-xl border border-gray-300 p-4 font-mono text-xs"
        />
        {error && <p className="text-sm text-red-600">{error}</p>}
        {issues.length > 0 && (
          <ul className="rounded-lg bg-red-50 p-3 text-xs text-red-700">
            {issues.map((i, idx) => (
              <li key={idx}>
                <span className="font-mono">{i.path}</span>: {i.message}
              </li>
            ))}
          </ul>
        )}
        {!created ? (
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-gray-900 px-6 py-2.5 text-white hover:bg-gray-700 disabled:opacity-50"
          >
            {busy ? '提交中…' : '创建草稿（0.1.0）'}
          </button>
        ) : (
          <div className="rounded-xl border bg-white p-4">
            <p className="text-sm">
              已创建草稿 <span className="font-semibold">{created.slug}</span>
              {submitted ? '，已提交审核' : '。'}
            </p>
            <div className="mt-3 flex gap-2">
              {!submitted && (
                <button
                  type="button"
                  onClick={submitReview}
                  disabled={busy}
                  className="rounded-lg bg-gray-900 px-4 py-2 text-sm text-white hover:bg-gray-700 disabled:opacity-50"
                >
                  提交审核
                </button>
              )}
              <button
                type="button"
                onClick={() => router.push('/studio')}
                className="rounded-lg border px-4 py-2 text-sm"
              >
                返回工作台
              </button>
              <Link
                href={`/agents/${created.slug}`}
                className="rounded-lg border px-4 py-2 text-sm text-gray-600"
              >
                查看详情页
              </Link>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
