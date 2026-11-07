import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Actor } from '@agenthub/domain';
import { CurrentUser, requireActor } from '../common/decorators';
import { ExecutionService } from './execution.service';

@Controller('runs')
export class RunsController {
  constructor(private readonly execution: ExecutionService) {}

  @Post()
  create(
    @CurrentUser() actor?: Actor,
    @Body() body?: { agent_version_id?: string; input?: unknown },
    @Req() req?: FastifyRequest,
  ) {
    return this.execution.createRun(
      requireActor(actor),
      { agent_version_id: body?.agent_version_id, input: body?.input },
      String(req!.id),
    );
  }

  @Get(':runId')
  get(@CurrentUser() actor?: Actor, @Param('runId') runId?: string) {
    return this.execution.getRun(requireActor(actor), String(runId));
  }

  @Post(':runId/cancel')
  cancel(@CurrentUser() actor?: Actor, @Param('runId') runId?: string, @Req() req?: FastifyRequest) {
    return this.execution.cancelRun(requireActor(actor), String(runId), String(req!.id));
  }
}
