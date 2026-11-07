export default function Home() {
  return (
    <div className="flex flex-col items-center py-24">
      <h1 className="text-4xl font-bold">AgentHub</h1>
      <p className="mt-3 text-gray-600">可搜索、可试用、可验证的 AI Agent 能力市场</p>
      <form action="/search" method="get" className="mt-8 flex w-full max-w-xl gap-2">
        <input
          name="q"
          placeholder="描述你的任务，例如：为音乐初学者生成一周练习计划"
          className="flex-1 rounded-lg border border-gray-300 px-4 py-2.5 outline-none focus:border-gray-900"
        />
        <button type="submit" className="rounded-lg bg-gray-900 px-6 py-2.5 text-white hover:bg-gray-700">
          搜索
        </button>
      </form>
      <p className="mt-4 text-xs text-gray-400">
        结果会区分「创作者声明」与「平台验证」，未验证的兼容性声明会明确标注
      </p>
    </div>
  );
}
