# 🍜 出去吃（宝藏餐厅 + 招牌菜反筛 + 自然日记录）与冰箱自然日一键整理（v5）

对应规格 `docs/superpowers/specs/2026-12-21-dining-out-and-fridge-tidy-design.md` §2.2 / §3 / §4.1 / §4.2；设计权威源仍为 v2 规格 `2026-12-17-home-kitchen-design.md`。
**现状：** 出去吃「接口」行由 `server/tests/v5-dining-out.test.ts` 真 SQLite 集成测试走；冰箱自然日「接口」行由 `server/tests/v5-fridge-natural-day-tidy.test.ts` 走。H5 页面行（`web/src/pages/DiningOut.tsx`、`FridgeAlertBanner`、`/dining` Tab）等前端件落地后，在真服务上用浏览器（手机尺寸 390×844）手打并截图留证。

**改表：** v5-01 已落 `Restaurant`、`RestaurantDish`、`DiningOutRecord` 3 张表与 `InventoryBatch.tidiedAt`，Prisma 共 25 张表；3 张 dining 表已进 `server/src/lib/catalog.ts` 的 `PRIVATE_TABLES`（目录导出必须 0 行）。

## 子功能

| # | 形态 × 入口 | 怎么判断成了 |
|---|---|---|
| 1 | 宝藏餐厅列表 `GET /api/v1/dining/restaurants?dish=&cuisine=&q=&favoriteOnly=1` | 要登录（食客 / 大厨平等，无 token `401`）；回 `{ todayDateKey, restaurants, popularDishes, cuisines }`；每家含 `dishes[]`（必点优先 → `sortOrder` → 建立时间）、`matchedDishes[]`（命中 `dish` 或 `q` 的招牌菜，无筛选词为 `[]`）、`visitCount`、`lastVisitDate`；排序 `isFavorite DESC, rating DESC, visitCount DESC, updatedAt DESC`；`?dish= 毛血旺 ` 去空格小写后按 `nameLower` 包含匹配反筛；`?q=` 同时匹配店名 / 商圈 / 备注 / 任意招牌菜名；`?cuisine=` 精确；`favoriteOnly=1` 只回最爱；`favoriteOnly=maybe` → `400 VALIDATION_ERROR` |
| 2 | 热门招牌菜胶囊 `popularDishes[]` + 菜系胶囊 `cuisines[]` | 按本厨房**全部**餐厅招牌菜的 `nameLower` 聚合（展示名取最早一条），回前 20 个 `{ name, restaurantCount, mustOrderCount }`，按店数 → 必点数 → 名称排序；两胶囊不受列表筛选影响（反筛时仍能看到全部） |
| 3 | 记餐厅 `POST /api/v1/dining/restaurants` | Zod `.strict()`；`name` 去空格 1~50 字、`rating` 1~5 整数、`avgPriceYuan` 非负整数、`cuisine` 缺省「其他」；可一次附带 `dishes[]`（同批 `nameLower` 重名只写第一条；与库里重复 `409 DUPLICATE_NAME`，整单回滚）；同厨房重名 → `409 DUPLICATE_NAME`「本厨房已经有叫「×」的啦」；成功 `201` 回 `{ todayDateKey, restaurant }` |
| 4 | 编辑 / 删除餐厅 `PATCH` / `DELETE /api/v1/dining/restaurants/:id` | 改名成已有店名 `409`；改成自己现在的名字放行；`rating: 0` → `400`；删店级联删招牌菜与外出记录；不存在 / 别的厨房的 id → `404 NOT_FOUND` |
| 5 | 招牌菜增改删 `POST /dining/restaurants/:id/dishes`、`PATCH` / `DELETE /api/v1/dining/dishes/:id` | `name` 去空格 1~50 字，`isMustOrder` 布尔，`priceYuan` 非负整数可空；同店 `nameLower` 重复（含「 毛血旺  」这种空白写法）→ `409 DUPLICATE_NAME`；改名撞已有菜 `409`；**删招牌菜不碰历史记录的 `orderedDishes` 菜名快照** |
| 6 | 外出记录列表 `GET /api/v1/dining/records?month=YYYY-MM\|ALL&restaurantId=` | 不传 `month` 默认当前东八区自然月；`month=ALL` 全部；`month=2026-13` / `202612` → `400`；回 `{ todayDateKey, month, summary: { visitCount, restaurantCount, totalCostCents, recordedCostCount }, days: [{ dateKey, records }] }`，`days` 按 `dateKey DESC`、同天 `createdAt DESC`；每条带 `restaurantName / cuisine / area`、`orderedDishes: string[]`、`costCents: number \| null`、`payerName`（没昵称兜底「小馆成员」）；`restaurantId` 不属本厨房 → `404` |
| 7 | 记一笔吃了 `POST /api/v1/dining/records` | `restaurantId` 必填且属本厨房（否则 `404`）；`visitDate` 不传写东八区当天（`22:30` 深夜也是当天），传则 `isValidDateKey` 强校验（`2026-02-30` / `2026-13-01` / `2026-4-1` → `400`）；`costYuan` 可空，非空须 `>= 0` 且最多 2 位小数（`-5` / `12.345` → `400`），换算 `costCents = Math.round(costYuan * 100)`；`orderedDishes` 去首尾空格、去空、保序去重后 JSON 存库；`payerUserId` 须是本厨房成员（否则 `400`）；多余字段 `400`；成功 `201` |
| 8 | 改 / 删外出记录 `PATCH` / `DELETE /api/v1/dining/records/:id` | 只改传了的字段：`costYuan: null` 清空金额、`payerUserId: null` 清付款人；删后同 id 再删 `404`；`costYuan: -1` → `400` |
| 9 | 多厨房隔离 | 别的厨房的 token 碰本厨房的餐厅 / 招牌菜 / 外出记录（改、删、加菜、记账、按 `restaurantId` 查）一律 `404 NOT_FOUND`，本厨房数据毫发无伤；列表只回本厨房数据 |
| 10 | 目录隐私门禁 | `server/src/lib/catalog.ts` 的 `PRIVATE_TABLES` 含 `Restaurant`、`RestaurantDish`、`DiningOutRecord`，`catalog.db` 导出前后私人表必须 0 行 |
| 11 | 冰箱保质期按东八区自然日走（`shanghaiShelfLifeExpiresAt` / `calcDaysLeft` / `calcExpiredDays`） | 入库当天算第 1 天，`N` 天后的东八区 00:00 到期；`12-21` 入库保质 3 天 → `12-24T00:00+08:00` 到期，剩 2 / 1 / 0 天；过期当天算第 1 天。接口行由 `v5-fridge-natural-day-tidy.test.ts` 走 |
| 12 | 冰箱状态 `GET /api/v1/inventory/fridge-status` | 回 `{ todayDateKey, expiredPendingCount, expiredBatches[], expiringSoonCount, expiringItems[] }`；严格只统计本 `kitchenId`；已 sweep 批次的 `qty` 取销毁日志绝对值 |
| 13 | 一键整理 `POST /api/v1/inventory/tidy` | 单事务：未整理的过期 `ACTIVE` 批次 → `EXPIRED_DESTROYED, remainingQty 0, tidiedAt now` 并逐条写损耗日志（条件更新防重）；已 sweep 但 `tidiedAt` 为空的只补 `tidiedAt`（绝不重复写日志）；未过期的好菜绝不整理；回 `{ tidiedCount, tidiedBatchIds, expiredPendingCount }` |
| 14 | 工程 | `npm --prefix server run check`（Prisma generate + 真 `tsc --noEmit` + 全量 Vitest）与 `./scripts/fac-check.sh` 0 错；`catalog-sync.ts` 注释表数为 25 |

## 怎么到这里

- 出去吃（H5 落地后）：食客端底部「🍜 出去吃」Tab（`/dining`）；大厨端「🍳 厨房」快捷区「🍜 出去吃」按钮。
- 冰箱：点菜页顶部 `FridgeAlertBanner`、大厨「仓库」页顶部「⚠️ 已过期待整理」卡 →「🧹 一键整理冰箱」。
