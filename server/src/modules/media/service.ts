import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp, { type Metadata, type OutputInfo } from 'sharp';
import { AppError } from '../../lib/errors';
import { env } from '../../lib/env';

export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
/** 识别真实图片格式用的魔数（不信后缀名、不信 multipart 的 mimetype）。 */
const SIGNATURES: Array<{ format: 'jpeg' | 'png' | 'webp' | 'heic' | 'heif'; test: (b: Buffer) => boolean }> = [
  { format: 'jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { format: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { format: 'webp', test: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
  { format: 'heic', test: (b) => b.subarray(4, 8).toString('ascii') === 'ftyp' && /^heic|^heix|^hevc/.test(b.subarray(8, 12).toString('ascii')) },
  { format: 'heif', test: (b) => b.subarray(4, 8).toString('ascii') === 'ftyp' && /^mif1|^msf1|^heim/.test(b.subarray(8, 12).toString('ascii')) },
];
export const ALLOWED_IMAGE_FORMATS = ['jpeg', 'png', 'webp', 'heic', 'heif'] as const;

/** 上传落盘目录：环境变量 UPLOAD_DIR，默认仓库根 uploads/（已 gitignore，测试与验收必须指到临时目录）。 */
export function uploadDir(): string {
  const raw = (env.uploadDir ?? '').trim();
  if (!raw) return path.join(path.resolve(__dirname, '../../../..'), 'uploads');
  return path.resolve(raw);
}

export function sniffImageFormat(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  return SIGNATURES.find((s) => s.test(buf))?.format ?? null;
}

export interface UploadResult {
  url: string;
  width: number;
  height: number;
  size: number;
}

/**
 * 校验 + 压缩：魔数白名单 → sharp 元数据复核真实格式 → 自动旋正 → 最大宽 1200（不放大）→ WebP(82)。
 * 全部在内存里完成后才落盘到 <UPLOAD_DIR>/YYYY-MM/<uuid>.webp；任何一步失败都不会留下残余文件。
 */
export async function saveUpload(input: Buffer, now = new Date()): Promise<UploadResult> {
  if (!input.length) throw AppError.validation('上传文件为空');
  if (input.length > UPLOAD_MAX_BYTES) throw AppError.validation('图片不能超过 10MB');
  const sniffed = sniffImageFormat(input);
  if (!sniffed) throw AppError.validation('只支持 JPG / PNG / WebP / HEIC 图片');

  let meta: Metadata;
  try {
    meta = await sharp(input, { limitInputPixels: 80_000_000, failOn: 'error' }).metadata();
  } catch {
    throw AppError.validation('图片文件损坏或不是真实图片');
  }
  if (!meta.format || !(ALLOWED_IMAGE_FORMATS as readonly string[]).includes(meta.format)) {
    throw AppError.validation('只支持 JPG / PNG / WebP / HEIC 图片');
  }

  let out: { data: Buffer; info: OutputInfo };
  try {
    out = await sharp(input, { limitInputPixels: 80_000_000, failOn: 'error' })
      .rotate()
      .resize({ width: 1200, withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw AppError.validation('图片处理失败，请换一张试试');
  }

  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const name = `${crypto.randomUUID()}.webp`;
  const dir = path.join(uploadDir(), month);
  const file = path.join(dir, name);
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(file, out.data, { flag: 'wx' });
  } catch (e) {
    await fs.promises.rm(file, { force: true }).catch(() => {});
    throw e;
  }
  return { url: `/uploads/${month}/${name}`, width: out.info.width, height: out.info.height, size: out.data.length };
}
