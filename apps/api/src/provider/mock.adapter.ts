import type {
  ChatRequest,
  ChatResponse,
  EmbedRequest,
  EmbedResponse,
  ModelProviderAdapter,
} from './adapter.interface';

/**
 * 开发/测试用 Mock 适配器：确定性输出、零外部依赖、零费用。
 * 触发条件：未配置 GLM_API_KEY（ProviderModule 工厂决定）。
 */
export class MockProviderAdapter implements ModelProviderAdapter {
  readonly id = 'mock';
  readonly defaultModel = 'mock-chat-v1';

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const start = Date.now();
    const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
    const text = `[mock] 已收到 ${req.messages.length} 条消息。最后输入：${(lastUser?.content ?? '').slice(0, 200)}`;
    const inputTokens = req.messages.reduce((n, m) => n + Math.ceil(m.content.length / 4), 0);
    return {
      text,
      inputTokens,
      outputTokens: Math.ceil(text.length / 4),
      model: this.defaultModel,
      provider: this.id,
      durationMs: Date.now() - start,
    };
  }

  async embed(req: EmbedRequest): Promise<EmbedResponse> {
    const inputs = Array.isArray(req.input) ? req.input : [req.input];
    return {
      vectors: inputs.map((t) => [t.length % 16, t.length % 7]),
      model: 'mock-embed-v1',
      provider: this.id,
    };
  }

  async listModels(): Promise<string[]> {
    return [this.defaultModel];
  }

  estimateUsage(text: string): number {
    return Math.ceil(text.length / 4);
  }
}
