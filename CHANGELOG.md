# 更新日志

> 版本号与发版由主幕僚定；下列内容为 `v1` 收尾（v1-04）已合入、待打包进 `v1.0.0` 的变更。

## Unreleased（v1 收尾，拟并入 v1.0.0）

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
