# 实施计划：v5「出去吃」与冰箱自然日保质期一键整理

> 对应规格：[2026-12-21-dining-out-and-fridge-tidy-design.md](../specs/2026-12-21-dining-out-and-fridge-tidy-design.md)
> 推进方式：工厂模式 `0.13.0` 四段式分工（`pi` 开发 → `claude` 验收 + `codex` 审查 → 主幕僚终验并 `fac land` 合并），最后全链路 E2E 截图验收并部署 AWS H5 测试环境 `https://xiaofan.store/kitchen/`。

## 拆活拓扑（2 件串行原子件，主线常绿）

```text
v5-01（后端数据模型 + 出去吃模块 + 冰箱自然日与一键整理 + 全部单测 + 功能地图）
  └──▶ v5-02（H5/PWA「出去吃」5th Tab + 大厨入口 + 冰箱过期横幅与一键整理 + 仓库自然日升级）
         └──▶ AWS H5 测试环境部署 & 390×844 端到端走查交付用户实测
```

---

### 工单 1：`v5-01`（后端底座、API 与真 SQLite 测试）
- **地盘**：
  - `server/prisma/schema.prisma`
  - `server/src/lib/time.ts`
  - `server/src/modules/dining/*`
  - `server/src/modules/inventory/*`
  - `server/src/modules/shopping/service.ts`
  - `server/src/app.ts`
  - `server/tests/v5-dining-out.test.ts`
  - `server/tests/v5-fridge-natural-day-tidy.test.ts`
  - `.agents/skills/verify-home-kitchen/features/v5-dining-out-and-fridge-tidy.md`
  - `.agents/skills/verify-home-kitchen/features/README.md`
- **关键不变量**：
  1. 既有 250 条后端单测 100% 不回归（尤其 `inventory-expiry.test.ts` 的 `GET /inventory` 响应键集合与双保险断言）。
  2. 东八区自然日严格无偏移：`2026-12-21` 任意时刻入库 `shelfLifeDays=3` → `2026-12-24 00:00:00+08:00`（UTC `2026-12-23T16:00:00.000Z`）到期；三天后调用 `fridge-status` 立刻计入 `expiredPendingCount`、`availableQty = 0`。
  3. 一键整理 `POST /inventory/tidy` 幂等、原子、不误清未过期好菜、不与后台 `runExpirySweep` 写重复 `EXPIRED_DESTROYED` 日志。
  4. 「出去吃」全部 `/api/v1/dining/*` 读写强带 `kitchenId` 隔离，食客与大厨均可操作；菜品反筛大小写/空格不敏感，返回 `matchedDishes[]` 与 `popularDishes[]`；删除招牌菜不丢历史就餐快照。

### 工单 2：`v5-02`（H5/PWA 前端全套页面与三处冰箱联动）
- **依赖**：`v5-01` 已合入 `main`
- **地盘**：
  - `web/src/services/api.ts`
  - `web/src/components/FridgeAlertBanner.tsx`
  - `web/src/pages/DiningOut.tsx`
  - `web/src/App.tsx`
  - `web/src/pages/Menu.tsx`
  - `web/src/pages/chef/Kitchen.tsx`
  - `web/src/pages/chef/Warehouse.tsx`
  - `web/src/styles/mobile.css`
  - `.agents/skills/verify-home-kitchen/features/v5-dining-out-and-fridge-tidy.md`
- **关键不变量**：
  1. 食客端底部 5 Tab（`点菜 / 出去吃 / 订单 / 打卡 / 我的`），大厨端从 `厨房` 进 `/dining` 保留大厨身份且可返回。
  2. 菜品反筛支持输入搜索 + 点击热门招牌菜胶囊，餐厅卡片高亮命中招牌菜，支持「🎲 随机挑一家」。
  3. 东八区自然日工具在前端同样按 `UTC+8` 计算，不依赖 `new Date().toISOString().slice(0,10)`。
  4. `Warehouse.tsx` 修复 `CRITICAL` 徽章样式，展示自然日倒计时与「⚠️ 已过期待整理」一键整理卡片；`Menu.tsx` 与 `DiningOut.tsx` 顶部接入 `FridgeAlertBanner`。
  5. `npm --prefix web run build`（真 `tsc --noEmit` + `vite build`）与 `./scripts/fac-check.sh` 全部 0 错。

---

## 发版与测试环境纪律
- 本期完成后直接部署到 AWS `https://xiaofan.store/kitchen/`（H5 测试环境），执行 `prisma db push` 平滑建表（新增表与可空列，零破坏现有数据），并通过 390×844 手机视口自动化走查确认 0 报错、0 溢出。
- **严禁触碰当前正在微信审核的 `miniprogram/` `v3.1.0`**；待用户在 H5 实测并明确回复确认后，再立项同步小程序。
