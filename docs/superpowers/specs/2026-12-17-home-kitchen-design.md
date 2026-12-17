# 私家小馆（Home Kitchen）双端趣味点菜小程序设计规格书

- **日期**：2026-12-17（修订版 v2）
- **项目路径**：`/Volumes/xiaoFan/pyprojects/agy-bash/myweb/home-kitchen`
- **产品定位**：个人 / 情侣 / 家庭自用微信小程序（底层预留多家庭隔离能力），围绕「食客点菜 → 大厨接单与菜谱联动 → 保质期食材仓库核验 → 净缺口买菜清单 → 四维趣味支付与顾客账单」构建日常做饭协作与亲密互动闭环。
- **架构选型**：方案 A —— 单机极简一体架构（原生微信小程序 TS + Node.js/Fastify/TypeScript + Prisma + SQLite WAL + 本地 Sharp WebP 图片托管 + Nginx HTTPS 反代）。

---

## 1. 产品目标、演进边界与角色设计

### 1.1 使用范围与演进预留
- **当前阶段（单家庭自用）**：默认初始化 1 个默认小厨房（`Kitchen`），前端不暴露多厨房切换界面，体验极简清爽。
- **二期/三期多家庭裂变预留**：所有核心业务表统一携带 `kitchenId` 字段并建立租户索引，账号通过 `KitchenMember` 关联厨房。未来对外开放多家庭与微信转发邀请码裂变时，只需补充「创建厨房 / 邀请码入驻」接口，底层数据与查询几乎零重构；高并发时可凭 Prisma 切换 PostgreSQL，凭独立 `media` 模块切换 COS/OSS。
- **明确非目标（不做商用收单）**：不接入微信支付商户号，不做堂食桌台扫码、多人并发锁单、后厨小票云打印或营业财务对账；如未来有真实餐馆商用需求，另立独立项目分支，不与私厨玩法耦合。

### 1.2 可自由切换的双用户角色体系
家庭成员之间并非写死固定身份，而是支持**随时自由切换 / 互换「大厨 ↔ 食客」**：
- **食客视角（`DINER`）**：关注菜品图示、大厨今日营业状态、临期特惠菜、每日领金币、点菜下单、许愿新菜、订单进度、摇盲盒、饭后打卡与查看自己的只读欠账。
- **大厨视角（`CHEF`）**：关注接单（菜单 + 菜谱 + 仓库缺口三联动）、管理「顾客账单」、挂今日营业牌（支持一键罢工甩锅）、管理保质期冰箱仓库、按净缺口买菜入库、维护菜品/菜谱/原材料图示与分配支付方式。
- **身份切换与防作弊底线**：
  - 任一成员可在首页/个人页一键切换当前视图角色（底部 Tab 实时在食客 4 Tab 与大厨 5 Tab 间切换），也可点「今日罢工，换你掌勺」推送提醒对方接棒。
  - **每笔订单与每条账单永久绑定具体人（`dinerId` 欠账人 + `creditorChefId` 收账大厨）**。即便两人轮流做饭，后端仍严格校验 **`当前操作人 !== bill.dinerId` 且为该账单的 `creditorChefId`** 才允许勾选已完成或合成/拆分，彻底杜绝“自己切到大厨端给自己销账”（仅保留环境变量 `DEV_ALLOW_SELF_VERIFY=false` 供本地单账号开发调试，线上固定关闭）。

---

## 2. 双端页面架构与全链路图示体验

利用微信小程序原生 `custom-tab-bar/`，依据当前成员在厨房中的实时视角动态渲染底部导航。

### 2.1 食客端（底部 4 Tab）
| Tab | 页面职责 | 核心交互 |
|---|---|---|
| **点菜** | 下单主入口 | 顶部展示**大厨今日营业牌**（火力全开 / 有点累·优先快手菜 / 今日罢工）、餐次切换、**每日领 1 金币**入口与「🎲 今天吃什么」盲盒按钮；若仓库存在临期食材且有对应菜谱，自动展示 **「🔥 冰箱急救区（清仓特惠）」菜品横栏**；左右分栏菜单展示菜品实拍图、耗时、支付方式与价格；底部入口支持**「✨ 想吃许愿池」**悬赏点菜单外的新菜 |
| **订单** | 进度追踪 | 实时查看今日订单流转（`待接单 → 备菜中 → 烹饪中 → 已开饭`）；进入「烹饪中」前支持加菜或取消；支持一键「再来一单」 |
| **打卡** | 吃货账本与荣誉 | 订单「已开饭」后触发打卡：传成品照、打星（1~5）、选夸夸标签、写点评，支持将**成品照一键同步为菜单封面**；下方提供「吃货日历」「趣味榜单（最常点 / 好评榜 / 久未做提醒）」与**「🏅 厨神成长徽章」**（双方各自累计五星称号与拿手菜熟练度） |
| **我的** | 资产、只读账单与切换 | 展示金币余额、每日领币记录、**我的账单（只读查看「我欠 TA 的」与已核销记录，无勾选权限）**、奖励商店（金币兑换特权券）、一键切换为大厨视角 |

### 2.2 大厨端（底部 5 Tab）
| Tab | 页面职责 | 核心交互 |
|---|---|---|
| **接单** | 订单处理台（一页三联动） | 顶部可一键切换**今日营业牌**（含「今日罢工·甩锅掌勺」推送）及查看食客**想吃许愿池**待接招卡片；点进订单一屏联动：① 食客菜单与口味备注；② 每道菜分步骤图文菜谱；③ **带原材料图示的仓库实时核验**（拆出「✅ 仓库已有」与「🛒 缺口需买」）；④ 本单支付方式与金额（支持大厨临时改判）。推进到「烹饪中/已开饭」弹出 FIFO 扣库确认页，开饭自动推送食客 |
| **账单** | **顾客账单（大厨专属）** | 分「**TA 欠我的（可核销）**」与「**我欠 TA 的（只读）**」双标签；顶部汇总未完成欠账（按拥抱/亲吻/睡觉/金币统计），提供 `3 拥抱 ↔ 1 亲吻 ↔ 1 睡觉` 一键合成/拆分按钮及**「🧾 生成催账小票图」**（复古热敏小票风 Canvas 海报，一键保存发微信催账）；明细列表中**仅收账大厨可勾选 `已完成 / 未完成`** |
| **仓库** | 保质期食材库 | 按存放区（冷藏 / 冷冻 / 常温 / 调料）以**原材料图示卡片**展示，临期批次自动置顶标黄/标红；若某临期食材暂无对应菜品，提示大厨去录新菜；到期批次实时屏蔽且定时自动销毁入损耗日志；支持手工入库、盘点余量与常备调料状态切换 |
| **买菜** | 净缺口采购清单 | 每一行带**原材料图示**，自动汇总未扣库待做订单总需求并扣除仓库未过期可用库存，列出净缺口；自动并入 `快用完 / 已缺货` 的常备调料与手加临时杂项；采购打勾支持修改**实际买回量**，点「一键入库」按默认保质期批量生成仓库批次 |
| **厨房** | 菜单、图库与系统设置 | 菜品与菜谱管理（拍照/相册传图、配料表、分步骤做法、默认支付方式/价格）、原材料字典管理（内置食材图标库自动匹配 + 自定义拍图、标准单位、存放区、默认保质期、定量/状态模式）、**给食客分配可用支付方式**、临期特惠策略、奖励商店配置与核销、Webhook 通知配置、切换回食客视角 |

### 2.3 菜品与原材料全链路图示方案
- **菜品图示（`Dish.coverUrl`）**：
  1. 支持手机拍照 / 相册选图上传，经后端 `sharp` 缩放（最大宽 1200px）转 `.webp` 落盘；
  2. 饭后打卡拍的成品图支持**一键同步覆盖为菜品封面**；
  3. 暂未拍图的新菜，按 `Category.slotType` 自动兜底内置菜系插图，绝不出现空白或裂图。
- **原材料图示（`Ingredient.iconKey` + `Ingredient.imageUrl`）**：
  1. **内置常见食材图标库（60~80 个统一风格图标）**：覆盖常见蔬菜、肉禽蛋海鲜、主食豆制品、乳品与基础调料，随小程序本地包加载（零流量秒开）；录入原材料时按名称关键字自动匹配推荐 `iconKey`，并支持网格点选；
  2. **自定义实拍图扩展**：支持为特殊酱料、半成品、进口食材拍照上传 `imageUrl`；前端统一渲染规则为 `imageUrl ?? 内置图标(iconKey) ?? 分区默认图标`；
  3. **覆盖全链路**：菜谱配料表、大厨接单页仓库对比、仓库库存列表、买菜清单每一行全部展示原材料图示。

---

## 3. 核心业务规则与不变量

### 3.1 四维趣味支付体系与「顾客账单」规则
1. **四种支付方式**：`COIN`（金币）、`HUG`（拥抱）、`KISS`（亲吻）、`SLEEP`（睡觉）。
2. **金币每日领取**：
   - 成员每天首次上线可领取 **1 枚金币**（按东八区自然日 `YYYY-MM-DD` 在 `DailyCoinClaim` 表加 `(kitchenId, userId, claimDate)` 唯一约束防重领）。
   - 金币用于支付 `COIN` 标价菜品及在「奖励商店」兑换特权券；厨房配置 `allowCoinDebt`（默认 `true` 允许赊账负余额，不阻断吃饭）。
3. **大厨分配支付方式（双层控制）**：
   - **成员配额 & 菜品默认价**：大厨在厨房中为成员配置 `allowedPaymentTypes`（如只开 `COIN + HUG` 或四项全开），并为菜品设置 `defaultPaymentType` 与 `defaultPrice`（可为 `0`）。
   - **接单时按单改判**：食客在允许范围内提交结算方式后，接单大厨可在接单页/账单页随时改判本单最终支付方式与数量。涉及 `COIN` 变动时，单事务自动退补 `KitchenMember.coinBalance` 并写入 `CoinTransaction`。
4. **亲密货币双向换算（`3 拥抱 = 1 亲吻`，`3 亲吻 = 1 睡觉`）**：
   - 最小换算基数：`1 HUG = 1`，`1 KISS = 3`，`1 SLEEP = 9`；`COIN` 独立不参与自动换算。
   - **下单折算**：亲密货币标价的菜品在结算时，允许在已开放的亲密方式间按 3:1 自动折算（如 `1 KISS` 折算记账为 `3 HUG`；`4 HUG` 折算为 `1 KISS + 1 HUG`）。
   - **账单合成与拆分（大厨账单页）**：
     - **合成升级**：针对同一欠账人 `dinerId` 且属于当前收账大厨 `creditorChefId` 的未完成账单，当待核销 `HUG >= 3` 时一键将 3 个 `HUG` 合并升级为 `1 KISS`（待核销 `KISS >= 3` 一键升级为 `1 SLEEP`）；
     - **拆分核销**：支持将 `1 SLEEP → 3 KISS`、`1 KISS → 3 HUG`，或将多数量单条账单（如 `3 HUG`）拆为 `1 HUG（已完成） + 2 HUG（未完成）`；
     - **守恒与溯源**：被消耗的原账单状态置为 `CONVERTED`（不再计入欠账），同时写入 `BillConversion` 留档，保证亲密总基数严格守恒。
5. **核销权唯一性与订单变更联动**：
   - `COIN` 支付在下单扣币成功时自动生成 `status = 'COMPLETED'` 的留档账单；`HUG / KISS / SLEEP` 账单默认 `status = 'PENDING'`。
   - 仅收账大厨（`operatorId === bill.creditorChefId && operatorId !== bill.dinerId`）可勾选 `PENDING ↔ COMPLETED` 或执行合成/拆分。
   - 烹饪前加菜会追加对应账单（或追加扣币）；订单取消（`CANCELLED`）时，关联未核销账单自动置为 `VOIDED`，已扣金币的账单置为 `VOIDED` 并在同一事务内原路退还金币。

### 3.2 食材仓库、保质期自动销毁与「🔥 冰箱急救区」反查推荐
1. **双轨管理**：
   - **定量保质期模式（`BATCH`）**：通过 `Ingredient` 统一单位，按入库批次存入 `InventoryBatch`（记录 `initialQty`、`remainingQty`、`expiresAt`）。
   - **常备状态模式（`STATUS`）**：油盐酱醋等只维护 `stockStatus: SUFFICIENT | LOW | OUT`，免称重。
2. **保质期自动销毁双保险**：
   - **读时强一致过滤**：所有可用库存查询一律强制 `status = 'ACTIVE' AND remainingQty > 0 AND expiresAt > NOW()`。
   - **定时自动销毁**：`expiry-job.ts` 每小时将到期批次置为 `EXPIRED_DESTROYED` 并记录 `InventoryLog(reason = 'EXPIRED_DESTROYED')`；每日定时（默认 `09:00` 东八区）向当前大厨推送「临期预警 + 自动销毁播报」。
3. **「🔥 冰箱急救区」按临期食材反查菜品规则**：
   - **不是直接让食客选食材，而是由临期食材自动反查出可点的菜品**：
     1. 筛选当前厨房所有临期有效批次：`status = 'ACTIVE' AND remainingQty > 0 AND expiresAt > NOW() AND expiresAt <= NOW() + Ingredient.expiryWarnDays`；
     2. 通过 `DishIngredient` 反查所有包含至少 1 种临期食材的在售菜品（`Dish.isActive = true`）；
     3. 计算每道菜的**急救推荐分**：按「命中临期食材种数（权重最高）→ 最紧急剩余小时数 → 其余配料仓库现成覆盖率（越不需要额外买菜越靠前）」排序；
     4. 食客端首页展示为**可一键加购的菜品卡片**，标注如 `拯救临期：番茄（剩18h）` 与特惠价；
     5. **特惠价格策略（大厨可在厨房设置中选择）**：
        - `DOWNGRADE_ONE`（默认降一档）：`SLEEP → 1 KISS`、`KISS → 1 HUG`、`HUG → 0 金币免单`、`COIN → 0 金币免单`；
        - `FREE`（帮清冰箱一律免单）；
        - `OFF`（只展示推荐标，不改价）。
     6. 若某临期食材当前没有任何关联菜谱，仅在**大厨端仓库页**提示“该临期食材暂无关联菜品，可快速录入一道新菜”，食客端只展示能点的成品菜。

### 3.3 净缺口购物清单、采购入库与 FIFO 扣库
1. **净缺口公式**：汇总本厨房所有 `Order.status IN ('PENDING', 'PREPARING') AND inventoryDeducted = false` 的菜品配料总需求，扣除 `ACTIVE` 且未过期的仓库总余量：`netMissingQty = max(0, totalNeededQty - availableQty)`；同步并入 `stockStatus IN ('LOW', 'OUT')` 的常备调料及手加杂项。
2. **按实买回一键入库**：勾选已买时默认填 `netMissingQty`，支持修改为实际买回数量（如缺 1 买 4）与微调保质期天数，提交后单事务批量创建 `InventoryBatch`（或重置调料为 `SUFFICIENT`）并写 `InventoryLog(reason = 'PURCHASE_IN')`。
3. **FIFO 扣减与防重扣**：大厨推进到 `COOKING/SERVED` 且 `inventoryDeducted = false` 时弹出可微调实耗确认页；提交后单事务校验防重扣（重复返回 `409`），按 `expiresAt ASC` 顺序扣减批次（账面不足时扣至 `0` 止损不阻断做饭，差额记入 `InventoryLog.note`），置 `Order.inventoryDeducted = true`。

### 3.4 随机盲盒、营业牌、许愿池、催账小票与厨神徽章
- **「今天吃什么」盲盒**：支持模板槽位（`1 荤 1 素 1 汤` / `2 荤 1 素` / 自定义）、避开近 N 天已点菜品、单道锁定重抽；提供 `RANDOM` 与 `CLEAR_FRIDGE`（清冰箱模式：临期食材 `+3` 分、普通现有食材 `+1` 分归一化加权抽样）。
- **大厨今日营业牌**：`Kitchen.chefStatus` 支持 `OPEN`（火力全开）、`TIRED_QUICK_ONLY`（有点累·菜单自动置顶 `cookMinutes <= 20` 快手菜并展示暖心提示）、`STRIKE_SWAP`（今日罢工·发送推送呼叫对方切换为大厨掌勺）。
- **想吃许愿池（隐藏菜单）**：食客提交菜名、参考图、悬赏支付方式与数量（`DishWish`）；大厨接招时一键带入草稿创建正式 `Dish` 并回写 `convertedDishId`，或填写理由温柔退回。
- **复古热敏小票风催账图**：小程序端通过 `Canvas 2D` 根据 `GET /api/v1/bills` 返回的未完成汇总与明细，前端直接绘制复古超市小票风格长图（含日期、欠账明细、3:1 换算提示与“请尽快结清”印章），支持一键保存相册或微信转发，不占服务器算力。
- **厨神成长徽章**：按 `creditorChefId` 实时聚合订单完成数与 `Review` 五星好评数，自动解锁菜品熟练度标（单道菜做满 5/10/20 次）与厨神段位称号（如「见习小厨 → 家庭大厨 → 米其林私厨」）。

---

## 4. 数据模型设计（SQLite + Prisma，预留多家庭 `kitchenId`）

数据库采用单文件 SQLite（启动配置 `PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;`），共 **22 张核心表**（含多家庭预留表与许愿池表），所有业务表统一带 `kitchenId` 外键：

| 领域 | 表名 | 关键字段与索引约束 |
|---|---|---|
| **多家庭底座与成员** | `Kitchen` | `id`, `name`, `inviteCode` (unique, 预留二期裂变), `chefStatus` (`OPEN \| TIRED_QUICK_ONLY \| STRIKE_SWAP`), `chefStatusNote`, `rescueDiscountMode` (`DOWNGRADE_ONE \| FREE \| OFF`), `allowCoinDebt` (Boolean, default true), `expiryDigestHour` (Int, default 9), `webhookUrls` (JSON), `createdAt` |
| | `User` | `id`, `openid` (unique), `nickname`, `avatarUrl`, `createdAt` |
| | `KitchenMember` | `id`, `kitchenId`, `userId`, `currentRole` (`CHEF \| DINER`), `coinBalance` (Int, default 0), `allowedPaymentTypes` (JSON, 默认 `["COIN","HUG","KISS","SLEEP"]`), `joinedAt`; unique `(kitchenId, userId)` |
| **菜单、菜谱与许愿** | `Category` | `id`, `kitchenId`, `name`, `slotType` (`MEAT \| VEGGIE \| SOUP \| STAPLE \| DRINK \| OTHER`), `sortOrder` |
| | `Dish` | `id`, `kitchenId`, `categoryId`, `name`, `coverUrl` (nullable), `cookMinutes`, `defaultPaymentType` (`COIN \| HUG \| KISS \| SLEEP`), `defaultPrice` (Int, default 1), `tasteOptions` (JSON), `orderCount`, `avgRating`, `isActive` |
| | `DishIngredient` | `id`, `dishId`, `ingredientId`, `quantity` (Float), `isOptional` (Boolean); unique `(dishId, ingredientId)` |
| | `RecipeStep` | `id`, `dishId`, `stepOrder` (Int), `instruction` (Text), `imageUrl` (nullable) |
| | `DishWish` | `id`, `kitchenId`, `dinerId`, `dishName`, `referenceImageUrl` (nullable), `bountyPaymentType`, `bountyAmount` (Int), `note`, `status` (`OPEN \| ACCEPTED \| DECLINED`), `chefReply` (nullable), `convertedDishId` (nullable), `createdAt` |
| **食材图示与仓库** | `Ingredient` | `id`, `kitchenId`, `name`, `unit`, `iconKey` (nullable, 内置图标 ID), `imageUrl` (nullable, 自定义实拍图), `storageZone` (`FRIDGE \| FREEZER \| PANTRY \| SEASONING`), `trackingMode` (`BATCH \| STATUS`), `defaultShelfLifeDays` (Int), `expiryWarnDays` (Int, default 2), `stockStatus` (`SUFFICIENT \| LOW \| OUT`); unique `(kitchenId, name)` |
| | `InventoryBatch` | `id`, `kitchenId`, `ingredientId`, `initialQty` (Float), `remainingQty` (Float), `purchasedAt`, `expiresAt`, `status` (`ACTIVE \| DEPLETED \| EXPIRED_DESTROYED`); index `(kitchenId, ingredientId, status, expiresAt)` |
| | `InventoryLog` | `id`, `kitchenId`, `ingredientId`, `batchId` (nullable), `deltaQty` (Float), `reason` (`PURCHASE_IN \| MANUAL_IN \| ORDER_DEDUCT \| MANUAL_ADJUST \| EXPIRED_DESTROYED`), `orderId` (nullable), `operatorId` (nullable), `note`, `createdAt` |
| **订单** | `Order` | `id`, `kitchenId`, `dinerId`, `chefId` (nullable, 接单大厨即收账大厨), `mealType` (`BREAKFAST \| LUNCH \| DINNER \| SUPPER`), `status` (`PENDING \| PREPARING \| COOKING \| SERVED \| CANCELLED`), `note`, `inventoryDeducted` (Boolean, default false), `idempotencyKey` (unique, nullable), `createdAt`, `servedAt` |
| | `OrderItem` | `id`, `orderId`, `dishId`, `dishNameSnapshot`, `paymentTypeSnapshot`, `unitPriceSnapshot`, `isRescueSpecial` (Boolean, default false), `quantity` (Int), `tasteTags` (JSON), `itemNote` |
| **采购清单** | `ShoppingItem` | `id`, `kitchenId`, `ingredientId` (nullable), `customName` (nullable), `unit`, `neededQty` (Float), `actualBoughtQty` (Float, nullable), `shelfLifeDays` (Int, nullable), `status` (`PENDING \| BOUGHT`), `source` (`AUTO_DEFICIT \| SEASONING_LOW \| MANUAL`), `createdAt`, `boughtAt` |
| **四维支付与顾客账单** | `DailyCoinClaim` | `id`, `kitchenId`, `userId`, `claimDate` (`YYYY-MM-DD`), `amount` (Int, default 1), `createdAt`; unique `(kitchenId, userId, claimDate)` |
| | `CustomerBill` | `id`, `kitchenId`, `orderId` (nullable), `dinerId` (欠账人), `creditorChefId` (收账大厨, nullable 仅待接单前), `paymentType` (`COIN \| HUG \| KISS \| SLEEP`), `amount` (Int), `status` (`PENDING \| COMPLETED \| CONVERTED \| VOIDED`), `remark`, `assignedByChefId` (nullable), `completedByChefId` (nullable), `completedAt` (nullable), `createdAt`; index `(kitchenId, dinerId, creditorChefId, status)` |
| | `BillConversion` | `id`, `kitchenId`, `operatorChefId`, `action` (`MERGE_UP \| SPLIT_DOWN \| PARTIAL_COMPLETE`), `sourceBillIds` (JSON), `targetBillIds` (JSON), `createdAt` |
| | `CoinTransaction` | `id`, `kitchenId`, `userId`, `delta` (Int), `balanceAfter` (Int), `reason` (`DAILY_CLAIM \| ORDER_PAY \| ORDER_REFUND \| REWARD_REDEEM \| CHEF_ADJUST`), `refId` (nullable), `createdAt` |
| **打卡、奖励与通知** | `Review` | `id`, `kitchenId`, `orderId`, `dishId`, `dinerId`, `chefId` (nullable), `rating` (1~5), `praiseTags` (JSON), `comment`, `photoUrl` (nullable), `syncedToCover` (Boolean), `createdAt` |
| | `RewardItem` | `id`, `kitchenId`, `title`, `description`, `coinCost` (Int), `isActive` |
| | `RewardRedemption` | `id`, `kitchenId`, `rewardItemId`, `dinerId`, `status` (`PENDING \| USED`), `verifiedByChefId` (nullable), `createdAt`, `usedAt` |
| | `NotificationLog` | `id`, `kitchenId`, `eventType`, `targetUserId` (nullable), `channel`, `payload` (JSON), `status` (`SENT \| FAILED`), `retryCount`, `errorMessage`, `createdAt` |
| **食材图标元信息** | `IngredientIconPreset`（代码内静态 JSON 常量，不占 DB 表） | 维护 60~80 个常见食材的 `iconKey`、中文名称、关键词列表与小程序本地静态路径，用于录入时自动匹配图示 |

> 注：以上数据库实体表共 **22 张**（`IngredientIconPreset` 为前后端共享的静态配置常量，不单独建表）。

---

## 5. 系统架构、目录结构与核心接口契约

### 5.1 单仓目录结构
```text
home-kitchen/
├── shared/                         # 前后端共享常量（食材预设图标字典、支付换算常量）
├── miniprogram/                    # 原生微信小程序（TypeScript）
│   ├── assets/ingredients/         # 60~80 个统一风格常见食材图标（本地零流量秒开）
│   ├── custom-tab-bar/             # 动态双视角 4/5 Tab 导航栏
│   ├── services/                   # api.ts（自动续登/幂等键/错误处理）、receipt-canvas.ts（小票图绘制）
│   ├── components/                 # 菜品卡、原材料图示徽章、营业牌、菜谱步骤卡、账单卡、打卡卡
│   └── pages/
│       ├── onboarding/             # 家庭口令入驻与初始身份选择
│       ├── diner/                  # menu（含急救区与许愿入口）/ order / review（含徽章）/ mine
│       └── chef/                   # orders（一页三联动+营业牌+许愿处理）/ bills（顾客账单+小票）/ warehouse / shopping / kitchen
├── server/                         # Node.js + TypeScript + Fastify + Prisma
│   ├── prisma/                     # schema.prisma & migrations
│   ├── src/
│   │   ├── plugins/                # auth JWT、tenant(kitchenId) 注入、requireRole('CHEF')、prisma WAL
│   │   ├── modules/                # auth / kitchen / menu / wish / order / inventory / shopping / bill / blindbox / review / reward / media / notify
│   │   ├── jobs/                   # expiry-job.ts（每小时销毁 + 每日播报）
│   │   └── app.ts & server.ts
│   └── tests/                      # 核心领域单测 + 端到端集成测试
└── deploy/                         # Dockerfile、docker-compose.yml、nginx.conf、backup.sh
```

### 5.2 门禁、租户上下文与权限守卫
- **口令入驻与租户注入**：`wx.login()` 拿 `openid` → 家庭口令核验通过后自动加入默认厨房（`KitchenMember`）并签发 7 天 JWT（载荷含 `userId`、`kitchenId`）。所有业务路由通过 `auth` 插件自动注入 `req.auth.kitchenId`，强制做租户隔离。
- **角色切换与防自销账守卫**：
  - `PATCH /auth/role` 允许成员在 `CHEF` 与 `DINER` 间随时切换；
  - 大厨管理接口挂 `requireRole('CHEF')`；
  - 账单核销与换算接口额外执行 **债主校验**：订单未接单前 `creditorChefId` 在大厨接单时自动绑定为接单人，后续仅 `req.auth.userId === bill.creditorChefId && req.auth.userId !== bill.dinerId` 可勾选或合成/拆分（除非开启本地开发专用环境变量 `DEV_ALLOW_SELF_VERIFY=true`）。

### 5.3 核心 API 契约（前缀 `/api/v1`，统一响应 `{ ok, data | error }`）

| 模块 | 接口 | 权限 | 核心职责 |
|---|---|---|---|
| **鉴权与营业牌** | `POST /auth/wx-login` / `POST /auth/join` / `PATCH /auth/role` | 公开 / 登录 | 微信静默登录、家庭口令入驻、自由切换食客/大厨视角 |
| | `GET /kitchen/status` / `PATCH /kitchen/chef-status` | 登录 / 大厨 | 查询或切换今日营业牌（火力全开/有点累/罢工甩锅并通知对方） |
| **每日领金币** | `GET /coins/daily-status` / `POST /coins/daily-claim` | 登录 | 查询今日领取态；领取每日 1 金币（按 `kitchenId+userId+date` 防重） |
| **菜单、急救与盲盒** | `GET /menu`（含 `rescueDishes` 临期反查特惠列表） | 登录 | 返回分类、菜品（含封面与特惠价）、营业状态与临期急救推荐菜 |
| | `POST /dishes` / `PATCH /dishes/:id` / `GET /ingredients` / `POST /ingredients` | 大厨 | 维护菜品/菜谱与原材料字典（含 `iconKey`/`imageUrl` 图示） |
| | `POST /blindbox/draw` | 登录 | 摇盲盒（支持 `RANDOM` / `CLEAR_FRIDGE` 临期加权、槽位与锁定重抽） |
| **想吃许愿池** | `GET /wishes` / `POST /wishes` / `PATCH /wishes/:id/resolve` | 登录 / 大厨 | 提交悬赏新菜许愿；大厨接招一键转菜品草稿或回复退回 |
| **订单与三联动** | `POST /orders` / `POST /orders/:id/items` | 登录 | 下单（`Idempotency-Key` 幂等）与烹饪前加菜，按允许支付方式生成初始账单 |
| | `GET /orders/:id/chef-view` | 大厨 | 一屏返回菜单备注 + 菜谱步骤 + 带图示仓库已有/缺口对比 + 本单账单 |
| | `PATCH /orders/:id/status` | 大厨 | 接单（绑定 `creditorChefId`）、推进状态；进入烹饪/开饭执行原子 FIFO 扣库 |
| **顾客账单** | `PATCH /chef/members/:userId/payment-methods` / `PATCH /orders/:id/bill` | 大厨 | 分配成员可用支付方式；接单时临时改判本单支付方式与数量（金币自动退补） |
| | `GET /bills`（支持 `view=receivable \| payable`） | 登录 | 返回「TA 欠我的」与「我欠 TA 的」汇总与明细（供前端列表与小票 Canvas 绘制） |
| | `PATCH /bills/:id/status` / `POST /bills/convert` | **仅收账大厨** | 勾选 `PENDING ↔ COMPLETED`；执行 3:1 合成升级、向下拆分或部分核销（强校验禁止自销账） |
| **仓库与买菜** | `GET /inventory` / `POST /inventory/batches` / `PATCH /inventory/batches/:id` | 大厨 | 按分区拉取带图示库存（附无关联菜谱的临期食材提醒）、入库、盘点、调料状态切换 |
| | `GET /shopping-list` / `POST /shopping-list/items` / `POST /shopping-list/checkout` | 大厨 | 实时计算带图示净缺口清单、手加杂项、按实买数量与保质期一键批量入库 |
| **打卡、徽章与媒体** | `POST /orders/:id/reviews` / `GET /stats/dining`（含厨神徽章） | 登录 | 提交评价并可选同步封面图；拉取吃货日历、三大榜单与厨神成长徽章 |
| | `POST /rewards/:id/redeem` / `PATCH /rewards/redemptions/:id/verify` | 登录 / 大厨 | 金币换特权券；大厨核销 |
| | `POST /media/upload` | 登录 | `multipart` 上传菜品/原材料/打卡/许愿图，`sharp` 压缩转 `.webp` 落盘 |

### 5.4 异步消息提醒
- 统一 `NotificationChannel` 抽象，优先支持 **Webhook 推送**（企微群机器人 / 飞书机器人 / Bark / Server酱，失败自动重试 2 次并写 `NotificationLog`），微信订阅消息留作 M3 可选插件。
- 覆盖 7 类事件：① 食客下单/加菜 → 大厨；② 大厨改判账单 → 食客；③ 大厨点「开饭啦」→ 食客；④ 大厨点「今日罢工·甩锅掌勺」→ 对方；⑤ 食客发新菜许愿 / 大厨接招回复 → 对应方；⑥ 每日临期与过期销毁播报 → 大厨；⑦ 兑换特权券 → 大厨。

---

## 6. 错误处理、测试策略与部署方案

### 6.1 错误处理与边界兜底
- **并发与事务**：SQLite `WAL + busy_timeout = 5000`；账单核销、3:1 合成拆分、金币收支、FIFO 扣库、采购入库均包在 Prisma 事务内；下单用 `Idempotency-Key` 防双击重单。
- **关键边界兜底**：
  - 自己切大厨尝试给自己欠的账单打勾 → 后端直接返回 `403 FORBIDDEN_SELF_BILL_VERIFY`；
  - 临期食材在食客下单瞬间刚好过期 → 后端校验并按实际未过期库存生成缺口，不坑大厨；
  - 仓库盘差导致账面余量小于做菜实耗 → FIFO 扣至 `0` 止损不阻断做饭，差额落盘 `InventoryLog`；
  - 合成账单时待核销数量不足 3 → 返回 `400 INSUFFICIENT_PENDING_BILLS`。

### 6.2 测试策略
- **后端核心领域单测（Vitest）**：
  1. 多家庭 `kitchenId` 隔离校验（确保跨厨房读写返回 `404/403`）；
  2. 保质期双保险（临界秒过期屏蔽、每小时自动销毁幂等性）与**临期食材反查菜品推荐排序及特惠折算**；
  3. 净缺口清单算法与 FIFO 扣库防重扣（`409`）；
  4. 四维支付与顾客账单（每日 1 金币防重、大厨改判金币退补、`3 HUG ↔ 1 KISS ↔ 1 SLEEP` 守恒校验、**防自己给自己销账 `403`**）；
  5. 清冰箱盲盒权重验证。
- **后端 API 集成测试**：基于临时 SQLite 文件跑通双人互换大厨、领金币、下单、急救特惠、采购入库、FIFO 扣库、3:1 合成核销、许愿转新菜与打卡同步封面的全链路闭环。
- **小程序端真机联调**：验证双视角 `custom-tab-bar` 实时切换、原材料内置图标与自定义拍图渲染、热敏小票 Canvas 导出分享、Webhook 实发推送。

### 6.3 单机部署与热备
- 单 Docker 容器（或 PM2 进程）监听 `127.0.0.1:3100`，宿主机现有 Nginx 反代 HTTPS（`/api/` 转发 Node，`/uploads/` 静态强缓存）。
- 宿主机配置每日凌晨 `cron` 执行 `sqlite3 data/kitchen.db ".backup backups/kitchen-$(date +%F).db"` 并保留 14 天。
- 个人主体微信小程序完成备案并配置合法域名即可上线，正式过审前通过体验版让家人直接投入使用。

---

## 7. 分期落地路线图

| 里程碑 | 核心交付内容 | 验收目标 |
|---|---|---|
| **M1：双视角点菜闭环 + 四维支付账单 + 仓库图示骨架** | 多家庭 `kitchenId` 隐形底座、口令入驻、**自由切换大厨/食客视角**与双角色 `custom-tab-bar`、菜品/菜谱/原材料字典（**含 60~80 内置食材图标库 + 自定义拍图**）、每日领 1 金币、大厨分配支付方式、下单与大厨三联动接单页（菜单+菜谱+带图示仓库缺口+改判账单）、**大厨「顾客账单」页（收账大厨专属核销 + 防自销账校验 + 双视角账单）**、基础仓库入库与保质期自动销毁、Webhook 下单/开饭提醒 | 第一版即可投入真实日常点菜、轮流下厨、看菜谱查缺料，并玩上每日领金币与顾客账单 |
| **M2：采购自动化 + 3:1 换算 + 冰箱急救区 + 营业牌 + 小票图 + 盲盒** | 带图示净缺口买菜清单（多单合并 + 调料联动 + 按实买量一键入库）、FIFO 扣库确认页、**亲密货币 3:1 双向换算（下单折算 + 账单合成/拆分）**、**🔥 冰箱急救区（临期食材反查菜品推荐 + 自动特惠）**、**🪧 大厨今日营业牌与罢工甩锅**、**🧾 复古热敏小票风催账图**、「今天吃什么」盲盒（含清冰箱模式）、每日临期与销毁播报 | 完整打通「冰箱 ↔ 买菜 ↔ 做饭」智能闭环与高频情侣互动玩法 |
| **M3：想吃许愿池 + 打卡成长徽章 + 奖励商店** | **✨ 想吃许愿池（悬赏点新菜 + 大厨一键转正式菜谱）**、饭后打卡（打星/夸夸/成品照同步封面）、吃货日历与三大榜单、**🏅 厨神成长徽章（拿手菜熟练度与五星称号）**、金币奖励商店与特权券核销、可选微信订阅消息插件 | 补齐长期记录感、菜单成长循环与仪式感 |
