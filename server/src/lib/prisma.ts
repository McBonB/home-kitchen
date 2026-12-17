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

/** 跑 `prisma migrate deploy`（会执行 DDL）。只在库真的缺表/缺迁移时调用：主服务保持连接时跑 DDL 会把 SQLite 锁死。 */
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

/** 仓库里的迁移目录名（含 migration.sql 的才算）。 */
export function migrationNames(): string[] {
  const dir = path.join(PRISMA_DIR, 'migrations');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'migration.sql')))
    .map((d) => d.name)
    .sort();
}

/** 读已有表名与已应用的迁移名（只读查询，不改日志模式、不建任何文件）。 */
async function readSchemaState(prisma: PrismaClient): Promise<{ tables: Set<string>; applied: Set<string> }> {
  const tables = (await prisma.$queryRawUnsafe(`SELECT name FROM sqlite_master WHERE type='table'`)) as Array<{ name: string }>;
  const names = new Set(tables.map((t) => t.name));
  let applied = new Set<string>();
  if (names.has('_prisma_migrations')) {
    const rows = (await prisma.$queryRawUnsafe(`SELECT migration_name FROM _prisma_migrations`)) as Array<{ migration_name: string }>;
    applied = new Set(rows.map((r) => r.migration_name));
  }
  return { tables: names, applied };
}

/** 库里是否还有没建的表/没应用的迁移（有才需要跑 DDL）。 */
export function pendingMigrations(state: { tables: Set<string>; applied: Set<string> }): string[] {
  if (!state.tables.has('_prisma_migrations') && !state.tables.has('Kitchen')) return migrationNames();
  if (!state.tables.has('_prisma_migrations')) return []; // 有表但没有迁移元数据：视为已建好，不再重跑 DDL
  return migrationNames().filter((n) => !state.applied.has(n));
}

/**
 * 创建 PrismaClient 并设 PRAGMA busy_timeout = 5000 / foreign_keys = ON。
 * - migrate（默认 'auto'）：先查库里有没有待执行的迁移，只有空库/缺表/缺迁移才跑 `prisma migrate deploy`；
 *   已建好的库绝不重复执行 DDL —— 这样主服务保持连接时，CLI（导入/导出目录）也能安全连同一个库。
 * - journal_mode：只在刚建库或显式 wal: true（主服务启动）且当前不是 wal 时才设 WAL，其余情况不强刷。
 * - 单连接（connection_limit=1）保证 PRAGMA 作用于后续所有查询；目标目录不存在时自动创建。
 */
export async function createPrisma(
  opts: { url?: string; migrate?: boolean; pragmas?: boolean; wal?: boolean } = {},
): Promise<PrismaClient> {
  const url = opts.url ?? process.env.DATABASE_URL ?? 'file:../data/kitchen.db';
  const file = resolveDbFile(url);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  let prisma = new PrismaClient({ datasourceUrl: withConnectionLimit(url) });
  let fresh = false;
  if (opts.migrate !== false) {
    const state = await readSchemaState(prisma);
    if (pendingMigrations(state).length > 0) {
      await prisma.$disconnect();
      migrateDeploy(url);
      prisma = new PrismaClient({ datasourceUrl: withConnectionLimit(url) });
      fresh = true;
    }
  }
  if (opts.pragmas !== false) await applyPragmas(prisma, { wal: fresh || opts.wal === true });
  return prisma;
}

/** busy_timeout / foreign_keys 一定设；WAL 只在需要且当前不是 wal 时才切（已是 wal 就不再发 journal_mode 语句）。 */
export async function applyPragmas(prisma: PrismaClient, o: { wal?: boolean } = {}): Promise<void> {
  await prisma.$queryRawUnsafe('PRAGMA busy_timeout = 5000');
  await prisma.$queryRawUnsafe('PRAGMA foreign_keys = ON');
  if (o.wal && (await readJournalMode(prisma)) !== 'wal') await prisma.$queryRawUnsafe('PRAGMA journal_mode = WAL');
}

export async function readJournalMode(prisma: PrismaClient): Promise<string> {
  const rows = (await prisma.$queryRawUnsafe('PRAGMA journal_mode')) as Array<{ journal_mode?: string }>;
  return String(rows[0]?.journal_mode ?? '').toLowerCase();
}

/** 不开数据库连接、直接读文件头判断日志模式（1 = rollback journal，2 = WAL）；文件不存在返回 null。 */
export function journalModeFromFile(file: string): 'delete' | 'wal' | null {
  if (!fs.existsSync(file)) return null;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(100);
    fs.readSync(fd, buf, 0, 100, 0);
    if (buf.subarray(0, 16).toString('binary') !== 'SQLite format 3\u0000') return null;
    return buf.readUInt16BE(18) === 2 ? 'wal' : 'delete';
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 归一 SQLite 文件头里随「写了几次 / 哪个版本库写的」变化的字段，让导出产物在不同机器、不同进程间字节一致：
 * 偏移 24 的变更计数、偏移 92 的 version-valid-for（必须等于变更计数）、偏移 96 的写入方 SQLite 版本号。
 * 只改这 12 个字节的元信息，表数据不动；库必须在所有连接断开后再归一。
 */
export function normalizeSqliteHeader(file: string, changeCounter = 1, sqliteVersion = 3045000): void {
  const fd = fs.openSync(file, 'r+');
  try {
    const head = Buffer.alloc(100);
    fs.readSync(fd, head, 0, 100, 0);
    if (head.subarray(0, 16).toString('binary') !== 'SQLite format 3\u0000') throw new Error(`不是 SQLite 库：${file}`);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(changeCounter, 0);
    const version = Buffer.alloc(4);
    version.writeUInt32BE(sqliteVersion, 0);
    fs.writeSync(fd, counter, 0, 4, 24);
    fs.writeSync(fd, counter, 0, 4, 92);
    fs.writeSync(fd, version, 0, 4, 96);
  } finally {
    fs.closeSync(fd);
  }
}
