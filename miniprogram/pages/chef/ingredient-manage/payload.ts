/**
 * 原材料表单 → 接口 payload（纯函数，无 wx 依赖，后端 Vitest 可直接 import 做契约断言）。
 *
 * `PATCH /ingredients/:id` 与 `POST /ingredients` 的 schema 都是 `.strict()`：多传任何字段（尤其是表单里的 `id`）都会被 400 拒绝。
 * 所以这里显式白名单构造 payload，绝不把整份 form 原样发出去。
 */
export interface IngredientFormLike {
  id: string;
  name: string;
  unit: string;
  iconKey: string | null;
  imageUrl: string | null;
  storageZone: string;
  trackingMode: string;
  defaultShelfLifeDays: number;
  expiryWarnDays: number;
}

export type IngredientSavePayload = Omit<IngredientFormLike, 'id'>;

export function buildIngredientSavePayload(form: IngredientFormLike): IngredientSavePayload {
  return {
    name: form.name.trim(),
    unit: form.unit,
    iconKey: form.iconKey,
    imageUrl: form.imageUrl,
    storageZone: form.storageZone,
    trackingMode: form.trackingMode,
    defaultShelfLifeDays: form.defaultShelfLifeDays,
    expiryWarnDays: form.expiryWarnDays,
  };
}
