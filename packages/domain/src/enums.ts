/**
 * 全项目共享的枚举。与设计文档 v0.2 §4/§5 保持一致。
 * 用字符串字面量联合 + 数组形式，便于 zod 与 Prisma 两侧复用。
 */

export const ARTIFACT_TYPES = [
  'PROMPT_PACKAGE',
  'SKILL_PACKAGE',
  'DECLARATIVE_WORKFLOW',
  'HOSTED_AGENT',
  'MCP_TOOL',
] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

/** 商品可见性 */
export const VISIBILITIES = ['PUBLIC', 'UNLISTED', 'PRIVATE'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** 审核状态机：draft -> in_review -> published | rejected；published -> delisted；任何非 delisted 可 deprecated */
export const MODERATION_STATUSES = [
  'DRAFT',
  'IN_REVIEW',
  'PUBLISHED',
  'REJECTED',
  'DELISTED',
] as const;
export type ModerationStatus = (typeof MODERATION_STATUSES)[number];

/** 版本生命周期：与商品审核状态独立 */
export const VERSION_STATUSES = ['DRAFT', 'IN_REVIEW', 'PUBLISHED', 'REJECTED', 'DEPRECATED'] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const LICENSE_MODES = [
  'view_only',
  'hosted_use',
  'personal_modification',
  'commercial_use',
  'custom_license',
] as const;
export type LicenseMode = (typeof LICENSE_MODES)[number];

export const COMMERCIAL_CHOICES = ['allowed', 'not_allowed', 'creator_defined'] as const;
export type CommercialChoice = (typeof COMMERCIAL_CHOICES)[number];

export const PRICING_MODES = ['free', 'one_time', 'per_run', 'subscription', 'contact'] as const;
export type PricingMode = (typeof PRICING_MODES)[number];

export const COMPATIBILITY_STATUSES = ['declared', 'tested', 'verified', 'deprecated'] as const;
export type CompatibilityStatus = (typeof COMPATIBILITY_STATUSES)[number];

export const RUNTIME_KINDS = ['agenthub_hosted', 'client_side', 'connector'] as const;
export type RuntimeKind = (typeof RUNTIME_KINDS)[number];

export const NETWORK_POLICIES = ['none', 'allowlisted', 'open'] as const;
export type NetworkPolicy = (typeof NETWORK_POLICIES)[number];

export const DATA_SENSITIVITIES = ['low', 'medium', 'high'] as const;
export type DataSensitivity = (typeof DATA_SENSITIVITIES)[number];

export const USER_ROLES = ['USER', 'CREATOR', 'REVIEWER', 'ADMIN'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Run 状态（阶段 C 使用，先在此定案避免后续漂移） */
export const RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
