# 手机 H5 / PWA 底座 + 口令昵称登录 + 食客端 7 页（v4-01）+ 大厨端 8 页 + Canvas 催账小票（v4-02） + v7 宽屏大厨管理后台（第 29~31 行）

对应规格 §3「视角与身份」、§2「点菜 / 盲盒 / 许愿 / 订单 / 打卡 / 我的 / 奖励商店」各行；部署 `https://xiaofan.store/kitchen/`（后端 Fastify 直接托管 `web/dist`，同域反代 `/api`、`/uploads`）。
**现状（v4-01 合入后）：** 「接口」行由 `server/tests/v4-web-auth.test.ts` 真 SQLite 集成测试走；「H5」行在真服务上用浏览器（手机尺寸）手打，页面截图留证。**大厨端 8 页已在 v4-02 落地（第 18~26 行）**，在真服务上用浏览器（手机尺寸）按下面「怎么操作」第 11~14 条逐页手打，每步用接口回查落库结果，页面截图留证。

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
| 15 | 大厨视角 5 Tab 框架（`/chef/{orders,bills,inventory,shopping,kitchen}`） | 切大厨后 5 Tab 导航；子页（订单详情 / 菜品编辑 / 原材料字典 / 设置 / 奖励商店）不显示 TabBar、「接单」Tab 保持高亮；食客路径与大厨路径互访自动重定向；「切回食客视角」在「厨房」页快捷区 |
| 16 | 手机原生体验基线 | `height: 100dvh`、桌面居中 `max-width: 480px`；`input/textarea/select { font-size: 16px }`；`user-select: none` 只在可点元素上；`:hover` 全部包在 `(hover: hover) and (pointer: fine)`；TabBar `z-index: 100` + `safe-area-inset-bottom`；BottomSheet 遮罩 `z-index: 200`、内容 `max-height: 85dvh` 内部滚动、底部操作栏带安全区；viewport 带 `interactive-widget=resizes-content`，**没有** `user-scalable=no` |
| 17 | 工程门禁 | `web/scripts/sync-assets.mjs` 从 `miniprogram/assets/` 复制 72 食材 SVG + 10 占位图到 `web/public/assets/`（gitignore，数量不符退出 1）；`web/public/` 下有真 PNG 图标 `apple-touch-icon.png`（180）、`icon-192.png`、`icon-512.png`（`index.html` 与 manifest 都引用），`web/node_modules` 已存在时 `fac-check.sh` 不再重复 `npm ci`；`npm --prefix web run build` = sync-assets + 真 `tsc --noEmit` + `vite build`；`scripts/fac-check.sh`、CI 在 `web/package.json` 存在时自动跑 |

| 18 | 接单（大厨 Tab 1，`/chef/orders`）+ 订单详情（`/chef/orders/:id`）「一页三联动」 | 🪧 营业牌三态（🔥 火力全开 / 💛 快手菜 / 🪧 罢工甩锅）→ `PATCH /kitchen/chef-status`，留言失焦或点保存提交（一次只发一笔；三态按钮按下不让输入框失焦，留言随状态一并提交；输入框里的留言还没保存时点**当前已选中**的状态键也照样提交并提示「营业牌已更新」，只有状态和留言都没变才不发请求；慢网下请求在途时又敲了新文字，回包不用旧留言覆盖输入框）；✨ 待接招许愿卡只在有 `OPEN` 许愿时出现：「一键接招转新菜」二次确认 + 防重锁 → `PATCH /wishes/:id/resolve {action:'ACCEPTED'}`、「去补菜谱并接招」→ `/chef/dish-edit?wishId=`、「温柔退回」弹层回复必填；待接单 / 进行中 / 已完结三段，卡片带状态、菜品摘要、口味与整单备注、账单汇总（列表接口还没返回时写「…」；在列表里匹配不到本单账单（如待接单的单还没有收账大厨）时写「去详情看」，绝不写假「无」）、进度条；详情页 ① 菜单与分步图文菜谱（步骤图点开放大）② 仓库核验（已有 vs 缺口，带食材图示）③ 本单账单（按钮按后端规则推导：我是这笔账的收账大厨、不是我欠自己的、不是金币账，才给待核销「核销」/ 已核销「撤销」；待接单订单的账单还没有收账大厨、金币账单都不显示按钮；已开饭订单的待核销亲密账单仍可核销 / 撤销）+ 开饭前「改判支付」弹层（四种支付方式全给、数量至少 1）；分类「改名」弹层回填当前名称与槽位；接单 → 备菜中 → 开火烹饪 / 开饭啦，开火或开饭且 `!inventoryDeducted` 时先弹 **FIFO 实耗确认弹层**（列 `plannedConsumptions`、可用余量、可改量或填 0 跳过）→ `PATCH /orders/:id/status {deductInventory, consumptions}`，返回 `shortfalls` 非空弹「盘差止损」提示；已开饭 / 已取消隐藏取消与改判 |
| 19 | 顾客账单（大厨 Tab 2，`/chef/bills`） | 「TA 欠我的（可勾选核销）」/「我欠 TA 的（只读）」+ 待完成 / 已完成 / 全部；四维未完成汇总卡；仅 TA 欠我的且有未完成亲密欠账时「🧾 生成催账小票」弹层出高清 PNG（没有则提示「TA 目前不欠账啦」）；💞 一键换算升级只对已锁定（无订单或已开饭）的账给可点按钮（🤗 3 拥抱 → 😘 1 亲吻、😘 3 亲吻 → 😴 1 睡觉，弹层选次数 + 防重锁 → `POST /bills/convert MERGE_UP`）；每条显示「数量 + 单位」、菜品摘要、备注、时间；`canVerify / canUnverify` 给核销 / 撤销，`canSplit / canPartialComplete` 给「向下拆分」「部分核销」（滑杆 + 步进器）；未开饭订单的亲密账单显示 🔒 锁定原因；我欠 TA 的视角没有核销、小票、换算 |
| 20 | HTML5 Canvas 热敏催账小票（`web/src/services/receipt-canvas.ts`） | 纯浏览器 Canvas 2D + `devicePixelRatio`（≤3）高清：锯齿票边、小馆抬头、出票时间、分欠账人汇总（小计 + 3:1 折合）、逐笔明细（菜名折行 + 时间戳独立定位，**0px 重叠**）、红色倾斜「请尽快结清」印章、页脚；`renderReceiptDataUrl(summary)` 出 PNG DataURL 给 `<img>` 长按保存 / 发微信，`downloadReceiptPng` 一键下载（文件名带本地日期；同步函数 `useLock` 挡不住连点，另加 1.2 秒冷却 + 按钮置灰，1.2 秒内连点只下载 1 次、只弹 1 条提示），`shareReceipt` 支持 `navigator.canShare({files})` 时调系统分享、不支持提示长按、面板不返回 20 秒放行；布局是纯函数（给定明细即可在 Node 里算出各块坐标，断言块不重叠与时间戳不压菜名） |
| 21 | 仓库（大厨 Tab 3，`/chef/inventory`） | 冷藏 / 冷冻 / 常温 / 调料分区 + 全部；有「临期且没菜谱用到」的食材时顶部温柔提醒条（「去录一道菜」→ `/chef/dish-edit`）；`BATCH` 食材显示总量、各有效批次剩余与红 / 黄 / 绿保质期徽章，点批次行弹盘点弹层（改余量 / 整批销毁 / 备注）→ `PATCH /inventory/batches/:id`；`STATUS` 常备调料「充足 / 快用完 / 缺货」一键循环 → `PATCH /inventory/ingredients/:id/status`；「＋ 入库」弹层选食材、数量、自动带出默认保质期可微调 → `POST /inventory/batches`；「📋 流水」弹层列最近 50 条（原因中文、加减量、备注、时间） |
| 22 | 买菜（大厨 Tab 4，`/chef/shopping`） | 净缺口清单（总需 / 已有 / 缺口）、常备调料补货、手动杂项（「＋ 手加杂项」弹层、删除）；定量行勾「已买」后展开「实际买回数量」（默认填缺口，可改大按实入库，须大于 0，0.05 这类小数放行，填 0 提交时拦下提示）与「保质期天数」，常备调料行只有勾选；删一条手加杂项只摘掉它自己的勾选；底部固定栏（TabBar 之上，内容底部留白不遮挡）「采购完成 · 一键入库（N 项）」→ 一次 `POST /shopping-list/checkout`，成功后刷新清空已买 |
| 23 | 厨房（大厨 Tab 5，`/chef/kitchen`） | 快捷区：新增菜品 / 原材料字典 / 奖励商店 / 小馆设置 / 切回食客视角；分类管理（槽位 + 菜品数、新增、改名弹层每次打开回填当前名称与槽位、删除空分类，非空置灰，全部防重锁）；菜品列表在售 / 已下架切换，带封面、耗时、标价、配料数、步数，点进编辑，按钮一键上下架 |
| 24 | 菜品编辑 & 原材料字典（`/chef/dish-edit`、`/chef/ingredients`） | `DishEdit` 新建 / 编辑（`?id=`）/ `?wishId=` 预填菜名、参考图、悬赏方式与数量；保存新菜成功后自动 `resolveWish(wishId, {action:'ACCEPTED', convertedDishId})`，回写失败保留红条提示、不覆盖成成功，已建菜品 id 记在 `sessionStorage`（`hk:wish-dish:<wishId>`，回写成功即清），再点保存（包括刷新页面后再点）只重试回写、不重复建菜；拍照 / 选图封面、分类、耗时、默认支付、标价、口味标签、在售开关；配料选择弹层（搜索 + 数量 + 可选开关）；分步菜谱增删改上下移，每步可配图；保存防双击锁。`IngredientManage` 搜索 + 分区筛选、列表带食材图示与在用菜数；新增 / 编辑弹层：名称自动匹配 72 内置图标、点开图标网格自选、上传实拍图、单位、定量 / 调料模式、分区、默认保质期、预警天数 |
| 25 | 小馆设置 & 大厨奖励商店（`/chef/settings`、`/chef/rewards`） | `Settings`：成员支付方式逐人勾选（有人全不选时「保存」置灰并提示，不弹「已保存」）并保存 → `PATCH /chef/members/:userId/payment-methods`；金币赊账开关；🔥 冰箱急救区档位（降一档 / 免单 / 关闭）；每日临期播报小时 0~23；Webhook 地址增删保存（回环 / 私网地址被后端拒绝时把原因显示出来）+「一键测通」（刷新日志但不清掉正在输入的地址）+ 最近通知日志（事件、状态、重试、错误原因）。`ChefRewards`：「🎫 待核销卡包」一键核销（二次确认）+ 已核销记录；「⚙️ 特权券配置」新增 / 编辑 / 上下架弹层 |
| 26 | 菜品彻底删除（v7 管理后台）：`DELETE /dishes/:id?hard=true` | 大厨权限、强带 `kitchenId`；不带 `hard`（或 `hard` 为其它任何值）保持软下架 `{ id, isActive: false }`；`hard=true` 单事务：跨厨房 `404 NOT_FOUND`；有任何 `OrderItem` / `Review` 引用 → `409 VALIDATION_ERROR`「这道菜已有历史订单或打卡记录，不能彻底删除，请改用下架」+ `details { orderItemCount, reviewCount }`，菜品原样保留；无引用 → 先把 `DishWish.convertedDishId` 解绑为 `null`，再删菜品（级联清 `DishIngredient` / `RecipeStep`），回 `{ id, deleted: true }`；食客 `403 FORBIDDEN_ROLE`、未登录 `401`（`server/tests/v7-admin-backend.test.ts`） |
| 27 | 食材彻底删除（v7 管理后台）：`DELETE /ingredients/:id` | 大厨权限、强带 `kitchenId`；跨厨房 `404`；仍被 菜谱 `DishIngredient` / 库存批次 `InventoryBatch` / 出入库流水 `InventoryLog` / 买菜清单 `ShoppingItem` 任一引用 → `409 VALIDATION_ERROR`「该食材仍被菜谱、库存或买菜清单使用，暂不能删除」+ `details { dishCount, batchCount, logCount, shoppingCount }`；全部为 0 → 真删，回 `{ id, deleted: true }`；食客 `403`、未登录 `401`（`server/tests/v7-admin-backend.test.ts`） |
| 28 | 邀请码登录 Web 管理后台（v7）：`POST /auth/web-login-by-invite` | 公开接口、`cache-control: no-store`；body `.strict()` `{ inviteCode: trim 1..64, nickname: trim 1..24 字, role 缺省 CHEF }`；邀请码不存在 / 过期 / 已重置 → `400 VALIDATION_ERROR`「邀请码无效或已过期，请从小程序获取最新邀请码」且不建用户；认人只在目标厨房内按同昵称（恰一位复用 `userId`、多于一位 `409 NICKNAME_TAKEN`、0 位按确定性 openid 建/取用户）；成员写入与 `join-by-invite` 同一道门（按用户加锁 + 事务首行锁 `User` + `MAX_KITCHENS_PER_USER` + `P2002` 幂等），同昵称并发首登不 500；回 `{ token, user, kitchen, kitchenId, currentRole }`（`server/tests/v7-admin-backend.test.ts`） |
| 29 | 宽屏大厨管理后台布局 + 食客端预览（v7，`web/src/components/AdminLayout.tsx`、`styles/admin.css`） | ≥ 960px 时 `.app.app-admin` 撤掉 480px 手机框：左侧 236px 固定导航（品牌头「私家小馆 · 管理后台」+ 当前小馆名 / 昵称；三组：菜单管理「菜单与菜谱 / 原材料字典 / 奖励商店」、厨房日常「接单与做饭 / 仓库与冰箱 / 买菜清单 / 心意账单 / 出去吃」、系统设置「小馆设置」；`/chef/dish-edit` 与「菜单与菜谱」同一项高亮）+ 右侧主内容限宽 1280 居中，底部 TabBar 隐藏；< 960px 左侧栏隐藏、照旧走 5 Tab（「厨房」排第一）。侧栏「👁 预览食客端」= `sessionStorage.hk_admin_preview=1` → `PATCH /auth/role DINER` → 落 `/`，顶部出深色细条「当前为食客端预览」+「返回大厨管理后台」（切回 CHEF、清标记、落 `/chef/kitchen`）；以大厨身份进站自动清标记，不会把预览细条带到下次正常切视角。大厨登录 / 未知路由默认落 `/chef/kitchen`，`/chef/dish-edit`、`/chef/ingredients`、`/chef/settings`、`/chef/rewards` 都归「厨房」Tab 高亮。桌面 1440 与手机 390 视口 `scrollWidth <= clientWidth`；`:hover` 全部包在 `(hover: hover) and (pointer: fine)` |
| 30 | 登录页「家庭口令 / 家庭邀请码」双模式（`/kitchen/` 登录页） | 卡片仍 440/480 居中；分段切「家庭口令」（口令 + 显示 / 隐藏 + 昵称 → `POST /auth/web-login`）与「家庭邀请码」（邀请码 + 昵称，提示「在小程序「小馆设置」或「我的」获取 7 天邀请码」→ `POST /auth/web-login-by-invite`）；初始身份默认 **大厨管理后台**（可点切「食客视角」），按钮文案「进入管理后台」/「进门吃饭」；邀请码空 → 前端拦「先输入家庭邀请码」，无效码 → 后端红条「邀请码无效或已过期…」 |
| 31 | 菜单与菜谱双栏 + 彻底删除（`/chef/kitchen`、`/chef/dish-edit`、`/chef/ingredients`、`/chef/settings`） | 厨房页：统计条（总菜品 / 在售 / 已下架 / 分类数）+「＋ 新增菜品」；桌面左栏 260px 分类（「全部菜品」+ 各分类带菜数，点击即筛右侧；改名 / 删除，有菜禁删；「＋ 新增分类」）、右栏搜菜名 + 全部 / 在售 / 已下架 + 菜品卡（封面、菜名、分类标签、耗时 / 标价 / 配料数 / 步数、状态徽章；编辑 / 下架或上架 / 彻底删除）；手机端堆叠单列，快捷区保留 新增菜品 / 原材料 / 奖励商店 / 设置 / 出去吃 / 预览食客端。「彻底删除」二次确认（写明「无历史订单的菜品将彻底删除；有订单请使用下架」）→ `DELETE /dishes/:id?hard=true`，409 把后端原因 toast 出来且菜品保留。菜品编辑页桌面双栏（左：封面 / 基本信息 / 口味 / 在售；右：配料 / 分步菜谱），编辑已有菜底部有「彻底删除菜品」危险按钮，成功回 `/chef/kitchen`。原材料字典桌面多列网格，卡片点开编辑 + 「删除」→ `DELETE /ingredients/:id`（409 提示仍被菜谱 / 库存 / 买菜清单使用）。小馆设置顶部「家庭邀请码」卡：`GET /kitchen/invite` 显示小馆名、成员数、等宽邀请码、有效期；「复制邀请码」（剪贴板不可用时提示手抄，不报假成功）；「重置邀请码」二次确认 → `POST /kitchen/invite/rotate` |

## 怎么到这里

- 后端：工作树根目录 `./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh start`，端口在 `_tmp/evidence/server.env` 的 `PORT=`；先 `npm --prefix web run build` 让 `web/dist/index.html` 存在，`/kitchen/` 才会挂。
- 拿 token：`POST /auth/web-login {"passcode":"verify-local-passcode","nickname":"阿明","role":"CHEF"}` → `data.token`；食客换昵称与 `role: "DINER"`。
- H5：浏览器（或手机 Safari / Chrome）打开 `http://127.0.0.1:<PORT>/kitchen/`；电脑宽屏（≥ 960px）以大厨登录直接进「菜单与菜谱」，左侧栏切换各页；把浏览器窗口拉窄到 390px 看手机布局；本地开发 `npm --prefix web run dev`（5173 端口，`/api`、`/uploads` 代理到 3100）。
- 大厨端（第 18~25 行）：同上起服务并 build 后，以「阿明」`role: "CHEF"` 登录，按下面「怎么操作」第 11~14 条逐页走；需要食客下单时再以另一个昵称 `role: "DINER"` 登录造数。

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
9. **视角切换**（第 15 行）：「今日我来掌勺」→ 5 Tab（接单 / 账单 / 仓库 / 买菜 / 厨房）各自是完整页面；厨房页快捷区「切回食客视角」回点菜页；直接输 `/kitchen/chef/bills` 以食客身份打开会被送回 `/kitchen/`。
10. **二次打开**（第 7 行）：刷新页面直接进上次页面；把 `localStorage.hk_token` 改坏再刷新 → 回登录页。
11. **接单三联动**（第 18 行）：食客下一单 → 大厨接单页「待接单 1」→ 点卡进详情 → 接单 → 开火烹饪弹实耗确认 → 确认并推进 →（仓库没货时）盘差提示 → 开饭啦；`GET /orders/:id/chef-view` 的 `inventoryDeducted` 为 `true`、`plannedConsumptions` 为 `[]`，`GET /inventory/logs` 出现「做菜扣库」。许愿：食客许一道菜 → 接单页出现许愿卡 →「温柔退回」填回复 → 食客端看到大厨回复；「一键接招」→ 许愿变已接招且生成在售新菜。
12. **账单与小票**（第 19、20 行）：已开饭的账单卡点「核销」变已核销，切「已完成」点「撤销核销」变回待核销；1 睡觉点「向下拆分」→ 3 亲吻，点「部分核销」留 1 → 变 1 + 2；3 拥抱点「🤗 3 拥抱 → 😘 1 亲吻」→ 换成 1 亲吻（备注「由 N 条拥抱账单合成」）；「生成催账小票」弹层出锯齿小票图（红章「请尽快结清」），「下载 PNG」开始下载，「分享」在没有系统分享面板的环境 20 秒后自动放行不锁死；食客还在备菜中的订单账单带 🔒 原因。
13. **仓库 / 买菜**（第 21、22 行）：仓库「＋ 入库」选番茄数量 2 → 卡片出现批次与保质期徽章；点批次行把余量改成 1；生抽点「快用完 · 点我切换」依次变缺货、充足；「📋 流水」能看到刚才的入库与调整。买菜：再下一单番茄炒蛋 ×3 → 净缺口出现番茄，勾「已买」改实买 8 →「一键入库」→ 仓库番茄 9 个、该行从清单消失。
15. **宽屏后台 / 邀请码 / 彻底删除**（第 29~31 行）：电脑 1440 宽以「阿明」CHEF 登录 → 直接落 `/chef/kitchen`，左侧栏三组导航、无底部 TabBar、页面无横向滚动条；点「👁 预览食客端」→ 食客点菜页顶部出「当前为食客端预览」细条 → 点「返回大厨管理后台」回厨房页且细条消失；侧栏「退出登录」→ 回登录页。登录页切「家庭邀请码」，先 `GET /kitchen/invite` 拿码，用新昵称提交 → 进后台且 `GET /kitchen/members` 多一人；乱填码 → 红条不进页面。厨房页左栏点分类 → 右栏只剩该分类；搜「红」→ 只剩菜名含「红」的；新建一道没下过单的菜点「彻底删除」→ 确认后列表消失、`GET /dishes/:id` 404；红烧肉（已有订单）点「彻底删除」→ toast「这道菜已有历史订单或打卡记录…请改用下架」且菜还在。原材料字典加「芫荽」后点「删除」→ 字典消失；番茄点「删除」→ toast「该食材仍被菜谱、库存或买菜清单使用…」。小馆设置顶部邀请码卡「复制邀请码」→ 粘贴出同码；「重置邀请码」→ 确认后码变、旧码在登录页填入报无效。
16. **厨房 / 菜品 / 食材 / 设置 / 奖励**（第 23~25 行）：新增分类 → 改名 → 删除（有菜的分类删除置灰）；红烧肉「下架」后点菜页不见，「已下架」里「上架」回来；从许愿卡「去补菜谱并接招」保存 → 许愿自动变已接招且新菜带配料与两步菜谱；原材料字典新增「土豆」自动匹配图标、图标网格 72 个；小馆设置给小饭去掉金币保存后 `GET /kitchen/members` 只剩拥抱 / 亲吻 / 睡觉；特权券配置新增一张 → 食客兑换 → 待核销卡包「核销」→ 已核销记录出现。

## 容易看错的地方

- **昵称就是身份**：知道家庭口令且填了别人昵称的人会直接顶替那个昵称的用户（这是「同昵称互通」的设计代价，适用自用家庭）。`PATCH /auth/profile` 改成本厨房别人已在用的昵称会 `409`，不会造出重名；改名后旧昵称空出来，别人再用旧昵称登录会得到一个**新** `userId`，不会接到改名者的账上。`web-login` 的「互通」只在同一厨房内认人，与小程序账号的接续以 H5 实测为准，登录页文案不承诺小程序空昵称账号无感接上。
- **`webDist` 路径按真实 `__dirname` 算**：`server/src/app.ts` → `../..` 才是仓库根；任务书写的 `../../..` 会多跳一级（工作树里会落到 `_tmp/web/dist`）。
- **`web/dist` 与 `web/public/assets/` 都不进 Git**：部署前必须 `npm --prefix web ci && npm --prefix web run build`；没 build 时 `/kitchen/` 是 404，不是报错。
- **`/kitchen/assets/` 既放 vite 带 hash 的 JS/CSS，也放同步来的食材图**：这个前缀下缺文件一律 404（便于发现路径错），SPA 回退只对无后缀路径生效。
- **结算弹层里的支付方式只显示大厨给该食客开通的**：没开通的一种都显示不出来且「下单」按钮置灰，不是 bug；亲密货币折算文案只是提示，真正换算在后端 `conversion`。
- **急救区特惠价是「下单瞬间」定的**：后端发现临期批次刚过期会把该菜按原价重算并在 `rescueFallbackDishIds` 里返回，H5 弹层顶部红条提示并要求再点一次下单。
- **订单卡片的菜品缩略图是占位图**：订单快照里没有 `coverUrl`，只有 `dishNameSnapshot`；要看实拍去点菜页。
- **打卡弹层「同步为菜单封面」开关没传图时置灰**：只是前端提示，后端 `photoUrl: null` 时也不同步（见 v3 地图）。
- **「TA 欠我的」列表里看不到还没接单的订单账单**：账单的收账大厨在接单（推进到备菜中）时才回填，之前它不属于任何大厨；接单后出现，开饭前带 🔒 不能拆分 / 部分核销，但可以核销。
- **「待完成」筛选下核销掉的账单会从列表消失**：要撤销得切到「已完成」或「全部」，不是丢了。
- **换算升级的按钮灰着不是坏了**：只算「已开饭或没挂订单」的欠账，3 个同类才能换 1 个；备菜中 / 烹饪中的订单账单不算。
- **实耗确认弹层里的「不够，会扣到 0 止损」**：仓库可用量小于计划量时后端不报错，扣到 0 为止，差额在推进后的「已推进，但有盘差」弹层和库存流水里。
- **小票「分享」在电脑 Chrome 上会等 20 秒**：没有系统分享面板时 `navigator.share()` 可能既不弹也不返回，前端 20 秒放行；手机 Safari / Chrome 会正常弹面板。
- **Webhook 填 `127.0.0.1` / 内网地址保存不了**：后端盲 SSRF 防护拒绝回环 / 私网地址，提示会显示原因；本机不联网，「一键测通」对公网地址会记一条 FAILED 日志，真实送达留给线上。
- **大厨子页没有 TabBar**：订单详情、菜品编辑、原材料字典、设置、奖励商店是全高页面，左上角「‹」回上一层；手机端「预览食客端」在厨房页快捷区。
- **电脑宽屏和手机是两套骨架**：≥ 960px 走左侧栏（TabBar 被 CSS 隐藏，不是没渲染），< 960px 左侧栏隐藏、走底部 5 Tab；两套用同一份页面代码，只靠 `admin.css` 的媒体查询切换，没有独立的桌面路由。
- **「预览食客端」与「我的 › 今日我来掌勺」不同**：预览会记 `hk_admin_preview` 才出「返回大厨管理后台」细条；食客自己正常切到大厨再切回来不会出细条（以大厨身份进站时标记已清）。
- **邀请码 7 天有效是懒续期的**：`GET /kitchen/invite` 发现已过期会直接换一个新码返回，所以设置页看到「⏳ 日期」很近时刷新一下就会变新码；「重置」是手动立刻作废旧码。
