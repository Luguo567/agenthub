import { Inject, Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@agenthub/db';
import { PRISMA } from '../prisma/prisma.module';

export interface AuditEntry {
  actorId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  requestId?: string | null;
  ipHash?: string | null;
  metadata?: object;
}

/**
 * 审计日志（设计文档 §8.4）。只增不改。
 * 写入失败不阻塞业务请求，但必须留下错误日志——审计缺失本身是安全事件。
 */
@Injectable()
export class AuditService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          actorId: entry.actorId ?? null,
          action: entry.action,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId ?? null,
          requestId: entry.requestId ?? null,
          ipHash: entry.ipHash ?? null,
          metadataJson:
            entry.metadata === undefined
              ? undefined
              : (entry.metadata as unknown as Prisma.InputJsonValue),
        },
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'audit_write_failed',
          action: entry.action,
          err: String(err),
        }),
      );
    }
  }
}
