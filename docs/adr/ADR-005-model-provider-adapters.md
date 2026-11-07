# ADR-005 模型 Provider 适配层（首个对接 GLM）

日期：2026-11-07　状态：已接受

## 背景

设计文档 §11 要求业务模块不直接依赖厂商 SDK。2026-11-07 定案：模型 Provider 首选 GLM。

## 决策

- 统一接口 `ModelProviderAdapter`（chat / embed / listModels / supports / estimateUsage），业务模块只依赖接口。
- 首个实现：GLM（智谱 BigModel/Z.ai）。chat completions 与 embeddings 均为 OpenAI 兼容格式，用同一个 OpenAI-compatible Adapter 覆盖，base_url 指向 GLM 端点：
  - 国内 `https://open.bigmodel.cn/api/paas/v4/`
  - 海外 `https://api.z.ai/api/paas/v4/`
  - embedding 模型：embedding-3（用于语义检索，阶段 C 之后启用）
- 兼容性记录三级：creator_declared / platform_tested / user_observed，UI 与 API 必须区分。
- Key 管理：MVP 用平台受控 Key（服务端 .env / Secret Manager），用户自有 Key 留接口后置。Key 不入日志，不入 Manifest。

## 未验证事项

GLM 当前具体模型名、上下文限制、计费参考，在阶段 C 接入时以官方文档核实并记录到 provider 表，不提前写死。

## 后果

- 正面：后续接其他 OpenAI 兼容厂商（DeepSeek、Qwen 兼容模式等）只加配置。
- 负面：OpenAI 兼容面不覆盖 GLM 特有能力（如上下文缓存的厂商参数），需要时通过 adapter 的 extras 透传，不进业务层。
