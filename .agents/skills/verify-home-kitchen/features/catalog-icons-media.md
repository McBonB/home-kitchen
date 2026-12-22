# 菜品 / 菜谱 / 原材料字典 / 图示 / 图片上传（v1 菜单维护）

对应规格 §2.3「菜品与菜谱」、§4「食材图标元信息 / 图示」、§5.3「菜单与原材料字典 / 媒体上传」。
**现状（v1-02 合入后）：分类、菜品、菜谱、原材料字典的 CRUD，72 个内置食材图标与自动匹配，`POST /media/upload`（Sharp → WebP）已在。** 「接口」行由 `server/tests/catalog-media.test.ts`（真 SQLite 集成测试）走，`drive` 不覆盖本页。
**mp-21 起：** 小程序端已为个人主体 2.1 合规**移除**新增分类、`dish-edit`（新增 / 编辑菜品）、`ingredient-manage`（原材料字典维护）与选图 / 拍照上传；管理与传图入口**仅在 H5 保留**（`v4-web-pwa.md`）。下表「小程序」入口的写法是历史形态，界面侧不再在小程序走；**后端接口行照旧由 `catalog-media.test.ts` 验证**，标准不放松。小程序侧只剩：菜品一键上架 / 下架、只读分类汇总与图示兜底（`v5-mp-compliance.md` 第 10、12 行）。哪行走不通就照实记进 verdict 的「跳过的地图行」，不许改松标准。

仓库库存（`inventory`、`expiry-job`、`warehouse`）与临期反查 `rescueDishes` 不在本页，归 `shopping-and-fifo.md` / `fridge-rescue-and-blindbox.md`。

## 子功能

| # | 形态 × 入口 | 怎么判断成了 |
|---|---|---|
| 1 | 分类：H5「新增分类」（小程序入口已于 mp-21 移除）→ `POST /categories` | 201；空名 400；重名 `409 DUPLICATE_NAME`；**并发 5 路同名恰好 1×201 + 4×409、0×500**（先查重再写入之间靠唯一约束 `P2002` 兜底）；`PATCH /categories/:id` 改成已存在的名字同样 409 |
| 2 | 分类改名 / 删除：`PATCH /categories/:id`、`DELETE /categories/:id` | 有菜的分类拒删 `400 VALIDATION_ERROR`，空分类可删；食客调全部写接口 `403 FORBIDDEN_ROLE` |
| 3 | 菜品 + 菜谱：H5 菜品编辑页（小程序 `dish-edit` 已于 mp-21 删除）→ `POST /dishes`；「编辑」→ `PATCH /dishes/:id` | 配料引用本厨房 `ingredientId`、步骤带 `stepOrder`；`GET /dishes/:id` 完整回图示字段（`iconKey / imageUrl / categoryName / slotType`）；连点保存只建一道（`saving` 重入守卫）；耗时清空后保存被前端拦下「请填写烹饪耗时（至少 1 分钟）」，不发请求 |
| 4 | 下架 / 上架：「厨房」Tab 菜品卡「下架 / 上架」→ `DELETE /dishes/:id` / `PATCH {isActive}` | 软下架：菜谱与配料保留，历史订单不受影响；下架菜不算有效关联（`dishCount` 回落）；接口报错只 Toast，不产生未处理的 Promise 拒绝 |
| 5 | 菜单可见性：`GET /menu`，`GET /menu?includeInactive=true` | 食客（`DINER`）不论传不传 `includeInactive` 都只拿到 `isActive: true`；只有 `CHEF` 传 `includeInactive=true` 才见已下架菜；回包含 `kitchen / categories / dishes` 与营业牌字段 |
| 6 | 原材料字典：H5 原材料管理页（小程序 `ingredient-manage` 已于 mp-21 删除）→ `POST /ingredients` / `PATCH /ingredients/:id` | 未传 `iconKey` 按名称自动匹配；非法 `iconKey` 400；重名 `409`（并发同样 409 不 500）；分区 / 模式 / 保质期字段原样落库；`GET /ingredients?storageZone=&trackingMode=&q=` 筛选正确 |
| 7 | 编辑原材料能存进去：H5 原材料管理页（原小程序 `ingredient-manage`）点已有项「编辑」改字段 → 保存 | **200 且列表刷新**。两个接口 schema 都是 `.strict()`，小程序 payload 由 `buildIngredientSavePayload` 白名单构造，**绝不带 `id`**（带了 → `400 VALIDATION_ERROR unrecognized_keys`，整页编辑形同虚设） |
| 8 | 手选图标与自动匹配：H5 原材料管理页（原小程序 `ingredient-manage`）输名称 / 点图标网格 | 输名称实时推荐并自动采用；手选过图标后改名不覆盖；点「新增」或关闭表单后再新增，自动匹配恢复（`manualPicked` 复位）；编辑已有图标的项不被改名覆盖，本来没图标的项改名照常匹配 |
| 9 | 72 个内置图标自匹配：`matchIngredientIcon(preset.name)` | 72 个 `preset.name` 100% 命中自身；`面包=bread`、`面条=noodles`、`西红柿=tomato`、`粉丝=vermicelli`；`淀粉`、`泡打粉` 等含泛字「粉 / 面」的名称**不得**落到 `vermicelli` / `noodles`；`miniprogram/shared/ingredient-icons.ts` 与 `shared/` 字节一致；`miniprogram/assets/ingredients/` 恰好 72 个 SVG |
| 10 | 图示兜底：`ingredient-badge` 组件（配料行、原材料列表）、`dish-cover` 组件 | 实拍图 → 内置图标 → 分区默认图 → 文字占位，**严格单向降级**：实拍图与图标都加载失败时一步落到分区默认图，不会在两级间来回跳动；任何情况下不留白、不裂图；`slotType / storageZone` 未知值落 `other / pantry` |
| 11 | 图片上传：H5 选图 / 拍照（小程序传图已于 mp-21 移除）→ `POST /media/upload`（multipart 字段 `file`） | 登录即可（食客也行）；落 `.webp`，最大宽 1200 不放大，EXIF 方向自动旋正；`GET /uploads/<月>/<uuid>.webp` 公开可读；`/uploads/` 不列目录 |
| 12 | 上传拒收：非图片、假后缀、GIF、截断图、**超 10MB**、SVG | 一律 `400 VALIDATION_ERROR` 且 `UPLOAD_DIR` **零残余**；超 10MB 的文案明确含「图片不能超过 10MB」（不是「图片处理失败 / 只支持 JPG/PNG」）；SVG 被魔数白名单拒收（伪装成 `.png` 同样拒）；不是 multipart 返回 406（或 4xx），没带 `file` 返回 400 |
| 13 | 多厨房：另一个 `kitchenId` 的 token 读写上面的 `:id`；建菜引用别家的 `categoryId / ingredientId` | 带 id 的读写一律 `404`；引用别家分类 404、别家原材料 400；拒绝后库里没有半截数据；跨厨房重名互不影响 |
| 14 | Git 托管的菜单食材库：`catalog-sync` 导出 / 导入 | 内容不变不重写 `data/catalog.db` / `catalog.json`，变了才换 `exportedAt`；仓库只允许提交干净的 `data/catalog.*`，`uploads/`、`data/kitchen.db` 严禁入库（`fac-check.sh` 拦） |

## 怎么到这里

- 后端：在工作树根目录 `./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh start`，然后 `doctor`。端口在 `_tmp/evidence/server.env` 的 `PORT=`。拿 token 的办法同 `ordering-and-bills.md`「怎么到这里」。
- 小程序：微信开发者工具导入 `miniprogram/`（接口地址固定生产域名，mp-21 起页面内无修改入口，本地联调见 `ordering-and-bills.md`「怎么到这里」）；图示看「点菜」页配料行；建菜 / 编辑原材料 / 上传图入口只在 H5。

## 怎么操作

- 自动：`./.agents/skills/verify-home-kitchen/scripts/verify-ctl.sh drive`（第 1~3 行：health、登录墙、错口令），回包在 `_tmp/evidence/runs/<时间>-drive/`。
- 接口行（第 1、2、5、6、7、9、11、12、13、14 行）：`npm --prefix server run check` 里的 `server/tests/catalog-media.test.ts` 全绿算走到；要手打就拿 `CHEF` / `DINER` 两个 token 照表逐行打，回包存进 `_tmp/evidence/runs/`。
- 小程序（mp-21 后）：以 `CHEF` 入驻进「厨房」Tab 只看第 4、10 行的界面侧（上架 / 下架、图示兜底）；第 1~3、6~9、11 行的管理 / 传图界面只在 H5 走（`v4-web-pwa.md`），接口半边由 `catalog-media.test.ts` 走。

## 容易看错的地方

- `doctor` 退出 0 只说明门禁过，**不等于本页功能验过**；`drive` 不打本页任何接口。
- 编辑原材料「看起来能点保存」≠ 存进去了：要看回包 200 且刷新后字段变了。回 400 的 `unrecognized_keys: id` 就是第 7 行没过。
- 并发同名分类「最后只有一个」不够：中途回过 `500 INTERNAL_ERROR` 就是第 1 行没过，必须是 409。
- 超限上传只看状态码 400 不够：文案若是「图片处理失败」说明是 multipart 截断后进了 sharp，第 12 行没过。
- 图标「有图」≠ 匹配对：「淀粉」显示粉丝、「面包」显示面条都算第 9 行没过。
- `includeInactive=true` 由食客调用时拿到下架菜 = 第 5 行没过，哪怕接口回 200。
- 测试用了工作树的 `uploads/`（而不是临时 `UPLOAD_DIR`）就是污染，`fac-check.sh` 会因 tracked 文件红。
