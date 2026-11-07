import { Body, Controller, Delete, Get, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Actor } from '@agenthub/domain';
import { CurrentUser, requireActor } from '../common/decorators';
import { ApiKeysService } from './api-keys.service';
import { AuditService } from '../audit/audit.service';

@Controller('api-keys')
export class ApiKeysController {
  constructor(
    private readonly keys: ApiKeysService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  async create(
    @CurrentUser() actor?: Actor,
    @Body() body?: { name?: string },
    @Req() req?: FastifyRequest,
  ) {
    const user = requireActor(actor);
    const created = await this.keys.create(user, String(body?.name ?? '').trim() || 'default');
    await this.audit.record({
      actorId: user.id,
      action: 'api_key.created',
      resourceType: 'api_key',
      resourceId: created.id,
      requestId: String(req!.id),
    });
    return created;
  }

  @Get()
  list(@CurrentUser() actor?: Actor) {
    return this.keys.list(requireActor(actor));
  }

  @Delete(':id')
  async revoke(
    @CurrentUser() actor?: Actor,
    @Param('id') id?: string,
    @Req() req?: FastifyRequest,
  ) {
    const user = requireActor(actor);
    const result = await this.keys.revoke(user, String(id));
    await this.audit.record({
      actorId: user.id,
      action: 'api_key.revoked',
      resourceType: 'api_key',
      resourceId: result.id,
      requestId: String(req!.id),
    });
    return result;
  }
}
