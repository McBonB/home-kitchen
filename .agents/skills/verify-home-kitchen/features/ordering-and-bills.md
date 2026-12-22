# 点菜 → 接单 → 仓库 → 账单（v1 主流程）

对应规格 §2.1「点菜」、§2.2「接单 / 账单 / 仓库」、§3 支付规则、§5.3「订单与三联动 / 顾客账单 / 仓库」。
**现状（v1-01 合入后）：`server/` 与 `miniprogram/` 已在。** 下表的「接口」行由 `verify-ctl.sh start` + `drive` 走（第 1~3 行）与 `server/tests/auth-tenant.test.ts` 真 SQLite 集成测试走；「小程序」行在微信开发者工具/真机里走。哪行走不通就照实记进 verdict 的「跳过的地图行」，不许改松标准。

v1-03（仓库件）已经盖住的：第 8 行的接口半边——`GET /inventory` 四分区分组、临期置顶、过期批次读时立刻不计入（`inventory-expiry.test.ts`）；小程序「仓库」Tab 的四分区卡片真机渲染仍待验，第 8 行整行不算走完。

v1-01（底座件）已经盖住的：第 1、2、3 行（drive）；第 4 行的 `POST /orders` + `Idempotency-Key`（原单重放 / 他人复用 `409`）——**但初始账单未生成**，第 4 行整行不算走完；第 7 行的状态机 `PENDING → PREPARING（绑 chefId）→ COOKING → SERVED`——**FIFO 扣库与 `InventoryLog` 未做**，整行不算走完；第 13 行（跨厨房读 404、写 404）；`PATCH /auth/role` 来回切换。其余行（5、6、8~12）全部要等后续件。

v1-04（收尾件）已经盖住的（接口半边，均为 Vitest 真 SQLite 集成测试）：第 4 行初始账单生成 + `paymentType` 配额校验 + 超长幂等键 400（`order-triview-notify.test.ts`、`four-pay-bills.test.ts`）；第 5 行加菜/烹饪后拒加菜；第 6 行 `GET /orders/:id/chef-view`（食客 403、已有/缺口精确拆分、过期批次不算可用、调料 LOW 入缺口）；第 7 行接单回填 `creditorChefId`（**FIFO 扣库仍未做，属 v2**）；第 9、10、11、12 行接口半边（含 `403 FORBIDDEN_SELF_BILL_VERIFY`、第三人 `403 FORBIDDEN_ROLE`）；第 13 行跨厨房 404；全链路双人互换 + 双厨房零越权见 `e2e-v1-lifecycle.test.ts`；Webhook 失败重试 2 次落库不阻塞见 `order-triview-notify.test.ts`。小程序页面半边（点菜领币胶囊、订单时间轴、大厨三联动详情页、账单双视角、设置页）**尚未实现/待验**，涉及的小程序行不算走完。

**mp-21 合规收紧（小程序侧）：** 食客端 3 Tab「点菜 · 订单 · 我的」、大厨端 5 Tab；下单 / 改判 / 入库弹窗**无备注框**（提交体不带 `note` / `itemNote` / `remark`），买菜页**无「手加」杂项**，接单台**无营业牌手写框**（不带 `chefStatusNote`）。H5 与后端接口照旧，下表接口标准不变；小程序行按 `v5-mp-compliance.md` 第 5~11 行走。

## 子功能

| # | 形态 × 入口 | 怎么判断成了 |
|---|---|---|
| 1 | 后端起得来：`verify-ctl.sh start` → `GET /api/v1/health` | 200，`{ ok: true, … }`，临时库 `journal_mode = wal` |
| 2 | 登录墙：无 token 打 `GET /menu`、`/bills`、`/orders`、`/kitchen/status`、`/coins/daily-status` | 都不是 200，回包 `{ ok:false, error:{ code:'UNAUTHORIZED', … } }` |
| 3 | 入驻门：`POST /auth/join` 带错口令 | 不是 200，回包里没有 token |
| 4 | 食客点菜：小程序「点菜」Tab 选菜 → `POST /orders`（带 `Idempotency-Key`） | 订单 `待接单`；同一幂等键重发不产生第二单（重复 → `409 IDEMPOTENCY_CONFLICT` 或原单）；按允许支付方式生成初始账单 |
| 5 | 烹饪前加菜：`POST /orders/:id/items` | 只在进入「烹饪中」前成功；之后被拒 |
| 6 | 大厨接单台：小程序「接单」Tab 点订单 → `GET /orders/:id/chef-view` | 一屏有：备注 + 菜谱步骤 + 「✅ 仓库已有 / 🛒 缺口需买」+ 本单账单；食客视角调它 → `403 FORBIDDEN_ROLE` |
| 7 | 推进状态：`PATCH /orders/:id/status`（接单 → 备菜中 → 烹饪中 → 已开饭） | 接单时绑定 `creditorChefId`；仓库可用库存只算 `status='ACTIVE' AND remainingQty>0 AND expiresAt>NOW()`；盘差时扣到 0 止损并写 `InventoryLog`，不阻断 |
| 8 | 仓库：小程序「仓库」Tab 手工入库 `POST /inventory/batches` | 四个分区卡片；临期置顶；过期批次立刻不显示 |
| 9 | 支付方式配额：小程序「厨房」Tab 给成员分配 → `PATCH /chef/members/:userId/payment-methods` | 食客下单只能用被开放的 `COIN/HUG/KISS/SLEEP` |
| 10 | 大厨改判本单账单：`PATCH /orders/:id/bill` | 金币自动退补；余额不够 → `400 INSUFFICIENT_COINS` |
| 11 | 顾客账单：小程序「账单」Tab → `GET /bills?view=receivable` / `view=payable` | 「TA 欠我的」可勾选，「我欠 TA 的」只读；换算基数 `1 HUG=1、1 KISS=3、1 SLEEP=9` |
| 12 | 核销：`PATCH /bills/:id/status` `PENDING ↔ COMPLETED` | 只有 `operatorId === bill.creditorChefId && operatorId !== bill.dinerId` 能勾；自己勾自己欠的 → `403 FORBIDDEN_SELF_BILL_VERIFY` |
| 13 | 跨厨房：另一个 `kitchenId` 的 token 打上面任何带 id 的接口 | `403/404`，读不到也写不进 |
| 14 | 小程序双视角：首页/个人页切到「大厨」 | 底部 `custom-tab-bar` 从 4 Tab 实时变 5 Tab（真机/开发者工具，替身盖不住，见 SKILL.md） |

## 怎么到这里

- 后端：在工作树根目录 `./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh start`，然后 `drive`。端口在 `_tmp/evidence/server.env` 的 `PORT=`。
- 小程序：微信开发者工具导入 `miniprogram/`（`project.config.json` 在 `miniprogram/`，TypeScript 由开发者工具编译），（**mp-21 起入驻页的「接口地址」修改框已移除**，`services/api.ts` 固定 `https://xiaofan.store/api/v1`；要在小程序里打本地服务，只在开发者工具里临时改 `services/api.ts` 的 `getBaseUrl()` 且**不提交**，或改用 H5 / 直接手打接口）；「家庭口令」输入 `verify-local-passcode`，选食客/大厨身份进馆（`start` 写进环境的 `FAMILY_JOIN_PASSCODE`；微信登录走 `DEV_MOCK_WX_LOGIN=true`，不连真微信）。
- 拿 token 手打：`POST /auth/wx-login {"code":"任意串"}` → 未入驻回 `preToken`；`POST /auth/join` 带 `Authorization: Bearer <preToken>` 与 `{"passcode":"verify-local-passcode","role":"CHEF|DINER"}` → `token`。已入驻用户再打 `wx-login` 直接回 `token`。

## 怎么操作

```bash
S=./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh
$S start            # 等 health 200；PORT 在 _tmp/evidence/server.env
$S doctor           # 体检；退出码写进 _tmp/evidence/doctor.verdict
$S drive            # 第 1~3 行：health、登录墙、错口令；回包在 _tmp/evidence/runs/<时间>-drive/
$S stop
```

第 4~13 行现在只能靠两样东西，走一行记一行（v1-01 的 `auth-tenant.test.ts` 已覆盖的见上文「已经盖住的」）：

- `npm --prefix server run check` 里的 Vitest 真 SQLite 集成测试（`./scripts/fac-check.sh` 会跑，日志在 `_tmp/evidence/runs/<时间>-doctor/fac-check.log`）。测试没覆盖的行**不算走到**，写进「跳过的地图行」。
- 手打接口：拿 token 的办法只有开发态 `POST /auth/wx-login`（`code` 映射固定测试 openid）→ `POST /auth/join`（对口令）。拿到 token 后照规格 §5.3 逐行打，回包存进 `_tmp/evidence/runs/`。

## 容易看错的地方

- 进程在 ≠ 能用。`start` 轮询到 `health` 200 才算；60 秒没到就退出非 0。
- `doctor` 退出 0 只说明：跑的是这个工作树的代码、没连真服务、门禁过。**不等于功能验过**。
- 跑的是别的目录的代码：`doctor` 查 pid 的工作目录和启动时的 HEAD；用了别的工作树或启动后又提交过，都会红。
- 工作树里有 `server/.env` 或 `.env`：dotenv 会把它读进「隔离」进程，可能连真库。`doctor` 见到就红；挪走，别打开看。
- `DEV_ALLOW_SELF_VERIFY=true` 时第 12 行的自销账会被放行——那是本地联调开关，验收环境里 `doctor` 见到就红。
- 库存「有」≠ 可用：过期或 `remainingQty=0` 的批次在接单台必须出现在「缺口」而不是「已有」。
- 金币账单不参与 3:1 换算；别拿金币单去合成。
- `GET /bills` 是双视角同一个接口，靠 `view` 区分；只看一个 `view` 不算第 11 行走完。
