'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '@/lib/api';

interface SearchItem {
  id: string;
  slug: string;
  title: string;
  summary: string;
  artifact_type: string;
  creator: string;
  task_categories: string[];
  model_compatibility: { provider: string; model: string; status: string }[];
  can_download: boolean;
  can_modify: boolean;
  pricing_mode: string;
  runtime_kind: string;
  can_install: boolean;
  data_sensitivity: string;
  published_at: string;
  last_verified_at: string | null;
  unverified_claims: { provider: string; model: string }[];
  match_reasons: string[];
}

const ARTIFACT_TYPES = ['DECLARATIVE_WORKFLOW', 'PROMPT_PACKAGE', 'HOSTED_AGENT', 'SKILL_PACKAGE', 'MCP_TOOL'];
const LICENSE_MODES = ['view_only', 'hosted_use', 'personal_modification', 'commercial_use', 'custom_license'];
const PRICING_MODES = ['free', 'one_time', 'per_run', 'subscription', 'contact'];

function StatusBadge({ status }: { status: string }) {
  if (status === 'declared') {
    return <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">创作者声明 · 未验证</span>;
  }
  if (status === 'deprecated') {
    return <span className="rounded bg-red-50 px-1.5 py-0.5 text-xs text-red-600">已弃用</span>;
  }
  return <span className="rounded bg-green-50 px-1.5 py-0.5 text-xs text-green-700">平台验证</span>;
}

export default function SearchClient({ initialQ }: { initialQ: string }) {
  const [q, setQ] = useState(initialQ);
  const [artifactType, setArtifactType] = useState('');
  const [license, setLicense] = useState('');
  const [pricing, setPricing] = useState('');
  const [canModify, setCanModify] = useState(false);
  const [items, setItems] = useState<SearchItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const run = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (artifactType) params.set('artifact_type', artifactType);
      if (license) params.set('license', license);
      if (pricing) params.set('pricing', pricing);
      if (canModify) params.set('can_modify', 'true');
      const res = await apiFetch<{ total: number; items: SearchItem[] }>(
        `/search/agents?${params.toString()}`,
      );
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : '搜索失败');
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [q, artifactType, license, pricing, canModify]);

  useEffect(() => {
    void run();
  }, [run]);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && run()}
          placeholder="描述你的任务…"
          className="min-w-64 flex-1 rounded-lg border border-gray-300 px-4 py-2 outline-none focus:border-gray-900"
        />
        <button onClick={run} className="rounded-lg bg-gray-900 px-5 py-2 text-white hover:bg-gray-700">
          搜索
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-gray-600">
        <select value={artifactType} onChange={(e) => setArtifactType(e.target.value)} className="rounded border border-gray-300 px-2 py-1.5">
          <option value="">全部类型</option>
          {ARTIFACT_TYPES.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <select value={license} onChange={(e) => setLicense(e.target.value)} className="rounded border border-gray-300 px-2 py-1.5">
          <option value="">全部许可</option>
          {LICENSE_MODES.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <select value={pricing} onChange={(e) => setPricing(e.target.value)} className="rounded border border-gray-300 px-2 py-1.5">
          <option value="">全部价格</option>
          {PRICING_MODES.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={canModify} onChange={(e) => setCanModify(e.target.checked)} />
          允许修改
        </label>
      </div>

      <p className="mt-6 text-sm text-gray-500">
        {loading ? '搜索中…' : `共 ${total} 个结果`}
      </p>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}

      <div className="mt-4 space-y-4">
        {items?.map((item) => (
          <Link
            key={item.id}
            href={`/agents/${item.slug}`}
            className="block rounded-xl border bg-white p-5 hover:border-gray-400"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-semibold">{item.title}</h3>
                <p className="text-xs text-gray-500">
                  {item.creator} · {item.artifact_type}
                </p>
              </div>
              <span className="rounded bg-gray-100 px-2 py-1 text-xs text-gray-700">{item.pricing_mode}</span>
            </div>
            <p className="mt-2 text-sm text-gray-700">{item.summary}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {item.model_compatibility.map((c, i) => (
                <span key={i} className="flex items-center gap-1 text-xs text-gray-600">
                  {c.provider}/{c.model}
                  <StatusBadge status={c.status} />
                </span>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-gray-500">
              {item.match_reasons.length > 0 && <span>匹配：{item.match_reasons.join('、')}</span>}
              {item.unverified_claims.length > 0 && (
                <span className="text-amber-600">未验证声明 {item.unverified_claims.length} 条</span>
              )}
              {!item.last_verified_at && <span>暂无平台验证记录</span>}
              {item.can_modify && <span>可修改</span>}
              {item.can_download && <span>可下载</span>}
              {item.can_install && <span className="text-green-700">支持一键安装</span>}
            </div>
          </Link>
        ))}
        {items && items.length === 0 && !loading && (
          <p className="rounded-xl border border-dashed p-10 text-center text-gray-500">
            没有匹配的已发布商品——试试更宽泛的关键词，或去掉筛选条件。
          </p>
        )}
      </div>
    </div>
  );
}
