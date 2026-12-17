# 更新日志

> 版本号与发版由主幕僚定；`1.0.0` 为 `v1` 收尾（v1-04）合入后的首个正式版本，`2.0.0` 为 `v2`（PR #6 + PR #7）全量合入版本。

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
