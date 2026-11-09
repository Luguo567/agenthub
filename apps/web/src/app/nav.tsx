'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '@/lib/api';

export default function Nav() {
  const pathname = usePathname();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } finally {
      setBusy(false);
      router.push('/login');
      router.refresh();
    }
  }

  return (
    <header className="border-b bg-white">
      <nav className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-3">
        <Link href="/" className="text-lg font-bold">
          AgentHub
        </Link>
        <Link href="/search" className="text-sm text-gray-600 hover:text-gray-900">
          搜索
        </Link>
        <Link href="/studio" className="text-sm text-gray-600 hover:text-gray-900">
          创作者工作台
        </Link>
        {pathname !== '/login' && (
          <button
            type="button"
            onClick={logout}
            disabled={busy}
            className="ml-auto text-sm text-gray-600 hover:text-gray-900 disabled:opacity-50"
          >
            {busy ? '退出中…' : '退出'}
          </button>
        )}
      </nav>
    </header>
  );
}
