# 设计规格书：v5「出去吃」与冰箱自然日保质期一键整理

> 日期：2026-12-21 · 仓库：`home-kitchen` · 交付阶段：`v5`（先交付后端 + AWS H5/PWA 测试环境 `https://xiaofan.store/kitchen/`，待用户实测确认后再同步微信小程序，不干扰当前在审 `v3.1.0`）

---

## 1. 背景与目标

基于用户原话需求：
1. **「出去吃」宝藏餐厅与招牌菜库**：记录平时最喜欢吃的餐厅和每家店的招牌菜，支持**根据菜品反筛餐厅**（输入菜名或点热门招牌菜胶囊，立刻找出能吃到这道菜的餐厅并高亮命中招牌菜），同时附带极简轻量的**东八区自然日外出就餐记录**（哪天去吃了哪家、点了什么招牌菜、选填大概花费与一句点评）。
2. **冰箱保质期按东八区自然日走 + 「🧹 一键整理」**：出去吃几天、三天后打开应用时，冰箱里的食材必须按真实东八区日历天判定过期（绝不能显示“还是好的”），业务可用量立刻归零，同时在首页/出去吃/仓库清晰列出「已过期待整理」明细（含已过期天数），支持**一键整理冰箱**批量归档清空。

---

## 2. 数据模型设计（Prisma + SQLite WAL）

所有新增表强带 `kitchenId` 外键做多家庭隔离；餐厅、招牌菜与外出记录属于私人数据，**不纳入公开 Git 库的 `data/catalog.db` / `data/catalog.json`**，随 `data/kitchen.db` 保留在 AWS 本地并纳入每日 14 天热备。

### 2.1 `InventoryBatch` 增量字段
- 新增可空字段 `tidiedAt DateTime?`（整理确认时间，默认 `null`）：
  - 既有有效库存过滤 `availableBatchWhere` 维持 `status = 'ACTIVE' AND remainingQty > 0 AND expiresAt > now`，100% 向后兼容；
  - 凡满足 `(status = 'ACTIVE' AND expiresAt <= now) OR (status = 'EXPIRED_DESTROYED' AND tidiedAt IS NULL)` 的批次，均视为「**已过期待整理**」：业务上可用量恒为 `0`，视觉上提醒用户去冰箱扔掉并可「一键整理」。

### 2.2 新增 3 张「出去吃」实体表

```prisma
model Restaurant {
  id              String            @id @default(cuid())
  kitchenId       String
  name            String
  cuisine         String            @default("其他")
  area            String?
  avgPriceYuan    Int?
  rating          Int               @default(5) // 1~5
  isFavorite      Boolean           @default(false)
  coverUrl        String?
  note            String?
  createdByUserId String?
  createdAt       DateTime          @default(now())
  updatedAt       DateTime          @updatedAt

  kitchen Kitchen           @relation(fields: [kitchenId], references: [id], onDelete: Cascade)
  dishes  RestaurantDish[]
  records DiningOutRecord[]

  @@unique([kitchenId, name])
  @@index([kitchenId, isFavorite, rating])
  @@index([kitchenId, cuisine])
}

model RestaurantDish {
  id           String   @id @default(cuid())
  kitchenId    String
  restaurantId String
  name         String
  nameLower    String
  isMustOrder  Boolean  @default(true)
  priceYuan    Int?
  note         String?
  photoUrl     String?
  sortOrder    Int      @default(0)
  createdAt    DateTime @default(now())

  kitchen    Kitchen    @relation(fields: [kitchenId], references: [id], onDelete: Cascade)
  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)

  @@unique([restaurantId, nameLower])
  @@index([kitchenId, nameLower])
  @@index([restaurantId, sortOrder])
}

model DiningOutRecord {
  id              String   @id @default(cuid())
  kitchenId       String
  restaurantId    String
  visitDate       String   // 东八区自然日 YYYY-MM-DD
  orderedDishes   String   @default("[]") // JSON 字符串数组：本次点过的招牌菜名快照
  costCents       Int?     // 选填消费金额（分），不填为 null
  payerUserId     String?
  note            String?
  photoUrl        String?
  createdByUserId String?
  createdAt       DateTime @default(now())

  kitchen    Kitchen    @relation(fields: [kitchenId], references: [id], onDelete: Cascade)
  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)

  @@index([kitchenId, visitDate])
  @@index([kitchenId, restaurantId, visitDate])
}
```

---

## 3. 东八区自然日时间规则（复用 `server/src/lib/time.ts`）

1. **统一辅助函数**：
   - `shanghaiDateKey(date)`：东八区自然日 `YYYY-MM-DD`；
   - `isValidDateKey(s)`：校验严格 `^\d{4}-\d{2}-\d{2}$` 且为真实公历日期（拒绝 `2026-02-30`、`2026-13-01`）；
   - `addShanghaiDays(dateKey, days)`：在东八区自然日上精确加减整数天；
   - `shanghaiDayDiff(fromDateKey, toDateKey)`：计算两个东八区自然日相差的整天数（`to - from`）；
   - `shanghaiShelfLifeExpiresAt(now, shelfLifeDays)`：返回 `shanghaiDayStart(addShanghaiDays(shanghaiDateKey(now), shelfLifeDays))`。
2. **保质期自然日语义**：
   - 买菜入库 / 手工入库若未显式传 `expiresAt`（仅传 `shelfLifeDays` 或使用 `defaultShelfLifeDays`），则 `expiresAt = shanghaiShelfLifeExpiresAt(now, days)`；
   - 例：`2026-12-21` 任意时刻入库保质期 `3` 天 → `expiresAt = 2026-12-24T00:00:00+08:00`：
     - `12-21`：剩 3 天；`12-22`：剩 2 天；`12-23`：剩 1 天（明天到期）；`12-24 00:00+08:00` 起（三天后打开）：**立刻判定已过期（过期第 1 天）**，可用量瞬间归 `0`；
   - 显式传入 `expiresAt`（用于精确时刻或存量单测）保持原样，不破坏现有单测；
   - 过期天数计算：`expiredDays = Math.max(1, shanghaiDayDiff(shanghaiDateKey(expiresAt), todayKey) + 1)`（若到期当天刚过时刻则显示「已过期 1 天 / 刚过期」，跨 1 个自然日为 2 天，清晰直观）；
   - 剩余自然天数计算：`daysLeft = Math.max(0, shanghaiDayDiff(todayKey, shanghaiDateKey(new Date(expiresAt.getTime() - 1))))`（`0` = 今日到期、`1` = 明日到期、`N` = 剩 N+1 天可用 / 展示 `剩 N 天`）。

---

## 4. 后端 API 契约（`/api/v1`）

### 4.1 「出去吃」接口（食客 & 大厨平等可读写，仅限同厨房 `kitchenId`）
- `GET /api/v1/dining/restaurants?dish=&cuisine=&q=&favoriteOnly=1`
  - 返回：`{ todayDateKey, restaurants, popularDishes, cuisines }`；
  - `restaurants[]`：每家含基本字段、`dishes[]`、`matchedDishes[]`（命中 `dish` 或 `q` 的招牌菜列表，前端高亮）、`visitCount`、`lastVisitDate`；
  - `popularDishes[]`：按招牌菜 `nameLower` 聚合，统计出现在几家餐厅与必点数，取前 20 返回 `{ name, restaurantCount, mustOrderCount }`；
  - 筛选规则：`dish` 按 `RestaurantDish.nameLower` 包含匹配反筛餐厅；`q` 同时匹配餐厅名、商圈、备注及招牌菜名；`cuisine` 精确匹配；`favoriteOnly=1` 仅返回 `isFavorite = true`。
- `POST /api/v1/dining/restaurants`：创建餐厅（可一次性附带 `dishes[]`）；同厨房重名返 `409 CONFLICT`。
- `PATCH /api/v1/dining/restaurants/:id` / `DELETE /api/v1/dining/restaurants/:id`：编辑/删除餐厅（跨厨房返 `404`）。
- `POST /api/v1/dining/restaurants/:id/dishes`、`PATCH /api/v1/dining/dishes/:id`、`DELETE /api/v1/dining/dishes/:id`：管理单道招牌菜；同餐厅标准化名 `nameLower` 重复返 `409`。
- `GET /api/v1/dining/records?month=YYYY-MM&restaurantId=`：
  - 返回 `{ todayDateKey, month, summary: { visitCount, restaurantCount, totalCostCents, recordedCostCount }, days: [{ dateKey, records: [...] }] }`；
  - `days` 按 `dateKey DESC` 分组，同天按 `createdAt DESC` 排序；不传 `month` 默认返回当前东八区自然月，传 `month=ALL` 返回全部。
- `POST /api/v1/dining/records`、`PATCH /api/v1/dining/records/:id`、`DELETE /api/v1/dining/records/:id`：
  - `visitDate` 不传默认 `shanghaiDateKey(new Date())`；传则强校验 `isValidDateKey`；
  - `costYuan` 可空/省略；传则校验非负且最多 2 位小数，换算整数 `costCents = Math.round(costYuan * 100)`；
  - `orderedDishes` 存去重裁剪后的菜名快照数组。

### 4.2 冰箱自然日状态与「一键整理」接口（食客 & 大厨皆可查看与一键整理）
- `GET /api/v1/inventory/fridge-status`
  - 返回：`{ todayDateKey, expiredPendingCount, expiredBatches: [{ id, ingredientId, ingredientName, unit, iconKey, imageUrl, storageZone, qty, expiryDateKey, expiresAt, expiredDays, alreadySwept }], expiringSoonCount, expiringItems: [{ ingredientId, ingredientName, unit, iconKey, imageUrl, storageZone, availableQty, expiryDateKey, daysLeft }] }`；
  - 严格只统计本 `kitchenId`；`qty` 对未 sweep 的 `ACTIVE` 批次取 `remainingQty`，对已自动 sweep 的 `EXPIRED_DESTROYED` 批次取对应 `EXPIRED_DESTROYED` 日志的销毁绝对值（兜底 `initialQty`），确保用户清晰看到“坏了多少”。
- `POST /api/v1/inventory/tidy`
  - 请求体：`{ batchIds?: string[] }`（不传则整理本厨房全部未整理过期批次）；
  - 单事务原子执行：
    1. 将其中仍为 `ACTIVE AND expiresAt <= now` 的批次更新为 `status = 'EXPIRED_DESTROYED', remainingQty = 0, tidiedAt = now`，并逐条写 `InventoryLog(reason = 'EXPIRED_DESTROYED', note = '一键整理清理过期')`（带并发条件更新防重）；
    2. 将其中已是 `EXPIRED_DESTROYED AND tidiedAt IS NULL` 的批次补写 `tidiedAt = now`（绝不重复写损耗日志）；
    3. 严禁整理未过期的 `ACTIVE` 批次（若显式传入未过期 `batchIds` 则忽略或校验拒绝，不误删好菜）。
  - 返回：`{ tidiedCount, tidiedBatchIds, expiredPendingCount }`。
- 原有 `GET /api/v1/inventory` 保持响应字段 100% 向后兼容（不破坏 `inventory-expiry.test.ts` 严格键集合断言）。

---

## 5. H5/PWA 页面交互（`web/`）

1. **导航与双视角互通**：
   - 食客端底部 5 Tab：`🍽️ 点菜`（`/`）· `🍜 出去吃`（`/dining`）· `🧾 订单`（`/orders`）· `📸 打卡`（`/review`）· `👤 我的`（`/mine`）；
   - 大厨端 `🍳 厨房`（`/chef/kitchen`）快捷网格新增 **「🍜 出去吃」** 按钮直达 `/dining`；`App.tsx` 将 `/dining` 纳入双视角共享路由，大厨进入时顶部展示返回键 `‹` 回 `/chef/kitchen` 且保留大厨身份。
2. **「出去吃」页（`web/src/pages/DiningOut.tsx`）**：
   - 顶部嵌入 `FridgeAlertBanner`（有过期未整理食材显示红卡可一键整理；无过期但有今/明日到期食材显示温和提示条）；
   - 双段切换：**「🏪 宝藏餐厅」** / **「📅 自然日记录」**，右上角 **「＋ 记餐厅」**；
   - **宝藏餐厅**：菜品/店名搜索框 + 横向热门招牌菜胶囊（点即反筛）+ 菜系胶囊 + 「⭐ 只看最爱」 + 「🎲 随机挑一家」；卡片高亮命中招牌菜，底部一键 **「🍽️ 记一笔吃了」** / **「编辑」**；
   - **自然日记录**：自然月切换（`< YYYY年MM月 >` / `全部`）+ 轻量汇总卡（次数/店数/有填金额时展示总额）+ 按自然日倒序分组时间轴 + 「＋ 补录一笔」。
3. **「点菜」页（`web/src/pages/Menu.tsx`）与「仓库」页（`web/src/pages/chef/Warehouse.tsx`）**：
   - `Menu.tsx` 顶部接入 `FridgeAlertBanner`（有已过期未整理食材时直接可点开清单并「🧹 一键整理冰箱」）；
   - `Warehouse.tsx` 修复 `CRITICAL` 徽章配色映射（原写为 `RED` 导致高危红牌回退绿牌），顶部接入「⚠️ 已过期待整理」卡片 + 「🧹 一键整理冰箱」按钮，有效批次同步显示自然日倒计时（`今日到期` / `明日到期` / `剩 X 天`）。

---

## 6. 边界与验证门禁
- 后端 Vitest 真 SQLite 覆盖：`server/tests/v5-dining-out.test.ts`、`server/tests/v5-fridge-natural-day-tidy.test.ts`；
- 全量门禁 `./scripts/fac-check.sh`（真 `tsc --noEmit` + Prisma + Vitest + 小程序类型检查 + `web` `vite build`）全部 0 错；
- 真机视口（390×844）全链路 E2E 走查截图验收后部署至 AWS `https://xiaofan.store/kitchen/`，由用户在 H5 测试环境验证回复后再同步微信小程序。
