import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'AgentHub',
  description: '可搜索、可试用、可验证的 AI Agent 能力市场（MVP）',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen bg-gray-50 text-gray-900">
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
          </nav>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
      </body>
    </html>
  );
}
