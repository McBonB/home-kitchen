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

## 怎么操作

```bash
./.agents/skills/verify-home-kitchen/scripts/verify-check.sh
npm --prefix server run check      # 含 v5-dining-out.test.ts 与 v5-fridge-natural-day-tidy.test.ts
./scripts/fac-check.sh
```

1. **接口闭环（第 1~10 行，服务起着就能打）**：`verify-ctl.sh start` → 以两个昵称各拿一个大厨 / 食客 token（`POST /auth/web-login`）。食客 `POST /dining/restaurants {"name":"蜀大侠","cuisine":"川菜","area":"国贸","dishes":[{"name":"毛血旺"},{"name":"鸭肠"}]}` → `201`；大厨再建同名 → `409`。再建两家带「毛血旺」的店 → `GET /dining/restaurants?dish=%20毛血旺%20` 只回这两家、`matchedDishes` 为「毛血旺」、`popularDishes[0].restaurantCount === 2`。
2. **筛选**：`?cuisine=川菜&favoriteOnly=1` 先为空 → `PATCH` 一家 `{"isFavorite":true}` 后只回它；`?q=国贸` 按商圈命中、`?q=烤鸭` 按招牌菜命中；`?favoriteOnly=maybe` → `400`。
3. **招牌菜**：同店 `POST .../dishes {"name":" 毛血旺 "}` → `409`；`DELETE /dining/dishes/:id` 后历史记录的 `orderedDishes` 仍有「毛血旺」。
4. **记录**：`POST /dining/records {"restaurantId":...,"orderedDishes":["毛血旺"," 毛血旺 "],"costYuan":128}` → `visitDate` 为东八区当天、`costCents 12800`、菜名去重；补录 `visitDate:"2026-11-15"` 后 `GET /dining/records?month=2026-11` 的 `summary.totalCostCents` 只算 11 月，`month=ALL` 合计。`2026-02-30` / `costYuan:-5` / `12.345` / `10000001` 一律 `400`。
5. **改记录换店**：`PATCH /dining/records/:id {"restaurantId":<同厨房另一家>}` → `restaurantName` 变为新店；换成别的厨房的店 id → `404` 且库里仍是原店。
6. **隔离**：换隔壁厨房的 token 打上面任何带 id 的接口 → 一律 `404`，原厨房 `GET` 列表不变。
7. **冰箱（第 11~13 行）**：`POST /inventory/batches` 入库一批已过期（保质期填过去的日子）→ `GET /inventory/fridge-status` 的 `expiredPendingCount` 加 1 → `POST /inventory/tidy` 回 `tidiedCount 1`，再查 `fridge-status` 归 0、`GET /inventory/logs` 多一条损耗；再点一次 `tidiedCount 0`（不重复写日志）。
8. **隐私门禁（第 10 行）**：`sqlite3 data/catalog.db "select count(*) from Restaurant"` 三张 dining 表都是 0 行（没装 sqlite3 就看 `PRIVATE_TABLES` 单测）。
9. **H5（页面件落地后补）**：手机尺寸打开 `/kitchen/dining`，点「毛血旺」胶囊 → 列表只剩两家且菜名高亮；切月份看月汇总；记一笔后店卡「去过 N 次」加 1。

## 容易看错的地方

- **「出去吃」不是记账**：`costYuan` 选填，不填就是 `null`，不计入 `totalCostCents`；`recordedCostCount` 才是「填了金额的笔数」，和 `visitCount` 不一定相等。
- **自然日按东八区走，不按服务器时区**：晚上 22:30 记一笔 `visitDate` 是当天，不是明天；测试里把系统时间钉在 `2026-12-21T22:30+08:00`，别拿 UTC 的「今天」去对。
- **`month` 缺省是「当前自然月」，不是全部**：想看历史合计要显式 `?month=ALL`；`month=ALL` 时回包 `month` 就是字面 `"ALL"`。
- **`matchedDishes` 只在带 `dish` 或 `q` 时有内容**：不带筛选词每家都是 `[]`，不是丢了；`q` 命中的菜也会出现在里面。
- **`popularDishes` / `cuisines` 永远按全厨房算**：反筛「毛血旺」时胶囊里照样有「烤鸭」，这样才不用清筛选就能换一个；只统计还在的招牌菜，删菜后它的店数会减。
- **删招牌菜不动历史**：`orderedDishes` 是记一笔时的菜名快照（JSON 字符串），和招牌菜表没有外键。
- **`visitCount` / `lastVisitDate` 按 `visitDate` 算，不是按创建时间**：补录上月的记录，`lastVisitDate` 仍是今天那笔的日期。
- **金额上限 10_000_000 元是硬顶**：超过（含 `10_000_000.01`）直接 `400`，不是四舍五入；原因是分要放进 32 位整数，`21_474_836.48` 元会把库撑爆。餐厅 `avgPriceYuan`、招牌菜 `priceYuan` 同上限。
- **`PATCH` 餐厅不收 `dishes`**：想加菜走 `POST /dining/restaurants/:id/dishes`；在 `PATCH` 里带 `dishes` 会整单 `400`，不会悄悄忽略。所有 body 都是 `.strict()`，多一个字段就 `400`。
- **同店招牌菜重名按 `nameLower` 判**：「毛血旺」「 毛血旺  」「毛血旺」算同一道，`409`；但不同店可以有同名菜（这正是反筛的基础）。
- **跨厨房一律 `404` 不是 `403`**：别的厨房的餐厅 / 招牌菜 / 记录 id 对你来说等于不存在；只有「付款人不是本厨房成员」是 `400`。
- **冰箱「入库当天算第 1 天」**：12-21 入库保质 3 天 → 12-24 东八区 00:00 到期，列表显示剩 2 天，不是 3。
