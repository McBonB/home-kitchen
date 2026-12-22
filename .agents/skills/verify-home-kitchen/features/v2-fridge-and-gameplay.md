# 冰箱 ↔ 买菜 ↔ 做饭闭环与趣味玩法（v2-01）

对应规格 §3.2「冰箱急救区」、§3.3「净缺口购物清单与 FIFO 扣库」、§3.4「盲盒 / 营业牌」、§3.1 第 4 条「下单折算」，§5.3「菜单 / 盲盒 / 买菜 / 营业牌」行。
**现状（v2-01 合入后）：** 下表「接口」行由 `server/tests/v2-fridge-shopping-rescue.test.ts` 真 SQLite 集成测试走（`doctor` 自动跑）；「手打」行照下面「怎么操作」在真服务上打；「小程序」行在微信开发者工具 / 真机里走（无开发者工具时只做 `tsc` + 契约核对，见 SKILL.md 纪律 4）。

与 `v2-02` 并行：本件**不改** `server/src/modules/bill/`、`miniprogram/pages/chef/bills/*`、`miniprogram/services/receipt-canvas.ts`；账单合成 / 拆分 / 小票图不在本文件。

## 子功能

| # | 形态 × 入口 | 怎么判断成了 |
|---|---|---|
| 1 | 净缺口清单：小程序「买菜」Tab → `GET /shopping-list` | 汇总 `PENDING/PREPARING 且 inventoryDeducted=false` 订单的配料需求 − 有效余量（过期批次不抵扣），只列 `netMissingQty > 0` 的 BATCH 食材，带 `iconKey/imageUrl/unit/defaultShelfLifeDays`；并入 `LOW/OUT` 常备调料与 `MANUAL` 手加杂项；每行有原材料图示 |
| 2 | 手加 / 删杂项（mp-21 起小程序无「手加」按钮，接口与 H5 照旧）：`POST /shopping-list/items`、`DELETE /shopping-list/items/:id` | `neededQty` 默认 1 且 >0；`ingredientId` 不属于本厨房 → `404`；删别人的 / 别厨房的 → `404` |
| 3 | 一键入库：勾选后 `POST /shopping-list/checkout` | 至少 1 项否则 `400 VALIDATION_ERROR`；按 `actualBoughtQty`（缺 1 买 4 入 4）与 `shelfLifeDays` 单事务建 `ACTIVE` 批次 + `InventoryLog(PURCHASE_IN, deltaQty=+实买, operatorId)`；调料复位 `SUFFICIENT`；杂项 `BOUGHT`；回包 `list.deficitItems` 缺口归 0；STATUS 调料放 `batchItems` / BATCH 食材放 `seasoningIngredientIds` → `400`；跨厨房 id → `404` |
| 4 | FIFO 扣库：小程序订单详情「开火 / 开饭啦」→ 弹实耗确认 → `PATCH /orders/:id/status` `{ status, deductInventory: true, consumptions? }` | 仅 `COOKING/SERVED` 可扣；按 `expiresAt ASC, purchasedAt ASC, id ASC` 跨批扣，扣空批次 `DEPLETED`，每批 1 条 `ORDER_DEDUCT`（带 `orderId/operatorId`）；`consumptions[].qty=0` = 跳过；`consumptions` 里出现非本单配料 → `400` |
| 5 | 防重扣：同一订单再传 `deductInventory: true` | `409 INVENTORY_ALREADY_DEDUCTED`，不再写日志（原子条件更新 `inventoryDeducted=false→true` 抢占，并发两次只成功一个）；不传 `deductInventory` 的状态推进完全不碰库存 |
| 6 | 盘差止损：有效余量 < 实耗 | 不报错，扣到 0；最后一条 `ORDER_DEDUCT.note` 写「盘差止损：计划消耗 X，实际可扣 Y，缺口 Z」；回包 `deduction.shortfalls` |
| 7 | chef-view：`GET /orders/:id/chef-view` | 返回 `order.inventoryDeducted` 与 `plannedConsumptions[{ingredientId,name,unit,iconKey,imageUrl,plannedQty,availableQty}]`（已扣库则 `[]`） |
| 8 | 冰箱急救区：`GET /menu` 的 `rescueDishes` | 只出关联至少 1 种临期有效食材的在售成品菜（无关联菜的临期生食材绝不出现）；排序：临期种数 DESC → 最紧迫小时 ASC → 覆盖率 DESC；带 `expiringIngredients[].hoursLeft`、原价 / 特惠价 |
| 9 | 特惠模式：`PATCH /kitchen/settings/v2 { rescueDiscountMode }` | `DOWNGRADE_ONE`：`SLEEP→1 KISS / KISS→1 HUG / HUG→0 COIN / COIN→0 COIN`；`FREE`：`0 COIN`；`OFF`：`rescueDishes=[]` |
| 10 | 防幽灵特惠：`POST /orders` 带 `items[].isRescueSpecial: true` | 下单瞬间重验：模式没关且该菜仍命中未过期临期批次 → 按特惠价快照 `isRescueSpecial=true`；否则回退原价 `isRescueSpecial=false` 并在回包 `rescueFallbackDishIds` 里列出 |
| 11 | 下单亲密折算：`POST /orders { paymentType }` | 菜品默认亲密货币且选了另一种开放的亲密方式：`1 KISS` 选 `HUG` 记 `3 HUG`；`4 HUG` 选 `KISS` 记 `1 KISS + 1 HUG`（两张账单）；总基数 `HUG=1/KISS=3/SLEEP=9` 守恒；回包 `conversion` |
| 12 | 盲盒：小程序「🎲 今天吃什么」→ `POST /blindbox/draw` | `slots` 默认 `['MEAT','VEGGIE','SOUP']`；`lockedDishIds` 原样留在对应槽位（跨厨房 / 无效 id 忽略）；同抽不重复；避开近 `avoidRecentDays` 天已点，池子不够放宽（`slotResults[].relaxed=true`）；`CLEAR_FRIDGE` 权重 `1 + 临期种数×3 + 现有种数×1` |
| 13 | 营业牌：小程序「接单」顶部三态条 → `PATCH /kitchen/chef-status` | `OPEN / TIRED_QUICK_ONLY / STRIKE_SWAP` 落库；`DINER` → `403 FORBIDDEN_ROLE`；切 `STRIKE_SWAP` 写 `NotificationLog(eventType=CHEF_STRIKE_SWAP, targetUserId=对方)` |
| 14 | 有点累：`GET /menu` | `quickFirst=true`，`cookMinutes <= 20` 的菜排在前面；`kitchen.chefStatusNote` 带给食客端横幅 |
| 15 | 每日播报：`runDailyExpiryDigest`（每小时定时器内，`expiryDigestHour` 点触发） | 同一东八区自然日最多发 1 次（第二次 `already-sent-today`）；无临期且过去 24h 无 `EXPIRED_DESTROYED` → `nothing-to-report` 静默；有内容发 `DAILY_EXPIRY_DIGEST` 并写 `NotificationLog`；`PATCH /kitchen/settings/v2 { expiryDigestHour: 0..23 }`，`GET /kitchen/status` 回传 |
| 16 | 越权：另一个 `kitchenId` 的 token 打上面所有带 id 的接口 | `403/404`，读不到也写不进；`GET /shopping-list` / `chef-status` / `settings/v2` 对 `DINER` 一律 `403` |

## 怎么到这里

- 后端：工作树根目录 `./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh start`，端口在 `_tmp/evidence/server.env` 的 `PORT=`。
- 拿 token：`POST /auth/wx-login {"code":"chef-x"}` → `preToken`；`POST /auth/join` 带 `Authorization: Bearer <preToken>` 与 `{"passcode":"verify-local-passcode","role":"CHEF|DINER"}` → `token`。开两个 `code` 分别做大厨与食客。
- 小程序：微信开发者工具导入 `miniprogram/`（mp-21 起入驻页「接口地址」修改框已移除，接口固定生产域名，本地联调办法见 `ordering-and-bills.md`「怎么到这里」）；大厨 5 Tab 里的「买菜」「接单」「厨房 → 小馆设置」，食客「点菜」顶部横幅 / 急救区 / 🎲 入口。

## 怎么操作

```bash
S=./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh
$S start && $S doctor      # doctor 自动跑 fac-check（含 v2-fridge-shopping-rescue.test.ts）
```

拿到大厨 `CHEF` 与食客 `DINER` 两个 token 后，在 `_tmp/evidence/runs/` 下逐条手打（把回包存档）：

1. **营业牌**（第 13/14 行）：`PATCH /api/v1/kitchen/chef-status` `{"chefStatus":"TIRED_QUICK_ONLY","chefStatusNote":"今天快手"}` → 200 且 `chefStatusNote` 落库；食客 `GET /menu` 看 `quickFirst:true` 且前面的菜 `cookMinutes<=20`。食客 token 打同一接口 → 403。再切 `{"chefStatus":"STRIKE_SWAP","chefStatusNote":"换你掌勺"}` → `GET /kitchen/webhooks` 的 `recentLogs` 多一条 `CHEF_STRIKE_SWAP`。
2. **急救区**（第 8/9/10 行）：大厨 `POST /inventory/batches` 入一个 1 天后到期的批次（某道在售菜的配料）→ 食客 `GET /menu` 的 `rescueDishes` 出现该菜、带 `hoursLeft`；`PATCH /kitchen/settings/v2 {"rescueDiscountMode":"OFF"}` → `rescueDishes=[]`；改回 `DOWNGRADE_ONE`。食客 `POST /orders`（带 `Idempotency-Key`）`{"items":[{"dishId":"<特惠菜>","isRescueSpecial":true}]}` → 账单按降一档记；把批次 `expiresAt` 改到过去（`PATCH /inventory/batches/:id {"remainingQty":0}`）再下单 → 回包 `rescueFallbackDishIds` 含该菜且账单是原价。
3. **净缺口与入库**（第 1~3 行）：食客连下两单都含同一道用 2 个番茄的菜；大厨 `GET /shopping-list` 的 `deficitItems[].totalNeeded=4`、`netMissingQty=4−有效余量`。`POST /shopping-list/items {"customName":"牛奶","unit":"盒","neededQty":2}` → `manualItems` 多一行；`POST /shopping-list/checkout {"batchItems":[{"ingredientId":"<番茄>","actualBoughtQty":6,"shelfLifeDays":3}],"manualItemIds":["<id>"]}` → 200，`GET /inventory` 多一个 6 的批次，`GET /inventory/logs?reason=PURCHASE_IN` 多一条；再 `GET /shopping-list` 缺口归 0。空体 `{}` 打 checkout → 400。
4. **FIFO**（第 4~7 行）：大厨 `GET /orders/:id/chef-view` 看 `plannedConsumptions`；`PATCH /orders/:id/status {"status":"PREPARING"}` → `{"status":"COOKING","deductInventory":true,"consumptions":[{"ingredientId":"<番茄>","qty":1}]}` → 200 带 `deduction.deductedDetails`，`inventoryDeducted:true`，`GET /inventory/logs?reason=ORDER_DEDUCT` 多一条带 `orderId`；再打一次 `{"status":"SERVED","deductInventory":true}` → `409 INVENTORY_ALREADY_DEDUCTED`；只打 `{"status":"SERVED"}` → 200。
5. **盲盒**（第 12 行）：食客 `POST /blindbox/draw {"slots":["MEAT","VEGGIE","SOUP"]}` → `dishes` 3 道且 `slotResults[].dishId` 不重复；带上一轮某道 `"lockedDishIds":["<id>"]` 再抽 → 它仍在对应槽位且 `locked:true`；`{"mode":"CLEAR_FRIDGE"}` → `fridgeMatchSummary.expiringDishCount` 优先命中急救区里的菜。
6. **越权**（第 16 行）：用食客 token 打 `GET /shopping-list`、`PATCH /kitchen/chef-status`、`PATCH /kitchen/settings/v2` → 403；无 token 打 `POST /blindbox/draw` → 401。

小程序（真机 / 开发者工具）：大厨「买菜」Tab 改实买数量与保质天数 → 勾选 → 「采购完成一键入库」（连点只发 1 次）；订单详情点「开火」先弹实耗确认，可改数量 / 跳过，确认后按钮区出现「已扣过库」；接单台顶部三态条一键切换（mp-21 起小程序无备注手写框，不带 `chefStatusNote`；H5 与接口照旧）；小馆设置里选急救区模式与播报时间；食客点菜页顶部营业牌横幅、🔥 横滑区一键加购、🎲 盲盒摇号后「全部加购」回到点菜页购物车。

## 容易看错的地方

- 「有库存」≠ 能抵扣：过期 / `remainingQty=0` 的批次在净缺口、FIFO 扣库、急救区里都不算，读时实时过滤，不等定时销毁。
- 扣库只在**显式**传 `deductInventory:true` 或 `consumptions` 时发生；老版本小程序只推进状态不会扣库，这不是漏扣。
- `409 INVENTORY_ALREADY_DEDUCTED` 是整次请求被拒（状态也不推进），不是「推进成功但没扣」。
- 急救区特惠是**下单瞬间**重验的：菜单上看到特惠、下单时食材刚好过期，会按原价落单并在 `rescueFallbackDishIds` 提示，不是幽灵特惠，也不是 400。
- 特惠价按**单份**降一档，不按份数翻倍；`FREE` 模式下一律 `0 COIN`。
- 下单折算只在「菜品默认是亲密货币、食客选了另一种亲密方式」时发生；选金币或菜品本身是金币不折算。向上折算凑不出 1 个目标单位（如 `1 KISS` 选 `SLEEP`）保持 v1 口径按原价记，不做半张账单。
- 每日播报的「同日防重」按东八区自然日算，且只对 `expiryDigestHour` 等于当前东八区小时的厨房触发；验收**不要原地等整点**，看 `v2-fridge-shopping-rescue.test.ts` 里显式传 `now` 的用例。
- 营业牌「罢工甩锅」推送的目标是本厨房除自己外最早加入的成员；单人厨房没人可喊，仍会写 `NotificationLog`（`targetUserId=null`）。
