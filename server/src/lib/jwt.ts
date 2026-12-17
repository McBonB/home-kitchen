import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Role } from '../../../shared/constants';
import { env } from './env';

export const JWT_EXPIRES = '7d';

export interface TokenPayload {
  userId: string;
  /** 已入驻的厨房；未入驻的预登录态为 null */
  kitchenId: string | null;
  role?: Role;
  /** member = 已入驻成员；pre = 仅微信登录、尚未入驻 */
  scope: 'member' | 'pre';
}

export function signToken(payload: TokenPayload): string {
  return jwt.sign(payload, env.jwtSecret, { expiresIn: JWT_EXPIRES });
}

export function verifyToken(token: string): TokenPayload | null {
  try {
    return jwt.verify(token, env.jwtSecret) as TokenPayload;
  } catch {
    return null;
  }
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

/** 开发态：按 login code 稳定映射测试 openid（不连微信）。 */
export function mockOpenid(code: string): string {
  return 'mock_' + crypto.createHash('sha256').update(code).digest('hex').slice(0, 24);
}

/** 恒定时间口令比对（对两侧做 sha256 后 timingSafeEqual，避免长度/前缀时序泄漏）。 */
export function passcodeMatches(input: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(String(input ?? '')).digest();
  const b = crypto.createHash('sha256').update(String(expected ?? '')).digest();
  return crypto.timingSafeEqual(a, b) && expected.length > 0;
}
