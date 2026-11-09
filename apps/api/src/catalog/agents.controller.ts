import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Actor } from '@agenthub/domain';
import { CurrentUser, Public, requireActor } from '../common/decorators';
import {
  CatalogService,
  CreateAgentBody,
  CreateVersionBody,
  UpdateAgentBody,
} from './catalog.service';

@Controller()
export class AgentsController {
  constructor(private readonly catalog: CatalogService) {}

  @Post('agents')
  create(
    @CurrentUser() actor?: Actor,
    @Body() body?: { manifest?: unknown; visibility?: 'PUBLIC' | 'UNLISTED' | 'PRIVATE' },
    @Req() req?: FastifyRequest,
  ) {
    const user = requireActor(actor);
    const input: CreateAgentBody = {
      manifest: body?.manifest,
      visibility: body?.visibility,
    };
    return this.catalog.createAgent(user, input, String(req!.id));
  }

  @Public()
  @Get('agents/:agentId')
  get(@CurrentUser() actor?: Actor, @Param('agentId') agentId?: string) {
    // 游客可访问；未发布商品的可见性由服务层判定（无权限一律 404）
    return this.catalog.getAgent(actor ?? undefined, String(agentId));
  }

  @Public()
  @Get('agents/:agentId/download')
  download(@CurrentUser() actor?: Actor, @Param('agentId') agentId?: string) {
    return this.catalog.downloadPackage(actor ?? undefined, String(agentId));
  }

  @Public()
  @Get('agents/by-slug/:slug')
  getBySlug(@CurrentUser() actor?: Actor, @Param('slug') slug?: string) {
    return this.catalog.getAgentBySlug(actor ?? undefined, String(slug));
  }

  @Get('studio/agents')
  listMine(@CurrentUser() actor?: Actor) {
    return this.catalog.listMine(requireActor(actor));
  }

  @Get('studio/installed')
  listInstalled(@CurrentUser() actor?: Actor) {
    return this.catalog.listInstalled(requireActor(actor));
  }

  @Post('agents/:agentId/install')
  install(
    @CurrentUser() actor?: Actor,
    @Param('agentId') agentId?: string,
    @Req() req?: FastifyRequest,
  ) {
    return this.catalog.installAgent(requireActor(actor), String(agentId), String(req!.id));
  }

  @Post('agent-versions/:versionId/demos')
  createDemo(
    @CurrentUser() actor?: Actor,
    @Param('versionId') versionId?: string,
    @Body() body?: { input_schema?: unknown; safe_input?: unknown; output?: unknown },
    @Req() req?: FastifyRequest,
  ) {
    return this.catalog.createDemo(requireActor(actor), String(versionId), body ?? {}, String(req!.id));
  }

  @Patch('agents/:agentId')
  update(
    @CurrentUser() actor?: Actor,
    @Param('agentId') agentId?: string,
    @Body() body?: UpdateAgentBody,
    @Req() req?: FastifyRequest,
  ) {
    return this.catalog.updateAgent(
      requireActor(actor),
      String(agentId),
      body ?? {},
      String(req!.id),
    );
  }

  @Post('agents/:agentId/versions')
  createVersion(
    @CurrentUser() actor?: Actor,
    @Param('agentId') agentId?: string,
    @Body() body?: { version?: string; manifest?: unknown; release_notes?: string },
    @Req() req?: FastifyRequest,
  ) {
    const user = requireActor(actor);
    const input: CreateVersionBody = {
      version: body?.version,
      manifest: body?.manifest,
      release_notes: body?.release_notes,
    };
    return this.catalog.createVersion(user, String(agentId), input, String(req!.id));
  }

  @Post('agent-versions/:versionId/submit-review')
  submitReview(
    @CurrentUser() actor?: Actor,
    @Param('versionId') versionId?: string,
    @Req() req?: FastifyRequest,
  ) {
    return this.catalog.submitReview(requireActor(actor), String(versionId), String(req!.id));
  }

  @Post('agent-versions/:versionId/publish')
  publish(
    @CurrentUser() actor?: Actor,
    @Param('versionId') versionId?: string,
    @Req() req?: FastifyRequest,
  ) {
    return this.catalog.publish(requireActor(actor), String(versionId), String(req!.id));
  }

  @Post('agent-versions/:versionId/reject')
  reject(
    @CurrentUser() actor?: Actor,
    @Param('versionId') versionId?: string,
    @Body() body?: { reason?: string },
    @Req() req?: FastifyRequest,
  ) {
    return this.catalog.reject(
      requireActor(actor),
      String(versionId),
      String(body?.reason ?? ''),
      String(req!.id),
    );
  }

  @Post('agent-versions/:versionId/deprecate')
  deprecate(
    @CurrentUser() actor?: Actor,
    @Param('versionId') versionId?: string,
    @Req() req?: FastifyRequest,
  ) {
    return this.catalog.deprecate(requireActor(actor), String(versionId), String(req!.id));
  }

  /** 200：下架是状态迁移而非资源创建 */
  @Post('agents/:agentId/delist')
  @HttpCode(HttpStatus.OK)
  delist(
    @CurrentUser() actor?: Actor,
    @Param('agentId') agentId?: string,
    @Req() req?: FastifyRequest,
  ) {
    return this.catalog.delist(requireActor(actor), String(agentId), String(req!.id));
  }
}
