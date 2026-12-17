# 私家小馆（Home Kitchen）双端趣味点菜小程序设计规格书

- **日期**：2026-12-17
- **项目路径**：`/Volumes/xiaoFan/pyprojects/agy-bash/myweb/home-kitchen`
- **产品定位**：个人 / 情侣 / 家庭自用微信小程序，围绕「食客点菜 → 大厨接单与菜谱联动 → 保质期食材仓库核验 → 净缺口买菜清单 → 四维趣味支付与顾客账单」形成日常做饭与亲密互动闭环。
- **架构选型**：方案 A —— 单机极简一体架构（原生微信小程序 TS + Node.js/Fastify/TypeScript + Prisma + SQLite WAL + 本地 Sharp WebP 图片托管 + Nginx HTTPS 反代）。

---

## 1. 产品目标与核心边界

### 1.1 目标用户与使用范围
- **单家庭自用**：共享唯一一套菜单、菜谱、食材仓库与订单体系；不做多家庭隔离、邀请码裂变或商用收单。
- **明确双用户角色**：
  - **食客（`DINER`）**：专注选菜、每日领金币、查看订单状态、摇盲盒、饭后打卡与查看个人只读账单，完全屏蔽库存采购杂项。
  - **大厨（`CHEF`）**：专注接单、看菜谱、核对冰箱缺口、按净缺口买菜入库、管理保质期仓库、分配食客支付方式与核销「顾客账单」。
  - **角色切换兜底**：个人设置内保留可选角色切换开关（由家庭成员按需使用），方便单人联调或偶尔互换下厨；后端接口仍以当前账号实时角色严格鉴权。

### 1.2 非目标（明确不做）
- 不接入微信支付 / 商户号，不涉及真实资金结算。
- 不做独立 PC Web 管理后台，全部录菜、编菜谱、盘库与核销操作均内建于小程序大厨端。
- 不依赖外部对象存储（OSS/COS），图片经服务器压缩后本地静态托管。

---

## 2. 双端页面架构与核心业务流

利用微信小程序原生 `custom-tab-bar/`，登录后依据 `User.role` 自动渲染对应底部导航栏。

### 2.1 食客端（底部 4 Tab）
| Tab | 页面职责 | 核心交互 |
|---|---|---|
| **点菜** | 下单主入口 | 顶部展示餐次（早/午/晚/夜宵）、**每日领 1 金币**入口与「🎲 今天吃什么」盲盒按钮；左右分栏菜单（左分类、右菜品卡展示封面/耗时/默认支付方式与价格/点过次数）；半屏选口味标签与备注；悬浮购物车下单（按大厨分配的可用支付方式结算或折算） |
| **订单** | 进度追踪 | 实时查看今日订单流转（`待接单 → 备菜中 → 烹饪中 → 已开饭`）；在「烹饪中」前支持加菜或取消；支持一键「再来一单」 |
| **打卡** | 吃货账本 | 订单「已开饭」后触发打卡：传成品照、打星（1~5）、选夸夸标签、写点评，支持将**成品照一键同步为菜单封面**；下方提供「吃货日历」与「趣味榜单（最常点 Top10 / 好评榜 / 好久没做提醒）」 |
| **我的** | 资产与只读账单 | 展示金币余额、每日领币记录、**我的账单（严格只读，展示待兑现与已核销的拥抱/亲吻/睡觉/金币账单，无勾选权限）**、奖励商店（金币兑换特权券）与个人设置 |

### 2.2 大厨端（底部 5 Tab）
| Tab | 页面职责 | 核心交互 |
|---|---|---|
| **接单** | 订单处理台（一页三联动） | 点进订单一屏展示四块核心信息：① 食客菜单与口味备注；② 每道菜的完整分步骤菜谱与用料；③ **仓库实时核验结果**（拆分为「✅ 仓库已有」与「🛒 缺口需买」）；④ 本单支付方式与金额（支持大厨临时改判/指定支付方式）。推进到「烹饪中 / 已开饭」时弹出 FIFO 扣库确认页，开饭自动推送通知给食客 |
| **账单** | **顾客账单（大厨专属）** | 顶部汇总食客当前未完成欠账（按拥抱/亲吻/睡觉/金币统计），提供「3 拥抱 → 1 亲吻」「3 亲吻 → 1 睡觉」一键合成升级及向下拆分工具；下方按时间列出全部账单明细，**仅大厨可勾选切换 `已完成 / 未完成`** |
| **仓库** | 保质期食材库 | 按存放区（冷藏 / 冷冻 / 常温 / 调料）分类展示，临期批次自动置顶标黄/标红；到期批次实时屏蔽且定时自动销毁入损耗日志；支持手动入库、快速盘点余量与常备调料状态切换 |
| **买菜** | 净缺口采购清单 | 自动汇总所有未扣库待做订单食材需求并扣除仓库未过期可用库存，列出净缺口；自动并入 `快用完 / 已缺货` 的常备调料与大厨手加临时杂项；采购打勾时可修改**实际买回数量**，点「一键入库」按默认保质期批量生成新仓库批次 |
| **厨房** | 基础配置与管理 | 菜品与菜谱维护（含默认支付方式/价格、配料表、分步骤做法）、食材字典管理（统一单位、默认存放区、默认保质期、定量/状态模式）、**给食客分配可用支付方式**、奖励商店特权券配置与核销、Webhook 推送配置 |

### 2.3 端到端闭环
```text
食客上线领每日 1 金币
  → 逛菜单 / 摇盲盒（普通或清冰箱模式）下单（按大厨分配的支付方式生成初始账单）
  → Webhook 秒推大厨（含菜品与缺料数）
  → 大厨打开「接单」页（看菜谱 + 看仓库已有/缺口 + 按需改判本单支付方式）
  → 进入「买菜」页按净缺口采购 → 按实际买回量一键入库（自动生成保质期批次）
  → 烹饪/开饭触发 FIFO 先进先出扣库（可手工微调实耗）→ 推送「开饭啦」给食客
  → 食客饭后晒图打分打卡（可一键更新菜品封面）
  → 线下兑现拥抱/亲吻/睡觉后，大厨在「顾客账单」勾选已完成（或 3:1 合成/拆分账单）
```

---

## 3. 核心业务规则与不变量

### 3.1 四维趣味支付体系与「顾客账单」规则
1. **四种支付方式**：`COIN`（金币）、`HUG`（拥抱）、`KISS`（亲吻）、`SLEEP`（睡觉）。
2. **金币每日领取**：
   - 食客每天首次上线可领取 **1 枚金币**，按东八区自然日 `YYYY-MM-DD` 在 `DailyCoinClaim` 表加 `(userId, claimDate)` 唯一约束防重复领取。
   - 金币用于支付 `COIN` 标价的订单及在「奖励商店」兑换特权券；支持厨房设置开关 `allowCoinDebt`（默认 `true` 允许赊账负余额，确保好玩但不卡死点菜）。
3. **大厨对支付方式的分配权（双重控制）**：
   - **权限与默认价配置**：大厨在「厨房」中为食客设置 `allowedPaymentTypes`（如只开 `COIN + HUG`，或四项全开），并为每道菜配置 `defaultPaymentType` 与 `defaultPrice`（可为 `0` 表示免费家常菜）。
   - **订单级分配与改判**：食客下单时仅能在大厨允许的支付方式内结算；大厨在接单或账单页可随时对该笔订单的支付方式与数量进行改判（例如把 `1 COIN` 改为 `2 HUG`）。若改判涉及 `COIN` 变更，在同一事务内自动退还或扣减 `User.coinBalance` 并写 `CoinTransaction` 流水。
4. **亲密货币换算阶梯（`3 拥抱 = 1 亲吻`，`3 亲吻 = 1 睡觉`）**：
   - 统一换算基数：`1 HUG = 1 单位`，`1 KISS = 3 单位`，`1 SLEEP = 9 单位`；`COIN` 独立于该阶梯，不自动参与亲密货币换算。
   - **下单折算**：若菜品默认价为 `1 KISS` 而食客选择用 `HUG` 结算（且 `HUG` 在允许列表中），系统自动折算生成 `3 HUG` 的 `PENDING` 账单；反之凑满 3 个 `HUG` 也可折算为 `1 KISS`（不整除时保留余数，如 `4 HUG` 拆为 `1 KISS + 1 HUG`）。
   - **账单合成与拆分**：在大厨「顾客账单」页：
     - **合成升级**：当食客未完成 `HUG` 总量 `>= 3` 时，大厨可一键将 3 个未完成 `HUG` 合并升级为 1 条 `1 KISS` 待完成账单；未完成 `KISS >= 3` 时可一键升级为 `1 SLEEP` 账单。
     - **拆分核销**：大厨可将 `1 SLEEP` 拆为 `3 KISS`、`1 KISS` 拆为 `3 HUG`，或将单条多数量账单（如 `3 HUG`）拆分为 `1 HUG（已完成） + 2 HUG（未完成）` 实现分次兑现。
     - **完整溯源**：被合成/拆分的原账单标记为 `CONVERTED`（不再计入欠账），并写入 `BillConversion` 溯源记录，确保账目永远可对账。
5. **账单核销权唯一性与订单变更联动**：
   - `COIN` 支付在下单扣币成功时自动生成 `status = 'COMPLETED'` 的留档账单；`HUG / KISS / SLEEP` 账单默认 `status = 'PENDING'`。
   - **只有大厨（`requireRole('CHEF')`）** 可对亲密账单（`HUG / KISS / SLEEP`）勾选切换 `PENDING ↔ COMPLETED`、执行合成/拆分或改判订单支付方式；食客端接口只提供只读查询。
   - **加菜与撤单联动**：烹饪前加菜会按新增菜品追加对应账单（或追加扣金币）；订单取消（`CANCELLED`）时，关联的未核销账单自动置为 `VOIDED`，已扣金币的账单置为 `VOIDED` 并在同一事务内原路退回 `User.coinBalance`（写 `CoinTransaction(reason = 'ORDER_REFUND')`）。

### 3.2 食材仓库与保质期自动销毁规则
1. **食材双轨管理（防记账过重）**：
   - **定量保质期模式（`BATCH`）**：适用于肉、蛋、蔬菜、乳制品等。通过 `Ingredient` 字典强制统一标准单位（如 `个`、`克`、`毫升`、`盒`），按批次存入 `InventoryBatch`，记录 `initialQty`、`remainingQty`、`expiresAt`。
   - **常备状态模式（`STATUS`）**：适用于盐、油、生抽、蚝油等基础调料。不计量克数，只维护 `stockStatus: SUFFICIENT | LOW | OUT`，避免大厨称重负担。
2. **保质期自动销毁双保险**：
   - **读时强一致过滤**：所有计算可用库存、订单缺口、清冰箱盲盒的查询，一律强加 `status = 'ACTIVE' AND remainingQty > 0 AND expiresAt > NOW()`。即使定时任务尚未执行，过期食材也瞬间从可用库存剔除。
   - **定时归档销毁**：后台 `expiry-job.ts` 每小时扫描 `status = 'ACTIVE' AND expiresAt <= NOW()` 的批次，单事务将其置为 `EXPIRED_DESTROYED` 并记录 `InventoryLog(reason = 'EXPIRED_DESTROYED')` 损耗日志；每日固定时间（默认东八区 `09:00`）汇总「临期食材 + 已自动销毁清单」通过 Webhook 推送给大厨。

### 3.3 净缺口购物清单与采购入库规则
1. **净缺口公式**：
   - 汇总所有 `Order.status IN ('PENDING', 'PREPARING') AND Order.inventoryDeducted = false` 的菜品配料：
     `totalNeededQty = Σ(DishIngredient.quantity × OrderItem.quantity)`
   - 查询该食材当前未过期可用总量：`availableQty = Σ(InventoryBatch.remainingQty)`（过滤 `ACTIVE` 且未过期）。
   - 计算净缺口：`netMissingQty = max(0, totalNeededQty - availableQty)`。
   - 对 `STATUS` 模式调料，凡 `stockStatus IN ('LOW', 'OUT')` 自动列入采购清单。
2. **采购按实一键入库**：
   - 勾选清单项时默认填充 `actualBoughtQty = netMissingQty`，支持大厨按实际购买量修改（例如缺 1 个番茄但买了 1 盒 4 个）。
   - 点击「采购完成一键入库」后，单事务为每个定量食材创建 `InventoryBatch`（`expiresAt = NOW() + shelfLifeDays`，默认取 `Ingredient.defaultShelfLifeDays` 且允许现场微调）并写 `InventoryLog(reason = 'PURCHASE_IN')`；常备调料则一键重置为 `SUFFICIENT`。

### 3.4 FIFO 先进先出扣库与防重扣
- 大厨推进订单至 `COOKING` 或 `SERVED` 时，若 `Order.inventoryDeducted === false`，小程序弹出可微调的实际消耗确认页（默认预填菜谱标准用量）。
- 后端在同一事务内：
  1. 原子校验 `Order.inventoryDeducted === false`（否则返回 `409 Conflict` 阻断重复扣库）；
  2. 对每项定量食材按 `expiresAt ASC` 排序拉取 `ACTIVE` 且未过期批次，依次扣减 `remainingQty`，耗尽批次置为 `DEPLETED`；
  3. 若账面可用库存小于实际消耗（现实盘差），扣减至 `0` 止损不阻断做饭，差额记录于 `InventoryLog.note`；
  4. 标记 `Order.inventoryDeducted = true`。

### 3.5 「今天吃什么」随机盲盒规则
- 支持按套餐模板抽签（如 `1 荤 1 素 1 汤`、`2 荤 1 素` 或自定义分类槽位），可开启「避开近 N 天点过的菜」（默认 3 天）。
- 抽签结果支持**单道锁定、其余重抽**，确认后一键全部加入购物车。
- **双模式权重**：
  - `RANDOM`：槽位内候选菜等概率随机；
  - `CLEAR_FRIDGE`（清冰箱模式）：按候选菜当前仓库食材匹配度加权——每命中 1 种临期食材 `+3` 分、每命中 1 种普通未过期食材 `+1` 分，按总配料数归一化后加权抽样，优先帮家庭消耗快过期的菜。

---

## 4. 数据模型设计（SQLite + Prisma）

数据库采用单文件 SQLite（启动配置 `PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;`），共 20 张核心表，按 7 个领域解耦：

| 领域 | 表名 | 关键字段与索引约束 |
|---|---|---|
| **账号与配置** | `User` | `id`, `openid` (unique), `nickname`, `avatarUrl`, `role` (`CHEF \| DINER`), `coinBalance` (Int, default 0), `allowedPaymentTypes` (JSON array, 默认 `["COIN","HUG","KISS","SLEEP"]`), `createdAt` |
| | `SystemSetting` | `id` (singleton=1), `kitchenName`, `allowCoinDebt` (Boolean, default true), `expiryDigestHour` (Int, default 9), `webhookUrls` (JSON: `{ chef: [], diner: [] }`) |
| **菜单与菜谱** | `Category` | `id`, `name`, `slotType` (`MEAT \| VEGGIE \| SOUP \| STAPLE \| DRINK \| OTHER`), `sortOrder` |
| | `Dish` | `id`, `categoryId`, `name`, `coverUrl`, `cookMinutes`, `defaultPaymentType` (`COIN \| HUG \| KISS \| SLEEP`), `defaultPrice` (Int, default 1), `tasteOptions` (JSON), `orderCount`, `avgRating`, `isActive` |
| | `DishIngredient` | `id`, `dishId`, `ingredientId`, `quantity` (Float), `isOptional` (Boolean); unique `(dishId, ingredientId)` |
| | `RecipeStep` | `id`, `dishId`, `stepOrder` (Int), `instruction` (Text), `imageUrl` (nullable) |
| **食材与仓库** | `Ingredient` | `id`, `name` (unique), `unit`, `storageZone` (`FRIDGE \| FREEZER \| PANTRY \| SEASONING`), `trackingMode` (`BATCH \| STATUS`), `defaultShelfLifeDays` (Int), `expiryWarnDays` (Int, default 2), `stockStatus` (`SUFFICIENT \| LOW \| OUT`) |
| | `InventoryBatch` | `id`, `ingredientId`, `initialQty` (Float), `remainingQty` (Float), `purchasedAt`, `expiresAt`, `status` (`ACTIVE \| DEPLETED \| EXPIRED_DESTROYED`); index `(ingredientId, status, expiresAt)` |
| | `InventoryLog` | `id`, `ingredientId`, `batchId` (nullable), `deltaQty` (Float), `reason` (`PURCHASE_IN \| MANUAL_IN \| ORDER_DEDUCT \| MANUAL_ADJUST \| EXPIRED_DESTROYED`), `orderId` (nullable), `note`, `createdAt` |
| **订单** | `Order` | `id`, `dinerId`, `chefId` (nullable), `mealType` (`BREAKFAST \| LUNCH \| DINNER \| SUPPER`), `status` (`PENDING \| PREPARING \| COOKING \| SERVED \| CANCELLED`), `note`, `inventoryDeducted` (Boolean, default false), `idempotencyKey` (unique, nullable), `createdAt`, `servedAt` |
| | `OrderItem` | `id`, `orderId`, `dishId`, `dishNameSnapshot`, `paymentTypeSnapshot`, `unitPriceSnapshot`, `quantity` (Int), `tasteTags` (JSON), `itemNote` |
| **采购清单** | `ShoppingItem` | `id`, `ingredientId` (nullable, 手加杂项为空), `customName` (nullable), `unit`, `neededQty` (Float), `actualBoughtQty` (Float, nullable), `shelfLifeDays` (Int, nullable), `status` (`PENDING \| BOUGHT`), `source` (`AUTO_DEFICIT \| SEASONING_LOW \| MANUAL`), `createdAt`, `boughtAt` |
| **四维支付与顾客账单** | `DailyCoinClaim` | `id`, `userId`, `claimDate` (`YYYY-MM-DD`), `amount` (Int, default 1), `createdAt`; unique `(userId, claimDate)` |
| | `CustomerBill` | `id`, `orderId` (nullable), `dinerId`, `paymentType` (`COIN \| HUG \| KISS \| SLEEP`), `amount` (Int), `status` (`PENDING \| COMPLETED \| CONVERTED \| VOIDED`), `remark`, `assignedByChefId` (nullable), `completedByChefId` (nullable), `completedAt` (nullable), `createdAt`; index `(dinerId, status, paymentType)` |
| | `BillConversion` | `id`, `operatorChefId`, `action` (`MERGE_UP \| SPLIT_DOWN \| PARTIAL_COMPLETE`), `sourceBillIds` (JSON), `targetBillIds` (JSON), `createdAt` |
| | `CoinTransaction` | `id`, `userId`, `delta` (Int), `balanceAfter` (Int), `reason` (`DAILY_CLAIM \| ORDER_PAY \| ORDER_REFUND \| REWARD_REDEEM \| CHEF_ADJUST`), `refId` (nullable), `createdAt` |
| **打卡、奖励与通知** | `Review` | `id`, `orderId`, `dishId`, `dinerId`, `rating` (1~5), `praiseTags` (JSON), `comment`, `photoUrl` (nullable), `syncedToCover` (Boolean), `createdAt` |
| | `RewardItem` / `RewardRedemption` | `RewardItem`: `id`, `title`, `description`, `coinCost`, `isActive`; `RewardRedemption`: `id`, `rewardItemId`, `dinerId`, `status` (`PENDING \| USED`), `verifiedByChefId`, `createdAt`, `usedAt` |
| | `NotificationLog` | `id`, `eventType`, `targetRole`, `channel`, `payload` (JSON), `status` (`SENT \| FAILED`), `retryCount`, `errorMessage`, `createdAt` |

---

## 5. 系统架构、目录结构与核心接口契约

### 5.1 单仓目录结构
```text
home-kitchen/
├── miniprogram/                    # 原生微信小程序（TypeScript）
│   ├── custom-tab-bar/             # 双角色动态 4/5 Tab 导航栏
│   ├── services/                   # api.ts（自动续登/幂等键/错误处理）、auth.ts
│   ├── components/                 # 菜品卡、保质期徽章、菜谱步骤卡、账单卡、打卡卡
│   └── pages/
│       ├── onboarding/             # 家庭口令入驻与身份选择
│       ├── diner/                  # menu / order / review / mine（含只读我的账单）
│       └── chef/                   # orders（一页三联动）/ bills（顾客账单）/ warehouse / shopping / kitchen
├── server/                         # Node.js + TypeScript + Fastify + Prisma
│   ├── prisma/                     # schema.prisma & migrations
│   ├── src/
│   │   ├── plugins/                # auth JWT、requireRole('CHEF')、prisma WAL 初始化
│   │   ├── modules/                # auth / menu / order / inventory / shopping / bill / blindbox / review / reward / media / notify
│   │   ├── jobs/                   # expiry-job.ts（每小时销毁 + 每日播报）
│   │   └── app.ts & server.ts
│   └── tests/                      # 核心算法单测 + 端到端集成测试
└── deploy/                         # Dockerfile、docker-compose.yml、nginx.conf、backup.sh
```

### 5.2 门禁与鉴权机制
- **家庭口令入驻**：小程序首次启动调用 `wx.login()` 换取 `openid`；未入驻用户提交家庭口令（与服务端环境变量 `HOUSEHOLD_PASSCODE_HASH` 校验）及初始身份（`CHEF` / `DINER`），通过后落库并签发 7 天 JWT。
- **角色守卫中间件**：`requireRole('CHEF')` 统一保护菜品/菜谱维护、食材字典与仓库操作、接单与状态推进、**食客支付方式分配**、**订单支付改判**、**顾客账单勾选与合成/拆分**、特权券核销接口。

### 5.3 核心 API 契约（前缀 `/api/v1`，统一响应 `{ ok, data | error }`）

| 模块 | 接口 | 角色 | 核心职责 |
|---|---|---|---|
| **鉴权与角色** | `POST /auth/wx-login` / `POST /auth/join` / `PATCH /auth/role` | 公开 / 登录 | 微信静默登录、家庭口令入驻、切换测试/轮值角色 |
| **每日领金币** | `GET /coins/daily-status` / `POST /coins/daily-claim` | 食客 | 查询今日是否已领；领取每日 1 金币（事务写 `DailyCoinClaim` + `CoinTransaction` + 更新余额） |
| **菜单与盲盒** | `GET /menu` / `POST /dishes` / `PATCH /dishes/:id` | 登录 / 大厨 | 拉取分类与菜品；维护菜品、默认支付方式/价格、配料表与菜谱步骤 |
| | `POST /blindbox/draw` | 登录 | 支持 `mode: 'RANDOM' \| 'CLEAR_FRIDGE'`、`slots`、`lockedDishIds`、`excludeRecentDays` |
| **订单与三联动** | `POST /orders` / `POST /orders/:id/items` | 食客 | 下单（支持 `Idempotency-Key`）与烹饪前加菜，按大厨允许的支付方式生成初始账单，异步推送大厨 |
| | `GET /orders/:id/chef-view` | 大厨 | 一页返回：菜单备注 + 每道菜 `RecipeStep` + 仓库实时核验（已有 vs 缺口）+ 本单关联账单 |
| | `PATCH /orders/:id/status` | 大厨 | 推进状态；进入 `COOKING/SERVED` 时接收实耗明细执行原子 FIFO 扣库；`SERVED` 推送食客开饭 |
| **顾客账单** | `PATCH /chef/diners/:id/payment-methods` | 大厨 | 分配给指定食客允许使用的支付方式列表 |
| | `PATCH /orders/:id/bill` | 大厨 | 临时改判/重新指定某笔订单的支付方式与数量（涉及金币自动多退少补） |
| | `GET /bills`（大厨全量）/ `GET /bills/my`（食客只读） | 大厨 / 食客 | 返回按支付方式汇总的未完成欠账统计与账单明细列表 |
| | `PATCH /bills/:id/status` | **仅大厨** | 勾选切换账单 `PENDING ↔ COMPLETED` |
| | `POST /bills/convert` | **仅大厨** | 执行 `MERGE_UP`（3 拥抱→1 亲吻 / 3 亲吻→1 睡觉）、`SPLIT_DOWN`（向下拆解）或 `PARTIAL_COMPLETE`（多数量账单拆出部分核销） |
| **仓库与买菜** | `GET /inventory` / `POST /inventory/batches` / `PATCH /inventory/batches/:id` | 大厨 | 按分区查询库存（含临期高亮）、手工入库、余量盘点、常备调料状态切换 |
| | `GET /shopping-list` / `POST /shopping-list/items` / `POST /shopping-list/checkout` | 大厨 | 实时计算净缺口清单、手加临时项、按实际买回量与保质期一键批量入库 |
| **打卡、奖励与媒体** | `POST /orders/:id/reviews` / `GET /stats/dining` | 食客 / 登录 | 提交评价并可选同步成品照为菜品封面；拉取吃货日历与三大趣味榜单 |
| | `POST /rewards/:id/redeem` / `PATCH /rewards/redemptions/:id/verify` | 食客 / 大厨 | 金币兑换特权券；大厨核销 |
| | `POST /media/upload` | 登录 | `multipart` 上传图片，`sharp` 缩放（最大宽 1200px）转 `.webp` 存 `uploads/YYYY-MM/` |

### 5.4 消息提醒设计
- 抽象统一 `NotificationChannel` 接口，优先内置 **Webhook 推送**（企微群机器人、飞书机器人、iOS Bark、Server酱），支持在厨房设置中配置 URL 并一键发送测试消息；微信一次性订阅消息留作 M3 可选扩展。
- 推送全部**异步执行 + 失败自动重试 2 次 + 记录 `NotificationLog`**，绝不阻塞主业务请求。
- 覆盖 5 类事件：① 食客下单/加菜 → 大厨；② 大厨改判订单支付方式 → 食客；③ 大厨点击「开饭啦」→ 食客；④ 每日临期与过期销毁播报 → 大厨；⑤ 食客兑换特权券 → 大厨。

---

## 6. 错误处理、测试策略与部署方案

### 6.1 错误处理与边界兜底
- **幂等与事务**：SQLite `WAL + busy_timeout = 5000`；所有账单状态变更、合成拆分、金币收支、FIFO 扣库、采购入库均包在 Prisma 事务内；下单携带 `Idempotency-Key` 防弱网双击重单。
- **业务容错**：
  - 账实不符时 FIFO 扣库允许扣至 `0` 止损并记录盘差日志，不阻断做饭；
  - 待接单期间刚过期的食材在 `chef-view` 与 `shopping-list` 查询瞬间即自动剔除；
  - 换算接口严格校验待核销数量充足（如不足 3 个未完成拥抱时返回明确 `400 INSUFFICIENT_PENDING_BILLS`），防止并发重复合成。
- **前端容错**：`services/api.ts` 统一处理 `401` 静默重新 `wx.login` 续登、超时重试提示；图片上传限制 10MB 与图片 MIME 类型，压缩失败不留孤儿文件。

### 6.2 测试策略
- **后端核心领域单测（Vitest）**：
  1. 保质期双保险（临界秒过期屏蔽、每小时销毁任务幂等性）；
  2. 净缺口算法（多单同名同单位合并、扣除未过期库存、常备调料状态联动、`max(0, ...)`）；
  3. FIFO 扣库与防重扣（跨多批次按 `expiresAt ASC` 扣减、人工微调、重复触发返回 `409`）；
  4. 四维支付与顾客账单（每日 1 金币防重领、大厨改判金币退补、`3 HUG ↔ 1 KISS ↔ 1 SLEEP` 跨多条账单合成与拆分的守恒校验、食客调勾选接口返回 `403`）；
  5. 清冰箱盲盒权重验证（临期食材对应菜品权重显著高于无库存菜品）。
- **后端 API 集成测试**：使用独立临时 SQLite 文件跑通完整生命周期（口令入驻 → 录菜/菜谱 → 入库 → 领金币 → 下单 → 大厨三联动查缺口与改判账单 → 采购入库 → FIFO 扣库开饭 → 账单 3:1 合成与核销 → 打卡同步封面）。
- **小程序端真机联调**：微信开发者工具 + 真机预览，验证双角色 `custom-tab-bar` 切换、拍照上传 WebP 预览、Webhook 实发推送。

### 6.3 单机部署与备份
- **运行拓扑**：后端以单 Docker 容器（或 PM2 守护进程）监听 `127.0.0.1:3100`；复用宿主机现有 Nginx + HTTPS 证书，`/api/` 反向代理到 Node，`/uploads/` 静态托管并开启长缓存。
- **热备脚本**：持久化目录仅 `data/kitchen.db` 与 `uploads/`；宿主机配置每日凌晨 `cron` 执行 `sqlite3 data/kitchen.db ".backup backups/kitchen-$(date +%F).db"` 并滚动保留 14 天（严禁直接 `cp` 写入中的 WAL 数据库）。
- **微信侧上线**：个人主体注册微信小程序并完成小程序备案，配置 HTTPS 合法 `request` / `uploadFile` / `downloadFile` 域名；审核前可通过「体验版」添加家人为体验成员立即投入日常使用。

---

## 7. 分期落地路线图

| 里程碑 | 核心交付内容 | 验收目标 |
|---|---|---|
| **M1：点菜闭环 + 四维支付账单 + 仓库骨架** | 家庭口令入驻、双角色 `custom-tab-bar`（食客 4 Tab / 大厨 5 Tab）、菜品/菜谱/食材字典与图片上传、食客每日领 1 金币、大厨分配支付方式、食客点菜下单、大厨接单三联动页（菜单+菜谱+仓库缺口+账单改判）、**大厨「顾客账单」页（汇总 + 专属勾选已完成/未完成）与食客只读账单**、基础仓库入库与保质期自动销毁、Webhook 下单/开饭提醒 | 第一版即可投入日常真实点菜、查菜谱看缺料，并立即玩上每日领金币与大厨核销顾客账单 |
| **M2：采购自动化 + 3:1 换算 + 清冰箱盲盒** | 净缺口买菜清单（多单合并 + 常备调料联动 + 采购按实一键入库）、烹饪/开饭 FIFO 扣库确认页与库存日志、**亲密货币 3:1 双向换算（下单折算 + 顾客账单 3 拥抱合成 1 亲吻 / 3 亲吻合成 1 睡觉 / 向下拆分核销）**、「今天吃什么」盲盒（普通随机 + 清冰箱临期优先 + 锁定重抽）、每日临期与销毁定时 Webhook 播报 | 彻底打通「冰箱 ↔ 买菜 ↔ 做饭」自动记账闭环与完整亲密账单合成玩法 |
| **M3：饭后打卡成长 + 奖励商店** | 饭后打卡（打星、夸夸标签、传成品图一键同步菜单封面）、吃货日历与三大榜单（最常点 / 好评榜 / 好久没做提醒）、金币奖励商店（自定义特权券兑换与大厨核销）、可选微信一次性订阅消息插件 | 补齐长期记录感与情侣/家庭仪式感 |
