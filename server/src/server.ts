import './lib/env';
import { env } from './lib/env';
import fs from 'node:fs';
import { createPrisma, resolveDbFile } from './lib/prisma';
import { uploadDir } from './modules/media/service';
import { buildApp } from './app';
import { runDailyExpiryDigest, runExpirySweep, startExpiryJob } from './jobs/expiry-job';

async function main(): Promise<void> {
  // 主服务启动：缺迁移才跑 DDL；库不是 wal 时切到 wal（此时还没有别的连接，不会锁库）
  const prisma = await createPrisma({ wal: true });
  // 上传目录（默认仓库根 uploads/，已 gitignore）：先建好，/uploads/ 静态托管才能挂上
  fs.mkdirSync(uploadDir(), { recursive: true });
  const app = await buildApp({ prisma, logger: true });
  app.log.info(`数据库：${resolveDbFile(process.env.DATABASE_URL)}`);

  // 保质期双保险之二：每小时幂等销毁到期批次（读时过滤见 getActiveInventoryMap）。测试环境不启动，由用例显式调 runExpirySweep。
  // 每小时：先销毁到期批次，再跑每日临期/销毁播报（东八区 expiryDigestHour 点各发 1 次）。测试环境不启动。
  const stopExpiryJob = startExpiryJob(prisma, {
    enabled: env.nodeEnv !== 'test',
    onError: (err) => app.log.error(err, '过期销毁任务失败'),
    afterSweep: () => {
      runDailyExpiryDigest(prisma, app.notify, new Date()).catch((err) => app.log.error(err, '每日临期播报失败'));
    },
  });
  void runExpirySweep(prisma)
    .then((r) => app.log.info(`启动销毁到期批次：${r.destroyedCount} 个`))
    .catch((err) => app.log.error(err, '启动销毁到期批次失败'));

  const shutdown = async (signal: string) => {
    app.log.info(`收到 ${signal}，关闭服务`);
    try {
      stopExpiryJob();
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
