import { AppError } from '@agenthub/domain';
import { AppConfig } from '@agenthub/config';
import type {
  ChatRequest,
  ChatResponse,
  EmbedRequest,
  EmbedResponse,
  ModelProviderAdapter,
} from './adapter.interface';

interface ChatCompletionResponse {
  choices?: { message?: { content?: string } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface EmbeddingsResponse {
  data?: { embedding?: number[] }[];
}

/**
 * GLM（智谱 BigModel/Z.ai）适配器，OpenAI 兼容协议（ADR-005）。
 * GLM_API_KEY 来自环境变量，绝不写入日志、错误或审计。
 */
export class GlmProviderAdapter implements ModelProviderAdapter {
  readonly id = 'glm';

  constructor(private readonly config: AppConfig) {}

  get defaultModel(): string {
    return this.config.GLM_MODEL;
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    // 出站守卫：测试环境禁止任何真实模型外联（即使适配器被意外构造出来）
    if (process.env.NODE_ENV === 'test') {
      throw new AppError('PROVIDER_ERROR', 'Real model outbound is forbidden in test environment');
    }
    const start = Date.now();
    let res: Response;
    try {
      res = await fetch(`${this.config.GLM_BASE_URL}chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.config.GLM_API_KEY ?? ''}`,
        },
        body: JSON.stringify({
          model: this.config.GLM_MODEL,
          messages: req.messages,
          temperature: req.temperature,
          max_tokens: req.maxTokens,
        }),
        signal: req.signal,
      });
    } catch (err) {
      // 网络层失败（含超时 abort），由上层 Runner 区分 TIMED_OUT
      throw new AppError('PROVIDER_ERROR', `GLM request failed: ${String(err)}`);
    }
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      // 只保留状态码与截断摘要，不透传可能含敏感信息的响应体
      throw new AppError('PROVIDER_ERROR', `GLM HTTP ${res.status}`, {
        status: res.status,
        body: bodyText.slice(0, 300),
      });
    }
    const data = (await res.json()) as ChatCompletionResponse;
    const text = data.choices?.[0]?.message?.content ?? '';
    return {
      text,
      inputTokens: data.usage?.prompt_tokens ?? null,
      outputTokens: data.usage?.completion_tokens ?? null,
      model: this.config.GLM_MODEL,
      provider: this.id,
      durationMs: Date.now() - start,
    };
  }

  async embed(req: EmbedRequest): Promise<EmbedResponse> {
    // embedding-3（ADR-005）；pgvector 语义检索启用前此方法仅保证接口就绪
    if (process.env.NODE_ENV === 'test') {
      throw new AppError('PROVIDER_ERROR', 'Real model outbound is forbidden in test environment');
    }
    let res: Response;
    try {
      res = await fetch(`${this.config.GLM_BASE_URL}embeddings`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.config.GLM_API_KEY ?? ''}`,
        },
        body: JSON.stringify({ model: 'embedding-3', input: req.input }),
        signal: req.signal,
      });
    } catch (err) {
      throw new AppError('PROVIDER_ERROR', `GLM embed failed: ${String(err)}`);
    }
    if (!res.ok) {
      throw new AppError('PROVIDER_ERROR', `GLM embed HTTP ${res.status}`);
    }
    const data = (await res.json()) as EmbeddingsResponse;
    return {
      vectors: (data.data ?? []).map((d) => d.embedding ?? []),
      model: 'embedding-3',
      provider: this.id,
    };
  }

  async listModels(): Promise<string[]> {
    return [this.config.GLM_MODEL];
  }

  estimateUsage(text: string): number {
    return Math.ceil(text.length / 4);
  }
}
