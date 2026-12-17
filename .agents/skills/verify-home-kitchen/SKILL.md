---
name: verify-home-kitchen
description: 验收「私家小馆 home-kitchen」——双视角点菜微信小程序（原生小程序 TS）+ Node.js/Fastify/Prisma/SQLite 后端。改动落在 server/、miniprogram/、data/catalog.* 或 docs/superpowers 规格上，要证明这个工作树的代码真能起来、没连线上 xiaofan.store 和真微信、接口照规格走时用。照抄本文件的命令就能跑；所有证据进 _tmp/evidence/，不进 Git。
---

# verify-home-kitchen

控制器：`.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh`（macOS 自带 bash 3.2 可跑）。下面写作 `$S`，先执行：

```bash
S=./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh
```

它认**自己所在的工作树**为根（脚本往上三级），所以在本工作树里调用就是验本工作树。证据一律在 `_tmp/evidence/`（已被 `.gitignore` 忽略）。

两种形态，脚本自己看 `server/package.json` 在不在：

| 形态 | 什么时候 | start | doctor | drive |
|---|---|---|---|---|
| 预备 | `server/` 还没合入（现在） | 只初始化证据目录、记 HEAD | 静态门禁 | 只查规格/托管库，接口行全算没走到 |
| 真服务 | `server/package.json` 出现后自动切 | 起真 Fastify（临时库、随机端口） | 加：进程身份、health 200、wal | 加：登录墙、错口令 |

## 启动

全新工作树（刚 `git worktree add` 出来）：

```bash
$S start
```

它做的事，按顺序：

1. 初始化 `_tmp/evidence/`，写 `worktree.identity`（HEAD、`git rev-parse --show-toplevel`）。
2. 预备形态到此为止，退出 0。
3. 真服务形态：`server/node_modules` 不在就 `npm --prefix server install`（日志 `logs/npm-install.log`）；挑一个随机空闲端口；库用 `_tmp/evidence/kitchen-verify.db`（每次 start 删掉重建）。
4. 以这些环境变量起 `npm --prefix server run <verify|start|dev 里第一个存在的>`：`PORT`、`HOST=127.0.0.1`、`NODE_ENV=development`、`DATABASE_URL=file:<临时库>`、`DEV_MOCK_WX_LOGIN=true`、`FAMILY_JOIN_PASSCODE=verify-local-passcode`、`JWT_SECRET=verify-local-…`、`TZ=Asia/Shanghai`；先清掉继承的 `WEBHOOK*`、`*SECRET*`、`DATABASE_URL` 等。**不读 `.env`**（工作树里有 `.env` 的话 doctor 会红）。
5. 轮询 `GET http://127.0.0.1:<PORT>/api/v1/health` 最多 60 秒，到 200 才退出 0；没到 200 就退出 1 并把这次起的进程整组关掉（不会留孤儿），并写 `_tmp/evidence/server.env`（`PORT=`、`PID=`、`PGID=`、`DBFILE=`、`HEAD=`）和 `server.pid`。进程先退出或 60 秒没到 200 → 退出 1，尾巴打 `logs/server.log`。

启动契约（第 1 件 `v1-01` 落 `server/package.json` 时必须满足，否则 `start` 会红给你看）：`dev` 脚本读 `PORT`/`HOST`/`DATABASE_URL`，启动时自己建表/迁移并对这个库开 WAL，`/api/v1/health` 公开可访问。

真能操作的标志：`curl -s http://127.0.0.1:$(sed -n 's/^PORT=//p' _tmp/evidence/server.env)/api/v1/health` 回 `{"ok":true,…}`，并且 `POST /api/v1/auth/join` 用错口令被拒（`drive` 会打）。

能同时起两份：能。每个工作树各自一份，端口随机、库在各自的 `_tmp/evidence/`，互不干扰；靠 `server.env` 认自己的进程。

关：

```bash
$S stop
```

只在 start 之后需要。已经在跑再 `start` 不会重复起，会提示先 `stop`。

小程序侧（只在 `miniprogram/` 合入后）：微信开发者工具导入 `miniprogram/`，`services/api.ts` 的 baseURL 指向上面的 `http://127.0.0.1:<PORT>/api/v1`。口令 `verify-local-passcode`。

## 体检

```bash
$S doctor; echo "退出码 $?"
```

只读，不改任何文件（只往 `_tmp/evidence/` 写）。退出码同时写进 `_tmp/evidence/doctor.verdict`，**照抄进 verdict 的「体检：」一行**。

查什么，一条不对就红（退出 1）：

- **跑的是这个工作树的代码吗**：`server.env` 记的 pid 还活着；它的工作目录在当前工作树内；启动时的 HEAD 等于现在的 HEAD；监听那个端口的进程是这棵进程树的。没有 `server.env`、进程没了、HEAD 变了都红。
- **没连真服务吗**：进程环境里没有 `xiaofan.store` / 微信官方 / 飞书 / Bark / Server酱 地址；没有对外的已建立连接；没开 `data/kitchen.db`；工作树里没有 `.env`；`DEV_ALLOW_SELF_VERIFY` 没开。
- **真调 health**：`GET /api/v1/health` 200、`"ok":true`、临时库 `PRAGMA journal_mode` 是 `wal`。
- **`./scripts/fac-check.sh`** 退出 0（`server/`、`miniprogram/` 在了以后它跑 prisma generate + tsc + vitest + 小程序 typecheck；可能几分钟）。
- **禁区文件没入库**：`git ls-files` 里没有 `.env*`、`data/kitchen.db`、`*.db-wal|shm`、`uploads/`、`_tmp/`。
- **规格/施工计划里的硬词还在**：`FORBIDDEN_SELF_BILL_VERIFY`、`DEV_ALLOW_SELF_VERIFY`、`kitchenId`、`remainingQty > 0`、`IDEMPOTENCY_CONFLICT`。

预备形态下没有进程可查，后四项照跑。每轮明细在 `_tmp/evidence/runs/<时间>-doctor/`（`fac-check.log`、`health.body`、`doctor.log`）。

## 操作

```bash
$S start && $S doctor && $S drive; echo "退出码 $?"; $S stop
```

`drive` 做什么、怎么判断：

1. `GET /api/v1/health` 回包原样留档。
2. **登录墙**：无 token 打 `GET /api/v1/menu`、`/bills`、`/orders`、`/kitchen/status`、`/coins/daily-status`，任一 200 就红（规格 §5.3 都标「登录」）。
3. **错口令**：`POST /api/v1/auth/join` `{"passcode":"wrong-passcode-for-verify"}`，200 或回包带 token 就红。

接口细节以 `docs/superpowers/specs/2026-12-17-home-kitchen-design.md` §5.3 为准；统一协议 `{ ok, data | error:{ code, message } }`。需要登录的接口：先 `POST /auth/wx-login`（开发态按 `code` 换固定测试 openid）再 `POST /auth/join`（口令 `verify-local-passcode`）拿 JWT，手打时把回包存进 `_tmp/evidence/runs/`。要验的功能行照 `features/README.md` → `features/ordering-and-bills.md` 的表逐行走。

命令行里抓手只用稳定的东西：pid（`server.env`）、端口（`server.env`）、路径、回包里的 `code` 字段、`logs/server.log` 里的文字。不用行号、不用窗口坐标。

## 验收纪律（高效、不加戏、直奔用户真能用）

为避免验收沦为 60+ 分钟的低效仿真，所有验收人（初验与复验）必须严格遵守以下 4 条边界（**不靠短时限硬催，而靠精准范围**）：

1. **增量验收，不重跑旧轮几百条**：`doctor` 中的 `./scripts/fac-check.sh` 已自动跑完全部历史 Vitest 集成测试、真 `tsc --noEmit`、共享镜像与打包边界门禁。验收人只需在真服务上实打**本次改动新增或修改的功能点 + 三种不听话用法（空/缺字段、手滑连点、越权/跨厨房）**；复验只聚焦上一轮未过项与本次修复的增量，**严禁手工重跑前几轮已通过的几百条旧接口回归**。
2. **职责去重，验收不做源码变异实验**：修改产品源码做 10–20 组变异测试是作者单测与代码审查的职责。验收人**严禁修改源码做变异实验**，只以黑盒用户视角验证“真服务跑起来后用户能不能正常用”。
3. **禁止原地干等真实定时器**：每小时过期销毁 / 每日播报等定时任务由单测显式传入 `now` 覆盖，验收人**严禁起服原地干等 20+ 分钟等整点定时器跳点**。
4. **无真机不手搓浏览器/HTML 复刻**：本机未安装微信开发者工具时，小程序侧只用轻量逻辑检查（确认 `tsc` 通过、请求 payload 与接口契约一致、无明显白屏/死循环）；**严禁从零手搓 HTML + Chromium 复刻页面与大批量截图**，真机渲染/布局/触摸/拍照体验统一登记进 `must-real.txt`（标 `发版前：`）留到微信开发者工具一次性实机过。

## 证据

都放工作树的 `_tmp/evidence/`（相对路径，不进 Git）：

| 文件 | 谁写 | 内容 |
|---|---|---|
| `worktree.identity` | start | HEAD、toplevel、形态 |
| `server.env`、`server.pid` | start | 端口、进程号、库路径、启动时 HEAD |
| `doctor.verdict`、`doctor.log`、`runs/<时间>-doctor/` | doctor | 体检退出码、每条红的原因、`fac-check.log`、health 回包 |
| `runs/<时间>-drive/` | drive | `http.log`（每个请求的方法、路径、状态码、回包）、`*.body` |
| `logs/server.log`、`logs/start.log`、`logs/npm-install.log`、`logs/curl.err` | start/stop | 服务日志、起停记录 |

手打的场景自己加一行到 `_tmp/evidence/scenarios.md`：动作、回包（token 抹掉）、副作用（比如库里多了一条什么，用 `node -e` + `node:sqlite` 读 `kitchen-verify.db` 看）。

verdict 照 `~/.agents/skills/factory/references/acceptance-verify.md` 写到 `_tmp/evidence/verdict`，第一行只写一个词；**没走到的地图行一条一行**写在「跳过的地图行」下面，照抄 `features/ordering-and-bills.md` 表里的「形态 × 入口」：

```
INCONCLUSIVE
轮次：<照抄任务书的轮次令牌>
体检：0
没过：
跳过的地图行：
- 食客点菜：小程序「点菜」Tab 选菜 → POST /orders（带 Idempotency-Key）
- 小程序双视角：首页/个人页切到「大厨」
```

预备形态下 `drive` 只跑了静态检查，第 4 行起全部要列进跳过。

## 收尾

```bash
$S stop
```

只按 `server.env` 里的 pid/pgid 关，关之前核对它的工作目录确实是本工作树；不按进程名杀。`stop` 退出 1 说明端口上还有别的进程在听，写进报告，别去 kill。不删 `_tmp/evidence/`。start 用的临时库、日志都留着当证据。

## 替身盖不住的

这份 skill 里是假的 / 没有的：

- **微信登录**：`DEV_MOCK_WX_LOGIN=true` 按 `code` 映射固定 openid，没走 `wx.login` → `jscode2session`。真 openid 换取、AppSecret 读法、7 天 JWT 过期后的静默续登没验。
- **推送**：Webhook 地址全清掉，一条通知都没真发。企微/飞书/Bark/Server酱 的格式、失败重试 2 次、`NotificationLog` 没验。
- **小程序界面**：这里只有后端。`custom-tab-bar` 食客 4 Tab / 大厨 5 Tab 的实时切换、内置图标与拍照图的渲染、Canvas 2D 热敏小票图保存相册，全没验。
- **部署**：本机 `npm run dev` + 临时库，不是 Docker/PM2，不是 Nginx HTTPS，不是 `data/kitchen.db` 的长期 WAL 运行。
- **并发与时序**： hourly 销毁任务、临界秒过期、双人同时下单的 `busy_timeout`，单靠手打接口打不出来，要靠 Vitest 集成测试；测试没覆盖就算没验。

改到这些，必须到真机/真环境再验，写进 `must-real.txt`：

| 改到什么 | 谁验 | 在哪、怎么 |
|---|---|---|
| `miniprogram/custom-tab-bar/*`、`PATCH /auth/role` 的回包结构 | 验收人 | 微信开发者工具 + 真机体验版：首页切「大厨」，底部 4 Tab 变 5 Tab；切回食客变回 4 Tab；杀进程重进保持 |
| `server/src/modules/auth/service.ts` 的 `jscode2session` 分支、`WX_APPID/APPSECRET` 读取 | 验收人 + 主幕僚 | 真机体验版首次打开能静默登录；错口令拒入、对口令进默认厨房 |
| `miniprogram/pages/chef/bills/*` 的小票 Canvas | 验收人 | 真机：有欠账时点「生成催账小票图」→ 保存到相册成功，长图不截断、中文不裂 |
| `deploy/nginx.home-kitchen.conf`、`server/src/server.ts` 的监听/HTTPS 相关、Webhook 配置页 | 主幕僚 | AWS + `xiaofan.store`：浏览器开 `https://xiaofan.store/api/v1/health` 200；在小程序里配一个真机器人地址，下一单，群里收到推送 |
| `data/catalog.*` 导入/导出脚本 | 主幕僚 | 线上实例跑 `db:import-catalog`，核对菜单与 Git 里的一致，且没带出私人订单 |
