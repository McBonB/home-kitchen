// 大厨首页 / 订单详情共用的做饭工作台小工具：纯展示层换算，不含业务规则。
import type { ChefViewV2, IngredientNeed, PlannedConsumption, ShoppingList } from '../../../services/api';
import { qtyText } from '../../../services/fmt';

export interface FifoRow {
  ingredientId: string;
  name: string;
  unit: string;
  iconKey: string | null;
  imageUrl: string | null;
  storageZone: string;
  qtyText: string;
  plannedText: string;
  availableText: string;
  skipped: boolean;
  /** 微调步长：按计划量量级取 */
  step: number;
}
/** 计划消耗 → 实耗确认行（默认按计划量，不跳过） */
export function fifoRow(c: PlannedConsumption): FifoRow {
  return {
    ingredientId: c.ingredientId,
    name: c.name,
    unit: c.unit,
    iconKey: c.iconKey,
    imageUrl: c.imageUrl,
    storageZone: (c as { storageZone?: string }).storageZone || 'PANTRY',
    qtyText: qtyText(c.plannedQty),
    plannedText: `${qtyText(c.plannedQty)} ${c.unit}`,
    availableText: `${qtyText(c.availableQty)} ${c.unit}`,
    skipped: false,
    step: stepOf(c.plannedQty),
  };
}
/** 步长：计划 100 以上 → 50，10 以上 → 10，1 以上 → 1，零头 → 0.1 */
export function stepOf(planned: number): number {
  return planned >= 100 ? 50 : planned >= 10 ? 10 : planned >= 1 ? 1 : 0.1;
}
/** 微调一步：下限 0、上限 99999，保留 3 位小数 */
export function stepQty(cur: number, step: number): string {
  const next = Math.max(0, Math.min(99999, (Number.isFinite(cur) ? cur : 0) + step));
  return qtyText(Math.round(next * 1000) / 1000);
}
/** 实耗弹窗：每行 → 提交体；跳过 / 0 = 本次不扣；非法数字返回 null 并给出是哪一项 */
export function toConsumptions(rows: FifoRow[]): { consumptions: Array<{ ingredientId: string; qty: number }>; badName: string } {
  const consumptions: Array<{ ingredientId: string; qty: number }> = [];
  for (const r of rows) {
    const qty = Number(r.qtyText);
    if (r.skipped || qty === 0) {
      consumptions.push({ ingredientId: r.ingredientId, qty: 0 });
      continue;
    }
    if (!(qty > 0) || qty > 99999) return { consumptions: [], badName: r.name };
    consumptions.push({ ingredientId: r.ingredientId, qty: Math.round(qty * 1000) / 1000 });
  }
  return { consumptions, badName: '' };
}

/** 制作完毕的暖心夸夸语（只用安全中文 + 白名单符号，0 Emoji） */
export const PRAISE_LINES = ['你真棒！今天的大厨满分！', '辛苦啦，这一桌肯定光盘！', '色香味俱全，大厨太厉害了！', '谢谢大厨用心做饭，开饭啦！'];
export function pickPraise(): string {
  return PRAISE_LINES[Math.floor(Math.random() * PRAISE_LINES.length)];
}

export const SEASONING_TEXT: Record<string, string> = { OUT: '已缺货', LOW: '快用完', SUFFICIENT: '充足' };
export const EMPTY_LIST: ShoppingList = { deficitItems: [], seasoningItems: [], manualItems: [], summary: { deficitCount: 0, seasoningCount: 0, manualCount: 0, totalNeededKinds: 0 } };
export interface BuyRow {
  ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; storageZone: string;
  needText: string; gapText: string; qty: number; shelfLifeDays: number; isSeasoning: boolean; buying: boolean;
}
/** 待买清单 = 厨房买菜清单（净缺口 + 缺货调料）并入本单 chefView 缺口（清单没覆盖的按 id 去重补进来） */
export function buildBuy(view: Pick<ChefViewV2, 'ingredientSummary'>, list: ShoppingList): BuyRow[] {
  const rows = new Map<string, BuyRow>();
  const base = { iconKey: null as string | null, imageUrl: null as string | null, buying: false };
  for (const d of list.deficitItems ?? []) {
    rows.set(d.ingredientId, { ...base, ingredientId: d.ingredientId, name: d.name, unit: d.unit, iconKey: d.iconKey, imageUrl: d.imageUrl, storageZone: d.storageZone || 'PANTRY', needText: `要 ${qtyText(d.totalNeeded)} ${d.unit}`, gapText: `缺 ${qtyText(d.netMissingQty)} ${d.unit}`, qty: d.netMissingQty, shelfLifeDays: d.defaultShelfLifeDays, isSeasoning: false });
  }
  for (const s of list.seasoningItems ?? []) {
    rows.set(s.ingredientId, { ...base, ingredientId: s.ingredientId, name: s.name, unit: s.unit, iconKey: s.iconKey, imageUrl: s.imageUrl, storageZone: 'SEASONING', needText: '常备调料', gapText: SEASONING_TEXT[s.stockStatus] ?? '需补货', qty: 0, shelfLifeDays: 0, isSeasoning: true });
  }
  // 后端 chefView 的缺口行比 IngredientNeed 多带 trackingMode / storageZone（见 order/service.ts chefView）
  for (const m of (view.ingredientSummary?.missingIngredients ?? []) as Array<IngredientNeed & { trackingMode?: string; storageZone?: string }>) {
    if (rows.has(m.ingredientId)) continue;
    const isSeasoning = m.trackingMode === 'STATUS';
    rows.set(m.ingredientId, { ...base, ingredientId: m.ingredientId, name: m.name, unit: m.unit, iconKey: (m.iconKey as string | null) ?? null, imageUrl: (m.imageUrl as string | null) ?? null, storageZone: (m.storageZone as string) || 'PANTRY', needText: `要 ${qtyText(m.requiredQty)} ${m.unit}`, gapText: isSeasoning ? '需补货' : `缺 ${qtyText(m.missingQty ?? 0)} ${m.unit}`, qty: m.missingQty ?? 0, shelfLifeDays: 0, isSeasoning });
  }
  return [...rows.values()];
}
/** 待买行 → 一键入库提交体：净缺口按缺口量 + 默认保质期，调料只复位 */
export function checkoutPayload(rows: BuyRow[]) {
  return {
    batchItems: rows.filter((r) => !r.isSeasoning && r.qty > 0).map((r) => ({ ingredientId: r.ingredientId, actualBoughtQty: r.qty, ...(r.shelfLifeDays > 0 ? { shelfLifeDays: r.shelfLifeDays } : {}) })),
    seasoningIngredientIds: rows.filter((r) => r.isSeasoning).map((r) => r.ingredientId),
  };
}

/** 1 → 一，12 → 十二，23 → 二十三；超出 99 直接给数字 */
export function cnNum(n: number): string {
  const D = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  if (n <= 10) return D[n] ?? String(n);
  if (n < 20) return `十${D[n - 10]}`;
  if (n < 100) return `${D[Math.floor(n / 10)]}十${n % 10 ? D[n % 10] : ''}`;
  return String(n);
}
export const stepLabel = (n: number) => `第${cnNum(n)}步`;
