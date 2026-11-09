'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch, HttpError, setToken } from '@/lib/api';

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [creatorAccount, setCreatorAccount] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'register') {
        await apiFetch('/auth/register', {
          body: {
            email,
            password,
            display_name: displayName,
            account_type: creatorAccount ? 'creator' : 'user',
          },
        });
      }
      await apiFetch<{ authenticated: boolean }>('/auth/login', {
        body: { email, password },
      });
      setToken(null);
      router.push('/studio');
    } catch (err) {
      setError(err instanceof HttpError ? err.body.error.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sm">
      <h1 className="text-xl font-bold">{mode === 'login' ? '登录' : '注册'}</h1>
      <p className="mt-1 text-xs text-gray-500">
        新注册账户默认为普通用户。
      </p>
      <form onSubmit={submit} className="mt-6 space-y-3">
        {mode === 'register' && (
          <>
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="显示名称"
              className="w-full rounded-lg border border-gray-300 px-3 py-2"
            />
            <label className="flex items-start gap-2 text-sm text-gray-600">
              <input
                type="checkbox"
                checked={creatorAccount}
                onChange={(e) => setCreatorAccount(e.target.checked)}
              />
              <span>
                创建创作者账号
                <span className="mt-0.5 block text-xs text-gray-400">
                  可以上传和宣传 Agent，但不能绕过平台审核。
                </span>
              </span>
            </label>
          </>
        )}
        <input
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          type="email"
          required
          placeholder="邮箱"
          className="w-full rounded-lg border border-gray-300 px-3 py-2"
        />
        <input
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          type="password"
          required
          minLength={8}
          placeholder="密码（至少 8 位）"
          className="w-full rounded-lg border border-gray-300 px-3 py-2"
        />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg bg-gray-900 py-2.5 text-white hover:bg-gray-700 disabled:opacity-50"
        >
          {busy ? '提交中…' : mode === 'login' ? '登录' : '注册并登录'}
        </button>
      </form>
      <button
        onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
        className="mt-4 text-sm text-gray-600 underline"
      >
        {mode === 'login' ? '没有账号？注册' : '已有账号？登录'}
      </button>
    </div>
  );
}
