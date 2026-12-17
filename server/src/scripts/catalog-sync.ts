/**
 * db:import-catalog  —— 把 data/catalog.json（或 data/catalog.db）幂等导入到运行库的指定厨房
 * db:export-catalog  —— 从运行库读出干净菜单与食材库，写 data/catalog.json + data/catalog.db（绝不含私人表数据）
 * 实现在 src/lib/catalog-sync.ts，这里只是入口。
 *
 * 用法：npm run db:import-catalog -- [--kitchen=<id>] [--source=json|db]
 *       npm run db:export-catalog -- [--kitchen=<id>]
 */
import '../lib/env';
import { catalogSyncCli } from '../lib/catalog-sync';

catalogSyncCli()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((e) => { console.error(e); process.exit(1); });
