import crypto from 'node:crypto';
import { AppError } from '../../lib/errors';

/** 邀请码有效期：7 天 */
export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
/** 每个用户最多同时属于几个厨房（创建 + 加入合计） */
export const MAX_KITCHENS_PER_USER = 3;
export const MAX_KITCHENS_MESSAGE = '最多只能创建或加入 3 个家庭';
export const INVITE_INVALID_MESSAGE = '邀请链接已失效或已重置，请让家人重新发一个';
/** Web 管理后台邀请码登录的无效文案（面向在浏览器里输码的人） */
export const WEB_INVITE_INVALID_MESSAGE = '邀请码无效或已过期，请从小程序获取最新邀请码';

/** 16 位 URL 安全随机码（base64url，无 + / =，可直接进微信分享路径与 query） */
export function generateInviteCode(): string {
  return crypto.randomBytes(12).toString('base64url');
}

/** 新邀请码 + 过期时间，直接可展开进 Kitchen 的 update/create data */
export function freshInvite(now: Date = new Date()) {
  return { inviteCode: generateInviteCode(), inviteExpiresAt: new Date(now.getTime() + INVITE_TTL_MS) };
}

export function inviteIsValid(kitchen: { inviteCode: string | null; inviteExpiresAt: Date | null }, now: Date = new Date()): boolean {
  return !!kitchen.inviteCode && !!kitchen.inviteExpiresAt && kitchen.inviteExpiresAt.getTime() > now.getTime();
}

/** 用户已属于 MAX_KITCHENS_PER_USER 个厨房 → 400 */
export async function assertUnderKitchenCap(count: number): Promise<void> {
  if (count >= MAX_KITCHENS_PER_USER) throw AppError.validation(MAX_KITCHENS_MESSAGE);
}
