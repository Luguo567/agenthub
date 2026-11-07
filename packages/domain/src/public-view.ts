import { Manifest } from './manifest';

/**
 * 公共详情白名单（App+网页端规格 §8）：公开接口只允许返回列出的 Manifest 字段。
 * 新增 Schema 字段时默认不外泄——必须显式加入本白名单才会出现在公共 DTO 里。
 * 受限内容（Prompt 正文、Workflow 定义、对象存储键、内部审核数据）一律不得加入。
 */
const PUBLIC_MANIFEST_FIELDS = [
  'schema_version',
  'slug',
  'display_name',
  'artifact_type',
  'summary',
  'task_categories',
  'inputs',
  'outputs',
  'model_compatibility',
  'runtime',
  'dependencies',
  'license',
  'pricing',
  'demo',
  'risk',
] as const;

/** 从 Manifest 提取公共展示子集；运行时逐字段拷贝，额外键一律丢弃 */
export function publicManifestOf(manifest: Manifest): Record<string, unknown> {
  const source = manifest as unknown as Record<string, unknown>;
  const view: Record<string, unknown> = {};
  for (const field of PUBLIC_MANIFEST_FIELDS) {
    if (source[field] !== undefined) {
      view[field] = source[field];
    }
  }
  return view;
}
