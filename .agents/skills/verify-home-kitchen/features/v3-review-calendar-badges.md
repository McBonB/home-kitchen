# 饭后打卡（成品照同步封面）+ 吃货日历 + 三大榜单 + 🏅 厨神成长徽章（v3-02）

对应规格 §3.4「厨神成长徽章」、§2「打卡」行、§5.3「打卡、徽章与媒体」行。
**现状（v3-02 合入后）：** 下表「接口」行由 `server/tests/v3-review-stats-badges.test.ts` 真 SQLite 集成测试走，「小程序」行已在 mp-21 为个人主体合规**整体移除**——打卡 Tab、打卡弹层、日历与榜单、徽章页、登录页改「接口地址」都不再存在于小程序（原 `v3-review-page.test.ts` 随之删除）；本能力 UI **仅在 H5 提供**（`v4-web-pwa.md`），后端接口行照旧；「手打」行照下面「怎么操作」在真服务上打；真机渲染 / 拍照上传留到微信开发者工具（见 SKILL.md 纪律 4）。

与 `v3-01` 并行：本件**不改** `server/src/modules/{wish,reward,notify}/`、`miniprogram/app.json`、`miniprogram/pages/diner/{menu,mine}/*`、`miniprogram/pages/chef/*`；所有表沿用既有 Prisma Schema，没有改表。

## 子功能

| # | 形态 × 入口 | 怎么判断成了 |
|---|---|---|
| 1 | 待打卡订单：小程序「打卡」Tab 顶部 / `GET /reviews/pending-orders` | 只出**我**（`dinerId = 我`）在本厨房的已开饭订单，最近 30 单，按 `servedAt DESC, createdAt DESC`；同单同菜合并 `quantity`；**至少 1 道菜未打卡**才出现；每道菜带 `dishId/dishName/coverUrl/slotType/reviewed`，订单带 `chefId/chefNickname/servedAt` |
| 2 | 饭后打卡：弹层「发布打卡」→ `POST /orders/:id/reviews` | 仅本单食客、订单必须 `SERVED`、菜必须在本单；写 `Review(kitchenId, orderId, dishId, dinerId, chefId=order.chefId)`；回包 `{ review, dishAvgRating, coverSynced }`，HTTP 201 |
| 3 | 不听话用法：未开饭 / 非本单食客 / 不在本单的菜 / 重复打卡 | `PENDING·PREPARING·COOKING·CANCELLED` → `400 VALIDATION_ERROR`「订单开饭后才能打卡评价哦」；非本单食客 → `403 FORBIDDEN`「只有本单食客可以打卡评价」；菜不在本单 → `400`「这道菜不在本单内」；同单同菜同人再打 → `409 REVIEW_ALREADY_EXISTS`「这道菜已经打过卡啦」；订单不在本厨房 → `404` |
| 4 | 参数校验（Zod `.strict()`） | 多传字段 → 400；`rating` 非 1~5 整数 → 400；`praiseTags` 超 8 个或单个超 16 字 → 400；`comment` 超 300 字 → 400；`photoUrl` 只认 `/uploads/…` 站内路径（外链、带 `..` → 400），可为 `null` |
| 5 | 成品照同步封面：`photoUrl` + `syncToCover: true` | 同一事务里 `Dish.coverUrl = photoUrl` 且 `Review.syncedToCover = true`、回包 `coverSynced: true`；**不传图**即使 `syncToCover: true` 也**绝不清空**原封面，`syncedToCover = false`、`coverSynced = false` |
| 6 | 均分重算 | 每次打卡后按本厨房该菜全部 `Review.rating` 重算 `Dish.avgRating`，`Math.round(avg*10)/10` 保留 1 位（5、4、4 → 4.3） |
| 7 | 打卡动态流：小程序「近期打卡动态」/ `GET /reviews?month=&dishId=&limit=` | 本厨房 `createdAt DESC`，默认 30 条、上限 100；每条带 `dishName/dishCoverUrl/dinerNickname/chefNickname/rating/praiseTags(数组)/comment/photoUrl/syncedToCover/dateKey(东八区)/createdAt`；`month` 非法 → 400 |
| 8 | 吃货日历：小程序「📅 日历与榜单」月份切换器 / `GET /stats/dining?month=YYYY-MM` | `calendar.month/totalMeals/totalReviews/avgRating(1 位小数，无评价 0)/days[]`；已开饭订单按 `servedAt ?? createdAt` 落**东八区自然日**（UTC 16:00+ 算次日，`2026-11-30T16:00Z` 属 12 月）；`days` 按 `date ASC`，每天 `mealCount/reviewCount/dishes[]/photos[]`；`month` 缺省为当前东八区月份，非法 → `400 VALIDATION_ERROR` |
| 9 | 最常点 Top 10：`rankings.mostOrdered` | 本厨房非取消订单的 `OrderItem` 按 `dishId` 汇总 `totalQuantity = SUM(quantity)`、`orderTimes = COUNT(DISTINCT orderId)`；排序 `totalQuantity DESC, name ASC` |
| 10 | 好评榜 Top 10：`rankings.topRated` | 本厨房 `Review` 实时聚合（至少 1 条），`avgRating` 1 位小数；排序 `avgRating DESC, reviewCount DESC, name ASC` |
| 11 | 久未做提醒 Top 10：`rankings.longTimeNoCook` | 只含本厨房**在售**菜（已下架不出现）；`lastOrderedAt` = 最近一次非取消订单时间（`servedAt ?? createdAt`，没做过为 `null`）；排序 `从未做过优先 → lastOrderedAt ASC → name ASC`；`daysSince` 为距今天数（没做过 `null`） |
| 12 | 厨神徽章：`chefBadges[]`（小程序「🏅 厨神徽章」） | 对本厨房**每位成员**独立统计：`servedOrderCount`（`Order.status='SERVED' && Order.chefId = 本人`）、`reviewCount/fiveStarCount/avgRating/maxFiveStarStreak`（按 `Review.chefId = 本人`）；**互换掌勺时两人成绩彻底隔离**，评价归属看打卡时记下的 `Review.chefId` |
| 13 | 段位称号 `title/level` 与 `nextMilestoneText` | L4「米其林私厨」：`served >= 30 && fiveStar >= 15` **或** `maxFiveStarStreak >= 5`；L3「家庭大厨」：`served >= 15 && fiveStar >= 8`；L2「私房能手」：`served >= 5 || fiveStar >= 3`；L1「见习小厨」；提示如「再做 3 顿或收 2 个五星升级「私房能手」」，满级「已登顶米其林私厨！」 |
| 14 | 连胜 `maxFiveStarStreak` | 按已开饭订单时间顺序：一单里所有评价都是 5 星 → 连胜 +1；出现任一非 5 星 → 清零；**整单没人评价 → 跳过不打断**；连 5 顿全 5 星直接解锁 L4 |
| 15 | 拿手菜熟练度 `dishMasteries[]` + `upcoming[]` | 该大厨自己的已开饭订单里每道菜的 `SUM(quantity)`：`>= 5` 🥉 熟练 / `>= 10` 🥈 拿手 / `>= 20` 🥇 大师，按 `count DESC, dishName ASC`；`upcoming` 最多 3 道最接近下一档的菜（`count + nextThreshold`） |
| 16 | 跨厨房隔离 | 另一厨房 token：打卡本厨房订单 → `404`；`pending-orders` / `reviews` / `stats/dining` 只见自己厨房（空就是空，零串数据）；无 token → `401` |
| 17 | 小程序「打卡」Tab 页面（**已于 mp-21 移除，本行不再在小程序走，UI 仅 H5**） | 原生 `tabBar.list[2]`：`onShow` 调 `this.getTabBar()?.init?.()`，WXML **不放** `<hk-tab-bar>`；打卡弹层 `.mask` `z-index: 200`（压过自定义 tabBar 的 100），`.sheet` `padding-bottom: calc(32rpx + env(safe-area-inset-bottom))`；菜品封面用 `<dish-cover>`（带兜底图） |

## 怎么到这里

- 后端：工作树根目录 `./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh start`，端口在 `_tmp/evidence/server.env` 的 `PORT=`。
- 拿 token：`POST /auth/wx-login {"code":"chef-x"}` → `preToken`；`POST /auth/join` 带 `Authorization: Bearer <preToken>` 与 `{"passcode":"verify-local-passcode","role":"CHEF|DINER"}` → `token`。开两个 `code` 分别做大厨与食客。
- 小程序：mp-21 起小程序端已整体移除「打卡」Tab 与接口地址修改框（接口固定生产域名），本能力 UI 仅在 H5（`v4-web-pwa.md`）；本地接口手打见上「拿 token」。

## 怎么操作

```bash
S=./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh
./.agents/skills/verify-home-kitchen/scripts/verify-check.sh   # 功能地图三节齐全 + 引用的接口/测试都在
$S start && $S doctor      # doctor 自动跑 fac-check（含 v3-review-stats-badges.test.ts；小程序打卡页与 v3-review-page.test.ts 已在 mp-21 删除）
```

拿到大厨 `CHEF` 与食客 `DINER` 两个 token 后（口令 `verify-local-passcode`），在 `_tmp/evidence/runs/` 下逐条手打（回包存档）：

1. **走通一单**（第 1、2、6 行）：食客 `POST /orders`（带 `Idempotency-Key`）`{"items":[{"dishId":"<某在售菜>","quantity":2}]}` → 大厨依次 `PATCH /orders/:id/status` `{"status":"PREPARING"}` → `{"status":"COOKING"}` → `{"status":"SERVED"}`。食客 `GET /reviews/pending-orders` 出现这一单，`dishes[0].reviewed=false`；食客 `POST /orders/:id/reviews` `{"dishId":"<同上>","rating":5,"praiseTags":["火候绝了"],"comment":"好"}` → 201，`dishAvgRating: 5`；再 `GET /reviews/pending-orders` 这一单消失；`GET /reviews` 第一条就是它。
2. **不听话用法**（第 3、4 行）：另下一单停在 `PREPARING` 就打卡 → 400；用**另一个食客**的 token 给第 1 步那单再打 → 403；`dishId` 换成本单没有的菜 → 400；同一食客对同单同菜再打 → 409 `REVIEW_ALREADY_EXISTS`；body 多带 `"hacker":1` 或 `"photoUrl":"https://x/y.jpg"` → 400。
3. **同步封面**（第 5 行）：`POST /media/upload` 传一张图拿 `url`（形如 `/uploads/YYYY-MM/xxx.webp`）；另开一单到 `SERVED`，打卡带 `"photoUrl":"<url>","syncToCover":true` → `coverSynced: true`，`GET /menu` 该菜 `coverUrl` 已替换；再开一单不传图只 `"syncToCover":true` → `coverSynced: false` 且菜单封面**没变**。
4. **日历**（第 8 行）：`GET /stats/dining`（不带 `month` = 当前东八区月）看 `calendar.totalMeals/days[].date`；`GET /stats/dining?month=2026-13` → 400；小程序里点 `‹ ›` 切月，有记录的日期下面有橙点，点日期看当天菜名与照片。
5. **榜单**（第 9~11 行）：多下几单（含同一菜多份、再取消一单）后看 `rankings.mostOrdered` 的 `totalQuantity/orderTimes`（取消的不算）、`topRated` 的 `avgRating/reviewCount`；大厨 `DELETE /dishes/:id` 下架一道菜 → `longTimeNoCook` 里不再有它，从没做过的在售菜排最前且 `lastOrderedAt: null`。
6. **徽章**（第 12~15 行）：两位大厨轮流 `PATCH .../status` 接单推进到 `SERVED`，食客各自打 5 星；`GET /stats/dining` 的 `chefBadges` 里两人 `servedOrderCount/fiveStarCount/maxFiveStarStreak` 各算各的，`dishMasteries` 只含自己掌勺做过的菜；连 5 顿全 5 星那位 `title` 变「米其林私厨」。
7. **越权**（第 16 行）：换一个**别的厨房**的 token 打 `POST /orders/<本厨房订单>/reviews` → 404；`GET /reviews/pending-orders`、`GET /reviews`、`GET /stats/dining` 回各自厨房的数据（新厨房为空数组 / 零计数）；不带 token 打任一接口 → 401。

H5（mp-21 后小程序已无此页）：食客「打卡」页顶部三段切换；待打卡卡片点「去打卡」弹底部表单——点星、选夸夸标签、写评语、📷 拍照 / 相册上传（传图后「同步为菜品菜单封面」开关自动可开）、「发布打卡」连点只发一次；动态流点成品照 `wx.previewImage` 大图；「📅 日历与榜单」切月看汇总卡与圆点、点日期看当天；「🏅 厨神徽章」每位成员一张卡（段位勋章、顿数 / 五星 / 连胜、下一段位提示、拿手菜徽章与进度条）。

## 容易看错的地方

- **评价按「单」算**：同一食客在别的单夸过这道菜，不影响新一单里这道菜的「待打卡」状态；`409` 只拦**同单同菜同人**。
- **只有本单食客能打卡**：大厨、别的食客都是 `403 FORBIDDEN`（不是 `FORBIDDEN_ROLE`，因为与视角无关，换视角也没用）；订单不在本厨房是 `404`，不泄露存在性。
- **不传图绝不清封面**：`syncToCover: true` 配 `photoUrl: null` 是合法请求，只是不同步（`coverSynced: false`）；小程序把开关置灰只是前端提示，真正的保险在后端。
- **均分是全量重算**：`Dish.avgRating` 取本厨房该菜**所有**评价（不限月份、不限掌勺人），不是本月均分；`stats/dining` 里的 `calendar.avgRating` 才是本月。
- **日历按东八区自然日**：订单用 `servedAt`（没有才用 `createdAt`），评价用 `createdAt`；UTC 16:00 之后算东八区第二天。验收别拿「刚下的单」去对月份，它落在真实的当前月。
- **「最常点」和「久未做」算的是非取消订单**：`PENDING` 的单也计入 `mostOrdered` 与 `lastOrderedAt`（下了就算点过），只有 `CANCELLED` 被排除；`longTimeNoCook` 只看**在售**菜，已下架的菜哪怕很久没做也不出现。
- **久未做排序里「从没做过」优先于「很久没做」**：`lastOrderedAt: null` 的在售菜全排前面并按名字升序，其后才按时间从早到晚。
- **连胜不打断的口径**：整单没有任何评价的订单**跳过**；一单里只要有 1 条非 5 星就清零（同单多道菜的评价算同一顿）。
- **段位两条路**：L4 可以靠「连胜 ≥ 5」直通，不必凑满 30 顿 / 15 个五星；L3 必须**同时**满足顿数与五星数。L1 → L2 是「或」，L2 → L3、L3 → L4 是「且」，提示文案里也这么写。
- **熟练度按份数不是按顿数**：一顿做了 4 份算 4；只算该大厨**自己掌勺**的已开饭订单（`Order.chefId`），对方掌勺那顿不算。`upcoming` 是「还没到下一档」的菜（含已 🥉 等 🥈 的），不是「还没解锁」的菜。
- **徽章统计全厨房成员**：包括从没掌勺过的食客（一张 L1「见习小厨」的空卡），不是只列大厨。
- **打卡弹层层级**（H5 打卡页；小程序打卡 Tab 已于 mp-21 移除）：这页是原生 tabBar 页，弹层 `.mask` 必须 `z-index: 200` 才能盖住自定义 tabBar（100）；页面里不要再放 `<hk-tab-bar>`，`onShow` 必须调 `this.getTabBar()?.init?.()`，否则底部栏不高亮「打卡」。
