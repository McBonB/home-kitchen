// 🏅 厨神成长徽章：纯函数（便于单测）。输入是已经按 kitchenId 过滤好的原始行，输出每位成员的独立成长卡。
// 严格按 Order.chefId / Review.chefId 归属：互换掌勺时两人成绩彻底隔离，绝不混淆。

export type MasteryTier = 'SKILLED' | 'EXPERT' | 'MASTER';

/** 单菜熟练度档位：完成份数达到 threshold 即解锁 */
export const MASTERY_TIERS: ReadonlyArray<{ tier: MasteryTier; threshold: number; tierLabel: string }> = [
  { tier: 'SKILLED', threshold: 5, tierLabel: '🥉 熟练' },
  { tier: 'EXPERT', threshold: 10, tierLabel: '🥈 拿手' },
  { tier: 'MASTER', threshold: 20, tierLabel: '🥇 大师' },
];

/** 段位门槛（Level 4 另有连胜直通：maxFiveStarStreak >= 5） */
export const TITLE_LEVELS = {
  4: { title: '米其林私厨', servedOrderCount: 30, fiveStarCount: 15 },
  3: { title: '家庭大厨', servedOrderCount: 15, fiveStarCount: 8 },
  2: { title: '私房能手', servedOrderCount: 5, fiveStarCount: 3 },
  1: { title: '见习小厨', servedOrderCount: 0, fiveStarCount: 0 },
} as const;

export interface BadgeMemberInput {
  userId: string;
  nickname: string | null;
  avatarUrl: string | null;
  currentRole: string;
}

export interface BadgeOrderInput {
  id: string;
  chefId: string | null;
  servedAt: Date | null;
  createdAt: Date;
  items: Array<{ dishId: string; quantity: number }>;
}

export interface BadgeReviewInput {
  orderId: string;
  chefId: string | null;
  rating: number;
}

export interface DishMastery {
  dishId: string;
  dishName: string;
  count: number;
  tier: MasteryTier;
  tierLabel: string;
  threshold: number;
}
export interface UpcomingMastery {
  dishId: string;
  dishName: string;
  count: number;
  nextThreshold: number;
}

export interface ChefBadge extends BadgeMemberInput {
  userId: string;
  servedOrderCount: number;
  reviewCount: number;
  fiveStarCount: number;
  avgRating: number;
  maxFiveStarStreak: number;
  title: string;
  level: 1 | 2 | 3 | 4;
  nextMilestoneText: string;
  dishMasteries: DishMastery[];
  upcoming: UpcomingMastery[];
}

export function masteryTier(count: number): MasteryTier | null {
  if (count >= 20) return 'MASTER';
  if (count >= 10) return 'EXPERT';
  if (count >= 5) return 'SKILLED';
  return null;
}

/** 还没到下一档的菜：下一档阈值（5 → 10 → 20） */
export function nextMasteryThreshold(count: number): number | null {
  if (count < 5) return 5;
  if (count < 10) return 10;
  if (count < 20) return 20;
  return null;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** 段位：Level 4 米其林私厨 → Level 1 见习小厨 */
export function resolveTitle(servedOrderCount: number, fiveStarCount: number, maxFiveStarStreak: number): { title: string; level: 1 | 2 | 3 | 4 } {
  const L = TITLE_LEVELS;
  if ((servedOrderCount >= L[4].servedOrderCount && fiveStarCount >= L[4].fiveStarCount) || maxFiveStarStreak >= 5) return { title: L[4].title, level: 4 };
  if (servedOrderCount >= L[3].servedOrderCount && fiveStarCount >= L[3].fiveStarCount) return { title: L[3].title, level: 3 };
  if (servedOrderCount >= L[2].servedOrderCount || fiveStarCount >= L[2].fiveStarCount) return { title: L[2].title, level: 2 };
  return { title: L[1].title, level: 1 };
}

/** 下一段位提示；满级显示「已登顶米其林私厨！」 */
export function nextMilestoneText(level: 1 | 2 | 3 | 4, servedOrderCount: number, fiveStarCount: number): string {
  const L = TITLE_LEVELS;
  if (level === 4) return '已登顶米其林私厨！';
  if (level === 3) {
    const needServed = Math.max(0, L[4].servedOrderCount - servedOrderCount);
    const needFive = Math.max(0, L[4].fiveStarCount - fiveStarCount);
    return `再做 ${needServed} 顿且收 ${needFive} 个五星升级「${L[4].title}」`;
  }
  if (level === 2) {
    const needServed = Math.max(0, L[3].servedOrderCount - servedOrderCount);
    const needFive = Math.max(0, L[3].fiveStarCount - fiveStarCount);
    return `再做 ${needServed} 顿且收 ${needFive} 个五星升级「${L[3].title}」`;
  }
  const needServed = Math.max(0, L[2].servedOrderCount - servedOrderCount);
  const needFive = Math.max(0, L[2].fiveStarCount - fiveStarCount);
  return `再做 ${needServed} 顿或收 ${needFive} 个五星升级「${L[2].title}」`;
}

/**
 * 计算每位成员的成长卡。
 * - servedOrderCount：status === 'SERVED' 且 Order.chefId === userId 的订单数（调用方只传 SERVED）；
 * - 连胜：按已开饭订单时间顺序（servedAt ?? createdAt 升序），一单里全部评价都是 5 星 → 连胜 +1；
 *   出现任意非 5 星评价 → 连胜清零；整单没人评价 → 跳过不打断。
 * - 熟练度：该大厨已开饭订单里每道菜的 SUM(quantity)。
 */
export function computeChefBadges(
  members: BadgeMemberInput[],
  servedOrders: BadgeOrderInput[],
  reviews: BadgeReviewInput[],
  dishNames: ReadonlyMap<string, string>,
): ChefBadge[] {
  const reviewsByOrder = new Map<string, BadgeReviewInput[]>();
  for (const r of reviews) {
    const list = reviewsByOrder.get(r.orderId);
    if (list) list.push(r);
    else reviewsByOrder.set(r.orderId, [r]);
  }

  return members.map((m) => {
    const mine = servedOrders
      .filter((o) => o.chefId === m.userId)
      .sort((a, b) => (a.servedAt ?? a.createdAt).getTime() - (b.servedAt ?? b.createdAt).getTime());
    const servedOrderCount = mine.length;

    const myReviews: BadgeReviewInput[] = [];
    for (const o of mine) {
      const rs = (reviewsByOrder.get(o.id) ?? []).filter((r) => r.chefId === m.userId);
      for (const r of rs) myReviews.push(r);
    }
    // 订单被删但评价还在的极端情况：按 chefId 兜底计入（不参与连胜）
    const mineOrderIds = new Set(mine.map((o) => o.id));
    for (const r of reviews) if (r.chefId === m.userId && !mineOrderIds.has(r.orderId)) myReviews.push(r);

    const reviewCount = myReviews.length;
    const fiveStarCount = myReviews.filter((r) => r.rating === 5).length;
    const avgRating = reviewCount === 0 ? 0 : round1(myReviews.reduce((s, r) => s + r.rating, 0) / reviewCount);

    let streak = 0;
    let maxStreak = 0;
    for (const o of mine) {
      const rs = (reviewsByOrder.get(o.id) ?? []).filter((r) => r.chefId === m.userId);
      if (rs.length === 0) continue; // 没人评价的订单不打断连胜
      if (rs.every((r) => r.rating === 5)) {
        streak += 1;
        if (streak > maxStreak) maxStreak = streak;
      } else {
        streak = 0;
      }
    }
    const maxFiveStarStreak = maxStreak;

    const counts = new Map<string, number>();
    for (const o of mine) for (const it of o.items) counts.set(it.dishId, (counts.get(it.dishId) ?? 0) + it.quantity);

    const dishMasteries: DishMastery[] = [];
    const upcoming: UpcomingMastery[] = [];
    for (const [dishId, count] of counts) {
      if (count <= 0) continue;
      const dishName = dishNames.get(dishId) ?? dishId;
      const tier = masteryTier(count);
      if (tier) {
        const def = MASTERY_TIERS.find((t) => t.tier === tier)!;
        dishMasteries.push({ dishId, dishName, count, tier, tierLabel: def.tierLabel, threshold: def.threshold });
      }
      const nextThreshold = nextMasteryThreshold(count);
      if (nextThreshold !== null) upcoming.push({ dishId, dishName, count, nextThreshold });
    }
    dishMasteries.sort((a, b) => b.count - a.count || a.dishName.localeCompare(b.dishName, 'zh-Hans-CN'));
    upcoming.sort((a, b) => a.nextThreshold - a.count - (b.nextThreshold - b.count) || a.dishName.localeCompare(b.dishName, 'zh-Hans-CN'));

    const { title, level } = resolveTitle(servedOrderCount, fiveStarCount, maxFiveStarStreak);
    return {
      userId: m.userId,
      nickname: m.nickname,
      avatarUrl: m.avatarUrl,
      currentRole: m.currentRole,
      servedOrderCount,
      reviewCount,
      fiveStarCount,
      avgRating,
      maxFiveStarStreak,
      title,
      level,
      nextMilestoneText: nextMilestoneText(level, servedOrderCount, fiveStarCount),
      dishMasteries,
      upcoming: upcoming.slice(0, 3),
    };
  });
}
