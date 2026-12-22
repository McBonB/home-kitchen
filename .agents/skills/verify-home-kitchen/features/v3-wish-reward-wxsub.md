# ✨ 想吃许愿池 + 🎁 金币奖励商店 + 可选微信订阅消息通道（v3-01）

对应规格 §3.4「想吃许愿池」、§5.3「想吃许愿池 / 打卡、徽章与媒体（兑换 / 核销）」、§5.4 第 ⑤⑦ 类事件；施工计划第 12 件 + 第 14 件。
**现状（v3-01）：** 「接口」行由 `server/tests/v3-wish-reward-wxsub.test.ts` 真 SQLite 集成测试走（`doctor` 自动跑）；「手打」行照下面「怎么操作」在真服务上打；「手打」行照下面「怎么操作」在真服务上打。
**mp-21 起：** 小程序端已为个人主体 2.1 合规**移除**「想吃许愿池」页、接单台「待接招许愿」卡与「温柔退回」弹窗、大厨特权券新建 / 编辑表单（接口行照旧，UI 仅在 H5 保留，`v4-web-pwa.md`）；小程序**保留**食客奖励商店兑换与「我的卡包」、大厨「待核销卡包」一键核销与特权券上架 / 下架开关（`v5-mp-compliance.md` 第 13 行）。

与 `v3-02` 并行：本件**不改** `server/src/modules/review/`、`miniprogram/pages/diner/review/*`；饭后打卡、吃货日历与徽章不在本文件。

## 子功能

| # | 形态 × 入口 | 怎么判断成了 |
|---|---|---|
| 1 | 许愿列表：小程序点菜页顶部「✨ 许愿池」→ `GET /wishes?status=` | 按 `createdAt DESC`，带 `dinerNickname`、`convertedDish{id,name,coverUrl,isActive}` 摘要与 `openCount`；`status` 只认 `OPEN/ACCEPTED/DECLINED`，其它值 `400`；只能看到本厨房 |
| 2 | 提交许愿：许愿池页「✨ 我也想吃」弹窗 → `POST /wishes` | `dishName` trim 后 1~40 字；`referenceImageUrl` 只收 `/uploads/...`（外链 `400`）；悬赏 `COIN/HUG/KISS/SLEEP`（默认 `HUG`）× `1~99`（默认 1）；`note` ≤200；多余字段 `400`（strict）；异步写 `NotificationLog(eventType=WISH_CREATED)` |
| 3 | 一键接招转新菜：接单台顶部「✨ 待接招许愿」→ `PATCH /wishes/:id/resolve {action:'ACCEPTED'}` | 单事务内原子条件更新 `OPEN→ACCEPTED`，同一事务建正式 `Dish`（`isActive:true`、菜名=许愿、封面=参考图、`cookMinutes` 默认 20、默认支付与标价沿用悬赏、分类取 `sortOrder ASC` 第一个），回写 `convertedDishId`；新菜出现在 `GET /menu`；异步 `WISH_RESOLVED`（`targetUserId=食客`） |
| 4 | 补菜谱并接招：接单台「📝 去补菜谱并接招」→ 菜品编辑页 `?wishId=` → 保存 | 菜名 / 封面 / 默认支付 / 标价按许愿预填；`POST /dishes` 成功后自动 `resolve {action:'ACCEPTED', convertedDishId}`；传 `categoryId` / `convertedDishId` 时必须是本厨房的（否则 `404` 并回滚，许愿仍 `OPEN`）；厨房没分类又没传 `categoryId` → `400` |
| 5 | 温柔退回：`PATCH /wishes/:id/resolve {action:'DECLINED', chefReply?}` | `status='DECLINED'`，`chefReply` 空则写默认「大厨记下啦，下次安排」；`chefReply` ≤200 字 |
| 6 | 重复处理：对已 `ACCEPTED/DECLINED` 的许愿再 resolve | `400 VALIDATION_ERROR`「该许愿已处理，请勿重复操作」（`updateMany where status='OPEN'` 抢占，并发两次只成功一个） |
| 7 | 权限：食客打 resolve / 无 token / 跨厨房 id | `403 FORBIDDEN_ROLE` / `401 UNAUTHORIZED` / `404 NOT_FOUND` |
| 8 | 特权券配置：大厨「厨房 → 🎁 奖励商店 → ⚙️ 特权券配置」→ `POST /rewards`、`PATCH /rewards/:id` | `title` 1~40、`description` ≤200、`coinCost` 1~999、`isActive` 默认 true；PATCH 至少 1 字段否则 `400`；食客 `403`；跨厨房 / 不存在 `404` |
| 9 | 商城列表：食客「我的 → 🎁 奖励商店」→ `GET /rewards?activeOnly=true` | `items` 按 `isActive DESC, coinCost ASC, id ASC`；回包带本人 `coinBalance` 与厨房 `allowCoinDebt` |
| 10 | 一键兑换：`POST /rewards/:id/redeem` | 单事务：券不存在 `404`，已下架 `400`「该特权券已下架」；未开赊账用 `updateMany where coinBalance >= coinCost` 原子扣币，余额不足 `400 INSUFFICIENT_COINS`；开赊账可扣成负数；重读真实余额写 `RewardRedemption(PENDING)` + `CoinTransaction(REWARD_REDEEM, refId=兑换 id)`；异步 `REWARD_REDEEMED` 通知大厨 |
| 11 | 并发双兑：未开赊账、余额 3、券价 2，同时兑 2 次 | 只成功 1 次，另一次 `400 INSUFFICIENT_COINS`；余额 1、只有 1 条兑换记录 |
| 12 | 卡包：`GET /rewards/redemptions?view=mine|all&status=PENDING|USED` | 默认 `view=mine` 只看自己；`view=all` 食客 `403`；大厨看本厨房全部，带 `dinerNickname / rewardTitle / coinCost / verifiedByNickname` |
| 13 | 核销：大厨「🎫 待核销卡包 → 一键核销」→ `PATCH /rewards/redemptions/:id/verify` | 原子条件更新 `PENDING→USED`（`verifiedByChefId`、`usedAt`）；再核销 `409 REWARD_ALREADY_USED`「该特权券已核销过啦」；食客 `403`；跨厨房 / 不存在 `404` |
| 14 | 订阅消息·未配置：不设 `WX_APPID/WX_APPSECRET/WX_SUB_TEMPLATE_*` | 通道完全静默：零 `WECHAT_SUBSCRIBE` 的 `NotificationLog`、零请求；Webhook 日志与投递和以前一样 |
| 15 | 订阅消息·已配置：4 个模板 ID 按「下单加菜 / 开饭 / 许愿 / 兑换」分配 | 事件有模板 + 凭证齐全 + 目标用户 openid 可投递（非 `mock_*`）→ 先取 `access_token` 内存缓存（提前 5 分钟刷新，并发共用一次）再 `subscribe/send`（超时 5s、最多重试 1 次）；`errcode=0` 记 `SENT`，否则 `FAILED(retryCount=1, errorMessage 含 errcode)`；没有模板的事件不投；与 Webhook 并联，订阅失败不拖慢、不阻断 Webhook |

## 怎么到这里

- 后端：工作树根目录 `./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh start`，端口在 `_tmp/evidence/server.env` 的 `PORT=`。
- 拿 token：`POST /auth/wx-login {"code":"chef-x"}` → `preToken`；`POST /auth/join` 带 `Authorization: Bearer <preToken>` 与 `{"passcode":"verify-local-passcode","role":"CHEF|DINER"}` → `token`。开两个 `code` 分别做大厨与食客。
- 小程序（mp-21 后）：接口地址固定，页面内无修改入口；食客「我的 → 🎁 奖励商店」兑换与卡包、大厨「厨房 → 🎁 奖励商店」核销与上下架照旧；许愿池、待接招许愿、特权券配置只在 H5 走。

## 怎么操作

```bash
S=./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh
$S start && $S doctor      # doctor 自动跑 fac-check（含 v3-wish-reward-wxsub.test.ts）
```

拿到大厨 `CHEF` 与食客 `DINER` 两个 token 后，在 `_tmp/evidence/runs/` 下逐条手打（把回包存档）：

1. **许愿**（第 1/2/6/7 行）：食客 `POST /api/v1/wishes {"dishName":"酸菜鱼","bountyPaymentType":"KISS","bountyAmount":2,"note":"微辣"}` → 201、`status:OPEN`；`GET /wishes` 第一条就是它且 `openCount` 加 1；空菜名、外链 `referenceImageUrl`、`bountyAmount:0` 各打一次 → 400；食客打 `PATCH /wishes/<id>/resolve` → 403；无 token `POST /wishes` → 401。
2. **接招**（第 3/4/6 行）：大厨 `GET /menu` 记下 `dishes` 数量 → `PATCH /wishes/<id>/resolve {"action":"ACCEPTED","cookMinutes":45}` → `status:ACCEPTED`、`convertedDish.name=酸菜鱼`、`defaultPrice=2`、`defaultPaymentType=KISS`；`GET /menu` 多一道；再打一次（任意 action）→ 400「该许愿已处理」。再许一条，`{"action":"ACCEPTED","categoryId":"<别的厨房的分类 id>"}` → 404 且许愿仍 OPEN。
3. **退回**（第 5 行）：再许一条，`{"action":"DECLINED","chefReply":"材料难买"}` → `chefReply` 原样；再许一条只传 `{"action":"DECLINED"}` → `chefReply` 为「大厨记下啦，下次安排」；`GET /wishes?status=DECLINED` 列出这两条。
4. **通知日志**（第 2/3/10 行）：`GET /kitchen/webhooks` 的 `recentLogs` 里每条许愿多一条 `WISH_CREATED`、每次处理多一条 `WISH_RESOLVED`、每次兑换多一条 `REWARD_REDEEMED`（没配 Webhook 地址时是 `FAILED` 的「未配置 Webhook 地址」，这不算红：事件已触发）。
5. **特权券**（第 8/9/10 行）：大厨 `POST /api/v1/rewards {"title":"点歌一首","coinCost":3}` → 201；`PATCH /rewards/<id> {"coinCost":5}` → 生效；食客打这两个 → 403；食客 `GET /rewards` 看 `items`、`coinBalance`、`allowCoinDebt`。大厨 `PATCH /kitchen/settings/coin-debt {"allowCoinDebt":false}`（或在「小馆设置」关赊账）后食客 `POST /rewards/<id>/redeem` → `400 INSUFFICIENT_COINS`；`GET /coins/ledger` 不多一条。
6. **兑换与核销**（第 10/12/13 行）：食客 `POST /coins/daily-claim` 领币后兑换 → 201、`coinBalance` 减少、`GET /coins/ledger` 多一条 `REWARD_REDEEM`；食客 `GET /rewards/redemptions` 看到自己的 `PENDING`；食客 `?view=all` → 403；大厨 `?view=all&status=PENDING` 看到它 → `PATCH /rewards/redemptions/<id>/verify` → `USED`、`verifiedByNickname` 是大厨；再打一次 → `409 REWARD_ALREADY_USED`。
7. **订阅消息**（第 14/15 行）：本地不配 `WX_SUB_TEMPLATE_*` 时上面所有操作后 `GET /kitchen/webhooks` 的 `recentLogs` 里**没有** `channel=WECHAT_SUBSCRIBE` 的记录。真模板 ID 只在真机 + 真小程序后台环境验（见「替身盖不住的」），验收**不要**自己造假 openid 打微信接口；缓存 / 失败重试 / 并联不阻断由 `v3-wish-reward-wxsub.test.ts` 里注入假 fetch 的用例走。

小程序（mp-21 后）：食客「我的 → 🎁 奖励商店」看余额与赊账提示，兑一张（确认弹窗）后切到「我的卡包」；大厨「厨房 → 🎁 奖励商店」在「🎫 待核销卡包」一键核销，特权券列表只看 + 上下架开关。许愿池、待接招许愿卡、温柔退回、特权券「新增 / 编辑」已于 mp-21 从小程序移除，只在 H5 走（`v4-web-pwa.md`）。

## 容易看错的地方

- **许愿一旦处理过就不能再改**：`ACCEPTED` 后想换绑另一道菜、`DECLINED` 后想反悔，都是 `400`，不是覆盖；要重新来就再许一条。
- **一键接招建的菜没有配料和步骤**：`PATCH /wishes/:id/resolve` 只建菜品基础信息，菜谱要事后在菜品编辑页补；「去补菜谱并接招」走的是先建菜再回写 `convertedDishId`，两步不是同一个事务，回写失败时菜已建好，接单台重试即可。
- **接招的默认标价沿用悬赏数量、默认支付沿用悬赏方式**：许愿 `2 KISS` → 新菜 `defaultPrice=2, defaultPaymentType=KISS`；悬赏数量最大 99，不会超菜品标价上限 999。
- **「已下架」≠「不能核销」**：下架只挡新兑换（`400`），之前兑出的 `PENDING` 券照样能核销。
- **赊账开关决定兑换的校验方式**：`allowCoinDebt=true` 时不校验余额、可以扣成负数；`false` 时余额必须 ≥ 券价，否则 `400 INSUFFICIENT_COINS`（不是 409）。
- **`409 REWARD_ALREADY_USED` 只在「本厨房里确实有这张券且已 USED」时回**；id 在本厨房查不到一律 `404`，包括拿隔壁厨房的券 id 来核销。
- **大厨看「我的卡包」默认是空的**：`GET /rewards/redemptions` 不传 `view` 永远只看自己（`dinerId=我`），大厨要看全部必须 `?view=all`。
- **订阅消息未配置时没有任何痕迹**：不写 `NotificationLog`、不报错，`GET /kitchen/webhooks` 里看不到 `WECHAT_SUBSCRIBE` 是正常的，不是漏发；反过来，开发态（`DEV_MOCK_WX_LOGIN=true`）所有 openid 都是 `mock_*`，线上口径下一律不投递。
- **订阅消息只投 4 类事件**：下单 / 加菜、开饭、许愿创建与处理、兑换特权券；改判账单、罢工甩锅、每日播报、Webhook 测通**没有**模板，不投订阅消息，只走 Webhook。
- **Webhook 测通（`POST /kitchen/webhooks/test`）不发订阅消息**：它只测 Webhook。
