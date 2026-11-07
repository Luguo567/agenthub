import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { AppError } from '@agenthub/domain';
import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * 统一错误格式（设计文档 §9.1）：
 * { error: { code, message, request_id, details } }
 * AppError 走领域错误；Nest HttpException 兜底映射；其余一律 500 INTERNAL。
 * 5xx 记录结构化日志，但不记录请求体（§15.3：日志不得含敏感输入）。
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();

    let status = 500;
    let code = 'INTERNAL';
    let message = 'Internal server error';
    let details: Record<string, unknown> = {};

    if (exception instanceof AppError) {
      status = exception.httpStatus;
      code = exception.code;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code =
        status === 401
          ? 'UNAUTHENTICATED'
          : status === 403
            ? 'FORBIDDEN'
            : status === 404
              ? 'NOT_FOUND'
              : 'VALIDATION_ERROR';
      const resp = exception.getResponse();
      if (typeof resp === 'string') {
        message = resp;
      } else {
        const r = resp as Record<string, unknown>;
        message = typeof r.message === 'string' ? r.message : exception.message;
        if (Array.isArray(r.message)) details = { issues: r.message };
      }
    }

    if (status >= 500) {
      console.error(
        JSON.stringify({
          level: 'error',
          request_id: request.id,
          method: request.method,
          url: request.url,
          err: exception instanceof Error ? exception.stack : String(exception),
        }),
      );
    }

    reply.status(status).send({
      error: { code, message, request_id: request.id, details },
    });
  }
}
