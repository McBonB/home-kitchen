import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { ERROR_CODES } from '../../../shared/constants';
import { AppError, errorBody } from '../lib/errors';

/** 统一响应协议：成功 { ok:true, data }，失败 { ok:false, error:{ code, message, details? } }。 */
export function errorHandlerPlugin(app: FastifyInstance): void {
  app.setNotFoundHandler((_req: FastifyRequest, reply: FastifyReply) => {
    reply.status(404).send(errorBody(ERROR_CODES.NOT_FOUND, '接口不存在'));
  });

  app.setErrorHandler((err: Error, _req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof AppError) {
      reply.status(err.status).send(errorBody(err.code, err.message, err.details));
      return;
    }
    if (err instanceof ZodError) {
      reply.status(400).send(errorBody(ERROR_CODES.VALIDATION_ERROR, '请求参数不合法', err.issues));
      return;
    }
    // Fastify 原生校验/解析错误（JSON 格式错、Content-Type 不符等）
    const e = err as Error & { validation?: unknown; statusCode?: number };
    if (e.validation) {
      reply.status(400).send(errorBody(ERROR_CODES.VALIDATION_ERROR, '请求参数不合法', e.validation));
      return;
    }
    const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
    if (status === 500) app.log.error(err);
    reply.status(status).send(errorBody(status === 500 ? ERROR_CODES.INTERNAL_ERROR : ERROR_CODES.VALIDATION_ERROR, status === 500 ? '服务器内部错误' : e.message));
  });
}
