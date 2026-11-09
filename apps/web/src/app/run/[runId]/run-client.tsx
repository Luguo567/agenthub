'use client';

import { useEffect, useState } from 'react';
import { apiFetch, HttpError } from '@/lib/api';

interface UsageEvent {
  id: string;
  stepName?: string;
  provider: string;
  model: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  durationMs: number;
}

interface Run {
  id: string;
  status: string;
  inputJson: Record<string, unknown>;
  outputJson: Record<string, string> | null;
  errorCode?: string;
  errorMessage?: string;
  traceId?: string;
  startedAt?: string;
  finishedAt?: string;
  usageEvents: UsageEvent[];
}

const STATUS_STYLE: Record<string, string> = {
  queued: 'bg-gray-100 text-gray-600',
  running: 'bg-blue-50 text-blue-700',
  succeeded: 'bg-green-50 text-green-700',
  failed: 'bg-red-50 text-red-600',
  cancelled: 'bg-gray-100 text-gray-400',
};

export default function RunClient({ runId }: { runId: string }) {
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      try {
        const res = await apiFetch<Run>(`/runs/${runId}`);
        if (stopped) return;
        setRun(res);
        if (res.status === 'queued' || res.status === 'running') {
          timer = setTimeout(poll, 2000);
        }
      } catch (err) {
        if (stopped) return;
        if (err instanceof HttpError && err.status === 401) {
          setError('请先登录后查看运行记录。');
        } else if (err instanceof HttpError && err.status === 404) {
          setError('运行记录不存在（或不属于当前账号）。');
        } else {
          setError(err instanceof Error ? err.message : '加载失败');
        }
      }
    }

    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [runId]);

  async function cancel() {
    setCancelBusy(true);
    try {
      await apiFetch(`/runs/${runId}/cancel`, { method: 'POST', body: {} });
      setRun((prev) => (prev ? { ...prev, status: 'cancelled' } : prev));
    } catch {
      // 409 = 已结束；交给下一次轮询纠正状态
    } finally {
      setCancelBusy(false);
    }
  }

  if (error) return <p className="rounded-xl border border-dashed p-10 text-center text-gray-500">{error}</p>;
  if (!run) return <p className="text-gray-500">加载中…</p>;

  return (
    <article>
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-bold">运行 {run.id}</h1>
        <span className={`rounded px-2 py-0.5 text-xs ${STATUS_STYLE[run.status] ?? ''}`}>{run.status}</span>
        {(run.status === 'queued' || run.status === 'running') && (
          <button
            type="button"
            onClick={cancel}
            disabled={cancelBusy}
            className="rounded-lg border border-red-200 px-3 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
          >
            {cancelBusy ? '取消中…' : '取消运行'}
          </button>
        )}
      </div>
      {run.errorMessage && (
        <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {run.errorCode}: {run.errorMessage}
        </p>
      )}

      <section className="mt-6">
        <h2 className="mb-2 font-semibold">输入</h2>
        <pre className="overflow-x-auto rounded-xl border bg-white p-4 text-xs">{JSON.stringify(run.inputJson, null, 2)}</pre>
      </section>

      {run.outputJson && (
        <section className="mt-6">
          <h2 className="mb-2 font-semibold">输出</h2>
          <div className="space-y-3">
            {Object.entries(run.outputJson).map(([name, text]) => (
              <div key={name} className="rounded-xl border bg-white p-4">
                <p className="mb-1 font-mono text-xs text-gray-500">{name}</p>
                <pre className="whitespace-pre-wrap text-sm">{text}</pre>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="mt-6">
        <h2 className="mb-2 font-semibold">用量记录</h2>
        {run.usageEvents.length === 0 ? (
          <p className="text-sm text-gray-500">无模型调用记录。</p>
        ) : (
          <table className="w-full rounded-xl border bg-white text-sm">
            <thead className="text-left text-gray-500">
              <tr>
                <th className="px-4 py-2">步骤</th>
                <th>Provider/模型</th>
                <th>输入 Tokens</th>
                <th>输出 Tokens</th>
                <th>耗时</th>
              </tr>
            </thead>
            <tbody>
              {run.usageEvents.map((u) => (
                <tr key={u.id} className="border-t">
                  <td className="px-4 py-2 font-mono text-xs">{u.stepName ?? '—'}</td>
                  <td className="text-xs">
                    {u.provider}/{u.model}
                  </td>
                  <td>{u.inputTokens ?? '—'}</td>
                  <td>{u.outputTokens ?? '—'}</td>
                  <td>{u.durationMs} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {run.traceId && (
        <p className="mt-4 text-xs text-gray-400">trace_id: {run.traceId}</p>
      )}
    </article>
  );
}
