import './lib/env';
import { env } from './lib/env';
import { createPrisma, resolveDbFile } from './lib/prisma';
import { buildApp } from './app';

async function main(): Promise<void> {
  // 主服务启动：缺迁移才跑 DDL；库不是 wal 时切到 wal（此时还没有别的连接，不会锁库）
  const prisma = await createPrisma({ wal: true });
  const app = await buildApp({ prisma, logger: true });
  app.log.info(`数据库：${resolveDbFile(process.env.DATABASE_URL)}`);

  const shutdown = async (signal: string) => {
    app.log.info(`收到 ${signal}，关闭服务`);
    try {
      await app.close();
      await prisma.$disconnect();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  try {
    await app.listen({ port: env.port, host: env.host });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
