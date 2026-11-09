import { describe, expect, it } from 'vitest';
import { manifestSchema, publicManifestOf } from '@agenthub/domain';

// 与 scripts/smoke.mjs 的音乐教学样板同构的最小合法 Manifest
const validManifest = {
  schema_version: 'agenthub.manifest.v1',
  slug: 'music-teacher-weekly-practice',
  display_name: 'Weekly Practice Plan Assistant',
  artifact_type: 'DECLARATIVE_WORKFLOW',
  summary: '为音乐教师生成一周练习计划和反馈模板',
  task_categories: ['education', 'music'],
  inputs: [{ name: 'instrument', type: 'string', required: true }],
  outputs: [{ name: 'practice_plan', type: 'markdown', required: true }],
  model_compatibility: [{ provider: 'glm', models: ['glm-4-flash'], status: 'declared' }],
  runtime: { kind: 'agenthub_hosted', network: 'allowlisted' },
  workflow: {
    steps: [
      {
        type: 'llm',
        name: 'practice_plan',
        prompt_template: '为 {{input.instrument}} 初学者生成练习计划。',
        input_mapping: {},
      },
    ],
  },
  dependencies: [],
  license: {
    mode: 'personal_modification',
    can_download: true,
    can_modify: true,
    can_commercialize_output: 'creator_defined',
  },
  pricing: { mode: 'free' },
  demo: { safe_inputs_only: true },
  risk: { data_sensitivity: 'low', financial_or_medical_advice: false, requires_human_review: true },
};

describe('公共 Manifest 白名单（规格 §8）', () => {
  it('输出恰好只包含白名单字段', () => {
    const parsed = manifestSchema.parse(validManifest);
    const view = publicManifestOf(parsed);
    expect(Object.keys(view).sort()).toEqual(
      [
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
      ].sort(),
    );
  });

  it('白名单之外的字段（含未来新增的受限内容）不会外泄', () => {
    const withSecrets = {
      ...manifestSchema.parse(validManifest),
      prompt_body: 'SECRET PROMPT',
      workflow_definition: { steps: ['SECRET'] },
      storage_key: 's3://bucket/internal-key',
      internal_review_notes: '驳回原因草稿',
    };
    const view = publicManifestOf(withSecrets);
    expect(view.prompt_body).toBeUndefined();
    expect(view.workflow_definition).toBeUndefined();
    expect(view.storage_key).toBeUndefined();
    expect(view.internal_review_notes).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain('SECRET');
  });

  it('公开字段内容原样保留（不做改写）', () => {
    const parsed = manifestSchema.parse(validManifest);
    const view = publicManifestOf(parsed);
    expect(view.display_name).toBe('Weekly Practice Plan Assistant');
    expect(view.pricing).toEqual({ mode: 'free' });
    expect(view.inputs).toEqual(parsed.inputs);
  });
});
