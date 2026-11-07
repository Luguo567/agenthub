import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '@agenthub/domain';
import { PrismaClient } from '@agenthub/db';
import { PRISMA } from '../prisma/prisma.module';

/** 机器客户端（阶段 E）的默认只读范围；扩权在阶段 E 单独评审 */
export const DEFAULT_API_KEY_SCOPES = ['search:read', 'agents:read'];

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

@Injectable()
export class ApiKeysService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async create(actor: { id: string }, name: string) {
    // 明文只在创建响应中出现一次，之后只存哈希（设计文档 §12.2）
    const raw = `ah_${randomBytes(32).toString('base64url')}`;
    const apiKey = await this.prisma.apiKey.create({
      data: { userId: actor.id, name, keyHash: sha256(raw), scopes: DEFAULT_API_KEY_SCOPES },
    });
    return {
      id: apiKey.id,
      name: apiKey.name,
      scopes: apiKey.scopes,
      key: raw,
      created_at: apiKey.createdAt,
    };
  }

  async list(actor: { id: string }) {
    return this.prisma.apiKey.findMany({
      where: { userId: actor.id, revokedAt: null },
      select: { id: true, name: true, scopes: true, lastUsedAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async revoke(actor: { id: string }, id: string) {
    const apiKey = await this.prisma.apiKey.findUnique({ where: { id } });
    if (!apiKey || apiKey.userId !== actor.id) {
      // 不区分"不存在"与"不是你的"，避免枚举
      throw new AppError('NOT_FOUND', 'API key not found');
    }
    if (!apiKey.revokedAt) {
      await this.prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    }
    return { id, revoked: true };
  }
}
