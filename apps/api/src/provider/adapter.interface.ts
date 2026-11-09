/**
 * 模型 Provider 统一接口（设计文档 §11 / ADR-005）。
 * 业务模块（execution）只依赖此接口，不接触任何厂商 SDK。
 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ChatResponse {
  text: string;
  /** Null means the provider did not return usage; it is not zero. */
  inputTokens: number | null;
  outputTokens: number | null;
  model: string;
  provider: string;
  durationMs: number;
}

export interface EmbedRequest {
  input: string | string[];
  signal?: AbortSignal;
}

export interface EmbedResponse {
  vectors: number[][];
  model: string;
  provider: string;
}

export interface ModelProviderAdapter {
  /** 提供商标识，写入 runs.provider 与 usage_events.provider */
  readonly id: string;
  readonly defaultModel: string;
  chat(req: ChatRequest): Promise<ChatResponse>;
  embed?(req: EmbedRequest): Promise<EmbedResponse>;
  listModels(): Promise<string[]>;
  /** 粗略 token 估算（约 4 字符/token），用于预算预估，不用于计费 */
  estimateUsage(text: string): number;
}
