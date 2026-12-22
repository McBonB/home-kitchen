# home-kitchen 功能地图

> 设计权威源：`docs/superpowers/specs/2026-12-17-home-kitchen-design.md`（v2）；施工拆解：`docs/superpowers/plans/2026-12-17-home-kitchen-implementation-plan.md`。
> 验收时**每一行（形态 × 入口）都要走到**；只走一行不算验过。没走到的行照抄进 `verdict` 的「跳过的地图行」。

## 现在能走的

- [微信小程序个人主体 2.1 纯工具合规版](v5-mp-compliance.md)（mp-21 已落）：删 UGC / 传图 / 小票页面与自由文本输入，10 项合规门禁 `node scripts/check-mp-compliance.mjs` 接进 `./scripts/fac-check.sh`（mp-21 返工 3 升级：扫描 `.js`、`<input>` 按属性名精确判定、`usingComponents` 相对路径与越界校验）；门禁正向 + 3 项隔离沙箱负向守卫与保留页面关键行为由 `server/tests/mp-compliance-guards.test.ts` 走，真机 / 审核机渲染待提审后看。

- [🍜 出去吃（宝藏餐厅 + 招牌菜反筛 + 自然日记录）与冰箱自然日一键整理](v5-dining-out-and-fridge-tidy.md)（v5-01 表结构 + v5-02 出去吃接口已落）：出去吃接口行由 `v5-dining-out.test.ts` 走（餐厅 / 招牌菜 / 外出记录 CRUD、菜品反筛与命中高亮、热门胶囊、月统计、409 重名、400 非法日期金额、404 跨厨房隔离、目录隐私门禁），冰箱自然日接口行由 `v5-fridge-natural-day-tidy.test.ts` 走；H5 页面行等前端件落地后在真服务上用浏览器手机尺寸手打。

- [手机 H5 / PWA 底座 + 口令昵称登录 + 食客端 7 页](v4-web-pwa.md)（v4-01 已落）：接口行由 `v4-web-auth.test.ts` 走（免审登录、同昵称互通、改昵称、`/kitchen/` 静态托管与 SPA 回退），H5 页面行在真服务上用浏览器手机尺寸手打；大厨 5 Tab 仅框架占位，8 个大厨页面等 v4-02。

- [饭后打卡（成品照同步封面）+ 吃货日历 + 三大榜单 + 🏅 厨神成长徽章](v3-review-calendar-badges.md)（v3-02 已落）：接口行由 `v3-review-stats-badges.test.ts` 走，小程序「打卡」Tab 已在 mp-21 为个人主体合规整体删除（页面逻辑测试 `v3-review-page.test.ts` 随之删除，H5 打卡照旧）。

- [冰箱 ↔ 买菜 ↔ 做饭闭环与趣味玩法](v2-fridge-and-gameplay.md)（v2-01 已落）：净缺口买菜一键入库、FIFO 扣库与防重扣、🔥 冰箱急救区特惠与防幽灵特惠、下单亲密折算、🎲 盲盒、🪧 营业牌与每日播报。接口行由 `v2-fridge-shopping-rescue.test.ts` 走，小程序行待开发者工具/真机。

### v1 主流程

- [点菜 → 接单 → 仓库 → 账单](ordering-and-bills.md)：食客点菜下单、大厨一页三联动接单、保质期仓库、四维支付与顾客账单。v1-01 已落底座（口令入驻、登录墙、`POST /orders` 幂等、状态机、跨厨房 404），其余行等后续件。
- [菜品 / 菜谱 / 原材料字典 / 图示 / 图片上传](catalog-icons-media.md)：分类、菜品与菜谱 CRUD、下架可见性、原材料字典与自动图标、72 内置图标自匹配、图示单向兜底、Sharp WebP 上传与拒收、多厨房隔离、Git 托管菜单库（v1-02 已落，接口行由 `catalog-media.test.ts` 走；管理与传图入口 mp-21 起仅 H5 保留，小程序只剩上架 / 下架与图示）。

- [✨ 许愿池 + 🎁 奖励商店 + 可选微信订阅消息](v3-wish-reward-wxsub.md)（v3-01 已落）：许愿提交 / 一键接招转新菜 / 温柔退回、特权券配置 / 金币兑换（防透支）/ 大厨核销、订阅消息通道静默降级。接口行由 `v3-wish-reward-wxsub.test.ts` 走；小程序 mp-21 起只留兑换 / 核销 / 上下架，许愿池与特权券表单仅 H5。

## 还没建文件、改到哪个补哪个

v1 其余：

- `daily-coins-and-role-switch.md`：每日领 1 金币（`GET /coins/daily-status` 已在 v1-01、`POST /coins/daily-claim` 等第 5 件，防重 `409 DAILY_COIN_ALREADY_CLAIMED`）与食客/大厨视角切换（`PATCH /auth/role` 已在 v1-01、`custom-tab-bar` 4/5 Tab 代码已落、真机待验）
- `onboarding.md`：微信静默登录与家庭口令入驻（`POST /auth/wx-login`、`POST /auth/join`、`GET /auth/me`）—— 接口已在（v1-01），地图文件待第 6 件建
- `chef-board.md`：今日营业牌（`PATCH /kitchen/chef-status` 已在 v2-01，地图行见 `v2-fridge-and-gameplay.md` 第 13/14 行）

v2（已并入 `v2-fridge-and-gameplay.md`：买菜/FIFO、急救区/盲盒、每日播报；营业牌见上）

- `bill-conversion.md`：3:1 合成升级与向下拆分（`POST /bills/convert`、`INSUFFICIENT_PENDING_BILLS 400`）
- `receipt-canvas.md`：复古热敏小票风催账图——小程序端已在 mp-21 删除，仅 H5 保留（见 `v4-web-pwa.md` 第 20 行），不再单建

v3：全部地图均已落地（见上「现在能走的」：`v3-wish-reward-wxsub.md`、`v3-review-calendar-badges.md`）。
