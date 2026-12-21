# 更新日志

> 版本号与发版由主幕僚定；`1.0.0` 为 `v1`（PR #2–#5），`2.0.0` 为 `v2`（PR #6–#7），`3.0.0` 为 `v3`（PR #8–#9），`4.0.0` 为 `v4` 手机 H5/PWA 版（PR #10–#11），`5.0.0` 为 `v5` 「出去吃」与冰箱自然日一键整理 H5 测试版（PR #12–#14，待用户在 H5 测试环境实测回复后再同步微信小程序）。

## [5.0.0] - 2026-12-21

### 新增
- **冰箱东八区自然日保质期对齐与「🧹 一键整理冰箱」**（PR #12）：
  - Prisma 迁移 `0002_v5_fridge_tidy_dining`：`InventoryBatch` 新增 `tidiedAt`，新增 `Restaurant`、`RestaurantDish`、`DiningOutRecord` 3 张带 `kitchenId` 隔离的实体表；
  - `server/src/lib/time.ts` 新增东八区自然日工具 `isValidDateKey`、`addShanghaiDays`、`shanghaiDayDiff`、`shanghaiShelfLifeExpiresAt`、`calcExpiredDays`、`calcDaysLeft`；手工入库与买菜一键入库未传显式 `expiresAt` 时默认对齐东八区自然日 00:00 到期边界；
  - 新增 `GET /api/v1/inventory/fridge-status`（食客与大厨均可调，实时统计待整理过期批次与今/明到期临期食材）与 `POST /api/v1/inventory/tidy`（单事务幂等一键整理，已 sweep 批次不重记损耗日志，绝不误伤未过期好菜，强带 `kitchenId` 隔离）。
- **「出去吃」宝藏餐厅、招牌菜反筛与自然日轻量记录后端**（PR #13）：
  - 新增 `/api/v1/dining/{restaurants,dishes,records}` 全套接口（食客与大厨平等读写，强带 `kitchenId` 隔离），支持按招牌菜名反筛餐厅并高亮 `matchedDishes[]`、聚合全厨房 `popularDishes[]` 热门招牌菜胶囊、自然月/全量外出记录与整数分 `costCents` 精确汇总（严格防非法公历日与 Int32 溢出），删除招牌菜保留历史就餐快照；
  - `server/src/lib/catalog.ts` `PRIVATE_TABLES` 纳入新增 3 张 `dining` 表，防止私人餐厅与消费记录误入公开 Git 目录库。
- **H5/PWA「出去吃」第 5 Tab、大厨入口与三处冰箱联动**（PR #14）：
  - 食客端底部升级为 5 Tab（`点菜 / 出去吃 / 订单 / 打卡 / 我的`），大厨端 `厨房` 快捷区新增 `🍜 出去吃` 入口直达 `/dining` 且保留大厨身份；
  - 新增 `DiningOut` 单页双视图（「🏪 宝藏餐厅」菜品反筛/热门胶囊/菜系/最爱/🎲 随机挑一家/餐厅与招牌菜弹层 + 「📅 自然日记录」自然月切换/汇总/按自然日分组时间轴/禁选未来日期）；
  - 新增可复用 `FridgeAlertBanner`，在「点菜」「出去吃」「仓库」三处联动提示已过期食材并支持「🧹 一键整理冰箱」，同步修复 `Warehouse.tsx` `CRITICAL` 高危红牌配色并升级自然日倒计时展示。

## [4.0.0] - 2026-12-19

### 新增
- **手机 H5 / PWA 网页版底座与免审口令登录**（PR #10）：
  - 后端新增 `POST /api/v1/auth/web-login`（恒定时间口令比对、同厨房同昵称自动认人、改名冲突 `409 NICKNAME_TAKEN` 与旧 openid 隔离防顶号）与 `PATCH /api/v1/auth/profile`；
  - `server/src/app.ts` 托管 `/kitchen/` 静态产物与 SPA 回退（`index.html` 设 `no-cache`，`/kitchen/assets/*` 缺文件返回 404）；
  - 新建 `web/`（React 19 + TypeScript 5 + Vite 6，`base: '/kitchen/'`），配置 PWA `manifest.webmanifest`、180/192/512 PNG 桌面图标与完整 `mobile-native` 触控样式基线（`100dvh`、`16px` 输入防放大、`@media (hover: hover)`、可滚动 `<BottomSheet>` 压过底栏）。
- **H5 食客端全套 7 页**（PR #10）：点菜（含 🔥 冰箱急救区、🪧 今日营业牌与一键接棒）、🎲 盲盒、✨ 许愿池、订单（加菜/撤单）、📸 打卡/吃货日历/三榜单/🏅 厨神徽章、我的（只读账单与改昵称）、🎁 奖励商店。
- **H5 大厨端全套 8 页与 HTML5 Canvas 热敏小票**（PR #11）：
  - 接单台（营业牌三态切换与在途输入保护）、订单详情「一页三联动」（备注/菜谱/缺口、FIFO 扣库确认、改判支付与防自销账核销/撤销）、顾客账单（3:1 合成/拆分/部分核销）、HTML5 Canvas 2D 高清热敏小票催账图（实测字宽定高、本地日期文件名、1.2s 防连点下载、系统分享与长按保存降级）；
  - 冰箱仓库、净缺口买菜清单与按实一键入库、厨房分类/菜品菜谱维护（许愿接招 `localStorage` 持久化回读防丢菜谱与防重复建菜）、72 内置食材图标与实拍上传、大厨奖励商店与小馆设置（成员支付方式分配、Webhook 测通）。
  - 更新 `deploy/nginx.home-kitchen.conf` 补充 `/kitchen` → `/kitchen/` 反代配置。

### 修复
- **远端 CI 与跨零点时钟单测**（`fc0a70d`）：`.github/workflows/ci.yml` 放行 `fac-check/**` 分支推送触发；`v2-fridge-shopping-rescue.test.ts` 锚定东八区当天 10:00/11:00/12:00，消除 22:00 后 `+2h` 跨零点必红问题。

## [3.0.0] - 2026-12-18

### 新增
- **✨ 想吃许愿池（隐藏菜单悬赏与一键转新菜）**（PR #8）：`GET /api/v1/wishes`、`POST /api/v1/wishes`、`PATCH /api/v1/wishes/:id/resolve`；支持大厨一键接招创建正式 `Dish` 并回写 `convertedDishId`、跳菜品编辑页补全菜谱自动回写、或温柔退回；异步推送 `WISH_CREATED` / `WISH_RESOLVED`。
- **🎁 金币奖励商店（特权券配置、防透支兑换与防重核销）**（PR #8）：`GET/POST/PATCH /api/v1/rewards`、`POST /api/v1/rewards/:id/redeem`（关闭赊账时原子条件更新防并发透支）、`GET /api/v1/rewards/redemptions`、`PATCH /api/v1/rewards/redemptions/:id/verify`（原子 `PENDING→USED` 抢占防重复核销 `409`）；异步推送 `REWARD_REDEEMED`。
- **可选微信订阅消息通道**（PR #8）：`server/src/modules/notify/wechat-subscribe-channel.ts` 读取可选 `WX_SUB_TEMPLATE_{ORDER,SERVED,WISH,REWARD}`，未配置时静默跳过零报错、配置齐全时与 Webhook 并联投递并缓存 `access_token`。
- **📸 饭后打卡（成品照一键同步菜单封面）**（PR #9）：`GET /api/v1/reviews/pending-orders`、`POST /api/v1/orders/:id/reviews`（仅已开饭单本单食客可打卡、同单同菜防重 `409`、单事务重算 `Dish.avgRating`、传图勾选同步封面立即更新 `Dish.coverUrl`、不传图绝不清封面）、`GET /api/v1/reviews` 打卡动态流。
- **📅 吃货日历 + 🏆 三大榜单 + 🏅 厨神成长徽章**（PR #9）：`GET /api/v1/stats/dining` 东八区按月吃货日历、最常点/好评榜/久未做提醒三大榜单、按成员 `chefId` 彻底独立统计的四级厨神段位（见习小厨 → 私房能手 → 家庭大厨 → 米其林私厨）与拿手菜 5/10/20 熟练度勋章。
- **小程序全量补齐**（PR #8 & PR #9）：新增 `diner/wish`、`diner/rewards`、`chef/rewards`，完整落地原生 TabBar 第 3 项 `diner/review`（饭后打卡 / 日历与榜单 / 厨神徽章三段切换）。

### 修复
- **消除每日临期播报 1ms 时钟偏移抖动**（`95446f3`）：`runExpirySweep` 显式写入 `createdAt: now` 并锚定单测时间，解决 Prisma Rust 引擎微秒进位比 Node.js `new Date()` 快 1ms 偶发漏查的问题。

## [2.0.0] - 2026-12-18

### 新增
- **净缺口买菜清单与按实一键入库**（PR #6）：`GET /api/v1/shopping-list` 自动汇总未扣库待做订单净缺口 + 常备调料 `LOW/OUT` + 手动杂项；`POST /api/v1/shopping-list/checkout-to-inventory` 按实际买回数量单事务批量生成带保质期批次；支持手动加/删杂项。
- **烹饪/开饭 FIFO 先进先出扣库确认**（PR #6）：`GET /orders/:id/fifo-plan` + `PATCH /orders/:id/status` 事务内按 `expiresAt ASC` 优先消耗临期批次，支持账实不符扣到 0 止损并记零批次差额日志，二次扣库返回 `409 INVENTORY_ALREADY_DEDUCTED`。
- **🔥 冰箱急救区（临期反查特惠成品菜）**（PR #6）：扫描临期批次自动反查在售菜品，按消耗临期种数 / 剩余小时紧迫度 / 仓库已有覆盖率排序，支持 `DOWNGRADE_ONE | FREE | OFF` 优惠档位配置；下单时实时重校验临期状态。
- **🎲 「今天吃什么」随机/清冰箱盲盒**（PR #6）：`POST /api/v1/blindbox/draw` 支持 `RANDOM` 与 `CLEAR_FRIDGE`（优先消耗临期与高库存覆盖菜品）、按分类槽位抽取、避开近期吃过菜品、锁定满意菜品重抽其余。
- **🪧 大厨今日营业牌与每日临期播报**（PR #6）：支持 `OPEN` / `TIRED_QUICK_ONLY`（食客端快手菜置顶提醒）/ `STRIKE_SWAP`（触发罢工甩锅 Webhook 呼叫对方掌勺）；东八区每日定时汇总临期/过期销毁播报（仅 `SENT` 去重）。
- **亲密货币 3:1 双向换算引擎与终态守恒闭环**（PR #6 & PR #7）：
  - 下单时支持亲密货币 3:1 折算（`HUG=1, KISS=3, SLEEP=9`）；
  - `POST /api/v1/bills/convert` 支持 `MERGE_UP`（自动找零）、`SPLIT_DOWN`、`PARTIAL_COMPLETE`，严格守恒、禁金币换算、防自销账（`403 FORBIDDEN_SELF_BILL_VERIFY`）、跨厨房隔离与并发原子占位锁；
  - 换算锁收紧至绝对终态（仅无订单账单或已开饭 `SERVED` 订单可换算），与 `PATCH /orders/:id/bill` 改判锁（事务内拒绝已开饭/已取消/已有 `CONVERTED` 账单的订单）互斥闭合。
- **🧾 复古热敏小票 Canvas 2D 催账图**（PR #7）：`miniprogram/services/receipt-canvas.ts` 纯函数防重叠排版 + Canvas 2D 渲染，集成至大厨「顾客账单」页，支持预览、保存相册（含拒权引导重试）与发微信好友催账。

## [1.0.0] - 2026-12-17

### 新增
- 异步 Webhook 通知引擎：企微群机器人 / 飞书机器人 / Bark / Server酱 / 通用 JSON 自动识别，5s 超时、指数退避重试 2 次，结果落库 `NotificationLog`；`GET/PATCH /kitchen/webhooks`、`POST /kitchen/webhooks/test`。
- 点菜下单生成初始账单；`paymentType` 强校验在食客 `allowedPaymentTypes` 内；`POST /orders/:id/items` 加菜、`PATCH /orders/:id/cancel` 撤单（金币原子原路退回、幂等）。
- 大厨「一页三联动」`GET /orders/:id/chef-view`：订单备注 + 图文菜谱步骤 + 原材料图示的仓库已有/缺口（只算 `ACTIVE AND remainingQty>0 AND expiresAt>NOW()` 的批次，调料 LOW/OUT 入缺口）+ 本单账单；首次接单回填 `creditorChefId`。
- 四维支付：`GET /coins/daily-status`、`POST /coins/daily-claim`（东八区自然日 1 枚，防重 409 `DAILY_COIN_ALREADY_CLAIMED`）、`GET /coins/ledger`、`PATCH /kitchen/settings/coin-debt`。
- 大厨分配支付方式 `GET /kitchen/members`、`PATCH /chef/members/:userId/payment-methods`；临时改判 `PATCH /orders/:id/bill`（金币原子退补）；顾客账单双视角 `GET /bills?view=receivable|payable&status=`；核销 `PATCH /bills/:id/status`（严禁自销账：`403 FORBIDDEN_SELF_BILL_VERIFY`，仅 `DEV_ALLOW_SELF_VERIFY=true` 放行）。
- AWS `xiaofan.store` 部署套件：`deploy/Dockerfile`、`deploy/docker-compose.yml`、`deploy/nginx.home-kitchen.conf`、`deploy/backup.sh`（WAL 热备 + 14 天保留 + `integrity_check`）；`README.md`。

### 修复
- 超长 `Idempotency-Key`（>128）直接 `400 VALIDATION_ERROR`，不再静默截断。
- `GET /auth/me` 的 `allowedPaymentTypes` 改用安全解析，脏数据回 `[]` 不再 500。
