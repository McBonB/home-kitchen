# 私家小馆（Home Kitchen）分期工程实施计划

- **版本**：v1.0（适配 `factory 0.11.0-beta.12` 四段式流水线）
- **日期**：2026-12-17
- **项目目录**：`/Volumes/xiaoFan/pyprojects/agy-bash/myweb/home-kitchen`
- **权威设计规格**：[2026-12-17-home-kitchen-design.md](../specs/2026-12-17-home-kitchen-design.md)（修订版 v2）
- **部署目标**：AWS 服务器 + `https://xiaofan.store`（Nginx HTTPS 反代），代码与菜单/食材数据库（`data/catalog.db` + `data/catalog.json`）托管于 `https://github.com/McBonB/home-kitchen.git`（主线 `main`）
- **工厂目标与版本表**：[goal.md](../../../.factory/goal.md) · [versions.md](../../../.factory/versions.md) · [rules.md](../../../.factory/rules.md)

---

## 1. 实施总览与交付节奏

本计划将设计规格书拆解为 **3 个可独立发布、独立使用的里程碑版本（v1 / v2 / v3）**，共 **14 件小而独立的施工单（Work Packages）**。每一件施工单都严格遵循工厂模式「第一件是最薄端到端闭环、每件单职责、主线常绿、没验收不合」的铁律。

### 1.1 工厂四段式流水线（每件施工单标准流转）
1. **作者开发（`pi`）**：从主线 `main` 开独立工作树 `_tmp/wt-<活名>`，走 `FAC_PI_THINKING=low` 无短超时实现代码与测试，自测 `npm --prefix server run check`（真 `tsc --noEmit` + Vitest）与 `npm --prefix miniprogram run typecheck` 全绿。
2. **阶段验收（`claude`）**：独立工作树真跑后端实例、真实 SQLite 迁移/接口/边界场景核验与产物证据留档；不通过退回 `pi` 返工再复验。
3. **代码审查（`codex`）**：只审不改，按五层审查输出 `结论：YES / NO`（重点核查 `kitchenId` 租户隔离、防自销账校验、事务原子性、保质期过滤与零隐式绕过）。
4. **终验与合入（主幕僚）**：复核验收证据与审查结论，快进压单提交合入 `main`。

### 1.2 施工单依赖与并行拓扑

```mermaid
flowchart LR
  subgraph V1["v1：核心点菜 + 四维账单 + 仓库图示骨架"]
    J1["01 底座与最薄闭环"]
    J2["02 菜品菜谱与72图标/上传"]
    J3["03 保质期仓库与自动销毁"]
    J4["04 下单/三联动接单/Webhook"]
    J5["05 四维支付/每日领币/顾客账单"]
    J6["06 v1端到端集成与部署套件"]
    J1 --> J2
    J1 --> J3
    J2 --> J4
    J3 --> J4
    J1 --> J5
    J4 --> J5
    J4 --> J6
    J5 --> J6
  end

  subgraph V2["v2：采购FIFO + 3:1换算 + 急救区 + 营业牌 + 小票 + 盲盒"]
    J7["07 净缺口买菜与FIFO扣库"]
    J8["08 亲密货币3:1双向换算"]
    J9["09 冰箱急救区与盲盒"]
    J10["10 今日营业牌与每日播报"]
    J11["11 复古热敏小票Canvas"]
    J6 --> J7
    J6 --> J8
    J6 --> J9
    J6 --> J10
    J8 --> J11
  end

  subgraph V3["v3：许愿池 + 打卡徽章 + 奖励商店"]
    J12["12 想吃许愿池"]
    J13["13 饭后打卡/榜单/厨神徽章"]
    J14["14 奖励商店与微信订阅通道"]
    J7 --> J12
    J7 --> J13
    J7 --> J14
  end
```

---

## 2. 技术栈锁版与全局工程约定

| 维度 | 选型与约定 |
|---|---|
| **后端运行时** | Node.js 20+ LTS + TypeScript 5.x（`strict: true`）+ Fastify 5 + Zod（请求/响应契约校验） |
| **ORM 与数据库** | Prisma 6 + SQLite（启动强制执行 `PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;`） |
| **图片处理** | `@fastify/multipart` + `sharp`（限 10MB、白名单 `jpg/jpeg/png/webp/heic`、最大宽 `1200px`、转 `.webp` 落盘 `uploads/YYYY-MM/<uuid>.webp`，失败自动清理临时文件） |
| **测试框架** | Vitest + Fastify `app.inject()` + 每套测试独立临时 SQLite 文件（运行完清理），确保零污染 |
| **小程序端** | 微信小程序原生 TypeScript + `custom-tab-bar` 动态 4/5 Tab + 轻量化自定义样式（无需重编译框架），配置 `miniprogram/tsconfig.json` 支持本地 `tsc --noEmit` |
| **统一 API 协议** | 前缀 `/api/v1`；成功 `{ ok: true, data }`；失败 `{ ok: false, error: { code, message, details? } }` |
| **核心标准错误码** | `UNAUTHORIZED` (401)、`FORBIDDEN_ROLE` (403)、`FORBIDDEN_SELF_BILL_VERIFY` (403)、`NOT_FOUND` (404)、`IDEMPOTENCY_CONFLICT` (409)、`INVENTORY_ALREADY_DEDUCTED` (409)、`DAILY_COIN_ALREADY_CLAIMED` (409)、`INSUFFICIENT_COINS` (400)、`INSUFFICIENT_PENDING_BILLS` (400)、`VALIDATION_ERROR` (400) |
| **时区约定** | 每日领金币自然日（`claimDate`）与每日临期播报小时（`expiryDigestHour`）统一按 **东八区 `Asia/Shanghai`** 计算，严禁依赖宿主机 UTC 时区 |

---

## 3. v1（M1）施工单详情：双视角点菜闭环 + 四维支付账单 + 仓库图示骨架

> **里程碑目标**：v1 全部 6 件合入后，即可用微信体验版和单机 Docker/PM2 跑起真实日常点菜、轮流掌勺、看菜谱查带图示仓库缺口、每日领 1 金币、管理「顾客账单」以及收到 Webhook 下单/开饭推送。

---

### 第 1 件：`v1-01-foundation-vertical-slice` — 底座骨架与最薄端到端闭环

- **前置依赖**：无（首件，必须最先合并）
- **目标**：一次性落稳单仓结构、全部 22 张表 Prisma Schema、多家庭 `kitchenId` 租户中间件、口令入驻与视角切换、种子数据，以及从「登录入驻 → 切角色 → 看菜单 → 下单 → 大厨接单开饭」的最薄端到端链路。
- **涉及文件**：
  - 共享层：`shared/constants.ts`（支付类型、3:1 换算基数、状态枚举、错误码常量）
  - 后端：`server/package.json`、`server/tsconfig.json`、`server/vitest.config.ts`、`server/.env.example`
  - 数据库与 Git 托管目录：`server/prisma/schema.prisma`（完整 22 张表 + 联合索引 + 外键约束）、`server/prisma/seed.ts`、`data/catalog.json`、`data/catalog.db`（干净的菜单/菜谱/原材料 SQLite 库，纳入 Git 版本管理，不含私人订单与密钥）、`server/src/scripts/catalog-sync.ts`（提供 `npm run db:import-catalog` 从 Git 菜单食材库同步到运行时 `data/kitchen.db` 与 `npm run db:export-catalog` 反向导出干净菜单食材 DB 的命令）
  - 插件与核心：`server/src/lib/prisma.ts`（WAL + busy_timeout + foreign_keys 初始化）、`server/src/lib/time.ts`（东八区日期工具）、`server/src/plugins/auth.ts`（JWT 签发/校验 + 自动注入 `req.auth.{userId, kitchenId, currentRole}` + `requireRole('CHEF')`）、`server/src/plugins/error-handler.ts`
  - 最小闭环接口：`server/src/modules/auth/{routes.ts, service.ts}`（`POST /auth/wx-login`、`POST /auth/join`、`GET /auth/me`、`PATCH /auth/role`）、`server/src/modules/health/routes.ts`、`server/src/app.ts`、`server/src/server.ts`
  - 小程序骨架：`miniprogram/project.config.json`、`miniprogram/app.json`、`miniprogram/app.ts`、`miniprogram/app.wxss`、`miniprogram/tsconfig.json`、`miniprogram/package.json`（含 `typecheck` 脚本）
  - 小程序核心组件与基础页：`miniprogram/services/api.ts`（JWT 存储、401 静默续登、幂等键生成、统一 Toast）、`miniprogram/custom-tab-bar/{index.ts,index.wxml,index.wxss,index.json}`（食客 4 Tab / 大厨 5 Tab 动态切换）、`miniprogram/pages/onboarding/*`（家庭口令入驻 + 身份选择）、双端 9 个 Tab 占位入口页
  - 测试：`server/tests/auth-tenant.test.ts`
- **关键实现约束**：
  - `POST /auth/wx-login` 支持开发/测试模式 `DEV_MOCK_WX_LOGIN=true`（按 `code` 映射固定测试 `openid`，避免无真实微信 AppSecret 时单测卡死），生产环境默认走微信官方 `jscode2session`。
  - 家庭口令用环境变量 `FAMILY_JOIN_PASSCODE` 校验（恒定时间比对），校验通过自动写入默认 `Kitchen`（如不存在则创建）和 `KitchenMember`。
  - `server/package.json` 的 `check` 脚本必须依次运行：`prisma generate && tsc --noEmit && vitest run`。
- **验收标准**：
  - `npm --prefix server run check` 与 `npm --prefix miniprogram run typecheck` 0 报错；
  - `auth-tenant.test.ts` 验证：错误口令拒入（403）、正确口令入驻签发 JWT、角色自由切换 `DINER ↔ CHEF`、跨 `kitchenId` 数据隔离基础测试通过；
  - 本地启动服务后 `GET /api/v1/health` 返回 200 且 SQLite 确认处于 `wal` 模式。

---

### 第 2 件：`v1-02-catalog-icons-media` — 菜品、菜谱、原材料字典与全链路图示系统

- **前置依赖**：第 1 件（可与第 3 件并行）
- **目标**：建立全链路菜品与原材料视觉底座（72 个本地内置食材图标 + 自定义上传 Sharp WebP），并完整交付大厨侧菜品/菜谱与原材料字典 CRUD。
- **涉及文件**：
  - 共享图标库：`shared/ingredient-icons.ts`（72 个常见家庭食材 `iconKey`、中文名、关键词表、`matchIngredientIcon(name)` 自动匹配算法、分类默认菜品占位图映射）
  - 小程序图标资产：`miniprogram/assets/ingredients/*.svg`（或轻量化统一风格 64×64 PNG/SVG 图标资源，覆盖蔬菜/肉禽蛋海鲜/主食豆制品/乳品/基础调料）与 `miniprogram/assets/dishes/default-*.png`（按 `Category.slotType` 兜底占位图）
  - 通用图示组件：`miniprogram/components/ingredient-badge/*`（统一渲染 `imageUrl ?? 内置图标(iconKey) ?? 分区默认图标`）、`miniprogram/components/dish-cover/*`（自动兜底分类占位图，杜绝裂图）
  - 后端媒体与菜单模块：
    - `server/src/modules/media/{routes.ts, service.ts}`（`POST /media/upload`，`sharp` 缩放最大宽 1200px + WebP 转换落盘 `uploads/YYYY-MM/`，本地开发模式经 `@fastify/static` 暴露 `/uploads/`）
    - `server/src/modules/menu/{routes.ts, service.ts, schema.ts}`（分类 CRUD、`GET /menu`、`GET /dishes/:id`、`POST /dishes`、`PATCH /dishes/:id`、`DELETE /dishes/:id` 软下架，全量支持 `DishIngredient` 配料表与 `RecipeStep` 分步骤图文做法）
    - `server/src/modules/ingredient/{routes.ts, service.ts, schema.ts}`（`GET /ingredients`、`POST /ingredients`、`PATCH /ingredients/:id`，含 `iconKey`/`imageUrl`/`unit`/`storageZone`/`trackingMode`/`defaultShelfLifeDays`/`expiryWarnDays`）
  - 小程序大厨管理页：`miniprogram/pages/chef/kitchen/*`、`miniprogram/pages/chef/dish-edit/*`（菜品基础信息 + 拍照上传封面 + 配料表选带图标原材料 + 增删排序分步菜谱）、`miniprogram/pages/chef/ingredient-manage/*`（名称自动匹配推荐图标 + 72 图标网格选择器 + 自定义拍图）
  - 测试：`server/tests/catalog-media.test.ts`
- **验收标准**：
  - 单元测试覆盖：72 个内置图标无重名/缺文件、`matchIngredientIcon("西红柿")` 命中番茄图标；上传合法 PNG/JPG 自动转为 `.webp` 且宽 `<= 1200px`；上传非法格式或超限体积返回 400 且不留残余文件；大厨增改菜品配料与菜谱步骤后 `GET /dishes/:id` 完整返回；非大厨角色调用写接口返回 `403 FORBIDDEN_ROLE`；跨厨房访问返回 `404`。

---

### 第 3 件：`v1-03-inventory-expiry` — 保质期食材仓库与双保险自动销毁引擎

- **前置依赖**：第 1 件（可与第 2 件并行）
- **目标**：实现带存放分区、双轨追踪（定量批次 `BATCH` + 常备状态 `STATUS`）与双保险过期销毁机制的家庭冰箱仓库系统。
- **涉及文件**：
  - 后端仓库模块：`server/src/modules/inventory/{routes.ts, service.ts, schema.ts}`
    - 核心查询函数 `getActiveInventoryMap(kitchenId, now)`：严格过滤 `status = 'ACTIVE' AND remainingQty > 0 AND expiresAt > now`，导出供订单三联动、买菜清单与急救区复用；
    - 接口：`GET /inventory`（按 4 分区分组、临期置顶标黄/标红、标注无关联菜谱的临期食材提醒）、`POST /inventory/batches`（手工入库写 `InventoryBatch` + `InventoryLog(MANUAL_IN)`）、`PATCH /inventory/batches/:id`（手工盘点余量或提前报废写 `MANUAL_ADJUST`）、`PATCH /inventory/ingredients/:id/status`（切换常备调料 `SUFFICIENT | LOW | OUT`）、`GET /inventory/logs`（查看出入库与过期损耗日志）
  - 后端定时销毁任务：`server/src/jobs/expiry-job.ts`
    - 导出纯函数 `runExpirySweep(prisma, now)`：扫描所有 `status = 'ACTIVE' AND expiresAt <= now` 批次，在事务内批量置 `EXPIRED_DESTROYED` 并写 `InventoryLog(EXPIRED_DESTROYED)`，支持重复执行完全幂等；
    - 在 `server.ts` 注册每小时定时器（测试环境不自动启动定时器，由测试显式调用 `runExpirySweep`）。
  - 小程序大厨「仓库」Tab：`miniprogram/pages/chef/warehouse/*`（顶部分区切换、带原材料图示卡片、红/黄/绿保质期徽章、无关联菜谱临期温柔提示、手工入库/盘点弹窗与调料三态切换按钮）
  - 测试：`server/tests/inventory-expiry.test.ts`
- **验收标准**：
  - 单元测试覆盖：批次过期 1 秒后（哪怕未跑定时任务）`getActiveInventoryMap` 与 `GET /inventory` 均不计入可用余量；执行 `runExpirySweep` 一次后状态变 `EXPIRED_DESTROYED` 且写 1 条损耗日志，连续执行第二次 0 新增日志（严格幂等）；临期批次排序优先于普通批次；无关联菜谱的临期食材返回 `hasLinkedDish: false` 提醒标记；常备调料三态切换正常。

---

### 第 4 件：`v1-04-order-chef-triview` — 食客点菜下单、大厨一页三联动接单台与 Webhook 提醒

- **前置依赖**：第 2 件、第 3 件
- **目标**：打通日常高频核心流：食客逛带图菜单下单/加菜/撤单 → Webhook 异步通知大厨 → 大厨在「一页三联动」看菜单备注+分步骤菜谱+带图示仓库已有/缺口对比 → 接单推进状态 → 点「开饭啦」推送食客。
- **涉及文件**：
  - 后端通知模块：`server/src/modules/notify/{channel.ts, webhook-channel.ts, service.ts, routes.ts}`
    - 抽象 `NotificationChannel` 接口与 `WebhookChannel`（自动兼容企微群机器人 / 飞书机器人 / Bark / Server酱 负载格式）；
    - 异步发送 + 失败指数退避重试 2 次 + 落库 `NotificationLog`，绝不阻塞主业务请求；
    - 提供 `GET/PATCH /kitchen/webhooks` 与 `POST /kitchen/webhooks/test` 一键测通接口。
  - 后端订单模块：`server/src/modules/order/{routes.ts, service.ts, schema.ts}`
    - `POST /orders`：校验 `Idempotency-Key`（重复提交返回原订单不重复下单），保存菜名/价格/口味快照，异步触发 `ORDER_CREATED` 通知大厨；
    - `GET /orders`（支持按视角/今日/历史筛选）、`POST /orders/:id/items`（仅 `PENDING/PREPARING` 允许加菜，触发 `ORDER_ITEMS_ADDED` 通知）；
    - `PATCH /orders/:id/cancel`（食客仅在 `COOKING` 前可撤单，大厨任何未完结状态可兜底取消）；
    - **`GET /orders/:id/chef-view`**：一屏返回本单 `Order` + 菜品与口味备注 + 每道菜 `RecipeStep` 菜谱 + 汇总所有配料对照 `getActiveInventoryMap` 计算出的 `availableIngredients`（仓库已有，带 `iconKey/imageUrl`）与 `missingIngredients`（缺口需买，带图示） + 本单关联账单；
    - `PATCH /orders/:id/status`：状态机流转 `PENDING → PREPARING → COOKING → SERVED`，首次接单自动绑定 `Order.chefId = req.auth.userId` 并同步回填关联待接单账单的 `creditorChefId`；推到 `SERVED` 记录 `servedAt` 并异步触发 `ORDER_SERVED` 通知食客。
  - 小程序食客页：`miniprogram/pages/diner/menu/*`（左右分栏菜单、菜品实拍图/耗时/价格、口味标签+备注半屏选菜、悬浮购物车与幂等下单）、`miniprogram/pages/diner/order/*`（今日订单 4 阶段时间轴、烹饪前加菜/取消、再来一单）
  - 小程序大厨页：`miniprogram/pages/chef/orders/*`（待接单/进行中/已完成列表）与 `miniprogram/pages/chef/order-detail/*`（一页三联动：菜单备注区 + 折叠/展开图文菜谱区 + 带图示仓库已有/缺口对比区 + 状态推进按钮）；`miniprogram/pages/chef/settings/*`（Webhook 配置与一键测试）
  - 测试：`server/tests/order-triview-notify.test.ts`
- **验收标准**：
  - 集成测试覆盖：同 `Idempotency-Key` 并发/连发两次只生成 1 单；`GET /orders/:id/chef-view` 精确拆分已有与缺口（含刚过期批次立即算作缺口）；烹饪后食客尝试取消或加菜返回 `400`；大厨接单自动绑定 `chefId`；Webhook 推送 mock 失败时自动重试 2 次并写 `NotificationLog`，且接口响应不被阻塞。

---

### 第 5 件：`v1-05-four-pay-bills` — 四维趣味支付、每日领 1 金币与大厨专属「顾客账单」

- **前置依赖**：第 1 件、第 4 件
- **目标**：完整落地四维趣味支付（`COIN / HUG / KISS / SLEEP`）、东八区每日限领 1 金币、大厨分配成员可用支付方式、接单临时改判支付与金币原子退补，以及大厨专属「顾客账单」页与防自己给自己销账铁律。
- **涉及文件**：
  - 后端金币与账单模块：
    - `server/src/modules/coin/{routes.ts, service.ts}`（`GET /coins/daily-status`、`POST /coins/daily-claim` 东八区自然日唯一约束防重 + 写 `CoinTransaction(DAILY_CLAIM)`、`GET /coins/ledger`、`PATCH /kitchen/settings/coin-debt` 开关赊账）
    - `server/src/modules/bill/{routes.ts, service.ts, schema.ts}`
      - `PATCH /chef/members/:userId/payment-methods`（大厨分配某成员 `allowedPaymentTypes`）；
      - 扩展 `POST /orders` 与 `POST /orders/:id/items`：校验所选支付方式在成员 `allowedPaymentTypes` 内，按支付类型自动创建 `CustomerBill`（`COIN` 类型检查 `allowCoinDebt` 并单事务扣 `KitchenMember.coinBalance` + 写 `CoinTransaction(ORDER_PAY)` + 账单直落 `COMPLETED`；`HUG/KISS/SLEEP` 生成 `PENDING` 账单）；
      - 扩展 `PATCH /orders/:id/cancel`：单事务将关联未核销账单置 `VOIDED`，已扣金币的账单置 `VOIDED` 并原路退回 `coinBalance` + 写 `CoinTransaction(ORDER_REFUND)`；
      - `PATCH /orders/:id/bill`（大厨临时改判本单支付方式与数量，单事务处理原金币退还或新金币扣减，异步通知食客 `BILL_REASSIGNED`）；
      - `GET /bills`（支持 `view=receivable | payable`，返回按四种支付方式聚合的未完成欠账汇总 + 明细列表）；
      - **`PATCH /bills/:id/status`**：勾选 `PENDING ↔ COMPLETED`，**强制校验 `operatorId === bill.creditorChefId && operatorId !== bill.dinerId`**（除非 `DEV_ALLOW_SELF_VERIFY === 'true'`），记录 `completedByChefId` 与 `completedAt`。
  - 小程序界面：
    - 食客首页加入「每日领 1 金币」浮层/顶部胶囊按钮与实时余额显示，结算页展示大厨开放的支付方式选择；
    - 食客「我的」Tab（`miniprogram/pages/diner/mine/*`）：金币余额、领币流水、**「我的账单（只读）」**与一键切换大厨视角按钮；
    - 大厨「账单」Tab（`miniprogram/pages/chef/bills/*`）：顶部「TA 欠我的（可核销）」与「我欠 TA 的（只读）」切换、四维欠账汇总卡片、仅在「TA 欠我的」页签显示可勾选复选框；
    - 大厨「接单详情」页补充「改判本单支付」弹窗；大厨「厨房」Tab 补充「成员支付方式分配」与「允许赊账开关」。
  - 测试：`server/tests/four-pay-bills.test.ts`
- **验收标准**：
  - 单元测试覆盖（全部必须有明确断言）：
    1. 同一东八区自然日重复领取金币返回 `409 DAILY_COIN_ALREADY_CLAIMED`，跨日（mock 时间次日 00:00:01+08:00）可再次领取；
    2. `allowCoinDebt = false` 且余额不足时下单金币菜返回 `400 INSUFFICIENT_COINS`；`allowCoinDebt = true` 允许扣成负余额；
    3. 大厨接单临时把 `2 COIN` 改判为 `1 KISS` → 金币原路退还 `2` 且生成 `1 KISS (PENDING)`；反过来把 `1 KISS` 改判为 `2 COIN` → 扣 `2` 金币并结清；
    4. 订单取消 → `PENDING` 账单置 `VOIDED`，已扣金币原路退回；
    5. **防自销账核心用例**：A（食客）下单、B（大厨）接单后，A 切换自身角色为 `CHEF` 并调用 `PATCH /bills/:id/status` → 必返回 `403 FORBIDDEN_SELF_BILL_VERIFY`；C（未接单的第三人）调用同样返回 `403`；仅 B 调用成功勾选并在误点时可反向取消勾选。

---

### 第 6 件：`v1-06-v1-e2e-deploy` — v1 全链路集成测试、单机部署套件与真机联调验收

- **前置依赖**：第 4 件、第 5 件
- **目标**：跑通 v1 完整双人真实生命周期集成测试，交付一键可用的生产单机部署套件与热备脚本，使 v1 达到“可直接上云服务器 + 微信体验版日用”状态。
- **涉及文件**：
  - 端到端测试：`server/tests/e2e-v1-lifecycle.test.ts`（独立临时 SQLite，模拟大厨/食客双账号完整流转 + 第二个独立厨房 `kitchenId` 零越权验证）
  - 部署套件：
    - `deploy/Dockerfile`（多阶段构建：Node 20 Alpine/Debian slim + Prisma + Sharp 原生依赖 + 非 root 运行 + `HEALTHCHECK`）
    - `deploy/docker-compose.yml`（绑定 `127.0.0.1:3100`，挂载 `./data` 与 `./uploads` 持久化卷）
    - `deploy/nginx.home-kitchen.conf`（面向 AWS + `xiaofan.store` 的 HTTPS 反代配置：`/api/` 转发 `127.0.0.1:3100`，`/uploads/` 静态强缓存，`client_max_body_size 12m`）
    - `deploy/backup.sh`（使用 `sqlite3 data/kitchen.db ".backup ..."` 安全热备并自动轮转保留最近 14 天，含 AWS crontab 与 `db:export-catalog` 菜单同步 Git 操作说明）
  - 文档与版本：`README.md`（本地启动、环境变量说明、Docker/Nginx 部署步骤、微信体验版域名配置清单）、`CHANGELOG.md`（记录 `v1.0.0`）
- **验收标准**：
  - `npm --prefix server run check`（全量 `tsc` + 所有 v1 单元/集成测试）与 `npm --prefix miniprogram run typecheck` 100% 通过；
  - `deploy/backup.sh` 在临时 WAL 数据库上实跑验证备份文件完整可读且 `PRAGMA integrity_check` 返回 `ok`；
  - `deploy/Dockerfile` 在本机或语法校验无报错，所有持久化路径与环境变量和 `.env.example` 完全对齐。

---

## 4. v2（M2）施工单详情：采购自动化 + 3:1 换算 + 冰箱急救区 + 营业牌 + 小票图 + 盲盒

> **里程碑目标**：彻底打通「冰箱 ↔ 买菜 ↔ 做饭」智能记账，并把高频情侣趣味玩法全部上线。

---

### 第 7 件：`v2-01-shopping-fifo` — 净缺口买菜清单、按实买一键入库与烹饪 FIFO 扣库确认

- **前置依赖**：第 6 件
- **目标**：跨待做订单自动算净缺口并合并常备调料缺货项；买菜清单勾选支持按实际买回量一键入库；做饭推进时按 `expiresAt ASC` 执行 FIFO 扣库且允许微调与防重扣。
- **涉及文件**：
  - 后端采购模块：`server/src/modules/shopping/{routes.ts, service.ts, schema.ts}`
    - `GET /shopping-list`：汇总本厨房 `Order.status IN ('PENDING', 'PREPARING') AND inventoryDeducted = false` 的总配料需求，减去 `getActiveInventoryMap` 得到 `netMissingQty = max(0, totalNeeded - available)`，并入 `stockStatus IN ('LOW', 'OUT')` 调料及未购买的手加杂项 `ShoppingItem(source='MANUAL')`，全部带 `iconKey/imageUrl`；
    - `POST /shopping-list/items` / `DELETE /shopping-list/items/:id`（大厨手加/删临时杂项，如“顺便买牛奶”）；
    - `POST /shopping-list/checkout`（单事务：将勾选的缺口项按 `actualBoughtQty` 与 `shelfLifeDays` 批量创建 `InventoryBatch` + `InventoryLog(PURCHASE_IN)`，调料项重置为 `SUFFICIENT`，杂项标 `BOUGHT`）。
  - 后端 FIFO 扣库：`server/src/modules/inventory/fifo.ts` + 集成至 `PATCH /orders/:id/status`
    - 推进至 `COOKING` 或 `SERVED` 时，若 `inventoryDeducted === false` 且请求携带实耗确认明细（支持微调），在 Prisma 事务内校验未扣库（已扣返回 `409 INVENTORY_ALREADY_DEDUCTED`），按 `expiresAt ASC` 逐批扣减，余量不足扣至 `0` 止损并把差额记入 `InventoryLog.note`，置 `Order.inventoryDeducted = true`。
  - 小程序大厨页：`miniprogram/pages/chef/shopping/*`（带原材料图示的净缺口清单、一键修改实买量/保质期、手加杂项、采购完成一键入库）与 `miniprogram/pages/chef/order-detail/*`（新增 FIFO 实耗确认弹窗）
  - 测试：`server/tests/shopping-fifo.test.ts`
- **验收标准**：
  - 单元测试覆盖：2 张待做订单共用番茄（需 2 + 2 = 4）且仓库有效余量 1（另有过期 3 个）→ 净缺口精确为 3；按实买量 6 一键入库后生成新批次且买菜清单缺口归 0；FIFO 扣减优先耗尽较早过期批次，跨两批次无缝扣减；账面不足时扣至 0 不报错且记录差额；同一订单二次触发扣库必返回 `409`。

---

### 第 8 件：`v2-02-intimate-conversion` — 亲密货币 3:1 双向换算（下单折算 + 账单合成/拆分）

- **前置依赖**：第 6 件（可与第 7、9、10 件并行）
- **目标**：实现 `3 拥抱 = 1 亲吻`、`3 亲吻 = 1 睡觉` 的全链路守恒换算：食客下单可在开放亲密方式间折算，收账大厨可在账单页一键合成升级、向下拆分或部分核销。
- **涉及文件**：
  - 后端换算引擎：`server/src/modules/bill/conversion.ts` + 扩展 `server/src/modules/bill/{routes.ts, service.ts}` 与 `order/service.ts`
    - 纯函数 `computeIntimateBase(items)`（`HUG=1, KISS=3, SLEEP=9`）与下单折算函数（例如 `1 KISS` 折算记 `3 HUG`、`4 HUG` 折算记 `1 KISS + 1 HUG`）；
    - `POST /bills/convert`：支持 `MERGE_UP`（校验同 `dinerId` 且属于当前 `creditorChefId` 的待核销 `HUG >= 3` 或 `KISS >= 3`，不足返回 `400 INSUFFICIENT_PENDING_BILLS`）、`SPLIT_DOWN`（`1 SLEEP → 3 KISS` 或 `1 KISS → 3 HUG`）、`PARTIAL_COMPLETE`（多数量单条账单拆成已完成+未完成）；单事务将原账单置 `CONVERTED`、创建新账单、写入 `BillConversion`，强制断言转换前后亲密总基数严格相等，并强制执行防自销账校验（`403`）。
  - 小程序界面：食客下单结算页增加亲密折算预览与选择；大厨「账单」Tab 增加「3 拥抱 → 1 亲吻」「3 亲吻 → 1 睡觉」一键合成按钮及单条账单拆分/部分核销操作菜单。
  - 测试：`server/tests/bill-conversion.test.ts`
- **验收标准**：
  - 单元测试覆盖：`MERGE_UP`、`SPLIT_DOWN`、`PARTIAL_COMPLETE` 所有分支；转换前后总基数 100% 守恒；不足 3 条时返回 `400 INSUFFICIENT_PENDING_BILLS`；跨欠账人或试图合成自己欠别人的账单返回 `403 FORBIDDEN_SELF_BILL_VERIFY`；`COIN` 类型拒绝参与亲密换算返回 `400`。

---

### 第 9 件：`v2-03-fridge-rescue-blindbox` — 🔥 冰箱急救区（临期反查成品菜特惠）+ 随机/清冰箱盲盒

- **前置依赖**：第 6 件（可与第 7、8、10 件并行）
- **目标**：扫描临期有效批次自动反查出可下单特惠成品菜（绝不让食客选生食材），并上线支持普通随机与清冰箱加权、单道锁定重抽的「今天吃什么」盲盒。
- **涉及文件**：
  - 后端急救反查模块：`server/src/modules/menu/rescue.ts` + 集成至 `GET /menu` 与 `POST /orders`
    - 扫描 `ACTIVE AND remainingQty > 0 AND expiresAt > NOW() AND expiresAt <= NOW() + expiryWarnDays`；
    - 反查含至少 1 种临期食材的在售 `Dish`，按三层排序：① 命中临期食材种数 DESC → ② 最紧急剩余小时数 ASC → ③ 其余配料仓库已有覆盖率 DESC；
    - 按 `Kitchen.rescueDiscountMode`（`DOWNGRADE_ONE | FREE | OFF`）计算特惠支付方式与价格；下单带 `isRescueSpecial: true` 时后端实时重验临期批次仍有效，若在下单瞬间刚好过期则自动回退原价并提示或按最新缺口核算。
  - 后端盲盒模块：`server/src/modules/blindbox/{routes.ts, service.ts, schema.ts}`
    - `POST /blindbox/draw`：支持槽位模板（`1荤1素1汤`、`2荤1素`、自定义）、`avoidRecentDays` 避开近 N 天已点菜品、`lockedDishIds` 锁定保留重抽其余槽位、`mode: 'RANDOM' | 'CLEAR_FRIDGE'`（临期食材 `+3` 分、普通现有食材 `+1` 分归一化加权）。
  - 小程序界面：食客首页顶部增设「🔥 冰箱急救区（清仓特惠）」成品菜横滑栏（标注 `拯救临期：番茄·剩18h` 与划线原价/特惠价，一键加购）；新增 `miniprogram/pages/diner/blindbox/*`（模板选择、模式切换、锁定单道重抽、一键全部加购）；大厨厨房设置页支持切换 `rescueDiscountMode`。
  - 测试：`server/tests/rescue-blindbox.test.ts`
- **验收标准**：
  - 单元测试覆盖：临期食材反查精确返回关联在售菜品并严格按三层规则排序；无关联菜谱的临期食材绝不出现在食客急救区；`DOWNGRADE_ONE` 对 4 种支付方式降档规则（`SLEEP→1 KISS / KISS→1 HUG / HUG→0 COIN / COIN→0 COIN`）与 `FREE`/`OFF` 全部验证；下单瞬间临期批次过期时不做幽灵特惠；盲盒 `CLEAR_FRIDGE` 模式统计分布显著向临期/现有菜倾斜，且 `lockedDishIds` 保持不变。

---

### 第 10 件：`v2-04-chef-board-expiry-digest` — 🪧 大厨今日营业牌（含罢工甩锅）+ 每日临期/销毁播报

- **前置依赖**：第 6 件（可与第 7、8、9 件并行）
- **目标**：大厨一键挂今日营业牌（火力全开 / 有点累·置顶快手菜 / 今日罢工·甩锅掌勺推送），并补齐每日东八区固定时间向大厨汇总推送临期与已自动销毁清单。
- **涉及文件**：
  - 后端营业牌模块：`server/src/modules/kitchen/{routes.ts, service.ts, schema.ts}`（`GET /kitchen/status`、`PATCH /kitchen/chef-status` 切 `STRIKE_SWAP` 时异步触发 `CHEF_STRIKE_SWAP` Webhook 呼叫对方接棒；`PATCH /kitchen/settings` 支持配置 `expiryDigestHour`）
  - 扩展 `server/src/jobs/expiry-job.ts`：新增 `runDailyExpiryDigest(prisma, notifyService, now)`，按东八区日期+小时防重每日发送一次「临期预警（含剩余小时） + 过去 24h 自动销毁汇总」推送。
  - 小程序界面：食客首页顶部展示营业牌横幅（`TIRED_QUICK_ONLY` 时菜单自动置顶 `cookMinutes <= 20` 快手菜并附暖心提示；`STRIKE_SWAP` 时提供「我来接棒当大厨」快捷按钮）；大厨接单页顶部展示营业牌三态切换与一键甩锅按钮。
  - 测试：`server/tests/chef-board-digest.test.ts`
- **验收标准**：
  - 单元测试覆盖：三态切换落库及权限校验；切 `STRIKE_SWAP` 触发通知并写 `NotificationLog`；每日播报在同东八区自然日重复触发仅发送 1 次（防骚扰），且无临期也无销毁时静默不打扰。

---

### 第 11 件：`v2-05-receipt-canvas` — 🧾 复古热敏小票风「催账/欠条图」生成与分享

- **前置依赖**：第 8 件（需复用完整账单汇总与 3:1 换算提示数据）
- **目标**：在大厨「顾客账单」页提供一键生成超市热敏小票风格的趣味催账长图，纯前端 `Canvas 2D` 渲染零服务器算力开销，支持保存到相册与微信好友转发。
- **涉及文件**：
  - 小程序 Canvas 绘制服务：`miniprogram/services/receipt-canvas.ts`（动态计算高度，绘制锯齿纸边、小馆抬头、日期、欠账明细、3:1 换算折合汇总、红色倾斜“请尽快结清”印章与虚线分隔符，兼容高清 DPR 缩放）
  - 小程序账单页集成：`miniprogram/pages/chef/bills/*`（新增「🧾 生成催账小票」按钮、预览弹窗、一键保存相册 `wx.saveImageToPhotosAlbum` 含相册权限拒绝兜底引导、调用 `wx.showShareImageMenu` 转发好友）
- **验收标准**：
  - `npm --prefix miniprogram run typecheck` 通过；
  - 微信开发者工具及真机导出图片清晰无文字截断/重叠（覆盖 1 条账单、15 条长账单、含超长菜名与表情符号边界场景），无未完成欠账时按钮优雅提示“TA 目前不欠账啦”。

---

## 5. v3（M3）施工单详情：想吃许愿池 + 打卡成长徽章 + 奖励商店

> **里程碑目标**：补齐长期吃货记录感、菜单自主成长循环与奖励仪式感。

---

### 第 12 件：`v3-01-dish-wish-pool` — ✨ 想吃许愿池（隐藏菜单悬赏 + 大厨一键转正式菜品）

- **前置依赖**：第 7 件（可与第 13、14 件并行）
- **目标**：食客可丢悬赏许愿卡点菜单里还没有的菜，大厨接招可一键带入草稿转正式菜谱或温柔回复退回。
- **涉及文件**：
  - 后端许愿模块：`server/src/modules/wish/{routes.ts, service.ts, schema.ts}`（`GET /wishes`、`POST /wishes` 异步推送 `WISH_CREATED` 给大厨、`PATCH /wishes/:id/resolve` 支持 `ACCEPTED` 一键创建 `Dish` 并回写 `convertedDishId` 或 `DECLINED` 填写 `chefReply`，异步推送 `WISH_RESOLVED` 给食客）
  - 小程序界面：`miniprogram/pages/diner/wish/*`（点菜页入口、提交菜名/参考图/悬赏支付方式与数量、查看许愿进度）与 `miniprogram/pages/chef/orders/*`（顶部待接招许愿卡、一键「接招转新菜」跳至预填菜品编辑页或快捷回复）
  - 测试：`server/tests/wish-pool.test.ts`
- **验收标准**：
  - 单元测试覆盖：许愿提交、大厨接招转正式 `Dish` 后 `convertedDishId` 准确回写且新菜出现在 `GET /menu`、退回写明回复、非大厨不可审批（`403`）、跨厨房隔离（`404`）。

---

### 第 13 件：`v3-02-review-calendar-badges` — 饭后打卡（成品照同步封面）、吃货日历、三大榜单与 🏅 厨神成长徽章

- **前置依赖**：第 7 件（可与第 12、14 件并行）
- **目标**：完成饭后晒图打分夸夸闭环，支持成品照一键更新菜单封面，自动沉淀吃货日历、三大趣味榜单与双方厨神成长徽章。
- **涉及文件**：
  - 后端打卡与统计模块：`server/src/modules/review/{routes.ts, service.ts, schema.ts}`（`POST /orders/:id/reviews` 校验订单已开饭、写入 `Review`、事务重算 `Dish.avgRating`、若 `syncToCover=true` 且传图则更新 `Dish.coverUrl`；`GET /stats/dining` 聚合吃货日历按月数据、最常点 Top10 / 好评榜 / 久未做提醒、按 `creditorChefId` 计算单菜熟练度 5/10/20 标与厨神段位称号）
  - 小程序食客「打卡」Tab：`miniprogram/pages/diner/review/*`（待打卡订单卡片、传图/打星/夸夸标签/同步封面开关表单、按月吃货日历、三榜单切换与双方厨神徽章墙）
  - 测试：`server/tests/review-stats-badges.test.ts`
- **验收标准**：
  - 单元测试覆盖：未开饭订单不可打卡（`400`）；打卡同步封面后 `Dish.coverUrl` 立即更新；多条评价后 `avgRating` 精度准确；单菜熟练度阈值（5/10/20 次）与厨神段位称号按 `creditorChefId` 各自独立累计不混淆。

---

### 第 14 件：`v3-03-reward-shop-wxsub` — 金币奖励商店（特权券兑换/核销）与可选微信订阅消息通道

- **前置依赖**：第 7 件（可与第 12、13 件并行）
- **目标**：落地金币奖励商店与大厨核销流程，并补充可选的微信订阅消息通知通道插件。
- **涉及文件**：
  - 后端奖励模块：`server/src/modules/reward/{routes.ts, service.ts, schema.ts}`（`GET /rewards`、`POST/PATCH /rewards` 大厨配置特权券、`POST /rewards/:id/redeem` 单事务扣金币写 `CoinTransaction(REWARD_REDEEM)` 并触发 `REWARD_REDEEMED` 通知大厨、`GET /rewards/redemptions`、`PATCH /rewards/redemptions/:id/verify` 大厨核销置 `USED`）
  - 后端可选订阅通道：`server/src/modules/notify/wechat-subscribe-channel.ts`（环境变量配置模板 ID 后自动接入 `NotificationChannel`，未配置时静默跳过不影响 Webhook）
  - 小程序界面：`miniprogram/pages/diner/rewards/*`（食客「我的 → 奖励商店」兑换与查看卡包）、`miniprogram/pages/chef/rewards/*`（大厨「厨房 → 奖励配置与核销」）
  - 测试：`server/tests/reward-wxsub.test.ts`
- **验收标准**：
  - 单元测试覆盖：金币兑换单事务扣余额（受 `allowCoinDebt` 控制或余额校验）、重复核销同一张已用券返回 `400/409`、非大厨核销返回 `403`、微信订阅通道未配置时零报错降级。

---

## 6. 跨阶段风控与防回归门禁

1. **Schema 并发修改策略**：第 1 件一次性把全部 22 张表与联合索引落进 `server/prisma/schema.prisma`，后续第 2~14 件原则上**不再大改表结构**，最大限度消除并行派工时的变基冲突。
2. **真 `tsc` 与真 SQLite 门禁**：任何施工单合入前都必须通过 `FAC_CHECK`（`prisma generate && tsc --noEmit && vitest run`），绝不允许用 `esbuild` 仅做类型擦除蒙混过关。
3. **四条不可退让的安全红线**（由 `codex` 审查每件必查）：
   - 所有业务读写强带 `kitchenId`；
   - 所有可用库存查询强带 `status = 'ACTIVE' AND remainingQty > 0 AND expiresAt > NOW()`；
   - 账单核销与 3:1 换算强验 `operatorId === bill.creditorChefId && operatorId !== bill.dinerId`；
   - 涉及资金/库存/换算的复合写操作全部包进 Prisma `$transaction`。

---

## 7. 下一步开工清表（适配 `factory 0.11.0-beta.12` `fac start` 门禁）

本计划与 `.factory/{goal.md, versions.md, config, rules.md, header.md}` 就绪后，进入开发前只需按 `fac start` 逐项过关：

| 门禁 | 当前状态 | 动作 |
|---|---|---|
| **M1 工具齐** | 本机 git / python3 / 署名已就绪 | `fac start` 自动校验 |
| **M2 工人能用** | 本机已装 `pi` / `claude` / `codex` | `fac start` 自动探活 |
| **P1 仓库接好** | `.gitignore` 已忽略 `_tmp/`、`.factory/config` 已建；**待确认是否绑定远端仓库** | 若只做本地开发，可配置本地 `.factory/land` 脚本或在 GitHub/Codeup 建私有仓绑定 `origin` |
| **P2 提示词不打架** | 待 `fac start` 校验 | 自动跳过或按提示对齐 |
| **P3 目标清楚** | `.factory/goal.md` 已写完（含用户点头原话） | 补完“换家复述”后 `fac goal` 通过 |
| **P4 这一版做什么** | `.factory/versions.md` 已写完且 `v1` 标为 `在做` | 自动通过 |
| **P5 验收手段** | 尚未建立 | 派工人跑 `fac verifier` 生成 `.agents/skills/verify-home-kitchen` |
| **P6 试跑一件** | 尚未执行 | `fac start` 自动走通最小试跑，随后即可正式派第 1 件 `v1-01-foundation-vertical-slice` 开工！ |
