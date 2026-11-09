import { appendFileSync } from 'node:fs';
import { AppError } from '@agenthub/domain';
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
 * 测试钩子：MOCK_CHAT_DELAY_MS（可中止延迟）、MOCK_CHAT_FAIL=1（确定性失败）、
 *          MOCK_CHAT_EVENTS_FILE（enter/fail/abort/exit 事件文件——回归脚本据此
 *          确认"适配器已真正进入目标调用"，替代固定 sleep）。
 */
export class MockProviderAdapter implements ModelProviderAdapter {
  readonly id = 'mock';
  readonly defaultModel = 'mock-chat-v1';

  private logEvent(kind: string): void {
    const file = process.env.MOCK_CHAT_EVENTS_FILE;
    if (!file) return;
    try {
      appendFileSync(file, `${kind}:${Date.now()}\n`);
    } catch {
      // 事件文件写入失败不影响主流程
    }
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const start = Date.now();
    this.logEvent('enter');
    // 测试钩子：模拟慢速模型调用；支持中止——取消时可确定性停止
    const delay = Number(process.env.MOCK_CHAT_DELAY_MS ?? 0);
    if (delay > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, delay);
        req.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            this.logEvent('abort');
            reject(new DOMException('Mock chat aborted', 'AbortError'));
          },
          { once: true },
        );
      });
    }
    if (process.env.MOCK_CHAT_FAIL === '1') {
      this.logEvent('fail');
      throw new AppError('PROVIDER_ERROR', 'mock forced failure');
    }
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
