import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

// 读取 server/.env（存在才读；已设置的进程环境变量优先，不覆盖）。
const envFile = path.resolve(__dirname, '../../.env');
if (fs.existsSync(envFile)) dotenv.config({ path: envFile, override: false });

function flag(name: string): boolean {
  return process.env[name] === 'true';
}

export const env = {
  get port(): number {
    return Number(process.env.PORT ?? 3100);
  },
  get host(): string {
    return process.env.HOST ?? '127.0.0.1';
  },
  get nodeEnv(): string {
    return process.env.NODE_ENV ?? 'development';
  },
  get jwtSecret(): string {
    const s = process.env.JWT_SECRET;
    if (!s || s.length < 16) throw new Error('JWT_SECRET 未设置或过短（至少 16 位）');
    return s;
  },
  get familyJoinPasscode(): string {
    return process.env.FAMILY_JOIN_PASSCODE ?? '';
  },
  get devMockWxLogin(): boolean {
    return flag('DEV_MOCK_WX_LOGIN');
  },
  get devAllowSelfVerify(): boolean {
    return flag('DEV_ALLOW_SELF_VERIFY');
  },
  /** 本地联调开关：为 true 时允许 Webhook 指向回环 / 私网地址（默认关闭，防盲 SSRF）。 */
  get devAllowLocalWebhook(): boolean {
    return flag('DEV_ALLOW_LOCAL_WEBHOOK');
  },
  get wxAppid(): string {
    return process.env.WX_APPID ?? '';
  },
  get wxAppsecret(): string {
    return process.env.WX_APPSECRET ?? '';
  },
  /** 图片上传落盘目录；默认仓库根 uploads/（不进 Git）。测试与验收必须设成临时目录。 */
  get uploadDir(): string | undefined {
    return process.env.UPLOAD_DIR;
  },
  /** 可选微信订阅消息通道：4 个模板 ID 都为空时通道完全静默（不发请求、不写日志）。 */
  get wxSubTemplateOrder(): string {
    return process.env.WX_SUB_TEMPLATE_ORDER ?? '';
  },
  get wxSubTemplateServed(): string {
    return process.env.WX_SUB_TEMPLATE_SERVED ?? '';
  },
  get wxSubTemplateWish(): string {
    return process.env.WX_SUB_TEMPLATE_WISH ?? '';
  },
  get wxSubTemplateReward(): string {
    return process.env.WX_SUB_TEMPLATE_REWARD ?? '';
  },
  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  },
};
