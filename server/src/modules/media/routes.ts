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
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 413) throw AppError.validation('图片不能超过 10MB');
      throw AppError.validation('上传中断或文件不完整');
    }
    return ok(await saveUpload(Buffer.concat(chunks)));
  });
}
