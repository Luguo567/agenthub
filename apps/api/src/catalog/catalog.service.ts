import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { access, appendFile } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import {
  Actor,
  AGENT_PACKAGE_VERSION,
  AgentPackage,
  AppError,
  canManageAgent,
  canReview,
  isPubliclyDiscoverable,
  Manifest,
  ModerationStatus,
  publicManifestOf,
  transitionAgentModeration,
  transitionAgentVersion,
  validateManifest,
  VersionStatus,
} from '@agenthub/domain';
import { Prisma, PrismaClient } from '@agenthub/db';
import { PRISMA } from '../prisma/prisma.module';
import { AuditService } from '../audit/audit.service';

export interface CreateAgentBody {
  manifest: unknown;
  visibility?: 'PUBLIC' | 'UNLISTED' | 'PRIVATE';
}

export interface CreateVersionBody {
  version?: string;
  manifest: unknown;
  release_notes?: string;
}

export interface UpdateAgentBody {
  title?: string;
  summary?: string;
  visibility?: string;
}

const DEFAULT_SEMVER = '0.1.0';
const VISIBILITIES = ['PUBLIC', 'UNLISTED', 'PRIVATE'];

function contentHashOf(manifest: Manifest): string {
  // MVP：对序列化后的 Manifest 取哈希。JSON.stringify 对同一对象键序稳定；
  // 跨端规范化（键排序）在阶段 B 替换，替换后历史哈希不回填。
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}

function licenseData(versionId: string, manifest: Manifest) {
  return {
    agentVersionId: versionId,
    mode: manifest.license.mode,
    canDownload: manifest.license.can_download,
    canModify: manifest.license.can_modify,
    canExport: manifest.license.can_export ?? false,
    canCommercializeOutput: manifest.license.can_commercialize_output,
    termsMarkdown: manifest.license.terms_markdown ?? null,
  };
}

function claimsData(versionId: string, manifest: Manifest) {
  // 每个具体模型一行声明；status='declared' 即"未验证"（设计文档 §4.2/§11）
  return manifest.model_compatibility.flatMap((c) =>
    c.models.map((model) => ({
      agentVersionId: versionId,
      provider: c.provider,
      model,
      runtime: manifest.runtime.kind,
      status: c.status,
    })),
  );
}

function dependencyData(versionId: string, manifest: Manifest) {
  // allowlisted is a platform decision; creator-supplied dependency metadata
  // starts unapproved and can be reviewed independently later.
  return manifest.dependencies.map((dependency) => ({
    agentVersionId: versionId,
    dependencyType: dependency.dependency_type,
    name: dependency.name,
    versionConstraint: dependency.version_constraint ?? null,
    requiredScope: dependency.required_scope ?? null,
    allowlisted: false,
    notes: dependency.notes ?? null,
  }));
}

// ---------- 公共 / 特权详情视图（App+网页端规格 §7、§8） ----------

const DETAIL_INCLUDE = {
  owner: { select: { displayName: true } },
  versions: {
    orderBy: { createdAt: 'desc' },
    include: { license: true, compatibilityClaims: true, demos: true, dependencies: true },
  },
  currentVersion: { include: { license: true, compatibilityClaims: true, demos: true, dependencies: true } },
} satisfies Prisma.AgentInclude;

type DetailAgentRow = Prisma.AgentGetPayload<{ include: typeof DETAIL_INCLUDE }>;
type DetailVersionRow = DetailAgentRow['currentVersion'] & {
  license: NonNullable<DetailAgentRow['currentVersion']>['license'];
  compatibilityClaims: NonNullable<DetailAgentRow['currentVersion']>['compatibilityClaims'];
  demos: NonNullable<DetailAgentRow['currentVersion']>['demos'];
  dependencies: NonNullable<DetailAgentRow['currentVersion']>['dependencies'];
};

/** 游客可见的版本 = 曾公开发布过的版本；草稿/待审/驳回版本一律隐藏（规格 §8） */
const PUBLIC_VERSION_STATUSES = ['PUBLISHED', 'DEPRECATED'];

function versionView(
  v: DetailVersionRow,
  privileged: boolean,
): Record<string, unknown> {
  const manifest = v.manifestJson as unknown as Manifest;
  return {
    id: v.id,
    version: v.version,
    status: v.status,
    releaseNotes: v.releaseNotes,
    createdAt: v.createdAt,
    publishedAt: v.publishedAt,
    deprecatedAt: v.deprecatedAt,
    // 特权视图（属主/管理员）返回完整 Manifest；公共视图走白名单（规格 §8）
    manifest: privileged ? manifest : publicManifestOf(manifest),
    license: v.license
      ? {
          mode: v.license.mode,
          canDownload: v.license.canDownload,
          canModify: v.license.canModify,
          canExport: v.license.canExport,
          canCommercializeOutput: v.license.canCommercializeOutput,
          termsMarkdown: v.license.termsMarkdown,
        }
      : null,
    compatibilityClaims: v.compatibilityClaims.map((c) => ({
      provider: c.provider,
      model: c.model,
      status: c.status,
      testedAt: c.testedAt,
      // 验证失败备注可能含内部排查信息，公共视图不返回
      failureNotes: privileged ? c.failureNotes : null,
    })),
    dependencies: v.dependencies.map((d) => ({
      dependencyType: d.dependencyType,
      name: d.name,
      versionConstraint: d.versionConstraint,
      requiredScope: d.requiredScope,
      allowlisted: d.allowlisted,
      notes: d.notes,
    })),
    // mediaUrl 等对象存储引用不进入公共 DTO
    demos: v.demos.map((d) => ({
      id: d.id,
      inputSchema: d.inputSchema,
      safeInputJson: d.safeInputJson,
      outputJson: d.outputJson,
      status: d.status,
    })),
  };
}

function agentView(agent: DetailAgentRow, privileged: boolean): Record<string, unknown> {
  const currentVisible =
    agent.currentVersion &&
    (privileged || PUBLIC_VERSION_STATUSES.includes(agent.currentVersion.status));
  return {
    id: agent.id,
    slug: agent.slug,
    title: agent.title,
    summary: agent.summary,
    artifactType: agent.artifactType,
    visibility: agent.visibility,
    moderationStatus: agent.moderationStatus,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    owner: { displayName: agent.owner?.displayName ?? null },
    versions: (privileged
      ? agent.versions
      : agent.versions.filter((v) => PUBLIC_VERSION_STATUSES.includes(v.status))
    ).map((v) => versionView(v as DetailVersionRow, privileged)),
    currentVersion: currentVisible ? versionView(agent.currentVersion as DetailVersionRow, privileged) : null,
    // 可用性由服务端给出（规格 §3/§7）：当前公开版本处于已发布状态且商品未被下架才可运行
    // can_run_owner：属主预览——草稿态可试运行；已弃用版本/安全下架商品不接受新运行
    capabilities: {
      can_run:
        agent.currentVersion?.status === 'PUBLISHED' && agent.moderationStatus === 'PUBLISHED',
      can_run_owner:
        privileged &&
        Boolean(agent.currentVersion) &&
        agent.currentVersion?.status !== 'DEPRECATED' &&
        agent.moderationStatus !== 'DELISTED',
      can_download: agent.currentVersion?.license?.canDownload ?? false,
      can_modify: agent.currentVersion?.license?.canModify ?? false,
      can_install:
        Boolean(agent.currentVersion) &&
        (agent.currentVersion?.manifestJson as unknown as Manifest | undefined)?.runtime.kind ===
          'agenthub_hosted' &&
        (agent.currentVersion?.manifestJson as unknown as Manifest | undefined)?.pricing.mode === 'free',
    },
  };
}

@Injectable()
export class CatalogService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private requireValidManifest(input: unknown): Manifest {
    const result = validateManifest(input);
    if (!result.ok) {
      // 设计文档 §15.1：无效 Manifest 返回具体字段错误
      throw new AppError('VALIDATION_ERROR', 'Manifest validation failed', {
        issues: result.issues,
      });
    }
    return result.value;
  }

  private async requireAgent(agentId: string) {
    const agent = await this.prisma.agent.findUnique({ where: { id: agentId } });
    if (!agent) throw new AppError('NOT_FOUND', 'Agent not found');
    return agent;
  }

  private async requireVersion(versionId: string) {
    const version = await this.prisma.agentVersion.findUnique({
      where: { id: versionId },
      include: { agent: true },
    });
    if (!version) throw new AppError('NOT_FOUND', 'Agent version not found');
    return version;
  }

  async createAgent(actor: Actor, input: CreateAgentBody, requestId: string) {
    const manifest = this.requireValidManifest(input.manifest);
    const slugTaken = await this.prisma.agent.findUnique({ where: { slug: manifest.slug } });
    if (slugTaken) throw new AppError('CONFLICT', `Slug "${manifest.slug}" is already taken`);

    const visibility = input.visibility ?? 'PRIVATE';
    if (!VISIBILITIES.includes(visibility)) {
      throw new AppError('VALIDATION_ERROR', 'visibility must be PUBLIC | UNLISTED | PRIVATE');
    }

    const agent = await this.prisma.$transaction(async (tx) => {
      const created = await tx.agent.create({
        data: {
          ownerId: actor.id,
          slug: manifest.slug,
          title: manifest.display_name,
          summary: manifest.summary,
          artifactType: manifest.artifact_type,
          visibility,
        },
      });
      const version = await tx.agentVersion.create({
        data: {
          agentId: created.id,
          version: DEFAULT_SEMVER,
          manifestJson: manifest as object,
          contentHash: contentHashOf(manifest),
          releaseNotes: 'initial version',
        },
      });
      await tx.license.create({ data: licenseData(version.id, manifest) });
      await tx.compatibilityClaim.createMany({ data: claimsData(version.id, manifest) });
      await tx.agentDependency.createMany({ data: dependencyData(version.id, manifest) });
      return tx.agent.update({
        where: { id: created.id },
        data: { currentVersionId: version.id },
        include: { currentVersion: true },
      });
    });

    await this.audit.record({
      actorId: actor.id,
      action: 'agent.created',
      resourceType: 'agent',
      resourceId: agent.id,
      requestId,
      metadata: { slug: agent.slug, artifact_type: agent.artifactType },
    });
    return agent;
  }

  async getAgent(viewer: Actor | undefined, agentId: string) {
    const agent = await this.prisma.agent.findUnique({
      where: { id: agentId },
      include: DETAIL_INCLUDE,
    });
    if (!agent) throw new AppError('NOT_FOUND', 'Agent not found');
    const privileged = viewer ? canManageAgent(viewer, agent) : false;
    if (!privileged && !isPubliclyDiscoverable(agent)) {
      // 对无权限者隐藏存在性，避免枚举（§15.2：未审核商品不能被公共获取）
      throw new AppError('NOT_FOUND', 'Agent not found');
    }
    return agentView(agent, privileged);
  }

  async updateAgent(
    actor: Actor,
    agentId: string,
    patch: UpdateAgentBody,
    requestId: string,
  ) {
    const agent = await this.requireAgent(agentId);
    if (!canManageAgent(actor, agent)) {
      throw new AppError('FORBIDDEN', 'Not the owner of this agent');
    }
    const data: Record<string, unknown> = {};
    if (patch.title !== undefined) data.title = String(patch.title);
    if (patch.summary !== undefined) data.summary = String(patch.summary);
    if (patch.visibility !== undefined) {
      if (!VISIBILITIES.includes(patch.visibility)) {
        throw new AppError('VALIDATION_ERROR', 'visibility must be PUBLIC | UNLISTED | PRIVATE');
      }
      data.visibility = patch.visibility;
    }
    const updated = await this.prisma.agent.update({ where: { id: agentId }, data });
    await this.audit.record({
      actorId: actor.id,
      action: 'agent.updated',
      resourceType: 'agent',
      resourceId: agentId,
      requestId,
      metadata: patch,
    });
    return updated;
  }

  async createVersion(actor: Actor, agentId: string, body: CreateVersionBody, requestId: string) {
    const agent = await this.requireAgent(agentId);
    if (!canManageAgent(actor, agent)) {
      throw new AppError('FORBIDDEN', 'Not the owner of this agent');
    }
    const manifest = this.requireValidManifest(body.manifest);
    const version = String(body.version ?? DEFAULT_SEMVER);
    const existing = await this.prisma.agentVersion.findUnique({
      where: { agentId_version: { agentId, version } },
    });
    if (existing) throw new AppError('CONFLICT', `Version ${version} already exists`);

    const created = await this.prisma.$transaction(async (tx) => {
      const v = await tx.agentVersion.create({
        data: {
          agentId,
          version,
          manifestJson: manifest as object,
          contentHash: contentHashOf(manifest),
          releaseNotes: body.release_notes ?? null,
        },
      });
      await tx.license.create({ data: licenseData(v.id, manifest) });
      await tx.compatibilityClaim.createMany({ data: claimsData(v.id, manifest) });
      await tx.agentDependency.createMany({ data: dependencyData(v.id, manifest) });
      return v;
    });
    await this.audit.record({
      actorId: actor.id,
      action: 'agent_version.created',
      resourceType: 'agent_version',
      resourceId: created.id,
      requestId,
      metadata: { agentId, version },
    });
    return created;
  }

  async submitReview(actor: Actor, versionId: string, requestId: string) {
    const found = await this.requireVersion(versionId);
    if (!canManageAgent(actor, found.agent)) {
      throw new AppError('FORBIDDEN', 'Not the owner of this agent');
    }
    const nextStatus = transitionAgentVersion(found.status as VersionStatus, 'IN_REVIEW');
    // 规格 §8：商品公开状态与版本审核状态分离。已发布商品提审新版本时保持 PUBLISHED，
    // 旧公开版继续可见；只有未公开的商品（DRAFT/REJECTED/DELISTED）才整体进入审核态。
    // 提审不得解除下架封禁：封禁持久化在被下架版本（DEPRECATED）上，商品转回 IN_REVIEW 不影响封禁。
    const agentStatus = found.agent.moderationStatus as ModerationStatus;
    const nextAgentStatus =
      agentStatus === 'PUBLISHED' ? agentStatus : transitionAgentModeration(agentStatus, 'IN_REVIEW');
    const currentVersionStatus = found.status as VersionStatus;
    // 统一锁序 agent→version（与 delist 一致，避免死锁）；任一条件迁移未命中即在事务内抛错回滚，
    // 杜绝"version 成功、agent 未动"的部分提交
    await this.prisma.$transaction(async (tx) => {
      const a = await tx.agent.updateMany({
        where: { id: found.agent.id, moderationStatus: agentStatus },
        data: { moderationStatus: nextAgentStatus },
      });
      if (a.count === 0) {
        throw new AppError(
          'INVALID_STATUS_TRANSITION',
          `Agent moderation status changed concurrently (expected ${agentStatus})`,
          { expected: agentStatus },
        );
      }
      const v = await tx.agentVersion.updateMany({
        where: { id: versionId, status: currentVersionStatus },
        data: { status: nextStatus },
      });
      if (v.count === 0) {
        throw new AppError(
          'INVALID_STATUS_TRANSITION',
          `Agent version status changed concurrently (expected ${currentVersionStatus})`,
          { expected: currentVersionStatus },
        );
      }
    });
    await this.audit.record({
      actorId: actor.id,
      action: 'agent_version.submitted',
      resourceType: 'agent_version',
      resourceId: versionId,
      requestId,
      metadata: { agentId: found.agent.id },
    });
    return { id: versionId, status: nextStatus };
  }

  async publish(actor: Actor, versionId: string, requestId: string) {
    if (!canReview(actor)) throw new AppError('FORBIDDEN', 'Reviewer or admin required');
    const found = await this.requireVersion(versionId);
    const nextStatus = transitionAgentVersion(found.status as VersionStatus, 'PUBLISHED');
    // 已发布商品发布 v2：商品保持 PUBLISHED，同事务切换公开指针到新版本（规格 §4.1/§8）
    const agentStatus = found.agent.moderationStatus as ModerationStatus;
    const nextAgentStatus =
      agentStatus === 'PUBLISHED' ? agentStatus : transitionAgentModeration(agentStatus, 'PUBLISHED');
    const currentVersionStatus = found.status as VersionStatus;
    const now = new Date();
    // 统一锁序 agent→version；审核员的显式发布是解除下架封禁的唯一途径，
    // 并发下架使 agent 条件更新 count=0 → 事务内抛错回滚（不产生部分提交）
    await this.prisma.$transaction(async (tx) => {
      const a = await tx.agent.updateMany({
        where: { id: found.agent.id, moderationStatus: agentStatus },
        data: { moderationStatus: nextAgentStatus, currentVersionId: versionId },
      });
      if (a.count === 0) {
        throw new AppError(
          'INVALID_STATUS_TRANSITION',
          `Agent moderation status changed concurrently (expected ${agentStatus})`,
          { expected: agentStatus },
        );
      }
      // 测试屏障（仅 test）：agent 更新已执行、version 更新未执行的窗口——
      // 供"中途回滚"确定性回归（窗口内直接改版本状态使 v 条件未命中 → 事务内抛错整体回滚）
      this.noteCatalogEvent('publish-gate-reached');
      await this.awaitCatalogTxGate();
      const v = await tx.agentVersion.updateMany({
        where: { id: versionId, status: currentVersionStatus },
        data: { status: nextStatus, publishedAt: now },
      });
      if (v.count === 0) {
        throw new AppError(
          'INVALID_STATUS_TRANSITION',
          `Agent version status changed concurrently (expected ${currentVersionStatus})`,
          { expected: currentVersionStatus },
        );
      }
    }, process.env.NODE_ENV === 'test' ? { timeout: 30_000, maxWait: 5_000 } : undefined);
    await this.audit.record({
      actorId: actor.id,
      action: 'agent_version.published',
      resourceType: 'agent_version',
      resourceId: versionId,
      requestId,
      metadata: { agentId: found.agent.id },
    });
    return { id: versionId, status: nextStatus };
  }

  async reject(actor: Actor, versionId: string, reason: string, requestId: string) {
    if (!canReview(actor)) throw new AppError('FORBIDDEN', 'Reviewer or admin required');
    const found = await this.requireVersion(versionId);
    const nextStatus = transitionAgentVersion(found.status as VersionStatus, 'REJECTED');
    // 已发布商品的 v2 被驳回：商品保持 PUBLISHED，v1 继续公开（规格 §8）
    const agentStatus = found.agent.moderationStatus as ModerationStatus;
    const nextAgentStatus =
      agentStatus === 'PUBLISHED' ? agentStatus : transitionAgentModeration(agentStatus, 'REJECTED');
    const currentVersionStatus = found.status as VersionStatus;
    // 统一锁序 agent→version；任一条件迁移未命中即在事务内抛错回滚
    await this.prisma.$transaction(async (tx) => {
      const a = await tx.agent.updateMany({
        where: { id: found.agent.id, moderationStatus: agentStatus },
        data: { moderationStatus: nextAgentStatus },
      });
      if (a.count === 0) {
        throw new AppError(
          'INVALID_STATUS_TRANSITION',
          `Agent moderation status changed concurrently (expected ${agentStatus})`,
          { expected: agentStatus },
        );
      }
      const v = await tx.agentVersion.updateMany({
        where: { id: versionId, status: currentVersionStatus },
        data: { status: nextStatus },
      });
      if (v.count === 0) {
        throw new AppError(
          'INVALID_STATUS_TRANSITION',
          `Agent version status changed concurrently (expected ${currentVersionStatus})`,
          { expected: currentVersionStatus },
        );
      }
    });
    await this.audit.record({
      actorId: actor.id,
      action: 'agent_version.rejected',
      resourceType: 'agent_version',
      resourceId: versionId,
      requestId,
      metadata: { agentId: found.agent.id, reason },
    });
    return { id: versionId, status: nextStatus };
  }

  async deprecate(actor: Actor, versionId: string, requestId: string) {
    const found = await this.requireVersion(versionId);
    if (!canManageAgent(actor, found.agent) && !canReview(actor)) {
      throw new AppError('FORBIDDEN', 'Owner, reviewer or admin required');
    }
    const currentVersionStatus = found.status as VersionStatus;
    const nextStatus = transitionAgentVersion(currentVersionStatus, 'DEPRECATED');
    // 统一锁序 agent→version：先取 agent 行锁（与 delist/publish 串行化），再条件迁移版本
    await this.prisma.$transaction(async (tx) => {
      const a = await tx.agent.updateMany({
        where: { id: found.agent.id },
        data: { updatedAt: new Date() },
      });
      if (a.count === 0) throw new AppError('NOT_FOUND', 'Agent not found');
      const v = await tx.agentVersion.updateMany({
        where: { id: versionId, status: currentVersionStatus },
        data: { status: nextStatus, deprecatedAt: new Date() },
      });
      if (v.count === 0) {
        throw new AppError(
          'INVALID_STATUS_TRANSITION',
          `Agent version status changed concurrently (expected ${currentVersionStatus})`,
          { expected: currentVersionStatus },
        );
      }
    });
    await this.audit.record({
      actorId: actor.id,
      action: 'agent_version.deprecated',
      resourceType: 'agent_version',
      resourceId: versionId,
      requestId,
      metadata: { agentId: found.agentId },
    });
    return { id: versionId, status: nextStatus };
  }

  /** 测试屏障：catalog 事务内窗口保持（仅 test 环境生效）；超时必须抛错（不静默放行） */
  private async awaitCatalogTxGate(): Promise<void> {
    if (process.env.NODE_ENV !== 'test') return;
    const gateFile = process.env.MOCK_CATALOG_TX_GATE_FILE;
    if (!gateFile) return;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        await access(gateFile);
        return;
      } catch {
        await new Promise((ok) => setTimeout(ok, 20));
      }
    }
    throw new AppError('INTERNAL', 'catalog tx gate timeout');
  }

  /** 测试屏障：delist 事务内窗口保持（仅 test 环境生效）；超时必须抛错（不静默放行） */
  private async awaitDelistTxGate(): Promise<void> {
    if (process.env.NODE_ENV !== 'test') return;
    const gateFile = process.env.MOCK_DELIST_TX_GATE_FILE;
    if (!gateFile) return;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        await access(gateFile);
        return;
      } catch {
        await new Promise((ok) => setTimeout(ok, 20));
      }
    }
    throw new AppError('INTERNAL', 'delist tx gate timeout');
  }

  /** 测试事件（仅 test 环境且注入文件路径时生效）：标示 catalog 事务所处阶段 */
  private noteCatalogEvent(kind: string): void {
    if (process.env.NODE_ENV !== 'test') return;
    const file = process.env.MOCK_CATALOG_EVENTS_FILE;
    if (!file) return;
    try {
      appendFileSync(file, `${kind}:${Date.now()}\n`);
    } catch {
      // 事件文件写入失败不影响主流程
    }
  }

  /**
   * 安全下架（PUBLISHED → DELISTED）。下架语义（2026-11-08 定案）：
   * 商品转 DELISTED 的同时，其所有 PUBLISHED 版本同事务标记 DEPRECATED——
   * 封禁持久化在版本上：属主提审新版本（商品回 IN_REVIEW）或审核员再批准都不解除旧版本封禁，
   * 只有审核员显式 publish 新版本才恢复该新版本的运行能力（旧版本永久封禁）。
   * 与 createRun 的事务在 agent 行上串行化：先提交者赢。
   */
  async delist(actor: Actor, agentId: string, requestId: string) {
    if (!canReview(actor)) throw new AppError('FORBIDDEN', 'Reviewer or admin required');
    const agent = await this.requireAgent(agentId);
    const currentAgentStatus = agent.moderationStatus as ModerationStatus;
    const nextStatus = transitionAgentModeration(currentAgentStatus, 'DELISTED');
    // 锁序 agent→version；agent 条件更新未命中即在事务内抛错回滚（按最新状态报 409）
    const bannedVersions = await this.prisma.$transaction(async (tx) => {
      // 测试时在尝试行锁前记录本事务 PID，供隔离回归准确识别等待者。
      if (process.env.NODE_ENV === 'test') {
        const pidRow = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        const pid = Number(pidRow?.[0]?.pid);
        if (Number.isInteger(pid) && pid > 0) this.noteCatalogEvent(`delist-tx-waiting:${pid}:${agentId}`);
      }
      const a = await tx.agent.updateMany({
        where: { id: agentId, moderationStatus: currentAgentStatus },
        data: { moderationStatus: 'DELISTED' },
      });
      if (a.count === 0) {
        const fresh = await tx.agent.findUnique({ where: { id: agentId } });
        throw new AppError(
          'INVALID_STATUS_TRANSITION',
          `Agent moderation status cannot move from ${fresh?.moderationStatus ?? 'unknown'} to DELISTED`,
          { current: fresh?.moderationStatus, next: 'DELISTED' },
        );
      }
      // 单一握手事件（仅 test 查询 PID）：包含本次事务 backend PID 与目标商品标识；
      // 回归脚本据此确认 delist 事务已持锁，并按 PID 归因 run 的 FOR UPDATE 等待
      if (process.env.NODE_ENV === 'test') {
        const pidRow = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`);
        const backendPid = Number(pidRow?.[0]?.pid ?? NaN);
        if (Number.isInteger(backendPid)) {
          this.noteCatalogEvent(`delist-tx-locked:${backendPid}:${agentId}`);
        }
      }
      await this.awaitDelistTxGate();
      // 持久封禁：被下架的所有已发布版本标记 DEPRECATED——
      // 属主提审新版本（商品回 IN_REVIEW）或审核员再批准都不解除旧版本封禁
      // （tx timeout 30s：测试栅栏会在事务内持锁等待，默认 5s 会被 Prisma 判死）
      const v = await tx.agentVersion.updateMany({
        where: { agentId, status: 'PUBLISHED' },
        data: { status: 'DEPRECATED', deprecatedAt: new Date() },
      });
      return v.count;
    }, process.env.NODE_ENV === 'test' ? { timeout: 30_000, maxWait: 5_000 } : undefined);
    await this.audit.record({
      actorId: actor.id,
      action: 'agent.delisted',
      resourceType: 'agent',
      resourceId: agentId,
      requestId,
      metadata: { bannedVersions },
    });
    return { id: agentId, moderationStatus: 'DELISTED', bannedVersions };
  }

  /** 详情页按 slug 访问（游客可见性规则与 getAgent 一致） */
  async getAgentBySlug(viewer: Actor | undefined, slug: string) {
    const agent = await this.prisma.agent.findUnique({
      where: { slug },
      include: DETAIL_INCLUDE,
    });
    if (!agent) throw new AppError('NOT_FOUND', 'Agent not found');
    const privileged = viewer ? canManageAgent(viewer, agent) : false;
    if (!privileged && !isPubliclyDiscoverable(agent)) {
      throw new AppError('NOT_FOUND', 'Agent not found');
    }
    return agentView(agent, privileged);
  }

  /**
   * Return a signed-by-content configuration envelope for download.
   * The envelope contains metadata and the creator-authorized Manifest, never
   * user-supplied secret values. Public downloads are limited to published
   * versions whose license explicitly allows downloading.
   */
  async downloadPackage(viewer: Actor | undefined, agentId: string): Promise<AgentPackage> {
    const agent = await this.prisma.agent.findUnique({
      where: { id: agentId },
      include: {
        owner: { select: { displayName: true } },
        currentVersion: {
          include: { license: true },
        },
      },
    });
    if (!agent) throw new AppError('NOT_FOUND', 'Agent not found');
    const privileged = viewer ? canManageAgent(viewer, agent) : false;
    const publicAgent = isPubliclyDiscoverable(agent);
    if (!privileged && !publicAgent) throw new AppError('NOT_FOUND', 'Agent not found');

    const version = agent.currentVersion;
    if (!version || (!privileged && version.status !== 'PUBLISHED')) {
      throw new AppError('NOT_FOUND', 'Agent version not found');
    }
    if (!privileged && !version.license?.canDownload) {
      throw new AppError('FORBIDDEN', 'This Agent is not licensed for download');
    }

    const manifest = version.manifestJson as unknown as Manifest;
    const isHosted = manifest.runtime.kind === 'agenthub_hosted';
    return {
      package_version: AGENT_PACKAGE_VERSION,
      agent: {
        id: agent.id,
        slug: agent.slug,
        title: agent.title,
        version: version.version,
        creator: agent.owner?.displayName ?? null,
      },
      manifest,
      integrity: { manifest_sha256: version.contentHash },
      installation: {
        mode: isHosted ? 'hosted' : 'desktop_pending',
        required_environment: manifest.runtime.environment?.variables ?? [],
        manual_steps: isHosted
          ? ['登录 AgentHub 后点击“一键安装（托管运行）”。', '在受信任的配置页面填写所需环境变量。']
          : ['当前版本需要受信任的桌面安装器；本配置包不会自动执行本地代码。'],
      },
    };
  }

  /** Install a free hosted Agent into the current user's workspace. */
  async installAgent(actor: Actor, agentId: string, requestId: string) {
    const agent = await this.prisma.agent.findUnique({
      where: { id: agentId },
      include: {
        currentVersion: { include: { license: true } },
      },
    });
    if (!agent) throw new AppError('NOT_FOUND', 'Agent not found');
    const privileged = canManageAgent(actor, agent);
    if (!privileged && !isPubliclyDiscoverable(agent)) {
      throw new AppError('NOT_FOUND', 'Agent not found');
    }
    const version = agent.currentVersion;
    if (!version || (!privileged && version.status !== 'PUBLISHED')) {
      throw new AppError('NOT_FOUND', 'Agent version not found');
    }
    const manifest = version.manifestJson as unknown as Manifest;
    if (manifest.runtime.kind !== 'agenthub_hosted') {
      throw new AppError(
        'CONFLICT',
        'This Agent requires a desktop installer; hosted installation is unavailable',
      );
    }
    if (manifest.pricing.mode !== 'free') {
      throw new AppError('ENTITLEMENT_REQUIRED', 'Paid installation requires an active entitlement');
    }

    const existing = await this.prisma.agentInstallation.findUnique({
      where: { userId_agentVersionId: { userId: actor.id, agentVersionId: version.id } },
    });
    const installation = await this.prisma.agentInstallation.upsert({
      where: { userId_agentVersionId: { userId: actor.id, agentVersionId: version.id } },
      create: {
        userId: actor.id,
        agentVersionId: version.id,
        installMode: 'hosted',
      },
      update: { updatedAt: new Date() },
    });
    await this.audit.record({
      actorId: actor.id,
      action: existing ? 'agent.installation.reused' : 'agent.installation.created',
      resourceType: 'agent_installation',
      resourceId: installation.id,
      requestId,
      metadata: { agentId, agentVersionId: version.id, installMode: 'hosted' },
    });
    return {
      id: installation.id,
      agent_id: agent.id,
      agent_version_id: version.id,
      status: 'READY',
      already_installed: Boolean(existing),
      install_mode: installation.installMode,
      required_environment: manifest.runtime.environment?.variables ?? [],
    };
  }

  async listInstalled(actor: Actor) {
    const rows = await this.prisma.agentInstallation.findMany({
      where: { userId: actor.id },
      include: {
        agentVersion: {
          include: { agent: { select: { id: true, slug: true, title: true, summary: true } } },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map((row) => ({
      id: row.id,
      agent_id: row.agentVersion.agent.id,
      agent_version_id: row.agentVersionId,
      slug: row.agentVersion.agent.slug,
      title: row.agentVersion.agent.title,
      summary: row.agentVersion.agent.summary,
      version: row.agentVersion.version,
      install_mode: row.installMode,
      installed_at: row.createdAt,
      updated_at: row.updatedAt,
    }));
  }

  /** 创作者工作台：我的全部商品（含未发布） */
  async listMine(actor: Actor) {
    return this.prisma.agent.findMany({
      where: { ownerId: actor.id },
      include: { currentVersion: { include: { license: true } } },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async createDemo(
    actor: Actor,
    versionId: string,
    body: { input_schema?: unknown; safe_input?: unknown; output?: unknown },
    requestId: string,
  ) {
    const found = await this.requireVersion(versionId);
    if (!canManageAgent(actor, found.agent)) {
      throw new AppError('FORBIDDEN', 'Not the owner of this agent');
    }
    // 规格 §8：已发布/已弃用版本的样例随版本冻结，追加未审核样例必须创建新版本
    if (found.status === 'PUBLISHED' || found.status === 'DEPRECATED') {
      throw new AppError(
        'CONFLICT',
        'Published or deprecated versions are frozen; create a new version to add samples',
      );
    }
    if (!body.input_schema || typeof body.input_schema !== 'object' || Array.isArray(body.input_schema)) {
      throw new AppError('VALIDATION_ERROR', 'input_schema must be a JSON object');
    }
    if (!body.safe_input || typeof body.safe_input !== 'object' || Array.isArray(body.safe_input)) {
      throw new AppError('VALIDATION_ERROR', 'safe_input must be a JSON object');
    }
    const demo = await this.prisma.demo.create({
      data: {
        agentVersionId: versionId,
        inputSchema: body.input_schema as object,
        safeInputJson: body.safe_input as object,
        outputJson: body.output && typeof body.output === 'object' ? (body.output as object) : undefined,
        createdBy: actor.id,
        status: 'READY',
      },
    });
    await this.audit.record({
      actorId: actor.id,
      action: 'demo.created',
      resourceType: 'demo',
      resourceId: demo.id,
      requestId,
      metadata: { agentId: found.agent.id },
    });
    return demo;
  }
}
