import type { FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { AppError, ok } from '../../lib/errors';
import { requireAuth } from '../../plugins/auth';
import { saveUpload, UPLOAD_MAX_BYTES } from './service';

/** POST /media/upload：multipart 单文件（字段 file），登录即可；压缩转 WebP 落盘。 */
export async function mediaRoutes(app: FastifyInstance): Promise<void> {
  await app.register(multipart, {
    limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 0 },
    throwFileSizeLimit: true,
  });

  app.post('/media/upload', { preHandler: requireAuth }, async (req) => {
    const file = await req.file();
    if (!file) throw AppError.validation('请用 multipart/form-data 上传，字段名为 file');
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of file.file) chunks.push(chunk as Buffer);
    } catch (e) {
      const err = e as { code?: string; statusCode?: number };
      // @fastify/multipart 超限抛 RequestFileTooLargeError（code FST_REQ_FILE_TOO_LARGE / statusCode 413）
      if (err.code === 'FST_REQ_FILE_TOO_LARGE' || err.statusCode === 413) throw AppError.validation('图片不能超过 10MB');
      throw AppError.validation('上传中断或文件不完整');
    } finally {
      await discard(file.file);
    }
    // 流被 multipart 截断（limits.fileSize）时 file.truncated=true：残缺字节流进 sharp 只会报「图片处理失败」，
    // 必须在进 sharp 前明确告知是体积超限
    if (file.file.truncated || file.file.bytesRead > UPLOAD_MAX_BYTES) throw AppError.validation('图片不能超过 10MB');
    return ok(await saveUpload(Buffer.concat(chunks)));
  });
}

/**
 * 兜底排空并销毁文件流：@fastify/multipart 在 limits.fileSize 处截断后，若不再消费，busboy 不会 finish，
 * 请求会以 PrematureCloseError 收尾。排空保证请求干净结束，不残留任何临时句柄（本服务从不落盘临时文件）。
 */
async function discard(stream: AsyncIterable<unknown> & { destroy?: () => void }): Promise<void> {
  try {
    for await (const _ of stream) void _;
  } catch {
    /* 已截断 / 已报错，忽略 */
  }
  stream.destroy?.();
}
