import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  Actor,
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

// ---------- 公共 / 特权详情视图（App+网页端规格 §7、§8） ----------

const DETAIL_INCLUDE = {
  owner: { select: { displayName: true } },
  versions: {
    orderBy: { createdAt: 'desc' },
    include: { license: true, compatibilityClaims: true, demos: true },
  },
  currentVersion: { include: { license: true, compatibilityClaims: true, demos: true } },
} satisfies Prisma.AgentInclude;

type DetailAgentRow = Prisma.AgentGetPayload<{ include: typeof DETAIL_INCLUDE }>;
type DetailVersionRow = DetailAgentRow['currentVersion'] & {
  license: NonNullable<DetailAgentRow['currentVersion']>['license'];
  compatibilityClaims: NonNullable<DetailAgentRow['currentVersion']>['compatibilityClaims'];
  demos: NonNullable<DetailAgentRow['currentVersion']>['demos'];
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
    // 可用性由服务端给出（规格 §3/§7）：当前公开版本处于已发布状态才可运行
    capabilities: {
      can_run: agent.currentVersion?.status === 'PUBLISHED',
      can_download: agent.currentVersion?.license?.canDownload ?? false,
      can_modify: agent.currentVersion?.license?.canModify ?? false,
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
    const agentStatus = found.agent.moderationStatus as ModerationStatus;
    const nextAgentStatus =
      agentStatus === 'PUBLISHED' ? agentStatus : transitionAgentModeration(agentStatus, 'IN_REVIEW');
    await this.prisma.$transaction([
      this.prisma.agentVersion.update({ where: { id: versionId }, data: { status: nextStatus } }),
      this.prisma.agent.update({
        where: { id: found.agent.id },
        data: { moderationStatus: nextAgentStatus },
      }),
    ]);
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
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.agentVersion.update({
        where: { id: versionId },
        data: { status: nextStatus, publishedAt: now },
      }),
      this.prisma.agent.update({
        where: { id: found.agent.id },
        data: { moderationStatus: nextAgentStatus, currentVersionId: versionId },
      }),
    ]);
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
    await this.prisma.$transaction([
      this.prisma.agentVersion.update({ where: { id: versionId }, data: { status: nextStatus } }),
      this.prisma.agent.update({
        where: { id: found.agent.id },
        data: { moderationStatus: nextAgentStatus },
      }),
    ]);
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
    const nextStatus = transitionAgentVersion(found.status as VersionStatus, 'DEPRECATED');
    const version = await this.prisma.agentVersion.update({
      where: { id: versionId },
      data: { status: nextStatus, deprecatedAt: new Date() },
    });
    await this.audit.record({
      actorId: actor.id,
      action: 'agent_version.deprecated',
      resourceType: 'agent_version',
      resourceId: versionId,
      requestId,
      metadata: { agentId: found.agent.id },
    });
    return { id: version.id, status: version.status };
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
