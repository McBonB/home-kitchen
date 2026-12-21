# 🍜 出去吃（宝藏餐厅 + 招牌菜反筛 + 自然日记录）与冰箱自然日一键整理（v5）

对应规格 `docs/superpowers/specs/2026-12-21-dining-out-and-fridge-tidy-design.md` §2.2 / §3 / §4.1 / §4.2；设计权威源仍为 v2 规格 `2026-12-17-home-kitchen-design.md`。
**现状：** 出去吃「接口」行由 `server/tests/v5-dining-out.test.ts` 真 SQLite 集成测试走；冰箱自然日「接口」行由 `server/tests/v5-fridge-natural-day-tidy.test.ts` 走。H5 页面行（`web/src/pages/DiningOut.tsx`、`FridgeAlertBanner`、`/dining` Tab）等前端件落地后，在真服务上用浏览器（手机尺寸 390×844）手打并截图留证。

**H5 页面行（v5-03 已落地）：** `web/src/pages/DiningOut.tsx`（+ `web/src/pages/dining/{RestaurantsView,RestaurantSheet,RecordSheet,RecordsView}.tsx`）、`web/src/components/FridgeAlertBanner.tsx`、食客 5 Tab `/dining`，在真服务上用 390×844 视口走第 15~19 行。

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
| 15 | 食客端 5 Tab「🍜 出去吃」`/dining` | 底部依次 `🍽️ 点菜`·`🍜 出去吃`·`🧾 订单`·`📸 打卡`·`👤 我的`；点菜页「点菜」Tab 只在 `/`、`/blindbox`、`/wish` 高亮，进 `/dining` 高亮「出去吃」 |
| 16 | 冰箱提醒 `FridgeAlertBanner`（点菜页 / 仓库页 `expired-only`，出去吃页 `full`） | 有过期待整理批次（`fridge-status.expiredPendingCount > 0`）→ 红卡「🧊 冰箱有 N 批食材已过期（如 生菜已过期 2 天），一键整理 →」；点开弹层列出每批食材 / 分区 / 到期自然日 / 已过期天数 / 坏了多少（已自动销毁的标「待确认」）；底栏「🧹 一键整理冰箱（全部清空）」→ `POST /inventory/tidy`，toast「已清理 N 批过期食材」，红卡消失，所在页重拉（点菜重拉菜单、仓库重拉库存）。`full` 且无过期、但有 `daysLeft <= 1` 的食材 → 蓝色温和条「🧊 冰箱里 番茄今日到期、鸡蛋明日到期，出去吃前留意下哦」（不可点、不阻断）。没过期也没临期 / 接口失败 → 整块不渲染 |
| 17 | 大厨直达 `/dining` | 大厨「🍳 厨房」快捷区「🍜 出去吃」→ `/dining`：**不**被踢回 `/chef/orders`，无底部 TabBar，顶部有 `‹` 返回键回 `/chef/kitchen`，身份仍是大厨 |
| 18 | 宝藏餐厅视图 | 顶部 `🏪 宝藏餐厅` / `📅 自然日记录` 双段 + 右上「＋ 记餐厅」。搜索框（300ms 防抖）匹配招牌菜 / 店名 / 商圈，带「清空」；横向胶囊「全部 + 热门招牌菜（店数）」，点胶囊以 `dish=` 反筛，列出「命中 N 家有「×」」，命中的招牌菜橘色加粗高亮；菜系胶囊、「⭐ 只看最爱」、「🎲 随机挑一家」（当前筛选结果里摇一家，出橘框结果卡，可「再摇一次」/「🍽️ 记一笔吃了」）。店卡：菜系图标或封面、店名（最爱带 ⭐）、星级、菜系 / 商圈 / 人均、招牌菜胶囊（必点带 ★、参考价）、「去过 N 次 · 最近 YYYY-MM-DD」或「还没去过」、「编辑 / 管招牌菜」「🍽️ 记一笔吃了」 |
| 19 | 记餐厅 / 编辑餐厅弹层 | 店名 *、菜系 *（13 个预设标签 + 自由输入）、商圈、人均（整数元）、星级 1–5、⭐ 最爱、备注、封面上传；同一弹层内「招牌菜」可加 / 删 / 切「★ 必点」/ 填参考价与点评。新建一次性带 `dishes[]`；编辑已有店走 `PATCH /dining/restaurants/:id`（不带 dishes）+ 逐道 `POST .../dishes` / `PATCH /dining/dishes/:id` / `DELETE /dining/dishes/:id`。同店重名菜前端先拦；店名重名、菜重名由后端 409 报给用户。底部「删除」→ 二次确认「删除这家餐厅？」→ 级联删招牌菜与记录 |
| 20 | 记一笔吃了 / 补录 / 编辑弹层 | 预选餐厅或下拉选店；日期 `<input type=date>` 默认服务端/东八区当天、不许选未来；勾选该店招牌菜（必点带 ★）+ 手填别的菜（「、」「,」分隔）；金额选填（元，非负、最多 2 位小数，上限 10_000_000）、一句点评、实拍图上传。买单人下拉**只在大厨视角出现**（`/kitchen/members` 后端限大厨，食客不请求）。记完店卡「去过 N 次」+1；补录后「自然日记录」月统计更新 |
| 21 | 自然日记录视图 | 月份栏 `‹ 2026年12月 ›` +「全部」/「看本月」切换；汇总卡「📅 外出 X 次 · Y 家店」，仅 `recordedCostCount > 0` 时显示「已记金额 ¥Z（N 笔）」；按东八区自然日倒序分组，日期标「（今天）/（昨天）/（明天）」，每顿显示店名 / 菜系 / 商圈、招牌菜胶囊、金额、买单人、点评、照片，「编辑」「删除」（删除有二次确认） |
| 22 | 仓库页 `CRITICAL` 徽章与自然日倒计时 | `web/src/pages/chef/Warehouse.tsx` 的 `BADGE` 含 `CRITICAL → 红（danger）`；24 小时内到期显红徽章「红 · 今日到期」，临期「黄 · 明日到期」，其余「绿 · 剩 N 天」；批次行「临期 / 新鲜 · 今日到期 / 明日到期 / 剩 N 天」；无有效批次「空 · —」 |
| 23 | 390×844 零横向溢出 | 点菜 / 出去吃（列表、反筛、记录）/ 大厨出去吃 / 仓库，`documentElement.scrollWidth <= clientWidth`，控制台 0 报错 |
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
9. **H5（第 15~23 行，`verify-ctl.sh start` 后另起 web）**：`cd web && VITE_API_TARGET=http://127.0.0.1:<PORT> npx vite`（`/api`、`/uploads` 代理到真服务），浏览器 390×844 打开 `/kitchen/`，用 `POST /auth/web-login` 的 token 写 `localStorage.hk_token` 后刷新。食客：底部 5 Tab 含「出去吃」→ `/dining` 点「毛血旺」胶囊 → 「命中 2 家有「毛血旺」」且两家的毛血旺橘色高亮 → 「🎲 随机挑一家」出结果卡 → 店卡「🍽️ 记一笔吃了」（默认今天、勾一道招牌菜、填 128.5 元）→ 店卡「去过 1 次」→ 「📅 自然日记录」汇总「外出 1 次 · 1 家店 · 已记金额 ¥128.50（1 笔）」→ 「＋ 补录一笔」选上月的日期 → 本月仍是 1 次、「全部」是 2 次 → 「›」翻到下月标题变 `2027年1月`。大厨：「厨房」快捷区「🍜 出去吃」→ 地址 `/dining`、无底部 TabBar、点 `‹` 回 `/chef/kitchen`。冰箱： Chef 入库一批过期食材（后端不许直接入过期批次，需照 `v5-fridge-natural-day-tidy.test.ts` 的做法或直接改库）→ 点菜 / 出去吃 / 仓库三处都见红卡 → 任一处点开 →「🧹 一键整理冰箱」→ toast「已清理 1 批过期食材」、三处红卡消失、`fridge-status.expiredPendingCount` 为 0。全程开控制台：0 报错、`documentElement.scrollWidth <= 390`。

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
