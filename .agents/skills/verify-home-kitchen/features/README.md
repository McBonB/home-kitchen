# home-kitchen 功能地图

> 设计权威源：`docs/superpowers/specs/2026-12-17-home-kitchen-design.md`（v2）；施工拆解：`docs/superpowers/plans/2026-12-17-home-kitchen-implementation-plan.md`。
> 验收时**每一行（形态 × 入口）都要走到**；只走一行不算验过。没走到的行照抄进 `verdict` 的「跳过的地图行」。

## 现在能走的（v1 主流程，首版只写这一个）

- [点菜 → 接单 → 仓库 → 账单](ordering-and-bills.md)：食客点菜下单、大厨一页三联动接单、保质期仓库、四维支付与顾客账单。v1-01 已落底座（口令入驻、登录墙、`POST /orders` 幂等、状态机、跨厨房 404），其余行等后续件。
- [菜品 / 菜谱 / 原材料字典 / 图示 / 图片上传](catalog-icons-media.md)：分类、菜品与菜谱 CRUD、下架可见性、原材料字典与自动图标、72 内置图标自匹配、图示单向兜底、Sharp WebP 上传与拒收、多厨房隔离、Git 托管菜单库（v1-02 已落，接口行由 `catalog-media.test.ts` 走，小程序行待开发者工具/真机）。

## 还没建文件、改到哪个补哪个

v1 其余：

- `daily-coins-and-role-switch.md`：每日领 1 金币（`GET /coins/daily-status` 已在 v1-01、`POST /coins/daily-claim` 等第 5 件，防重 `409 DAILY_COIN_ALREADY_CLAIMED`）与食客/大厨视角切换（`PATCH /auth/role` 已在 v1-01、`custom-tab-bar` 4/5 Tab 代码已落、真机待验）
- `onboarding.md`：微信静默登录与家庭口令入驻（`POST /auth/wx-login`、`POST /auth/join`、`GET /auth/me`）—— 接口已在（v1-01），地图文件待第 6 件建
- `chef-board.md`：今日营业牌（`GET /kitchen/status` 已在 v1-01，`PATCH /kitchen/chef-status` 等第 10 件）

v2：

- `shopping-and-fifo.md`：净缺口买菜清单、一键入库、FIFO 扣库（`/shopping-list*`、`INVENTORY_ALREADY_DEDUCTED 409`）
- `bill-conversion.md`：3:1 合成升级与向下拆分（`POST /bills/convert`、`INSUFFICIENT_PENDING_BILLS 400`）
- `fridge-rescue-and-blindbox.md`：冰箱急救区临期反查特惠与盲盒（`GET /menu` 的 `rescueDishes`、`POST /blindbox/draw`）
- `receipt-canvas.md`：复古热敏小票风催账图（Canvas 2D，真机）
- `expiry-digest.md`：每日临期/销毁播报与 Webhook 通知

v3：

- `wish-pool.md`、`review-calendar-badges.md`、`reward-shop.md`、`wx-subscribe-message.md`
