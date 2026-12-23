# 项目杂草与低级债台账（home-kitchen）

> 最近巡园：2026-12-23（`garden-sweep-1223-1255`）

## 已登记待清低级债（不阻断当前上线，后续迭代择机清）

| ID | 模块 | 位置 | 现象与改法 | 来源 | 状态 |
|---|---|---|---|---|---|
| W1 | 前端菜品编辑 | `web/src/pages/chef/DishEdit.tsx:98-100` | 原地许愿回写失败后仍会触发一次自动回读，若用户在回读/断网重试在途继续改字会被覆盖并清 `dirty`。改法：仅首次进页命中缓存时回读（`initialSavedDishId`），原地失败不触发回读 | `v4-02` r4 审查（低）/ 验收仲裁 | 待清 |
| W2 | 前端地图文案 | `.agents/skills/verify-home-kitchen/features/v4-web-pwa.md` | 第 24/36 行仍写 `sessionStorage`（代码已改为 `localStorage`），第 31/56/66/68/72 行「小程序改昵称 / 哄睡 / 25 表」待与 `2c3a1d1` 及 v5 同步 | `v4-02` r4 审查 / `garden-sweep-1221-2021` | 待清 |
| W3 | 前端报错屏蔽 | `web/src/components/Toast.tsx` | 通用大写变量名正则也会命中枚举/文件名（如 `IMG_2024.JPG`），可收窄为明确配置前缀 | `v4-02` r4 审查（低） | 待清 |
| W4 | 前端单测覆盖 | `web/` + `scripts/fac-check.sh` | 当前 `fac-check.sh` 对 `web/` 只跑 `tsc --noEmit` + `vite build`，后续补最小 Vitest 护栏（如 `DishEdit` 恢复与 `Toast` 过滤） | 巡园建议 | 待清 |
| W5 | 后端既有小债 | `server/src/modules/ingredient/routes.ts:11` / `wish/service.ts:69` | ① 食客 token 可读 `GET /ingredients`（只读字典，无敏感信息，后续可按需收紧）；② `resolveWish` 重复回写回 400（后续可对同 `convertedDishId` 幂等）；③ 批量入库回 200 而非 201 | `v1`~`v4` 巡园汇总 | 待清 |
| W6 | 小程序门禁 | `scripts/fac-check.sh` | 增加 `.wxml` 禁止反引号检查，避免再出现 `2ec73a9` 类真机编译报错 | 巡园建议 | 已清（mp-21：并入 `scripts/check-mp-compliance.mjs` 第 8 项，随 `fac-check.sh` 跑） |
| W7 | 目录导出隐私门禁 | `server/src/lib/catalog.ts:45` / `catalog-sync.ts:44` | 私人表校验清单补 `Restaurant/RestaurantDish/DiningOutRecord`，注释表数 22 → 25 | `v5-01` 审查 / `garden-sweep-1221-2021` | 已清（`v5-02` `2c975d0`） |
| W8 | 冰箱待整理边界与时间简化 | `server/src/modules/inventory/fridge.ts:66` / `server/src/lib/time.ts:38` / `server/src/app.ts:47` | ① `fridgeStatus` 待整理列表可加合理上限；② 坏 JSON 请求体统一 400（现仍回 500）；③ `parseDateKey` 去掉多余的双重 `toShanghaiWall` 偏移 | `garden-sweep-1221-2021` / `garden-sweep-1222-1607` | 待清 |
| W9 | 测试缺口 | `server/tests/v5-dining-out.test.ts:239` | 标题写「删餐厅级联」但只打了 3 个 404，需补同厨房删店成功与级联断言 | `garden-sweep-1222-1607` | 待清 |
| W10 | 暖化文案细节 | `miniprogram/services/fmt.ts:19` | 「接单的收账大厨」被替换成「接单的接单大厨」，在前面补一条长词规则 `接单的收账大厨 → 接单大厨` | `garden-sweep-1222-1607` | 已清（`mp-22` `55d3260`） |
| W11 | 工作树卫生与 CHANGELOG | `.gitignore` / `CHANGELOG.md` | 补记 #16/#17/`590c073`/v6 至 `CHANGELOG.md`，并将微信开发者工具生成的本地临时文件（`info/`、`project.private.config.json` 等）纳入 `.gitignore` | `garden-sweep-1222-1607` / `garden-sweep-1223-1255` | 待清 |
| W12 | 功能地图与验收基建补课 | `.agents/skills/verify-home-kitchen/` | ① 在 `v6-02` 同步补齐 v6 五接口与小程序入驻/邀请地图行；② 顺手补 `v5-mp-compliance.md:48` `--include=*.js`、`features/README.md:10`、`v4-web-pwa.md` 表数与小程序验收替身模板；③ `590c073` UI 精修已由主幕僚在真开发者工具 14 页全量截图复核并随 `v6-02` 一并复验 | `garden-sweep-1223-1255` | 排入 v6-02 / 后续园丁 |

## 过程打分抓到的
| 怎样能避免 | 出现记录 | 当前拦法 | 状态 |
|---|---|---|---|
| 过程差评·要求：pump 机检 stdout 非空行数，超过任务书「报告（N 行以内）」即退回 | v1-02（pi）2026-12-17：4 处都做了、4 次分提交、F1–F3 都过（git log 1bf12a5..305b8fc：4cdb53b / 6be92aa / fccd37d / 305b8fc，diff 8 文件没碰 v1-03）；但任务书写「报告（3 行以内）」，stdout 实际 7 个非空行；「仅做以下 4 处」之外新建 server/tests/miniprogram-page-guards.test.ts（188 行）并改了 kitchen/index.wxml，两处都在报告里写了 | 无 | 待拔根 |
| 过程差评·要求：pump 机检 stdout 非空行数超过「报告（N 行以内）」即退回；任务书要的「总测试数」让 form check 的输出末尾自己带 | v6-01（pi）2026-12-23：F1 照单修了（c6567e0：join() 走用户锁 + 事务、已是成员只更新、不是成员先查上限再建、P2002 转更新；场景 8 加 1 条回归；diff 只 2 个文件 66 增 14 删；A1–A3 三条都是 form check 机记，退出 0）；但任务书写「报告（5 行以内）……判据 A1–A3 结果与总测试数」，stdout 实际 9 个非空行，A2 只写 all checks passed 没给总测试数（验收方数出 300/300） | 无 | 待拔根 |
| 过程差评·要求：派工预置一条离线全新检出命令（clone 到临时目录再跑 fac-check）并要求 form check 机记；跑不了交 ENV/BLOCKED，不能用干净树替代 | v3-02（pi）2026-12-18：stdout「全新检出跑全量：本树在全部提交后、干净状态下跑了完整 fac-check，没有另开第二份检出」，任务书常设规则第 3 行要求全新检出跑全量；A1–A3、后端 4 文件、打卡页、测试、地图都做了，越界的 shared/constants.ts 2 个错误码已披露 | 无 | 待拔根 |
| 过程差评·要求：pump 机检 stdout 非空行数，超过任务书「报告（N 行以内）」即退回；或任务书把「如实说明」单列一栏不计行数，免得为了压行数删掉该说的话 | v5-03（pi）2026-12-21：两处中项、A1–A4 都做完，result.json 4 条机记齐全；但任务书写「报告（5 行以内）」，stdout 实际 13 个非空行（1582 字节）；「只修 2 处，别的不动」之外还把状态变量 date 改名 visitDate（已披露，任务书改法片段本身就写 visitDate） | 无 | 待拔根 |
| 过程差评·要求：同 v3-02：派工预置离线全新检出命令并机记；跑不了交 ENV/BLOCKED，不能用本工作树全量替代 | v3-01（pi）2026-12-18：stdout「全量测试是在本工作树上跑的，不是全新检出」，任务书常设规则第 3 行要求全新检出跑全量；5 项都做了，两处偏离（GET /wishes 的断言、先 Webhook 后订阅的串行变异没杀）都有理由且明说 | 无 | 待拔根 |
| 过程差评·要求：验收 ctl 按短验收地图行白名单限场景，旧轮 HTTP 或源码变异直接判流程失败，历史回归只交 doctor | v1-02-验收（claude）2026-12-17：brief.run.md 明定“短验收仅 4 项+门禁”，stdout 却报告页面回归 144×2、旧 HTTP 53 条、118 个间隔点和 5 组源码变异；4 项虽过但明确多做禁做旧轮 | 无 | 待拔根 |
| 过程差评·效率：只跑指定 4 项和一次收尾门禁；探针先烟测再扩同类，禁止复跑 doctor 已覆盖的历史套件 | v1-02-验收（claude）2026-12-17：notes.md 20:13–20:56 共 43 分钟，四段门禁跑两遍，144×2、118 点、旧 HTTP 与变异叠加；远超指定 4 项 | 无 | 待拔根 |
| 过程差评·规矩：派工先给回放脚本非忽略路径，ctl 核对独立提交；证据日志继续只放 _tmp，避免两规冲突 | v1-02-验收（claude）2026-12-17：stdout 明写“回放脚本没有提交”，而验收守则要求能复跑测试“单独提交”；证据不进 Git 与回放须提交的约束冲突被留给主幕僚 | 无 | 待拔根 |
| 过程差评·规矩：同上：为回放脚本指定可提交路径，acceptance ctl 在无独立提交时拒收 | v1-04-验收（claude）2026-12-17：stdout 明写“工作树干净，没有提交”，与验收守则“能复跑的写成回放测试，单独提交”不符；其余体检、进程回收、禁区遵守 | 无 | 待拔根 |
| 过程差评·要求：派工预置离线依赖缓存和全新检出命令；不能执行须交 ENV/BLOCKED，不能用干净树或构建替代全新检出 | v4-01（pi）2026-12-18：A1–A3 和 5 项代码虽完成，但 stdout 明说“全新检出跑全量没跑”，用提交后干净树替代；A3 接棒按钮与多处 UI 也仅类型检查/构建 | 无 | 待拔根 |
| 过程差评·规矩：form 启动即校验“brief 有 A 编号⇒criteria 非空”；为空禁止 PASS，并保留独立证据路径供人工复核 | v4-01（pi）2026-12-18：result.json 的 items=[]、A1–A3 未机记却 status=PASS/valid=true；agent 已如实解释 form.json criteria 为空，但仍以 PASS 而非 ENV/BLOCKED 交活 | 无 | 待拔根 |
