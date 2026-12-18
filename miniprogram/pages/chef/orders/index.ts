import { ORDER_FLOW } from '../../../shared/constants';
import { v104, v2, api, type ChefStatus, type CustomerBillView, type Order, ORDER_STATUS_LABEL, PAYMENT_LABEL } from '../../../services/api';
import { BILL_STATUS_LABEL, fmtTime } from '../../../services/fmt';
import { wishes, resolveWish, resolveMediaUrl, type Wish } from '../../../services/api';

const DEFAULT_DECLINE_REPLY = '大厨记下啦，下次安排';

type BoardKey = 'OPEN' | 'TIRED_QUICK_ONLY' | 'STRIKE_SWAP';
const BOARD_OPTIONS: Array<{ key: BoardKey; emoji: string; label: string }> = [
  { key: 'OPEN', emoji: '🔥', label: '火力全开' },
  { key: 'TIRED_QUICK_ONLY', emoji: '😮‍💨', label: '有点累' },
  { key: 'STRIKE_SWAP', emoji: '🪧', label: '罢工甩锅' },
];

type Seg = 'pending' | 'active' | 'done';
interface BillRow {
  id: string;
  orderId: string | null;
  paymentText: string;
  statusText: string;
  status: string;
}
type UiOrder = ReturnType<typeof decorate>;

function decorateBill(b: CustomerBillView): BillRow {
  return { id: b.id, orderId: b.orderId, paymentText: `${b.amount} ${PAYMENT_LABEL[b.paymentType] ?? b.paymentType}`, statusText: BILL_STATUS_LABEL[b.status] ?? b.status, status: b.status };
}

function segOf(status: string): Seg {
  if (status === 'PENDING') return 'pending';
  if (status === 'PREPARING' || status === 'COOKING') return 'active';
  return 'done';
}

interface WishRow extends Wish { bountyText: string; refSrc: string; timeText: string }
function decorateWish(w: Wish): WishRow {
  return { ...w, bountyText: `${w.bountyAmount} ${PAYMENT_LABEL[w.bountyPaymentType] ?? w.bountyPaymentType}`, refSrc: resolveMediaUrl(w.referenceImageUrl), timeText: fmtTime(w.createdAt) };
}

function decorate(o: Order, bills: BillRow[]) {
  const idx = (ORDER_FLOW as readonly string[]).indexOf(o.status);
  const dishSummary = o.items.map((it) => `${it.dishNameSnapshot}×${it.quantity}`).join('、');
  const live = bills.filter((b) => b.status === 'PENDING' || b.status === 'COMPLETED');
  return {
    ...o,
    seg: segOf(o.status),
    statusText: ORDER_STATUS_LABEL[o.status] ?? o.status,
    step: o.status === 'CANCELLED' ? 0 : idx + 1,
    cancelled: o.status === 'CANCELLED',
    timeText: fmtTime(o.createdAt),
    dishSummary,
    itemNotes: o.items.filter((it) => it.itemNote || it.tasteTags.length).map((it) => `${it.dishNameSnapshot}：${[it.tasteTags.join('/'), it.itemNote].filter(Boolean).join('，')}`),
    billText: live.map((b) => `${b.paymentText}（${b.statusText}）`).join(' · '),
    bills: bills.filter((b) => b.orderId === o.id),
  };
}

/** 大厨「接单台」（原生 Tab 页）：待接单 / 进行中 / 已完成 三段；卡片整张点开进一页三联动详情。 */
Page({
  data: {
    seg: 'pending' as Seg,
    segs: [
      { key: 'pending', label: '待接单', list: [] as UiOrder[] },
      { key: 'active', label: '进行中', list: [] as UiOrder[] },
      { key: 'done', label: '已完成', list: [] as UiOrder[] },
    ],
    current: [] as UiOrder[],
    loading: true,
    kitchen: null as { name: string } | null,
    chefStatusText: '',
    // 🪧 今日营业牌
    boardOptions: BOARD_OPTIONS,
    board: 'OPEN' as BoardKey,
    boardNote: '',
    boardSaving: false,
    // ✨ 待接招许愿（仅 openWishes.length > 0 时显示提示卡）
    openWishes: [] as WishRow[],
    wishBusyId: '' as string,
    declineOpen: false,
    declineTarget: null as WishRow | null,
    declineReply: '',
  },
  onShow() {
    // 原生 Tab 页：每次显示都同步自定义 TabBar 的角色 / 高亮
    this.getTabBar()?.init?.();
    void this.refresh();
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const [res, kitchen, receivable, payable, wishList] = await Promise.all([
        api.orders(), v2.kitchenStatusV2(), v104.bills('receivable'), v104.bills('payable'),
        // 许愿列表拉不到不影响接单台主流程
        wishes.list('OPEN').catch(() => ({ items: [] as Wish[], openCount: 0 })),
      ]);
      // 本单账单：同一订单在两个视角里只会出现一次，按 id 去重合并
      const billRows = new Map<string, BillRow>();
      for (const b of [...receivable.items, ...payable.items]) billRows.set(b.id, decorateBill(b));
      const rows = [...billRows.values()];
      const all = (res.items as Order[]).map((o) => decorate(o, rows));
      this.setData({
        segs: [
          { key: 'pending', label: '待接单', list: all.filter((o) => o.seg === 'pending') },
          { key: 'active', label: '进行中', list: all.filter((o) => o.seg === 'active') },
          { key: 'done', label: '已完成', list: all.filter((o) => o.seg === 'done') },
        ],
        kitchen,
        chefStatusText: BOARD_OPTIONS.find((b) => b.key === kitchen.chefStatus)?.label ?? kitchen.chefStatus,
        board: (BOARD_OPTIONS.some((b) => b.key === kitchen.chefStatus) ? kitchen.chefStatus : 'OPEN') as BoardKey,
        boardNote: kitchen.chefStatusNote ?? '',
        openWishes: wishList.items.map(decorateWish),
      });
      this.applySeg();
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  applySeg() {
    const seg = this.data.seg;
    this.setData({ current: this.data.segs.find((s) => s.key === seg)?.list ?? [] });
  },
  onSeg(e: WechatMiniprogram.TouchEvent<{ seg: Seg }>) {
    const seg = e.currentTarget.dataset.seg;
    if (!seg || seg === this.data.seg) return;
    this.setData({ seg });
    this.applySeg();
  },
  // ---------- 🪧 今日营业牌 ----------
  onBoardPick(e: WechatMiniprogram.TouchEvent<{ key: BoardKey }>) {
    const key = e.currentTarget.dataset.key;
    if (!key || this.data.boardSaving) return;
    this.setData({ board: key });
    void this.saveBoard();
  },
  onBoardNote(e: WechatMiniprogram.Input) {
    this.setData({ boardNote: e.detail.value });
  },
  onBoardNoteDone() {
    if (this.data.boardSaving) return;
    void this.saveBoard();
  },
  async saveBoard() {
    if (this.data.boardSaving) return; // 防连点
    this.setData({ boardSaving: true });
    try {
      const r = await v2.setChefStatus({ chefStatus: this.data.board, chefStatusNote: this.data.boardNote.trim() });
      this.setData({ chefStatusText: BOARD_OPTIONS.find((b) => b.key === r.chefStatus)?.label ?? r.chefStatus, boardNote: r.chefStatusNote ?? '' });
      wx.showToast({ title: this.data.board === 'STRIKE_SWAP' ? '已甩锅，喊对方接棒啦' : '营业牌已更新', icon: 'none' });
    } catch {
      /* handled */
    } finally {
      this.setData({ boardSaving: false });
    }
  },
  // ---------- ✨ 待接招许愿 ----------
  onWishAccept(e: WechatMiniprogram.TouchEvent<{ id: string; name: string }>) {
    const { id, name } = e.currentTarget.dataset;
    if (!id || this.data.wishBusyId) return; // 防双击
    wx.showModal({
      title: '一键接招',
      content: `把「${name ?? ''}」直接加进菜单（沿用许愿的悬赏作为默认支付与标价）？`,
      success: (res) => {
        if (res.confirm) void this.resolveWish(id, { action: 'ACCEPTED' }, '接招成功，新菜已上架 ✨');
      },
    });
  },
  onWishEdit(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: `/pages/chef/dish-edit/index?wishId=${encodeURIComponent(id)}` });
  },
  onWishDecline(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    const target = this.data.openWishes.find((w) => w.id === id);
    if (!target || this.data.wishBusyId) return;
    this.setData({ declineOpen: true, declineTarget: target, declineReply: '' });
  },
  onDeclineInput(e: WechatMiniprogram.TextareaInput) {
    this.setData({ declineReply: e.detail.value });
  },
  onCloseDecline() {
    if (this.data.wishBusyId) return;
    this.setData({ declineOpen: false });
  },
  noop() {},
  async onDeclineSubmit() {
    const target = this.data.declineTarget;
    if (!target || this.data.wishBusyId) return;
    await this.resolveWish(target.id, { action: 'DECLINED', chefReply: this.data.declineReply.trim() || DEFAULT_DECLINE_REPLY }, '已温柔退回');
    this.setData({ declineOpen: false });
  },
  async resolveWish(id: string, payload: Parameters<typeof resolveWish>[1], okText: string) {
    this.setData({ wishBusyId: id });
    try {
      await resolveWish(id, payload);
      wx.showToast({ title: okText, icon: 'none' });
      await this.refresh();
    } catch {
      /* 400 已处理 / 404：Toast 已由 api 层处理；以服务端为准刷新 */
      try {
        await this.refresh();
      } catch {
        /* handled */
      }
    } finally {
      this.setData({ wishBusyId: '' });
    }
  },
  onOpenDetail(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: `/pages/chef/order-detail/index?id=${encodeURIComponent(id)}` });
  },
});
