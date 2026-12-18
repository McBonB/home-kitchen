import { v3, resolveMediaUrl, uploadMedia, type ChefBadge, type DiningStats, type PendingReviewOrder, type ReviewView } from '../../../services/api';

type TabKey = 'checkin' | 'calendar' | 'badges';
type RankKey = 'mostOrdered' | 'topRated' | 'longTimeNoCook';

interface SheetTarget { orderId: string; chefNickname: string; dishId: string; dishName: string; slotType: string; coverUrl: string | null }
interface ReviewForm { rating: number; tags: string[]; comment: string; photoUrl: string | null; syncToCover: boolean }
interface FeedRow extends ReviewView { photoSrc: string; coverSrc: string; who: string; stars: number[] }
interface RankRow { dishId: string; name: string; coverUrl: string | null; slotType: string; main: string; sub: string }
interface RankTab { key: RankKey; label: string; empty: string; hint: string }
interface WeekCell { key: string; date: string; day: string; inMonth: boolean; hasDot: boolean; selected: boolean; mealCount: number }
interface DayDetail { date: string; mealCount: number; reviewCount: number; dishes: string[]; photos: string[]; photoSrcs: string[] }
interface BadgeRow extends ChefBadge { medal: string; displayName: string; masteryRows: Array<{ dishId: string; dishName: string; tierLabel: string; count: number; percent: number }>; upcomingRows: Array<{ dishId: string; dishName: string; text: string }> }

/** 预设夸夸标签（后端限制最多 8 个、每个 1~16 字） */
export const PRAISE_TAGS = ['色香味俱全', '光盘行动', '火候绝了', '比外卖好吃', '下次还点', '摆盘精致', '分量十足', '暖心暖胃'];
const LEVEL_MEDAL: Record<number, string> = { 1: '🌱', 2: '🥉', 3: '🥈', 4: '🏅' };
const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'checkin', label: '📸 饭后打卡' },
  { key: 'calendar', label: '📅 日历与榜单' },
  { key: 'badges', label: '🏅 厨神徽章' },
];
const RANK_TABS: RankTab[] = [
  { key: 'mostOrdered', label: '最常点', empty: '还没人点过菜', hint: '按点的份数排，取消的单不算' },
  { key: 'topRated', label: '好评榜', empty: '还没有打卡评价', hint: '按打卡均分排，至少 1 条评价' },
  { key: 'longTimeNoCook', label: '久未做提醒', empty: '菜单上还没有在售菜', hint: '从没做过的排最前，其后越久没做越靠前' },
];
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const SLOT_LABEL: Record<string, string> = { MEAT: '荤', VEGGIE: '素', SOUP: '汤', STAPLE: '主食', DRINK: '饮品', OTHER: '其他' };

function pad(n: number): string { return String(n).padStart(2, '0'); }

/** 月历格子：周一起始，前后补齐整周 */
export function buildMonthCells(month: string, mealsByDate: Record<string, number>, selected: string): WeekCell[] {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const prevDays = new Date(Date.UTC(y, m - 1, 0)).getUTCDate();
  const cells: WeekCell[] = [];
  for (let i = 0; i < lead; i++) cells.push({ key: `p${i}`, date: '', day: String(prevDays - lead + 1 + i), inMonth: false, hasDot: false, selected: false, mealCount: 0 });
  for (let d = 1; d <= daysIn; d++) {
    const date = `${month}-${pad(d)}`;
    const mealCount = mealsByDate[date] ?? 0;
    cells.push({ key: date, date, day: String(d), inMonth: true, hasDot: mealCount > 0, selected: date === selected, mealCount });
  }
  while (cells.length % 7 !== 0) cells.push({ key: `n${cells.length}`, date: '', day: String(cells.length - lead - daysIn + 1), inMonth: false, hasDot: false, selected: false, mealCount: 0 });
  return cells;
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}`;
}

/** 当前东八区月份 YYYY-MM（与后端 monthRange 默认值一致） */
export function currentShanghaiMonth(now: Date = new Date()): string {
  const w = new Date(now.getTime() + 8 * 3600 * 1000);
  return `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}`;
}

function decorateFeed(r: ReviewView): FeedRow {
  return {
    ...r,
    photoSrc: r.photoUrl ? resolveMediaUrl(r.photoUrl) : '',
    coverSrc: r.dishCoverUrl ? resolveMediaUrl(r.dishCoverUrl) : '',
    who: r.dinerNickname || '食客',
    stars: [1, 2, 3, 4, 5].map((n) => (n <= r.rating ? 1 : 0)),
  };
}

function decorateBadge(b: ChefBadge): BadgeRow {
  return {
    ...b,
    medal: LEVEL_MEDAL[b.level] ?? '🌱',
    displayName: b.nickname || (b.currentRole === 'CHEF' ? '大厨' : '食客'),
    masteryRows: b.dishMasteries.map((d) => ({ dishId: d.dishId, dishName: d.dishName, tierLabel: d.tierLabel, count: d.count, percent: Math.min(100, Math.round((d.count / d.threshold) * 100)) })),
    upcomingRows: b.upcoming.map((d) => ({ dishId: d.dishId, dishName: d.dishName, text: `再做 ${d.nextThreshold - d.count} 份到下一档` })),
  };
}

function decorateRank(stats: DiningStats | null, key: RankKey): RankRow[] {
  if (!stats) return [];
  const slot = (s: string) => SLOT_LABEL[s] ?? s;
  if (key === 'mostOrdered') return stats.rankings.mostOrdered.map((d) => ({ ...d, main: `${d.totalQuantity} 份`, sub: `${d.orderTimes} 次点单 · ${slot(d.slotType)}` }));
  if (key === 'topRated') return stats.rankings.topRated.map((d) => ({ ...d, main: `${d.avgRating} 分`, sub: `${d.reviewCount} 条打卡 · ${slot(d.slotType)}` }));
  return stats.rankings.longTimeNoCook.map((d) => ({ ...d, main: d.daysSince === null ? '还没做过' : `${d.daysSince} 天没做`, sub: slot(d.slotType) }));
}

const EMPTY_FORM: ReviewForm = { rating: 0, tags: [], comment: '', photoUrl: null, syncToCover: false };

/** 食客「打卡」Tab：饭后打卡（成品照可同步菜单封面）、吃货日历与三大榜单、厨神成长徽章。原生 tabBar 页，onShow 必须初始化自定义 tabBar。 */
Page({
  data: {
    tabs: TABS,
    tab: 'checkin' as TabKey,
    // ---- 饭后打卡 ----
    pending: [] as PendingReviewOrder[],
    feed: [] as FeedRow[],
    loadingCheckin: false,
    praiseTags: PRAISE_TAGS,
    target: null as SheetTarget | null,
    form: { ...EMPTY_FORM } as ReviewForm,
    starValues: [1, 2, 3, 4, 5],
    uploading: false,
    photoSrc: '',
    submitting: false,
    // ---- 日历与榜单 ----
    stats: null as DiningStats | null,
    month: '',
    calendar: null as DiningStats['calendar'] | null,
    weekdays: WEEKDAYS,
    cells: [] as WeekCell[],
    selectedDate: '',
    dayDetail: null as DayDetail | null,
    rankTabs: RANK_TABS,
    rankTab: 'mostOrdered' as RankKey,
    rankRows: [] as RankRow[],
    rankHint: '',
    rankEmpty: '',
    loadingCalendar: false,
    // ---- 厨神徽章 ----
    badges: [] as BadgeRow[],
    loadingBadges: false,
  },

  onShow() {
    this.getTabBar()?.init?.();
    void this.refreshCurrent();
  },

  onPullDownRefresh() {
    void this.refreshCurrent().finally(() => wx.stopPullDownRefresh());
  },

  onSwitchTab(e: WechatMiniprogram.TouchEvent<{ key: string }>) {
    const key = e.currentTarget.dataset.key as TabKey;
    if (!key || key === this.data.tab) return;
    this.setData({ tab: key });
    if (key === 'checkin') void this.refreshCheckin();
    else if (key === 'calendar') void this.refreshCalendar();
    else void this.refreshBadges();
  },

  async refreshCurrent() {
    if (this.data.tab === 'checkin') return this.refreshCheckin();
    if (this.data.tab === 'calendar') return this.refreshCalendar();
    return this.refreshBadges();
  },

  // ================= 饭后打卡 =================
  async refreshCheckin() {
    if (this.data.loadingCheckin) return;
    this.setData({ loadingCheckin: true });
    try {
      const [p, f] = await Promise.all([v3.pendingReviewOrders(), v3.reviews({ limit: 30 })]);
      this.setData({ pending: p.items, feed: f.items.map(decorateFeed) });
    } catch {
      /* handled */
    } finally {
      this.setData({ loadingCheckin: false });
    }
  },

  onOpenReview(e: WechatMiniprogram.TouchEvent<{ order: string; dish: string }>) {
    const { order: orderId, dish: dishId } = e.currentTarget.dataset;
    const o = this.data.pending.find((x) => x.id === orderId);
    const d = o?.dishes.find((x) => x.dishId === dishId);
    if (!o || !d) return;
    this.setData({ target: { orderId, chefNickname: o.chefNickname, dishId, dishName: d.dishName, slotType: d.slotType, coverUrl: d.coverUrl }, form: { ...EMPTY_FORM, tags: [] }, photoSrc: '' });
  },

  onCloseReview() {
    if (this.data.submitting) return; // 提交中不许关，防重复
    this.setData({ target: null, photoSrc: '', form: { ...EMPTY_FORM, tags: [] } });
  },

  onStop() { /* 阻止点击弹层内容冒泡到遮罩 */ },

  onPickStar(e: WechatMiniprogram.TouchEvent<{ value: number }>) {
    const value = Number(e.currentTarget.dataset.value);
    this.setData({ 'form.rating': this.data.form.rating === value ? 0 : value });
  },

  onToggleTag(e: WechatMiniprogram.TouchEvent<{ tag: string }>) {
    const tag = e.currentTarget.dataset.tag ?? '';
    const cur = this.data.form.tags;
    const next = cur.includes(tag) ? cur.filter((t) => t !== tag) : cur.length >= 8 ? cur : [...cur, tag];
    this.setData({ 'form.tags': next });
  },

  onCommentInput(e: WechatMiniprogram.Input) {
    this.setData({ 'form.comment': (e.detail.value ?? '').slice(0, 300) });
  },

  onClearComment() {
    this.setData({ 'form.comment': '' });
  },

  /** 拍照 / 相册选成品照 → 上传；传图后默认开启「同步为菜单封面」 */
  onPickPhoto() {
    if (this.data.uploading) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['camera', 'album'],
      sizeType: ['compressed'],
      success: (res) => {
        const file = res.tempFiles[0];
        if (!file) return;
        void this.uploadPhoto(file.tempFilePath);
      },
    });
  },

  async uploadPhoto(filePath: string) {
    this.setData({ uploading: true });
    try {
      const up = await uploadMedia(filePath);
      this.setData({ 'form.photoUrl': up.url, photoSrc: resolveMediaUrl(up.url), 'form.syncToCover': true });
    } catch {
      /* handled */
    } finally {
      this.setData({ uploading: false });
    }
  },

  onRemovePhoto() {
    this.setData({ 'form.photoUrl': null, 'form.syncToCover': false, photoSrc: '' });
  },

  onToggleSync(e: WechatMiniprogram.SwitchChange) {
    this.setData({ 'form.syncToCover': !!e.detail.value && !!this.data.form.photoUrl });
  },

  onPreviewFormPhoto() {
    if (this.data.photoSrc) wx.previewImage({ current: this.data.photoSrc, urls: [this.data.photoSrc] });
  },

  async onSubmitReview() {
    if (this.data.submitting || this.data.uploading) return; // 防双击提交锁
    const t = this.data.target;
    const f = this.data.form;
    if (!t) return;
    if (f.rating < 1) {
      wx.showToast({ title: '先打个星吧', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    try {
      const r = await v3.createOrderReview(t.orderId, {
        dishId: t.dishId,
        rating: f.rating,
        praiseTags: f.tags,
        comment: f.comment || null,
        photoUrl: f.photoUrl,
        syncToCover: f.syncToCover,
      });
      wx.showToast({ title: r.coverSynced ? '打卡成功，封面已更新' : '打卡成功', icon: 'none' });
      this.setData({ target: null, photoSrc: '', form: { ...EMPTY_FORM, tags: [] } });
      await this.refreshCheckin();
    } catch {
      /* handled */
    } finally {
      this.setData({ submitting: false });
    }
  },

  onPreviewFeedPhoto(e: WechatMiniprogram.TouchEvent<{ src: string }>) {
    const src = e.currentTarget.dataset.src;
    if (!src) return;
    const urls = this.data.feed.map((r) => r.photoSrc).filter(Boolean);
    wx.previewImage({ current: src, urls: urls.length ? urls : [src] });
  },

  // ================= 日历与榜单 =================
  async refreshCalendar() {
    if (this.data.loadingCalendar) return;
    const month = this.data.month || currentShanghaiMonth();
    this.setData({ loadingCalendar: true, month });
    try {
      const stats = await v3.diningStats(month);
      // 服务端月份以回包为准（切月后回传的 month 与请求一致）
      this.applyStats(stats, month, this.data.rankTab, this.data.selectedDate);
    } catch {
      /* handled */
    } finally {
      this.setData({ loadingCalendar: false });
    }
  },

  applyStats(stats: DiningStats | null, month: string, rankKey: RankKey, selectedDate: string) {
    const cal = stats?.calendar ?? null;
    const mealsByDate: Record<string, number> = {};
    for (const d of cal?.days ?? []) mealsByDate[d.date] = d.mealCount;
    const cells = buildMonthCells(month, mealsByDate, selectedDate);
    const day = selectedDate ? cal?.days.find((d) => d.date === selectedDate) : undefined;
    const dayDetail: DayDetail | null = selectedDate
      ? { date: selectedDate, mealCount: day?.mealCount ?? 0, reviewCount: day?.reviewCount ?? 0, dishes: day?.dishes ?? [], photos: day?.photos ?? [], photoSrcs: (day?.photos ?? []).map(resolveMediaUrl) }
      : null;
    const rt = RANK_TABS.find((r) => r.key === rankKey) ?? RANK_TABS[0];
    this.setData({ stats, calendar: cal, cells, dayDetail, rankRows: decorateRank(stats, rankKey), rankHint: rt.hint, rankEmpty: rt.empty, badges: (stats?.chefBadges ?? []).map(decorateBadge) });
  },

  onShiftMonth(e: WechatMiniprogram.TouchEvent<{ delta: number }>) {
    const delta = Number(e.currentTarget.dataset.delta);
    if (!delta) return;
    const next = shiftMonth(this.data.month || currentShanghaiMonth(), delta);
    this.setData({ month: next, selectedDate: '', calendar: null, rankRows: [], dayDetail: null });
    void this.refreshCalendar();
  },

  onPickDate(e: WechatMiniprogram.TouchEvent<{ date: string }>) {
    const date = e.currentTarget.dataset.date ?? '';
    if (!date) return;
    this.setData({ selectedDate: date });
    this.applyStats(this.data.stats ?? null, this.data.month, this.data.rankTab, date);
  },

  onSwitchRank(e: WechatMiniprogram.TouchEvent<{ key: string }>) {
    const key = e.currentTarget.dataset.key as RankKey;
    if (!key || key === this.data.rankTab) return;
    const rt = RANK_TABS.find((r) => r.key === key)!;
    this.setData({ rankTab: key, rankRows: decorateRank(this.data.stats ?? null, key), rankHint: rt.hint, rankEmpty: rt.empty });
  },

  onPreviewDayPhoto(e: WechatMiniprogram.TouchEvent<{ src: string }>) {
    const src = e.currentTarget.dataset.src;
    const urls = this.data.dayDetail?.photoSrcs ?? [];
    if (src) wx.previewImage({ current: src, urls: urls.length ? urls : [src] });
  },

  // ================= 厨神徽章 =================
  async refreshBadges() {
    if (this.data.loadingBadges) return;
    this.setData({ loadingBadges: true });
    try {
      const stats = await v3.diningStats();
      this.applyStats(stats, stats.calendar.month, this.data.rankTab, this.data.selectedDate);
    } catch {
      /* handled */
    } finally {
      this.setData({ loadingBadges: false });
    }
  },
});
