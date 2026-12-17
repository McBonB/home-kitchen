# 私家小馆（home-kitchen）在工厂模式下的规矩

> 1.0.0 · 2026-12-17

- **CI 与全量检查**：本地单仓模式，合并前必跑 `FAC_CHECK=npm --prefix server run check`（包含 Prisma 客户端生成、`tsc --noEmit` 真类型检查、Vitest 全部单测与集成测试；严禁仅用 esbuild 擦除代替类型检查）。小程序侧改动需同步跑 `npm --prefix miniprogram run typecheck`。
- **验收**：后端接口与数据不变量采用 Vitest 真 SQLite 集成测试 + 本地启动 Fastify 实例 curl 实测；小程序侧按项目验收 skill（`.agents/skills/verify-home-kitchen`，开工 P5 建立）完成双视角 Tab、核心页面与 Canvas 渲染核验。
- **分工（遵循本机四段式铁律）**：
  1. 开发（作者）：派 `pi`（`FAC_PI_THINKING=low`，不加短超时）；
  2. 阶段验收：派 `claude`（不加短超时；不通过回到 `pi` 返工再复验）；
  3. 代码审查：派 `codex`（只审不改，按 `references/review.md` 五层审查输出 `YES / NO`）；
  4. 最终终验：全部通过后由主幕僚亲自复核证据并合并。
- **分支与合并**：远端仓库为 `https://github.com/McBonB/home-kitchen.git`（公开仓），主线为 `main`；每个施工单独立开工作树分支 `_tmp/wt-<活名>`，通过验收与审查后压成一个干净提交快进合并回 `main`。
- **部署目标与数据托管**：后端部署在用户的 **AWS 服务器**，HTTPS 域名 **`xiaofan.store`**（反代配置模板置于 `deploy/nginx.home-kitchen.conf`）。**菜单与食材库数据纳入 Git 管理**（`data/catalog.db` + `data/catalog.json`，仅含分类、菜品、菜谱与原材料字典，提供导出/同步脚本）；运行时私人订单、账单、openid 与密钥留在 AWS 本地 `data/kitchen.db` 与 `.env`，严禁推入公开仓库。
- **变基常见冲突和处理**：`server/prisma/schema.prisma` 与 `server/src/app.ts` 路由注册表容易并发冲突；变基时保留双方模型/路由定义后必须重跑 `prisma generate` 与全量 `check`。
- **发版**：按 `v1`、`v2`、`v3` 三个里程碑发版；版本号记录在 `server/package.json`、`miniprogram/project.config.json` 与 `CHANGELOG.md`。
- **禁区**：不许提交 `.env`、真实微信 `AppSecret`、家庭口令、真实 Webhook 密钥、私人运行库 `data/kitchen.db`、`*.db-wal`/`*.db-shm` 或 `uploads/*` 私人照片；严禁删除或绕过 `kitchenId` 租户隔离和“防自己给自己销账”权限校验。
