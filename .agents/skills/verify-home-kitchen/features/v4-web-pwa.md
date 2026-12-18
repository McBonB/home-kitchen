# 手机 H5 / PWA 底座 + 口令昵称登录 + 食客端 7 页（v4-01）

对应规格 §3「视角与身份」、§2「点菜 / 盲盒 / 许愿 / 订单 / 打卡 / 我的 / 奖励商店」各行；部署 `https://xiaofan.store/kitchen/`（后端 Fastify 直接托管 `web/dist`，同域反代 `/api`、`/uploads`）。
**现状（v4-01 合入后）：** 「接口」行由 `server/tests/v4-web-auth.test.ts` 真 SQLite 集成测试走；「H5」行在真服务上用浏览器（手机尺寸）手打，页面截图留证。**大厨 5 Tab 只有框架与过渡占位**，8 个大厨页面由 v4-02 落地，本图不列。

**不改表：** Prisma Schema 保持 22 张表；`web/` 不进 `shared/` 镜像检查（只读 `shared/`，不往 `miniprogram/` 写）。

## 子功能

| # | 形态 × 入口 | 怎么判断成了 |
|---|---|---|
| 1 | H5 免审登录：登录页「进门吃饭」→ `POST /auth/web-login` | 公开接口，Zod `.strict()`；`passcode` 非空 `1..64`、`nickname` trim 后 `1..24` 字（按码点计）、`role` 缺省 `DINER`；**先恒定时间比口令**，错口令 `403 FORBIDDEN_PASSCODE` 且响应体不含 `token`、不建用户；成功回 `{ token, user, kitchen, kitchenId, currentRole }`（7 天 JWT），与小程序 `join()` 同一段代码 |
| 2 | 同昵称认人（跨设备 / 小程序互通） | 只在默认厨房 `kitchenId` 的 `KitchenMember` 里按 `user.nickname === 昵称` 找成员（绝不落到别的厨房的 `userId`）：恰一位 → 复用其 `userId`（金币、订单、账单全共享）；多于一位（历史重名）→ `409 NICKNAME_TAKEN`；0 位 → 按确定性 `openid = 'web:' + sha256(kitchenId:昵称).slice(0,24)` 找/建用户，该 `openid` 若已被一个**现在叫别的昵称**的用户（原用户已改名）占着，不复用、不覆盖，改用带随机后缀的新 openid 另建新用户（`server/tests/v4-web-auth.test.ts`「昵称不串账」3 条） |
| 3 | 改昵称：「我的」卡片 → `PATCH /auth/profile` | 要登录（无 token `401`）；body 多字段 / 空昵称 / 超 24 字 → `400`；本厨房已有**其他成员**用这个昵称 → `409 NICKNAME_TAKEN`「这个昵称小馆里已有人用啦，换一个吧」且昵称不变（改成自己现在的昵称放行）；成功回 `{ user }` 且 `GET /auth/me` 立刻看到新昵称（昵称挂在 `User` 上，跨厨房共享） |
| 4 | 两个不同昵称互不串账 | 大厨与食客各自独立 `userId`：订单列表各看各的、应付账单各看各的、金币余额互不影响；食客切到大厨视角仍不能给自己销账 → `403 FORBIDDEN_SELF_BILL_VERIFY` |
| 5 | 构建产物托管：GET /kitchen 及 /kitchen/manifest.webmanifest（在 `server/src/app.ts` 里挂，不在 routes.ts） | 仅当 `web/dist/index.html` 存在才挂载（否则静默跳过，纯后端单测不受影响）；GET /kitchen → 301 到 /kitchen/；`/kitchen/*` 走 `@fastify/static`（`list: false`，不开目录遍历）；`/kitchen/assets/*` 带后缀缺失 → `404 JSON`（不把 JS/CSS 404 伪装成 HTML） |
| 6 | SPA 回退 | 非 `/kitchen/assets/` 且无文件后缀的路径（如 `/kitchen/orders/abc`、`/kitchen/blindbox`）→ `200 text/html` 回 `index.html`，`cache-control: no-cache`（发版立刻生效）；带 hash 的 assets 走默认缓存 |
| 7 | 登录态恢复 | token 存 `localStorage`；二次打开自动 `GET /auth/me`，失败（401 已清 token）回登录页；任一接口 401 → 清 token + toast + 回登录页 |
| 8 | 点菜页（Tab 1，`/`） | 顶部营业牌三态（火力全开 / 有点累·快手菜已置顶 / 罢工甩锅 + 「我来接棒当大厨」：先 `PATCH /auth/role` 切大厨换新 token，再用新 token `PATCH /kitchen/chef-status` 改回 `OPEN`，最后落到大厨视角；直接打 chef-status 会 `403 FORBIDDEN_ROLE`）；每日领 1 金币条（`POST /coins/daily-claim`，领过置灰）；🔥 冰箱急救区横滑卡（`scroll-snap`，临期食材图示、剩几小时、划线原价 → 特惠价、一键加购）；左分类右菜品；选菜弹层份数 / 口味 / 单菜备注；悬浮购物车条；结算弹层餐次、只展示 `allowedPaymentTypes`、3:1 折算提示、整单备注、`Idempotency-Key` 防重 |
| 9 | 🎲 盲盒（`/blindbox`） | 普通 / 清冰箱优先切换；快捷模板 1 荤 1 素 1 汤、2 荤 1 素、自定义槽位（最多 8）；避开近 0/1/3/7 天；单道「锁定」「重抽」（`lockedDishIds`）；全部加入购物车回点菜页 → `POST /blindbox/draw` |
| 10 | ✨ 许愿池（`/wish`） | 状态筛选 全部 / 待接招 / 已接招 / 已退回（`GET /wishes?status=`）；卡片显示悬赏、大厨回复、已转菜品标识、参考图点开全屏；许愿弹层菜名 / 拍照选图上传（`POST /media/upload`）/ 悬赏方式与数量 / 备注 / 防重锁 → `POST /wishes` |
| 11 | 订单（Tab 2，`/orders`） | 进行中 / 历史分区；进度条 待接单→备菜中→烹饪中→已开饭；本单账单摘要（`GET /bills?view=payable`）；烹饪前「加菜」弹层 → `POST /orders/:id/items`；「取消订单」二次确认 → `PATCH /orders/:id/cancel` |
| 12 | 打卡（Tab 3，`/review`） | 三段切换：📸 饭后打卡（待打卡已开饭订单 → 弹层 1~5 星、夸夸标签多选、评语、拍照上传、开关「同步为菜品菜单封面」、防双击锁 → `POST /orders/:id/reviews`；近期打卡流点图全屏）；📅 日历与榜单（`‹ YYYY-MM ›` 7 列网格、橙点、点日期看当天；三大榜单切换 → `GET /stats/dining?month=`）；🏅 厨神徽章（每位成员独立成长卡、拿手菜熟练度进度条） |
| 13 | 我的（Tab 4，`/mine`） | 个人卡点开改昵称；领币 / 赊账提示；只读「我的账单」四维汇总 + 明细（标注核销由大厨操作）；金币收支流水（`GET /coins/ledger`）；奖励商店入口；「今日我来掌勺」→ `PATCH /auth/role`；退出登录（清 token 并把地址重置回 `/`）；已领币时按钮显示「今日已领」并置灰 |
| 14 | 🎁 奖励商店（`/rewards`） | 金币余额与赊账状态；可兑特权券（余额不足置灰，二次确认弹层防重兑换 → `POST /rewards/:id/redeem`）；我的卡包 待使用 / 已核销（`GET /rewards/redemptions?view=mine`） |
| 15 | 大厨视角 5 Tab 框架（`/chef/{orders,bills,inventory,shopping,kitchen}`） | 切大厨后 5 Tab 导航 + 过渡占位卡（含「切回食客视角」）；食客路径与大厨路径互访自动重定向 |
| 16 | 手机原生体验基线 | `height: 100dvh`、桌面居中 `max-width: 480px`；`input/textarea/select { font-size: 16px }`；`user-select: none` 只在可点元素上；`:hover` 全部包在 `(hover: hover) and (pointer: fine)`；TabBar `z-index: 100` + `safe-area-inset-bottom`；BottomSheet 遮罩 `z-index: 200`、内容 `max-height: 85dvh` 内部滚动、底部操作栏带安全区；viewport 带 `interactive-widget=resizes-content`，**没有** `user-scalable=no` |
| 17 | 工程门禁 | `web/scripts/sync-assets.mjs` 从 `miniprogram/assets/` 复制 72 食材 SVG + 10 占位图到 `web/public/assets/`（gitignore，数量不符退出 1）；`web/public/` 下有真 PNG 图标 `apple-touch-icon.png`（180）、`icon-192.png`、`icon-512.png`（`index.html` 与 manifest 都引用），`web/node_modules` 已存在时 `fac-check.sh` 不再重复 `npm ci`；`npm --prefix web run build` = sync-assets + 真 `tsc --noEmit` + `vite build`；`scripts/fac-check.sh`、CI 在 `web/package.json` 存在时自动跑 |

## 怎么到这里

- 后端：工作树根目录 `./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh start`，端口在 `_tmp/evidence/server.env` 的 `PORT=`；先 `npm --prefix web run build` 让 `web/dist/index.html` 存在，`/kitchen/` 才会挂。
- 拿 token：`POST /auth/web-login {"passcode":"verify-local-passcode","nickname":"阿明","role":"CHEF"}` → `data.token`；食客换昵称与 `role: "DINER"`。
- H5：浏览器（或手机 Safari / Chrome）打开 `http://127.0.0.1:<PORT>/kitchen/`；本地开发 `npm --prefix web run dev`（5173 端口，`/api`、`/uploads` 代理到 3100）。

## 怎么操作

```bash
./.agents/skills/verify-home-kitchen/scripts/verify-check.sh
npm --prefix server run check      # 含 server/tests/v4-web-auth.test.ts
npm --prefix web run build         # sync-assets + tsc --noEmit + vite build
./scripts/fac-check.sh
```

1. **登录**（第 1~3 行）：口令乱填 → 页面红条「家庭口令错误」、不进页面；昵称空 → 前端拦「给自己起个昵称吧」；正确 → toast「欢迎回来」进点菜页。`curl -X POST .../auth/web-login -d '{"passcode":"x","nickname":"a"}'` → `403` 且 body 无 `token`。
2. **互通**（第 2、4 行）：H5 以「阿明」大厨登录，小程序（dev mock）以 `wx-login` + `join` 入驻后 `PATCH /auth/profile {"nickname":"阿明"}` → H5 再登录拿到同一 `userId`；`GET /auth/me` 的 `coinBalance`、`GET /orders` 完全一致。另一个昵称登录 → 订单、账单各看各的。
3. **托管**（第 5、6 行）：`curl -i /kitchen` → `301 Location: /kitchen/`；`/kitchen/`、`/kitchen/orders/abc` → `200 text/html`；`/kitchen/manifest.webmanifest` → `200`；`/kitchen/assets/nope.js`、`/kitchen/x.png` → `404 JSON`；`/kitchen/assets/ingredients/tomato.svg` → `200 image/svg+xml`。
4. **点菜闭环**（第 8 行）：领币 → 急救区「加购」或菜品「＋」→ 选菜弹层选口味加份 → 购物车条 → 结算选餐次 / 支付方式 / 备注 → 下单 → 自动跳订单页出现「待接单」；连点「下单」只生成一单（同键 200 `replayed: true`）。
5. **盲盒 / 许愿**（第 9、10 行）：摇一摇 → 「重抽」换一道、「锁定」保一道、「全部加入购物车」→ 回点菜页购物车条出现；许愿填菜名 + 悬赏 → 列表顶部出现「待接招」。
6. **订单**（第 11 行）：进行中单「加菜」加一份 → `GET /orders` 份数变化；「取消订单」→ 二次确认 → 订单进历史且标「已取消」。
7. **打卡**（第 12 行）：大厨推进到 `SERVED` 后，食客打卡页「待打卡」出现该菜 → 点星 / 标签 / 评语 → 完成打卡 → 进「近期打卡」；日历当天出现橙点；徽章页该大厨「做过 1 顿」。
8. **我的 / 奖励商店**（第 13、14 行）：点昵称改 → `GET /auth/me` 新昵称；大厨 `POST /rewards` 上架一张券 → 商店出现，余额不足置灰、够则二次确认兑换 → 卡包「待使用」出现。
9. **视角切换**（第 15 行）：「今日我来掌勺」→ 5 Tab（接单 / 账单 / 仓库 / 买菜 / 厨房）+ 占位卡；占位卡「切回食客视角」回点菜页；直接输 `/kitchen/chef/bills` 以食客身份打开会被送回 `/kitchen/`。
10. **二次打开**（第 7 行）：刷新页面直接进上次页面；把 `localStorage.hk_token` 改坏再刷新 → 回登录页。

## 容易看错的地方

- **昵称就是身份**：知道家庭口令且填了别人昵称的人会直接顶替那个昵称的用户（这是「同昵称互通」的设计代价，适用自用家庭）。`PATCH /auth/profile` 改成本厨房别人已在用的昵称会 `409`，不会造出重名；改名后旧昵称空出来，别人再用旧昵称登录会得到一个**新** `userId`，不会接到改名者的账上。`web-login` 的「互通」只在同一厨房内认人，与小程序账号的接续以 H5 实测为准，登录页文案不承诺小程序空昵称账号无感接上。
- **`webDist` 路径按真实 `__dirname` 算**：`server/src/app.ts` → `../..` 才是仓库根；任务书写的 `../../..` 会多跳一级（工作树里会落到 `_tmp/web/dist`）。
- **`web/dist` 与 `web/public/assets/` 都不进 Git**：部署前必须 `npm --prefix web ci && npm --prefix web run build`；没 build 时 `/kitchen/` 是 404，不是报错。
- **`/kitchen/assets/` 既放 vite 带 hash 的 JS/CSS，也放同步来的食材图**：这个前缀下缺文件一律 404（便于发现路径错），SPA 回退只对无后缀路径生效。
- **结算弹层里的支付方式只显示大厨给该食客开通的**：没开通的一种都显示不出来且「下单」按钮置灰，不是 bug；亲密货币折算文案只是提示，真正换算在后端 `conversion`。
- **急救区特惠价是「下单瞬间」定的**：后端发现临期批次刚过期会把该菜按原价重算并在 `rescueFallbackDishIds` 里返回，H5 弹层顶部红条提示并要求再点一次下单。
- **订单卡片的菜品缩略图是占位图**：订单快照里没有 `coverUrl`，只有 `dishNameSnapshot`；要看实拍去点菜页。
- **打卡弹层「同步为菜单封面」开关没传图时置灰**：只是前端提示，后端 `photoUrl: null` 时也不同步（见 v3 地图）。
- **大厨 5 Tab 是占位**：v4-01 不含任何大厨页面功能，占位卡上的「切回食客视角」是唯一可点操作。
