import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import './env';

export const SERVER_ROOT = path.resolve(__dirname, '../..');
export const REPO_ROOT = path.resolve(SERVER_ROOT, '..');
export const PRISMA_DIR = path.join(SERVER_ROOT, 'prisma');
/** data/ 目录（Git 托管的 catalog.json / catalog.db 在此）；测试可用 CATALOG_DIR 重定向。运行时求值。 */
export function dataDir(): string {
  return process.env.CATALOG_DIR ? path.resolve(process.env.CATALOG_DIR) : path.join(REPO_ROOT, 'data');
}

/** 把 DATABASE_URL（file:…）解析成绝对路径；相对路径以 server/prisma/ 为基准（与 Prisma 一致）。 */
export function resolveDbFile(url: string | undefined): string {
  const raw = (url ?? 'file:../data/kitchen.db').trim();
  const q = raw.indexOf('?');
  const body = q >= 0 ? raw.slice(0, q) : raw;
  if (!body.startsWith('file:')) throw new Error(`DATABASE_URL 必须是 file: 形式：${raw}`);
  let p = body.slice('file:'.length);
  if (p.startsWith('//')) p = p.slice(2);
  if (!path.isAbsolute(p)) p = path.resolve(PRISMA_DIR, p);
  return p;
}

function withConnectionLimit(url: string): string {
  const q = url.indexOf('?');
  const body = q >= 0 ? url.slice(0, q) : url;
  const query = q >= 0 ? url.slice(q + 1) : '';
  if (/(^|&)connection_limit=/.test(query)) return url;
  return query ? `${url}&connection_limit=1` : `${body}?connection_limit=1`;
}

/** 启动时自动同步 Schema（`prisma migrate deploy`），不依赖手跑迁移命令。 */
export function migrateDeploy(dbUrl: string): void {
  // 直接用当前 node 跑 Prisma CLI（不经过 npx，避免 npm run 生命周期里 npx 解析异常）
  const cli = require.resolve('prisma/build/index.js', { paths: [SERVER_ROOT] });
  const r = spawnSync(
    process.execPath,
    [cli, 'migrate', 'deploy', '--schema', path.join(PRISMA_DIR, 'schema.prisma')],
    { cwd: SERVER_ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATABASE_URL: dbUrl } },
  );
  if (r.status !== 0) {
    throw new Error(`prisma migrate deploy 失败（${dbUrl}）：\n${r.stderr?.toString() ?? ''}`);
  }
}

/**
 * 创建 PrismaClient 并强制执行 PRAGMA journal_mode = WAL / busy_timeout = 5000 / foreign_keys = ON。
 * 单连接（connection_limit=1）保证 PRAGMA 作用于后续所有查询；目标目录不存在时自动创建。
 */
export async function createPrisma(opts: { url?: string; migrate?: boolean; pragmas?: boolean } = {}): Promise<PrismaClient> {
  const url = opts.url ?? process.env.DATABASE_URL ?? 'file:../data/kitchen.db';
  const file = resolveDbFile(url);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  if (opts.migrate !== false) migrateDeploy(url);

  const prisma = new PrismaClient({ datasourceUrl: withConnectionLimit(url) });
  if (opts.pragmas !== false) await applyPragmas(prisma);
  return prisma;
}

export async function applyPragmas(prisma: PrismaClient): Promise<void> {
  await prisma.$queryRawUnsafe('PRAGMA journal_mode = WAL');
  await prisma.$queryRawUnsafe('PRAGMA busy_timeout = 5000');
  await prisma.$queryRawUnsafe('PRAGMA foreign_keys = ON');
}

export async function readJournalMode(prisma: PrismaClient): Promise<string> {
  const rows = (await prisma.$queryRawUnsafe('PRAGMA journal_mode')) as Array<{ journal_mode?: string }>;
  return String(rows[0]?.journal_mode ?? '').toLowerCase();
}
