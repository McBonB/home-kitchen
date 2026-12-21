import type { Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../../lib/errors';
import { shanghaiDateKey } from '../../lib/time';
import { RECORDS_MONTH_ALL, type CreateRecordInput, type ListRecordsQuery, type UpdateRecordInput } from './schema';

type Auth = { kitchenId: string; userId: string };
type Tx = Prisma.TransactionClient | PrismaClient;

type RecordRow = Prisma.DiningOutRecordGetPayload<{ select: typeof RECORD_SELECT }>;

const RECORD_SELECT = {
  id: true, restaurantId: true, visitDate: true, orderedDishes: true, costCents: true, payerUserId: true, note: true, photoUrl: true, createdByUserId: true, createdAt: true,
  restaurant: { select: { name: true, cuisine: true, area: true } },
} as const;
const RECORD_ORDER = [{ visitDate: 'desc' }, { createdAt: 'desc' }] as const;

const parseJson = (s: string): string[] => {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

/** 菜名快照：去首尾空格、去空、保序去重（按标准化键判重，保留首次出现的写法）。 */
export function normalizeOrderedDishes(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, ' ');
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

async function nicknames(tx: Tx, kitchenId: string, ids: Array<string | null>) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (wanted.length === 0) return new Map<string, string>();
  const members = await tx.kitchenMember.findMany({ where: { kitchenId, userId: { in: wanted } }, select: { userId: true, user: { select: { nickname: true } } } });
  return new Map(members.map((m) => [m.userId, m.user.nickname ?? '小馆成员']));
}

function present(rows: RecordRow[], nick: Map<string, string>) {
  return rows.map((r) => ({
    id: r.id, restaurantId: r.restaurantId, visitDate: r.visitDate,
    restaurantName: r.restaurant.name, cuisine: r.restaurant.cuisine, area: r.restaurant.area,
    orderedDishes: parseJson(r.orderedDishes), costCents: r.costCents, payerUserId: r.payerUserId, payerName: r.payerUserId ? nick.get(r.payerUserId) ?? '小馆成员' : null,
    note: r.note, photoUrl: r.photoUrl, createdByUserId: r.createdByUserId, createdAt: r.createdAt,
  }));
}

// ---------------------------------------------------------------- 查询

/** 月份窗口 [gte, lt)（东八区日期键按字符串比较）；传 'ALL' 查全部。 */
function dateWindow(month: string): { gte?: string; lt?: string } {
  if (month === RECORDS_MONTH_ALL) return {};
  const m = month;
  const [y, mm] = m.split('-').map(Number);
  const next = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`;
  return { gte: `${m}-01`, lt: `${next}-01` };
}

export async function listRecords(prisma: PrismaClient, kitchenId: string, query: ListRecordsQuery, now: Date = new Date()) {
  const todayDateKey = shanghaiDateKey(now);
  const month = query.month ?? todayDateKey.slice(0, 7);
  const window = dateWindow(month);
  if (query.restaurantId) await assertOwned(prisma, kitchenId, query.restaurantId);
  const rows = await prisma.diningOutRecord.findMany({
    where: { kitchenId, ...(query.restaurantId ? { restaurantId: query.restaurantId } : {}), ...(window.gte ? { visitDate: { gte: window.gte, lt: window.lt } } : {}) },
    select: RECORD_SELECT,
    orderBy: [...RECORD_ORDER],
  });
  const records = present(rows, await nicknames(prisma, kitchenId, rows.map((r) => r.payerUserId)));
  const days = new Map<string, typeof records>();
  for (const r of records) days.set(r.visitDate, [...(days.get(r.visitDate) ?? []), r]);
  const costs = records.flatMap((r) => (r.costCents === null ? [] : [r.costCents]));
  return {
    todayDateKey,
    month: query.month === RECORDS_MONTH_ALL ? RECORDS_MONTH_ALL : month,
    summary: { visitCount: records.length, restaurantCount: new Set(records.map((r) => r.restaurantId)).size, totalCostCents: costs.reduce((a, b) => a + b, 0), recordedCostCount: costs.length },
    days: [...days.entries()].map(([dateKey, list]) => ({ dateKey, records: list })),
  };
}

async function assertOwned(tx: Tx, kitchenId: string, restaurantId: string) {
  const r = await tx.restaurant.findFirst({ where: { id: restaurantId, kitchenId }, select: { id: true } });
  if (!r) throw AppError.notFound('餐厅不存在');
}

async function assertPayer(tx: Tx, kitchenId: string, payerUserId: string | null | undefined) {
  if (payerUserId === undefined || payerUserId === null) return;
  const m = await tx.kitchenMember.findFirst({ where: { kitchenId, userId: payerUserId }, select: { userId: true } });
  if (!m) throw AppError.validation('付款人不在本厨房成员里');
}

/** 把请求字段翻成落库字段（只含传了的）。 */
function recordData(body: UpdateRecordInput): Prisma.DiningOutRecordUncheckedUpdateInput {
  const data: Prisma.DiningOutRecordUncheckedUpdateInput = {};
  if (body.restaurantId !== undefined) data.restaurantId = body.restaurantId;
  if (body.visitDate !== undefined) data.visitDate = body.visitDate;
  if (body.orderedDishes !== undefined) data.orderedDishes = JSON.stringify(normalizeOrderedDishes(body.orderedDishes));
  if (body.costYuan !== undefined) data.costCents = body.costYuan === null ? null : Math.round(body.costYuan * 100);
  if (body.payerUserId !== undefined) data.payerUserId = body.payerUserId || null;
  if (body.note !== undefined) data.note = body.note;
  if (body.photoUrl !== undefined) data.photoUrl = body.photoUrl;
  return data;
}

// ---------------------------------------------------------------- CRUD

export async function createRecord(prisma: PrismaClient, auth: Auth, body: CreateRecordInput, now: Date = new Date()) {
  const record = await prisma.$transaction(async (tx) => {
    await assertOwned(tx, auth.kitchenId, body.restaurantId);
    await assertPayer(tx, auth.kitchenId, body.payerUserId);
    const row = await tx.diningOutRecord.create({
      data: {
        kitchenId: auth.kitchenId, restaurantId: body.restaurantId, createdByUserId: auth.userId,
        visitDate: body.visitDate ?? shanghaiDateKey(now),
        orderedDishes: JSON.stringify(normalizeOrderedDishes(body.orderedDishes)),
        costCents: body.costYuan === null ? null : Math.round(body.costYuan * 100),
        payerUserId: body.payerUserId || null, note: body.note, photoUrl: body.photoUrl,
      },
      select: RECORD_SELECT,
    });
    return present([row], await nicknames(tx, auth.kitchenId, [row.payerUserId]))[0];
  });
  return { todayDateKey: shanghaiDateKey(now), record };
}

export async function updateRecord(prisma: PrismaClient, auth: Auth, id: string, body: UpdateRecordInput) {
  const data = recordData(body);
  const record = await prisma.$transaction(async (tx) => {
    const cur = await tx.diningOutRecord.findFirst({ where: { id, kitchenId: auth.kitchenId }, select: { id: true } });
    if (!cur) throw AppError.notFound('外出记录不存在');
    if (body.restaurantId !== undefined) await assertOwned(tx, auth.kitchenId, body.restaurantId);
    await assertPayer(tx, auth.kitchenId, body.payerUserId);
    const row = await tx.diningOutRecord.update({ where: { id: cur.id }, data, select: RECORD_SELECT });
    return present([row], await nicknames(tx, auth.kitchenId, [row.payerUserId]))[0];
  });
  return { record };
}

export async function deleteRecord(prisma: PrismaClient, auth: Auth, id: string) {
  await prisma.$transaction(async (tx) => {
    const cur = await tx.diningOutRecord.findFirst({ where: { id, kitchenId: auth.kitchenId }, select: { id: true } });
    if (!cur) throw AppError.notFound('外出记录不存在');
    await tx.diningOutRecord.delete({ where: { id: cur.id } });
  });
  return { id };
}
