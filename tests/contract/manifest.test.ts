import { describe, expect, it } from 'vitest';
import { MANIFEST_SCHEMA_VERSION, validateManifest } from '@agenthub/domain';

/** 设计文档 §4.2 的音乐教学样例（可运行子集） */
const validManifest = {
  schema_version: MANIFEST_SCHEMA_VERSION,
  slug: 'music-teacher-weekly-practice',
  display_name: 'Weekly Practice Plan Assistant',
  artifact_type: 'DECLARATIVE_WORKFLOW',
  summary: '为音乐教师生成一周练习计划和反馈模板',
  task_categories: ['education', 'music', 'planning'],
  inputs: [
    { name: 'student_level', type: 'string', required: true },
    { name: 'instrument', type: 'string', required: true },
    { name: 'available_minutes', type: 'integer', required: true },
  ],
  outputs: [
    { name: 'practice_plan', type: 'markdown', required: true },
    { name: 'teacher_feedback_template', type: 'markdown', required: false },
  ],
  model_compatibility: [
    { provider: 'glm', models: ['glm-5.3-flash'], status: 'declared' },
  ],
  runtime: { kind: 'agenthub_hosted', network: 'allowlisted' },
  workflow: {
    steps: [
      {
        type: 'llm',
        name: 'practice_plan',
        prompt_template: '为 {{input.instrument}} 初学者生成 {{input.available_minutes}} 分钟练习计划。',
        input_mapping: {},
      },
    ],
  },
  license: {
    mode: 'personal_modification',
    can_download: true,
    can_modify: true,
    can_commercialize_output: 'creator_defined',
  },
  pricing: { mode: 'free' },
  demo: { safe_inputs_only: true },
  risk: {
    data_sensitivity: 'low',
    financial_or_medical_advice: false,
    requires_human_review: true,
  },
};

describe('Manifest v1 契约', () => {
  it('接受文档样例 Manifest', () => {
    const result = validateManifest(validManifest);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.slug).toBe('music-teacher-weekly-practice');
      expect(result.value.dependencies).toEqual([]);
    }
  });

  it('拒绝错误的 schema_version 并指出具体字段', () => {
    const result = validateManifest({ ...validManifest, schema_version: 'v9' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === 'schema_version')).toBe(true);
    }
  });

  it('拒绝非法 slug', () => {
    const result = validateManifest({ ...validManifest, slug: 'Not A Slug!' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === 'slug')).toBe(true);
    }
  });

  it('拒绝未知 artifact_type', () => {
    const result = validateManifest({ ...validManifest, artifact_type: 'SUPER_AGENT' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === 'artifact_type')).toBe(true);
    }
  });

  it('拒绝缺少 required 字段的输入定义', () => {
    // 不改共享夹具（此前 delete 直接污染了 validManifest.inputs[0]，连坐后续用例）
    const inputs = validManifest.inputs.map((f, idx) =>
      idx === 0 ? { name: f.name, type: f.type } : f,
    );
    const result = validateManifest({ ...validManifest, inputs });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path.startsWith('inputs.0'))).toBe(true);
    }
  });

  it('拒绝输入字段名含连字符（非安全标识符）', () => {
    const result = validateManifest({
      ...validManifest,
      inputs: [{ name: 'student-level', type: 'string', required: true }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path.startsWith('inputs.0.name'))).toBe(true);
    }
  });

  it('DECLARATIVE_WORKFLOW 缺少可执行步骤时拒绝登记（回归：默认样例缺 workflow）', () => {
    const { workflow: _omitted, ...withoutWorkflow } = validManifest;
    const result = validateManifest(withoutWorkflow);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === 'workflow')).toBe(true);
    }
  });

  it('DECLARATIVE_WORKFLOW 的 workflow.steps 为空数组同样拒绝', () => {
    const result = validateManifest({
      ...validManifest,
      workflow: { steps: [] },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === 'workflow')).toBe(true);
    }
  });

  it('非声明式商品类型不强制 workflow（PROMPT_PACKAGE 可无步骤）', () => {
    const { workflow: _omitted, ...withoutWorkflow } = validManifest;
    const result = validateManifest({
      ...withoutWorkflow,
      artifact_type: 'PROMPT_PACKAGE',
    });
    expect(result.ok).toBe(true);
  });

  it('接受配置环境元数据但不要求携带真实密钥', () => {
    const result = validateManifest({
      ...validManifest,
      runtime: {
        kind: 'agenthub_hosted',
        network: 'allowlisted',
        environment: {
          variables: [
            { name: 'GLM_API_KEY', required: true, secret: true, description: '模型服务密钥' },
            { name: 'NEWS_REGION', required: false, secret: false },
          ],
        },
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.runtime.environment?.variables[0].name).toBe('GLM_API_KEY');
    }
  });

  it('拒绝把环境变量值写入配置元数据', () => {
    const result = validateManifest({
      ...validManifest,
      runtime: {
        kind: 'agenthub_hosted',
        network: 'allowlisted',
        environment: {
          variables: [{ name: 'GLM_API_KEY', value: 'secret-value' }],
        },
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(JSON.stringify(result.value)).not.toContain('secret-value');
      expect((result.value.runtime.environment?.variables[0] as Record<string, unknown>).value).toBeUndefined();
    }
  });
});
