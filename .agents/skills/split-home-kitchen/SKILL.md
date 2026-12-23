---
name: split-home-kitchen
description: home-kitchen 项目拆活要点；写任务书、拆活前必看
---
# home-kitchen 拆活要点

只留本仓核验过、反复用到的经验；能机械判定的已升入 `.factory/brief-check.sh` 与 `scripts/fac-check.sh`。整份 ≤ 4 KB。

## 模块地盘切法
- **三端分层切活**：
  1. `server/prisma/` + `server/src/modules/<域>/` + `server/tests/`：后端先开路（Schema + API + Vitest），单件控在 `≤ 600` 行；
  2. `web/`（H5/PWA 管理端与网页端）：独立一件，不与后端 Schema 混写；
  3. `miniprogram/`（微信小程序个人主体 2.1 合规工具端）：独立一件，严禁顺带改 `server/src/` 或 `web/`。
- **容易重叠的公共文件**（每批只归一件活写，其余只读）：
  - `server/prisma/schema.prisma`、`server/src/app.ts`、`server/src/lib/catalog.ts`
  - `shared/*`（改完必须同步 `node scripts/sync-shared.mjs` 落盘 `miniprogram/shared/*`）
  - `miniprogram/app.json`、`miniprogram/app.wxss`、`miniprogram/services/api.ts`
  - `.agents/skills/verify-home-kitchen/features/README.md`

## 任务书必查清单
- [ ] **单件体量**：按 `fac add` 拆活硬闸控制在 `≤ 600` 行、`≤ 10` 项地盘；跨端大需求先拆「后端 → H5 → 小程序」串行或零重叠并行子件。
- [ ] **隐私边界**：新增任意业务表涉及用户/订单/记录数据时，必须同步登记 `server/src/lib/catalog.ts` 私人表清单，确保菜单目录导出 0 泄露。
- [ ] **个人主体小程序红线**：涉及 `miniprogram/` 严禁引入自由文本 `<textarea>` / 非密码数字 `<input>`、传图/录音/转发分享 API、易变豆腐块的非 BMP Emoji、外链导流文案；绝不改动或覆盖本机 `miniprogram/project.config.json`。
- [ ] **全量门禁与地图**：判据以 `./scripts/fac-check.sh` 与 `./.agents/skills/verify-home-kitchen/scripts/verify-check.sh` 收口；新增功能地图必须包含「子功能 / 怎么到这里 / 怎么操作 / 容易看错的地方」四节并在 `features/README.md` 登记链接。

## 常见返工陷阱
- **陷阱 1：小程序删页或改模块后漏更 `server/tests/` 旧单测**。
  - 反例：删除 `miniprogram/pages/diner/review` 后未同步清理或重写引用该路径的测试，CI 直接红 27 测。
  - 正例：任务书地盘显式包含相关 `server/tests/`，并要求跑完整 `./scripts/fac-check.sh`。
- **陷阱 2：微信 `style: "v2"` 按钮优先级与自定义组件初始渲染**。
  - 反例：只写 `.btn { width: 100%; }` 被微信内置 `button:not([size="mini"]) { width: 184px }` 覆盖；自定义组件只写 `observers` 没写 `lifetimes.attached()` 导致默认值下封面留白。
  - 正例：全局按钮样式走 `button.btn:not([size="mini"])` / `button.btn[size="mini"]`；所有图片占位组件均在 `lifetimes.attached()` 初始化默认图标。
- **陷阱 3：热重载下页面私有计数器变 `NaN` 锁死加载态**。
  - 反例：`++this._activeSeq` 在 `_activeSeq === undefined` 时产出 `NaN`，`NaN === NaN` 恒假导致 `activeLoading` 永不解锁。
  - 正例：一律写成 `(this._activeSeq = (this._activeSeq || 0) + 1)`。
