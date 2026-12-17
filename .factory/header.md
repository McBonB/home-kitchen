# home-kitchen 派工统一守则（每份任务书自动携带）

1. **设计权威源**：所有表结构、接口契约、错误码与业务规则以 `docs/superpowers/specs/2026-12-17-home-kitchen-design.md`（v2）为准，实施拆解以 `docs/superpowers/plans/2026-12-17-home-kitchen-implementation-plan.md` 为准。
2. **多家庭底座不可破坏**：所有业务查询与写入必须强制带 `kitchenId` 过滤，严禁跨厨房越权读写。
3. **关键安全与数据不变量**：
   - 保质期双保险：所有可用库存查询必须实时过滤 `status = 'ACTIVE' AND remainingQty > 0 AND expiresAt > NOW()`；
   - 防自销账铁律：账单状态变更与 3:1 换算必须强校验 `operatorId === bill.creditorChefId && operatorId !== bill.dinerId`（仅在 `DEV_ALLOW_SELF_VERIFY === 'true'` 时允许本地单号联调，默认关闭）；
   - 原子事务：金币变动、账单换算、采购批量入库、FIFO 扣库必须包裹在 Prisma `$transaction` 中。
4. **验证门禁**：交付前必须通过真实的 `tsc --noEmit` 类型检查与对应 Vitest 测试，严禁跳过或弱化断言；禁止提交 `_tmp/`、`.env`、`data/kitchen.db`、`*.db-wal`、`*.db-shm`、`uploads/`（仅允许提交干净的菜单与食材库 `data/catalog.db` / `data/catalog.json`）。
5. **只做本件范围**：严禁顺手重构无关模块或提前实现后续版本的未授权需求。
