# 项目杂草与低级债台账（home-kitchen）

> 最近巡园：2026-12-19（`garden-sweep-1219-0046`）

## 已登记待清低级债（不阻断当前上线，后续迭代择机清）

| ID | 模块 | 位置 | 现象与改法 | 来源 | 状态 |
|---|---|---|---|---|---|
| W1 | 前端菜品编辑 | `web/src/pages/chef/DishEdit.tsx:98-100` | 原地许愿回写失败后仍会触发一次自动回读，若用户在回读/断网重试在途继续改字会被覆盖并清 `dirty`。改法：仅首次进页命中缓存时回读（`initialSavedDishId`），原地失败不触发回读 | `v4-02` r4 审查（低）/ 验收仲裁 | 待清 |
| W2 | 前端地图文案 | `.agents/skills/verify-home-kitchen/features/v4-web-pwa.md` | 第 24/36 行仍写 `sessionStorage`（代码已改为 `localStorage`），第 2 行「小程序互通」待与小程序昵称入口对齐 | `v4-02` r4 审查 / 巡园 | 待清 |
| W3 | 前端报错屏蔽 | `web/src/components/Toast.tsx` | 通用大写变量名正则也会命中枚举/文件名（如 `IMG_2024.JPG`），可收窄为明确配置前缀 | `v4-02` r4 审查（低） | 待清 |
| W4 | 前端单测覆盖 | `web/` + `scripts/fac-check.sh` | 当前 `fac-check.sh` 对 `web/` 只跑 `tsc --noEmit` + `vite build`，后续补最小 Vitest 护栏（如 `DishEdit` 恢复与 `Toast` 过滤） | 巡园建议 | 待清 |
| W5 | 后端既有小债 | `server/src/modules/ingredient/routes.ts:11` / `wish/service.ts:69` | ① 食客 token 可读 `GET /ingredients`（只读字典，无敏感信息，后续可按需收紧）；② `resolveWish` 重复回写回 400（后续可对同 `convertedDishId` 幂等）；③ 批量入库回 200 而非 201 | `v1`~`v4` 巡园汇总 | 待清 |
| W6 | 小程序门禁 | `scripts/fac-check.sh` | 增加 `.wxml` 禁止反引号检查，避免再出现 `2ec73a9` 类真机编译报错 | 巡园建议 | 待清 |
