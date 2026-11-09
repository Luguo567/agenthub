import { z } from 'zod';
import {
  ARTIFACT_TYPES,
  COMMERCIAL_CHOICES,
  COMPATIBILITY_STATUSES,
  DATA_SENSITIVITIES,
  LICENSE_MODES,
  NETWORK_POLICIES,
  PRICING_MODES,
  RUNTIME_KINDS,
} from './enums';

export const MANIFEST_SCHEMA_VERSION = 'agenthub.manifest.v1';

/** 输入/输出字段名限制为安全标识符，避免注入到展示层或检索层时产生歧义 */
const ioField = z.object({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'must be a identifier (letters, digits, underscore)'),
  type: z.enum(['string', 'integer', 'number', 'boolean', 'markdown', 'json']),
  required: z.boolean(),
  description: z.string().max(500).optional(),
});

/**
 * 声明式 Workflow 的 LLM 步骤（阶段 C）。
 * prompt_template 属于创作者上传内容——按不可信输入处理（设计文档 §12.1）：
 * Runner 永远把它放进 user 消息，系统消息由平台固定，模板无法越权改写。
 * 变量语法 {{name}}；input_mapping 值形如 'input.xxx' 或 'steps.yyy'。
 */
const llmStep = z.object({
  type: z.literal('llm'),
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'must be a identifier (letters, digits, underscore)'),
  prompt_template: z.string().min(1).max(20000),
  input_mapping: z.record(z.string(), z.string().max(200)).default({}),
});

export const manifestSchema = z.object({
  schema_version: z.literal(MANIFEST_SCHEMA_VERSION),
  slug: z
    .string()
    .min(3)
    .max(64)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be lowercase kebab-case'),
  display_name: z.string().min(1).max(120),
  artifact_type: z.enum(ARTIFACT_TYPES),
  summary: z.string().min(10).max(500),
  task_categories: z.array(z.string().min(1).max(40)).min(1).max(10),
  inputs: z.array(ioField).max(50),
  outputs: z.array(ioField).max(50),
  model_compatibility: z
    .array(
      z.object({
        provider: z.string().min(1).max(40),
        models: z.array(z.string().min(1).max(80)).min(1),
        status: z.enum(COMPATIBILITY_STATUSES),
      }),
    )
    .max(20),
  runtime: z.object({
    kind: z.enum(RUNTIME_KINDS),
    network: z.enum(NETWORK_POLICIES),
    /**
     * Configuration metadata only. Values are never part of a Manifest;
     * creators may declare names and requirements, while users supply secrets
     * in a trusted runtime configuration flow.
     */
    environment: z
      .object({
        variables: z
          .array(
            z.object({
              name: z
                .string()
                .min(1)
                .max(128)
                .regex(/^[A-Z][A-Z0-9_]*$/, 'must be an uppercase environment variable name'),
              required: z.boolean().default(false),
              secret: z.boolean().default(false),
              description: z.string().max(500).optional(),
            }),
          )
          .max(50)
          .default([]),
        setup: z.string().max(5000).optional(),
      })
      .optional(),
  }),
  workflow: z
    .object({
      steps: z.array(llmStep).min(1).max(10),
    })
    .optional(),
  dependencies: z
    .array(
      z.object({
        dependency_type: z.string().min(1).max(40),
        name: z.string().min(1).max(120),
        version_constraint: z.string().max(80).optional(),
        required_scope: z.string().max(120).optional(),
        notes: z.string().max(500).optional(),
      }),
    )
    .max(50)
    .default([]),
  license: z.object({
    mode: z.enum(LICENSE_MODES),
    can_download: z.boolean(),
    can_modify: z.boolean(),
    can_export: z.boolean().optional(),
    can_commercialize_output: z.enum(COMMERCIAL_CHOICES),
    terms_markdown: z.string().max(20000).optional(),
  }),
  pricing: z.object({
    mode: z.enum(PRICING_MODES),
    currency: z.string().min(1).max(10).optional(),
  }),
  demo: z.object({
    safe_inputs_only: z.boolean(),
    example_output_url: z.string().url().optional(),
  }),
  risk: z.object({
    data_sensitivity: z.enum(DATA_SENSITIVITIES),
    financial_or_medical_advice: z.boolean(),
    requires_human_review: z.boolean(),
  }),
  /**
   * DECLARATIVE_WORKFLOW 的本质是"声明式步骤"（设计文档 §4.1）：
   * 不带可执行步骤的声明式工作流只能在运行期报错，必须在登记时拒绝。
   * 其他商品类型（PROMPT_PACKAGE 等）不依赖 workflow，不强制。
   */
})
  .superRefine((m, ctx) => {
    if (m.artifact_type === 'DECLARATIVE_WORKFLOW' && !m.workflow?.steps?.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['workflow'],
        message: 'DECLARATIVE_WORKFLOW requires at least one executable workflow step',
      });
    }
  });

export type Manifest = z.infer<typeof manifestSchema>;
export type ManifestInputField = z.infer<typeof ioField>;
export type ManifestIssue = { path: string; message: string };

export type ManifestValidation =
  | { ok: true; value: Manifest }
  | { ok: false; issues: ManifestIssue[] };

/** 校验失败必须返回具体字段错误（设计文档 §15.1） */
export function validateManifest(input: unknown): ManifestValidation {
  const result = manifestSchema.safeParse(input);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((i) => ({
      path: i.path.map(String).join('.') || '(root)',
      message: i.message,
    })),
  };
}
