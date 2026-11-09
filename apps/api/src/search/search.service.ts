import { Inject, Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@agenthub/db';
import { LicenseMode, Manifest } from '@agenthub/domain';
import { PRISMA } from '../prisma/prisma.module';

export interface SearchAgentsParams {
  q?: string;
  artifact_type?: string;
  provider?: string;
  license?: string;
  can_download?: string;
  can_modify?: string;
  pricing?: string;
  limit?: string;
  offset?: string;
}

/**
 * 阶段 B 搜索（设计文档 §10.2）：结构化筛选先执行 + 可解释排序。
 * 中文全文检索依赖分词器，MVP 用 ILIKE 子串匹配覆盖中英文，pgvector 语义检索
 * 在阶段 C 接入 GLM embedding 后启用；数据量超过 ~1 万行时再加 pg_trgm GIN 索引。
 */
@Injectable()
export class SearchService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async searchAgents(p: SearchAgentsParams) {
    const q = (p.q ?? '').trim();
    const limit = Math.min(Math.max(Number(p.limit) || 20, 1), 50);
    const offset = Math.max(Number(p.offset) || 0, 0);

    const where: Prisma.AgentWhereInput = {
      visibility: 'PUBLIC',
      moderationStatus: 'PUBLISHED',
    };
    if (p.artifact_type) where.artifactType = p.artifact_type;

    // 规格 §8：搜索候选检查公开版本状态——当前公开版本必须处于已发布状态
    //（弃用后即使商品仍 PUBLISHED 也不出现在搜索结果）
    const cvFilter: Prisma.AgentWhereInput['currentVersion'] = { status: 'PUBLISHED' };
    const licenseFilter: Prisma.LicenseWhereInput = {};
    if (p.license) licenseFilter.mode = p.license as LicenseMode;
    if (p.can_download === 'true') licenseFilter.canDownload = true;
    if (p.can_modify === 'true') licenseFilter.canModify = true;
    if (p.license || p.can_download === 'true' || p.can_modify === 'true') {
      cvFilter.license = licenseFilter;
    }
    if (p.provider) {
      cvFilter.compatibilityClaims = { some: { provider: p.provider } };
    }
    if (p.pricing) {
      // 定价模式存在版本 Manifest 里（Agent 表无该列）
      cvFilter.manifestJson = { path: ['pricing', 'mode'], equals: p.pricing };
    }
    where.currentVersion = cvFilter;
    if (q) {
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { summary: { contains: q, mode: 'insensitive' } },
        { slug: { contains: q, mode: 'insensitive' } },
      ];
    }

    // 先取回候选再打分排序（MVP 数据量小，全量取回保证 total 真实；
    // 规格禁止用固定候选截断伪装全量总数。数据量上来后换 pg_trgm/语义检索再做下推）
    const agents = await this.prisma.agent.findMany({
      where,
      include: {
        owner: { select: { displayName: true } },
        currentVersion: { include: { license: true, compatibilityClaims: true } },
      },
    });

    const ql = q.toLowerCase();
    const scored = agents.map((a) => {
      const reasons: string[] = [];
      let score = 0;
      if (q) {
        if (a.title.toLowerCase().includes(ql)) {
          reasons.push('标题匹配');
          score += 3;
        }
        if (a.summary.toLowerCase().includes(ql)) {
          reasons.push('描述匹配');
          score += 2;
        }
        const manifest = a.currentVersion?.manifestJson as unknown as Manifest | null;
        const categories = manifest?.task_categories ?? [];
        if (
          categories.some(
            (c) => c.toLowerCase().includes(ql) || ql.includes(c.toLowerCase()),
          )
        ) {
          reasons.push('任务类别匹配');
          score += 1;
        }
      }

      const claims = a.currentVersion?.compatibilityClaims ?? [];
      const unverified = claims
        .filter((c) => c.status === 'declared')
        .map((c) => ({ provider: c.provider, model: c.model }));
      const testedAt = claims
        .map((c) => c.testedAt)
        .filter((d): d is Date => d instanceof Date);
      const lastVerifiedAt = testedAt.length
        ? testedAt.reduce((m, d) => (d > m ? d : m))
        : null;

      const manifest = a.currentVersion?.manifestJson as unknown as Manifest | null;
      const canInstall =
        manifest?.runtime?.kind === 'agenthub_hosted' && manifest.pricing?.mode === 'free';
      return {
        id: a.id,
        slug: a.slug,
        title: a.title,
        summary: a.summary,
        artifact_type: a.artifactType,
        creator: a.owner.displayName,
        task_categories: manifest?.task_categories ?? [],
        model_compatibility: claims.map((c) => ({
          provider: c.provider,
          model: c.model,
          status: c.status,
        })),
        can_download: a.currentVersion?.license?.canDownload ?? false,
        can_modify: a.currentVersion?.license?.canModify ?? false,
        pricing_mode:
          manifest?.pricing?.mode ?? 'unknown',
        runtime_kind: manifest?.runtime?.kind ?? 'unknown',
        can_install: canInstall,
        data_sensitivity:
          (a.currentVersion?.manifestJson as unknown as Manifest)?.risk?.data_sensitivity ?? 'unknown',
        published_at: a.currentVersion?.publishedAt ?? a.updatedAt,
        last_verified_at: lastVerifiedAt,
        unverified_claims: unverified,
        match_reasons: reasons,
        _score: score,
      };
    });

    scored.sort(
      (x, y) =>
        y._score - x._score ||
        +new Date(y.published_at) - +new Date(x.published_at),
    );

    return {
      total: scored.length,
      items: scored.slice(offset, offset + limit).map(({ _score, ...card }) => card),
    };
  }
}
