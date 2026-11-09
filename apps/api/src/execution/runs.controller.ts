import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Actor } from '@agenthub/domain';
import { CurrentUser, requireActor } from '../common/decorators';
import { ExecutionService } from './execution.service';

@Controller('runs')
export class RunsController {
  constructor(private readonly execution: ExecutionService) {}

  /** 202 + run id：长任务契约（设计文档 §9），客户端轮询 GET /runs/:id */
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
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

  /** 200：取消是状态迁移而非资源创建 */
  @Post(':runId/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@CurrentUser() actor?: Actor, @Param('runId') runId?: string, @Req() req?: FastifyRequest) {
    return this.execution.cancelRun(requireActor(actor), String(runId), String(req!.id));
  }
}
