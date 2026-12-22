# 微信小程序个人主体 2.1 纯工具合规改造与防豆腐块门禁（v5.1）

对应审核驳回（2026-12-22）：「存在个人主体小程序未开放的服务类目……涉及用户自行生成内容（文字、图片、音）的记录、分享，属社交-笔记范畴」。
服务类目改为「工具 - 备忘录 / 效率 / 信息查询」。菜单 / 菜谱 / 食材字典 / 打卡 / 许愿 / 传图 / 小票一律由既有 H5 网页版承担，小程序端**彻底删干净**（不做「按开关隐藏」的绕审逻辑）。
**现状（mp-21 落地后）：** 自动化门禁 `scripts/check-mp-compliance.mjs`（10 项，`server/tests/mp-compliance-guards.test.ts` 在 Vitest 里真跑一遍）接进 `./scripts/fac-check.sh`；小程序 `tsc --noEmit` 0 错；真机 / 审核机渲染待提审后看。

## 子功能

| # | 形态 × 入口 | 怎么判断成了 |
|---|---|---|
| 1 | 合规门禁 `node scripts/check-mp-compliance.mjs`（已接 `./scripts/fac-check.sh` miniprogram 块） | 10 项全 `✓`、退出 0：① 0 媒体采集 / 上传 API（`chooseMedia` / `uploadFile` / `startRecord` …）；② 0 图片分享 / 转发（`showShareImageMenu` / `saveImageToPhotosAlbum` / `onShareAppMessage` / `open-type="share"`）；③ 0 `<textarea>`；④ 0 `wx.showModal` 带 `editable`；⑤ `<input>` 按真实属性名精确判定：只许独立的 `password` 属性（值不是 `false` / `{{false}}` / `0` / `""`）或 `type="number"` / `"digit"` / `"password"` / `"safe-password"`，`placeholder="password"` / `name="password"` **不算**；⑥ `.wxml` / `.ts` / `.js` / `.json` 0 处 non-BMP / ZWJ / 变体选择符与高风险符号（`miniprogram/shared/` 是 `shared/` 的字节级镜像，只查硬性项）；⑦ `.wxml` 0 处 `http://` / `https://` / `xiaofan.store` / 「网页版」导流；⑧ `.wxml` 0 处反引号；⑨ `app.json` `pages` / `tabBar.list` / `usingComponents`（绝对路径按小程序根、相对路径按当前 JSON 目录解析，解析后必须仍在 `miniprogram/` 内） / 代码内 `url: '/pages/…'`（`.ts` 与 `.js`）全部对应真实文件，`pages/` 下无未登记页面；⑩ `miniprogram/**/*.wxml` 成对标签（`view` / `block` / `scroll-view` / `button` / `text` / `picker` / `template` …）开闭栈平衡，0 未闭合 / 0 多余闭合 |
| 2 | 门禁真能拦：往任一 `.wxml` 塞一个 `<textarea>` 或 `🏠`、往 `.ts` 塞 `wx.uploadFile(`、删掉一个已登记页面的 `.wxml` | 对应项打 `✗` 并列出 `文件:行  片段`，脚本退出 1（`fac-check.sh` 随之 `set -e` 中止）；撤掉后恢复 10/10；往任一 `.wxml` 删掉一个 `</view>` 或在 `pages/*/index.json` 的标题里塞 `🎁` → 第 ⑩ / ⑥ 项 `✗` |
| 2b | 门禁 3 处曾漏检的反例（`mp-compliance-guards.test.ts` 在 `os.tmpdir()` 隔离沙箱里真跑，不污染工作树）：`<input type="text" placeholder="password" />` / `password="false"`；新增 `utils/leak.js` 写 `wx.uploadFile`；`usingComponents` 指向不存在的相对路径或 `../` 越界 | 每个反例退出 1，且**只有**对应那一项打 `✗`（第 ⑤ / ① / ⑨ 项）；撤掉注入后沙箱 10/10 |
| 3 | 路由与底部导航 `miniprogram/app.json` + `custom-tab-bar/` | `pages` 14 项、无 `diner/review` / `diner/wish` / `chef/dish-edit` / `chef/ingredient-manage`；`tabBar.list` 4 项（`diner/menu` / `diner/order` / `diner/mine` / `chef/orders`）；食客端 3 Tab「点菜 · 订单 · 我的」、大厨端 5 Tab「接单 · 账单 · 仓库 · 买菜 · 厨房」，Tab 图标是圆底单字（菜 / 单 / 我 / 接 / 账 / 库 / 买 / 厨），无任何 Emoji |
| 4 | 登录入驻页 `pages/onboarding/index` | 顶部 logo 是本地矢量图 `/assets/brand-logo.svg`（暖橘色带盖小锅，`<image>` 引入）；身份选择是纯文字「食客」「大厨」；**没有**「接口地址（本地联调可改）」卡片；页面唯一 `<input>` 是 `password` 口令框；`services/api.ts` 的 `getBaseUrl()` 固定回 `https://xiaofan.store/api/v1`，无 `setBaseUrl`、无本地覆盖读取 |
| 5 | 食客点菜 `pages/diner/menu`（`GET /api/v1/menu`、`POST /api/v1/orders`） | 无「许愿池」按钮；选菜弹窗只有份数步进器 + 预设口味标签多选（无单菜备注框）；结算弹窗只有餐次选择 + 支付方式选择（无整单备注框），提交体不带 `note` / `itemNote`；营业牌、急救区、每日领币、盲盒入口照旧 |
| 6 | 食客「我的」`pages/diner/mine` | 昵称只读展示（无「改昵称」入口与弹窗）；领金币、只读「我的心意」（mp-23：原「我的账单（只读）」，明细前缀「送给：」，备注经 `fmtBillRemark` 英文枚举转中文）、金币流水、「金币预支」提示、奖励商店入口、「今日我来掌勺」切换大厨按钮只有 1 个、WXML 标签闭合；支付徽字是「币 / 抱 / 亲 / 睡」（`services/fmt.ts` 的 `PAYMENT_EMOJI`），不再用 Emoji |
| 7 | 大厨接单台 `pages/chef/orders`（`PATCH /api/v1/kitchen/chef-status`、`GET /api/v1/orders/:id/chef-view`、`GET /api/v1/shopping-list`、`POST /api/v1/shopping-list/checkout`、`POST /api/v1/orders/:id/items`、`PATCH /api/v1/orders/:id/status`） | **mp-22**「当前该干嘛」一站式工作台：顶部紧凑营业牌三态（火力全开 / 有点累 / 罢工甩锅）一键切换即保存，无「给食客的一句话」输入框，提交体不带 `chefStatusNote`；无「待接招许愿」卡片、无「温柔退回」弹窗。主工作区自动锁定进行中订单（`COOKING` > `PREPARING` > `PENDING`，多单时顶部横向胶囊可切换），**阶段 1 待接单**：食客 / 菜品封面 / 份数 / 口味 / 本单心意 + 主按钮「接单 · 去备料」+「完整详情 ›」；**阶段 2 采购备料**：待买清单（买菜清单净缺口 + 缺货调料 ∪ 本单缺口，`<ingredient-badge size="64">`），每项「已采购」按缺口量 / 默认保质期单项入库（`buyLock` 防连点），多项时「全部已采购（N 项）」一次入库，清单为空显示暖绿横幅「食材都齐啦，随时可以开始做菜」；「＋ 临时加道菜」弹层从在售菜品用 `− / ＋` 步进器 + 预设口味标签多选（0 自由文本），提交 `v104.addOrderItems(activeId, items)`；主按钮「买齐了 · 开始做菜」直接推进 `COOKING` **不弹实耗确认**；**阶段 3 制作**：进度卡「正在制作 · 已完成 X / Y 项」+ 进度条，每道菜一张卡（`<dish-cover width="88" height="88">` + 备料长条待办（圆勾选框 + `<ingredient-badge size="48">`）+ 垂直步骤长条待办（圆序号 1 / 2 / 3 → 勾后 ✓，「第一步 / 第二步…」+ 步骤图）），勾选态按 `wx.setStorageSync('hk_cook_checks_' + orderId, keys)` 持久化、上菜后清理；全勾完提示「全部步骤已完成，可以上菜啦」，主按钮「制作完毕 · 上菜！」；**阶段 4**：先弹暖心表扬弹窗（暖橙渐变徽章「大厨满分」+ 随机夸夸语 + 本顿菜品），有可扣配料时「去确认食材消耗」+「暂不扣库存，直接上菜」，否则「开饭啦」；底部「全部订单」列表默认收起，展开后待接单 / 进行中 / 已完成三段照旧。页面 `index.json` 注册 `dish-cover` / `ingredient-badge`，WXML 不放 `<hk-tab-bar>`，弹层 `.mask` `z-index: 200` |
| 7b | 实耗确认弹窗（首页工作台与订单详情同款） | 标题「确认本次食材消耗」，每行 `<ingredient-badge size="56">` + 仓库可用 / 计划 + `−` / `<input type="digit">` / `＋` 微调（步长按计划量量级：100 以上 50、10 以上 10、1 以上 1、零头 0.1）+ 单位 +「跳过 / 恢复」；**底部严格两行**：第 1 行主按钮独占整行（`width: 100%; height: 88rpx; border-radius: 20rpx`）「确认消耗 · 开饭啦」，第 2 行两个轻按钮平分（`76rpx` / `18rpx` / `26rpx`）「返回」（回到表扬弹窗）/「全部跳过 / 全部恢复」；确认调 `v2.updateOrderStatusWithDeduction(id, 'SERVED', consumptions)`（跳过 = `qty: 0`），Toast「开饭啦，库存已更新」，非法数字 Toast 点名「「××」实耗要填 0 到 99999 之间的数」不发请求；旧的 3 个 `border-radius: 999rpx` 按钮挤同一行的 `.sheet-actions` 已删 |
| 8 | 大厨订单详情 `pages/chef/order-detail` | **mp-23**：`onLoad` 收 `id`（URL 解码）后 `onShow` 自动拉 `v2.chefViewV2`，缺 `id` 立刻收起「加载中」不再卡死；非法转义的坏深链（如 `%E0%A4%A`）不发请求、Toast「订单链接无效」；`refresh()` 有实例级在途锁（`onShow` / 下拉重叠不并发双 GET），已加载过后的 `onShow` 走静默刷新不闪整页「加载中…」；`tasteTags` / `steps` / `ingredients` 缺失有 `?? []` 兜底；「本单心意」行显示「大厨 ××」、备注经 `fmtBillRemark` 中文化；「改判支付」弹窗 = 支付方式选择 + 纯数字 `<input type="number">` 数量，无备注 `<textarea>`，`PATCH /api/v1/orders/:id/bill` 不带 `remark`；菜谱查看、仓库对照、状态推进照旧；**mp-22**：实耗确认后移到 **`SERVED`**——`PENDING → PREPARING`「接单 · 开始备菜」、`PREPARING → COOKING`「开始做菜 · 烹饪中」都直接推进不弹扣库，`COOKING → SERVED`「制作完毕 · 上菜」先弹暖心表扬弹窗，再选「去确认食材消耗」（同款两行按钮 + `− / ＋` 微调）或「暂不扣库存，直接上菜」（`v104.updateOrderStatus(id, 'SERVED')`）；`<input type="digit">` 纯数字照旧 |
| 9 | 大厨心意账单 `pages/chef/bills`（`GET /api/v1/bills`、`POST /api/v1/bills/convert`） | **mp-23 温暖文案**：导航栏「心意账单」；双视角 Tab「TA 的心意」/「我的心意」；汇总卡「待收下的心意 / 待送出的心意 · 待收下汇总」；3:1 合成区「换个心意（3 : 1，总额不变）」按钮「拥抱 3 → 亲吻 1」「亲吻 3 → 哄睡 1」；明细前缀「来自 / 送给」，备注经 `services/fmt.ts` 的 `fmtBillRemark` 把 `SLEEP / KISS / HUG / COIN` 转中文；状态 `待收下 / 已收下 / 已换算 / 已取消`，按钮「收下 / 已收下」，ActionSheet「收下一部分（共 N 个）」，Toast「已收下 / 已取消收下 / 已收下 N 个」；接口契约、防连点锁、「我的心意」只读、防自销账（后端 403）全部不变；全页面 0 处「欠我 / 我欠 / 欠账 / 核销 / 收账」；服务端动态文案（备注 `原单 3 亲吻，部分核销 1`、锁定提示 `…才可合成/拆分/部分核销账单`）在 `page.data.items` 里经 `fmtWarmCopy` 暖化成「收下一部分 / 收下一部分心意」，不再透传冷词；**没有**「生成催账小票」按钮、小票预览弹窗与 `<canvas>` |
| 10 | 大厨仓库 `pages/chef/warehouse`（`POST /api/v1/inventory/batches`） | **mp-23**：`index.json` 注册 `ingredient-badge`，食材卡（`size="88"`）与出入库日志（`size="64"`）都用 `<ingredient-badge image-url icon-key storage-zone>`：实拍图 → 72 套内置 SVG → 分区兜底图，不再用首字占位 `.thumb-ph`；入库弹窗 = 选食材 + 纯数字数量 / 保质天数（无备注框，提交体不带 `note`）；盘点弹窗 = 纯数字余量 + 报废开关（无备注框）；临期无关联菜品提示是静态纯文本「这份食材快到期了，请尽快安排食用」，不可点、不跳转 |
| 11 | 大厨买菜 `pages/chef/shopping`（`POST /api/v1/shopping-list/checkout`） | 无「＋ 手加」按钮与手加杂项弹窗；净缺口每项是纯数字实买量 / 保质天数、调料补货勾选、清单里已有杂项的勾选 / 删除、「采购完成 · 一键入库」照旧 |
| 12 | 大厨厨房 `pages/chef/kitchen`（`PATCH /api/v1/dishes/:id` 上架、`DELETE /api/v1/dishes/:id` 下架） | 菜品列表「在售 / 已下架」筛选 + 一键上架 / 下架；分类是只读汇总（无加分类 / 改名 / 删除，无 `wx.showModal({ editable: true })`）；无「新增菜品」「原材料字典」入口；保留「奖励商店」「小馆设置」「切回食客视角」；页面文案无任何外部网址 |
| 13 | 大厨奖励商店 `pages/chef/rewards`（`PATCH /api/v1/rewards/redemptions/:id/verify`） | **mp-23**：「待兑现卡包」「确认兑现」（兑现中…）+ 已兑现记录（兑现人）；「特权券列表」只看 + 上架 / 下架开关；无「＋ 新增」「编辑」按钮与弹窗 |
| 14 | 大厨小馆设置 `pages/chef/settings`（`PATCH /api/v1/kitchen/settings/coin-debt`、`PATCH /api/v1/kitchen/settings/v2`） | 成员支付方式多选、「金币预支」开关、冰箱急救区特惠单选、每日临期播报时间选择器；**没有**「新订单推送到哪」Webhook 文本框与保存 / 测试逻辑 |
| 15 | 工程 | `npm --prefix miniprogram run typecheck` 0 错；`node scripts/sync-shared.mjs --check --bundle` 0 越界 / 缺失；`./scripts/fac-check.sh` 退出 0 |

## 怎么到这里

- 门禁：仓库根 `./scripts/fac-check.sh`，或单跑 `node scripts/check-mp-compliance.mjs`；负向反例由 `npm --prefix server run test -- tests/mp-compliance-guards.test.ts` 走。
- 小程序：微信开发者工具导入 `miniprogram/`（接口地址固定生产域名，页面内不再提供修改入口），冷启动落 `pages/onboarding/index`，输入家庭口令 → 选「食客」或「大厨」→「进馆」。

## 怎么操作

```bash
node scripts/check-mp-compliance.mjs                    # 第 1 行：10/10 项全部通过
npm --prefix miniprogram run typecheck                  # 第 15 行
node scripts/sync-shared.mjs --check --bundle           # 第 15 行
./.agents/skills/verify-home-kitchen/scripts/verify-check.sh
./scripts/fac-check.sh
```

1. **门禁真拦（第 2 行）**：临时在 `miniprogram/pages/diner/mine/index.wxml` 末尾加一行 `<textarea />` 再跑门禁 → 第 ③ 项 `✗`、退出 1；换成 `🏠` 或把 `pages/diner/mine/index.json` 标题改成 `我的 🎁` → 第 ⑥ 项 `✗` 并打出 `U+1F3E0` / `U+1F381`；删掉末尾的 `</view>` → 第 ⑩ 项 `✗`「`<view>` 没有闭合」；把 `miniprogram/pages/diner/mine/index.wxml` 改名 → 第 ⑨ 项 `✗`「缺 .ts / .wxml」。改回后 10/10。
2. **登录页（第 4 行）**：开发者工具打开 `pages/onboarding/index`，截图里 logo 是橘色小锅、两个身份是纯文字、口令框下方直接是「进馆」按钮，没有「接口地址」卡片；`grep -n setBaseUrl miniprogram/services/api.ts` 无结果。
3. **食客端（第 3、5、6 行）**：底部只有「点菜 · 订单 · 我的」三个圆字徽；点菜页顶部无「许愿池」；点一道菜 → 弹窗只有份数「− 1 ＋」与口味标签；「去结算」→ 弹窗只有餐次与支付方式。下单后后端这条订单 `note` 为 `null`、`items[].itemNote` 为 `null`。「我的」页点昵称无反应。
4. **大厨端（第 7~14 行）**：接单台点三个营业牌状态即时 Toast「营业牌已更新」，下方没有输入框、没有许愿卡；从接单台点进订单详情立刻加载出三联动详情（不再卡「加载中」），仓库食材卡与出入库日志都显示 SVG 图标；接单台主工作区按「待接单 → 采购备料（已采购 / 全部已采购 / 临时加道菜 / 买齐了开始做菜）→ 制作待办（勾配料与步骤、进度条）→ 制作完毕（夸夸弹窗 → 去确认食材消耗 / 暂不扣库存直接上菜）」流转，实耗弹窗底部是「单行主按钮 + 下方两个轻按钮」两行，没有 3 个椭圆按钮挤一行；账单页 Tab 是「TA 的心意 / 我的心意」，全小程序搜不到「TA 欠我的 / 我欠 TA 的 / 欠账 / 核销 / 收账」和 `SLEEP` / `KISS` 英文备注；订单详情「改判支付」→ 只选方式 + 填数量；账单页没有小票按钮、页面底部无 `<canvas>`；仓库「手工入库」「盘点」弹窗都没有备注框，临期提示点不动；买菜页没有「＋ 手加」；厨房页只有上架 / 下架与三张只读卡，分类行没有「改名 / 删除」；奖励商店只有「确认兑现」与上下架；小馆设置没有 Webhook 卡。
5. **全量字符（第 1 行 ⑥）**：`grep -rnP "[\x{10000}-\x{10FFFF}]|\x{200D}" miniprogram --include=*.wxml --include=*.ts --include=*.json`（`miniprogram/shared/` 镜像除外）无命中。

## 容易看错的地方

- **不是「藏起来」是「删干净」**：小程序里没有任何按角色 / 开关显示 UGC 入口的分支；相关页面目录、`receipt-canvas.ts`、`api.ts` 里的上传 / 许愿 / 打卡 / 分类增改（含 `categories` / `updateCategory`）/ 菜品详情读取（`dish`）/ 改昵称 / Webhook 封装都已物理删除。这些能力在 H5 网页版照旧。
- **`api.ts` 里仍有 `https://xiaofan.store/api/v1`**：那是请求基址常量，门禁第 ⑦ 项只查 `.wxml` 文案，不查 `.ts` 常量；页面上没有任何引导去这个网址的文字。
- **「备注」字段后端仍在，只是小程序不再提供输入口**：下单 / 入库 / 改判接口的 `note` / `remark` / `itemNote` 由 H5 写入的历史数据照常只读展示（如订单卡「整单备注」），小程序新提交的一律不带。
- **`rewards.setActive` / `api.updateDish` 仍是 `PATCH`**：小程序只用它们切 `isActive`（上下架 / 上架下架），不带标题、描述、菜谱等自由文本；别把「还有 PATCH」误读成「还能编辑」。
- **`miniprogram/shared/` 不在小程序侧单改**：它是 `shared/*.ts` 的字节级镜像（`sync-shared --check` 锁死），门禁对它只查 non-BMP / ZWJ 硬性项；注释里一枚 BMP 的「≥」不构成豆腐块风险。
- **圆字徽不是 Emoji**：`custom-tab-bar` 的图标是普通汉字 + CSS 圆底，`index.wxss` 里 `.icon` 固定 `48rpx` 圆；换图标请改汉字，不要再放 Emoji。
- **账单备注的英文枚举是后端历史数据**：`下单折算：1 SLEEP × 1 → 3 KISS` 由 H5 / 换算写入，小程序只在展示层用 `fmtBillRemark` 转成「1 哄睡 × 1 → 3 亲吻」，不改接口、不改数据。
- **后端动态文案里的冷词只在小程序展示 / Toast 边界暖化**：`server/src` 仍会产出「部分核销」「特权券已核销过啦」这类文案（后端与 H5 口径不变）；小程序侧由 `services/fmt.ts` 的 `fmtWarmCopy` 统一换算——账单备注（三处 `fmtBillRemark`）、账单页 `convertLockedReason`、`services/api.ts` 的统一错误 Toast（同时给空消息兜底 `请求失败（状态码）`，不弹空标题）。`fmt.ts` 源码里出现这些词是换算表本身，不算残留。
- **实耗确认不再在开火前弹**：`PREPARING → COOKING` 不碰库存；只有推到 `SERVED` 且本单还有可扣批次配料（`plannedConsumptions` 非空、未扣过库）时才在表扬弹窗后给「去确认食材消耗」；「暂不扣库存，直接上菜」走的 `PATCH /api/v1/orders/:id/status` 不带 `deductInventory`，这单之后不会再扣。
- **首页待买清单是厨房级的**：`GET /api/v1/shopping-list` 覆盖全厨房缺口，不只当前这单；在首页点「已采购」入库的是清单缺口量 + 默认保质期，与「买菜」页一键入库同一接口。
- **制作待办的勾选态只存本机**：`hk_cook_checks_<orderId>` 换设备 / 清缓存会丢，上菜或该单不再进行中时自动清掉；它只是做饭时的打勾备忘，不进后端。
- **审核机没有彩色 Emoji 字体**：任何 `U+10000` 以上、带 `U+200D` 的字符在安卓审核机都是方框 `□`；「⏱ 🥬 📖」这类看起来很常见的也算。安全符号只有 `· › ‹ ✓ × ＋ − ● ▲ ▼ → ⋯`。
