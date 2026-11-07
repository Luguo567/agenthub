'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch, getToken } from '@/lib/api';

interface MyAgent {
  id: string;
  slug: string;
  title: string;
  artifactType: string;
  visibility: string;
  moderationStatus: string;
  updatedAt: string;
  currentVersion: { version: string; status: string } | null;
}

const STATUS_STYLE: Record<string, string> = {
  DRAFT: 'bg-gray-100 text-gray-600',
  IN_REVIEW: 'bg-blue-50 text-blue-700',
  PUBLISHED: 'bg-green-50 text-green-700',
  REJECTED: 'bg-red-50 text-red-600',
  DELISTED: 'bg-gray-100 text-gray-400',
};

export default function StudioPage() {
  const router = useRouter();
  const [agents, setAgents] = useState<MyAgent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!getToken()) {
      router.replace('/login');
      return;
    }
    apiFetch<MyAgent[]>('/studio/agents')
      .then(setAgents)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : '加载失败'));
  }, [router]);

  if (error) return <p className="text-sm text-red-600">{error}（请先登录）</p>;

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">创作者工作台</h1>
        <Link href="/studio/agents/new" className="rounded-lg bg-gray-900 px-4 py-2 text-sm text-white hover:bg-gray-700">
          + 创建商品
        </Link>
      </div>

      <div className="mt-6 overflow-x-auto rounded-xl border bg-white">
        <table className="w-full text-sm">
          <thead className="text-left text-gray-500">
            <tr>
              <th className="px-4 py-3">名称</th>
              <th>类型</th>
              <th>可见性</th>
              <th>审核状态</th>
              <th>当前版本</th>
              <th>更新时间</th>
            </tr>
          </thead>
          <tbody>
            {agents?.map((a) => (
              <tr key={a.id} className="border-t hover:bg-gray-50">
                <td className="px-4 py-3">
                  <Link href={`/agents/${a.slug}`} className="font-medium hover:underline">
                    {a.title}
                  </Link>
                  <span className="ml-2 text-xs text-gray-400">{a.slug}</span>
                </td>
                <td>{a.artifactType}</td>
                <td>{a.visibility}</td>
                <td>
                  <span className={`rounded px-2 py-0.5 text-xs ${STATUS_STYLE[a.moderationStatus] ?? ''}`}>
                    {a.moderationStatus}
                  </span>
                </td>
                <td>
                  {a.currentVersion ? `v${a.currentVersion.version} · ${a.currentVersion.status}` : '—'}
                </td>
                <td className="text-gray-500">{new Date(a.updatedAt).toLocaleString('zh-CN')}</td>
              </tr>
            ))}
            {agents && agents.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-gray-500">
                  还没有商品——点右上角创建第一个。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
