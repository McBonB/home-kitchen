import { ORDER_FLOW } from '../../../shared/constants';
import { v104, v2, api, setRole, setToken, goRoleHome, resolveMediaUrl, type ChefViewV2, type CustomerBillView, type MenuDish, type Order, type PlannedConsumption, type ShoppingList, ORDER_STATUS_LABEL, PAYMENT_LABEL } from '../../../services/api';
import { BILL_STATUS_LABEL, fmtWarmCopy, fmtTime, qtyText } from '../../../services/fmt';
import { buildBuy, checkoutPayload, fifoRow, pickPraise, stepLabel, stepQty, toConsumptions, EMPTY_LIST, type BuyRow, type FifoRow } from './workbench';
type BoardKey = 'OPEN' | 'TIRED_QUICK_ONLY' | 'STRIKE_SWAP';
const BOARD_OPTIONS: Array<{ key: BoardKey; mark: string; label: string }> = [
  { key: 'OPEN', mark: '开', label: '火力全开' },
  { key: 'TIRED_QUICK_ONLY', mark: '累', label: '有点累' },
  { key: 'STRIKE_SWAP', mark: '停', label: '罢工甩锅' },
];
type Seg = 'pending' | 'active' | 'done';
/** 工作台阶段：优先级 COOKING > PREPARING > PENDING */
type Stage = 'PENDING' | 'PREPARING' | 'COOKING';
const STAGE_RANK: Record<Stage, number> = { COOKING: 0, PREPARING: 1, PENDING: 2 };
const STAGE_CN: Record<Stage, string> = { PENDING: '第 1 步 · 接单', PREPARING: '第 2 步 · 采购与备料', COOKING: '第 3 步 · 制作菜品' };

interface BillRow { id: string; orderId: string | null; paymentText: string; statusText: string; status: string }
type UiOrder = ReturnType<typeof decorate>;
interface ViewItem { id: string; dishNameSnapshot: string; quantity: number; tasteTags: string[] | null; coverUrl: string | null; slotType: string | null; itemNote: string | null }
interface ActiveDish { id: string; name: string; quantity: number; tasteText: string; coverUrl: string | null; slotType: string; note: string }
interface ActiveView {
  id: string;
  stage: '' | Stage;
  dinerNickname: string;
  note: string;
  dishes: ActiveDish[];
  bills: BillRow[];
}
interface AddDish { id: string; name: string; coverUrl: string | null; slotType: string; quantity: number; tasteChips: Array<{ tag: string; on: boolean }> }
interface Pill { id: string; label: string; statusText: string }
interface CookDish {
  id: string;
  name: string;
  quantity: number;
  tasteText: string;
  coverUrl: string | null;
  slotType: string;
  ingredients: CookRow[];
  steps: CookRow[];
}
interface CookRow { key: string; checked: boolean }

/** 加菜提交前按后端限制校验，返回拦截文案；合法返回空串 */
function addItemsError(items: Array<{ dishId: string; quantity: number; tasteTags: string[] }>) {
  if (!items.length) return '先选要加的菜和份数';
  if (items.length > MAX_ADD_ITEMS) return `一次最多加 ${MAX_ADD_ITEMS} 道菜`;
  if (items.some((it) => !Number.isInteger(it.quantity) || it.quantity < 1 || it.quantity > MAX_ADD_QTY)) return `每道菜一次最多加 ${MAX_ADD_QTY} 份`;
  if (items.some((it) => it.tasteTags.length > MAX_TASTE_TAGS)) return `每道菜最多选 ${MAX_TASTE_TAGS} 个口味`;
  return '';
}

function decorateBill(b: CustomerBillView): BillRow {
  return { id: b.id, orderId: b.orderId, paymentText: `${b.amount} ${PAYMENT_LABEL[b.paymentType] ?? b.paymentType}`, statusText: BILL_STATUS_LABEL[b.status] ?? b.status, status: b.status };
}
function segOf(status: string): Seg {
  if (status === 'PENDING') return 'pending';
  if (status === 'PREPARING' || status === 'COOKING') return 'active';
  return 'done';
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
    itemNotes: o.items.filter((it) => it.itemNote || it.tasteTags.length).map((it) => `${it.dishNameSnapshot}：${[it.tasteTags.join('/'), fmtWarmCopy(it.itemNote)].filter(Boolean).join('，')}`),
    billText: live.map((b) => `${b.paymentText}（${b.statusText}）`).join(' · '),
    bills: bills.filter((b) => b.orderId === o.id),
  };
}
/** 临时加菜上限：与后端 addOrderItemsSchema 一致（单项份数、单次项数、每项口味标签数） */
const MAX_ADD_QTY = 20;
const MAX_ADD_ITEMS = 20;
const MAX_TASTE_TAGS = 5;
const K_CHECKS = 'hk_cook_checks_';
const checksKey = (orderId: string) => `${K_CHECKS}${orderId}`;
function readChecks(orderId: string): string[] {
  try {
    const v = wx.getStorageSync<unknown>(checksKey(orderId));
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * 大厨首页「当前该干嘛」一站式做饭工作台（原生 Tab 页）：
 * 顶部营业牌 → 主工作区（接单 → 采购备料 → 制作待办 → 表扬 → 实耗确认）→ 可收起的全部订单。
 */
Page({
  data: {
    seg: 'pending' as Seg,
    segs: [
      { key: 'pending', label: '待接单', list: [] as UiOrder[] },
      { key: 'active', label: '进行中', list: [] as UiOrder[] },
      { key: 'done', label: '已完成', list: [] as UiOrder[] },
    ],
    current: [] as UiOrder[],
    listOpen: false,
    loading: true,
    kitchen: null as { name: string } | null,
    chefStatusText: '',
    boardOptions: BOARD_OPTIONS,
    board: 'OPEN' as BoardKey,
    boardOpen: false,
    boardSaving: false,
    // ---------- 工作台 ----------
    stage: '' as '' | Stage,
    stageCn: '',
    wbError: false,
    activeId: '',
    activeIndex: 0,
    switcherOpen: false,
    /** 当前单详情在途：此时旧单视图已清空，所有写操作一律拦住 */
    activeLoading: false,
    pills: [] as Array<Pill & { dinerNickname?: string }>,
    active: null as ActiveView | null,
    // 阶段 2：采购
    buy: [] as BuyRow[],
    buyLock: '',
    // 阶段 2：临时加菜
    addOpen: false,
    addLoading: false,
    /** 加菜草稿绑定的订单：提交时必须仍等于 activeId，防止 A 单草稿写进 B 单 */
    addOrderId: '',
    menuDishes: [] as AddDish[],
    addCount: 0,
    addSubmitting: false,
    // 阶段 3：制作待办
    cook: [] as CookDish[],
    checks: {} as Record<string, boolean>,
    doneCount: 0,
    totalCount: 0,
    progressPct: 0,
    // 阶段 4：表扬 → 实耗确认
    praiseOpen: false,
    praiseText: '',
    praiseDishes: [] as string[],
    praiseHasDeduct: false,
    inventoryDeducted: false,
    planned: [] as FifoRow[],
    fifoOpen: false,
    fifoAllSkipped: false,
    fifoSubmitting: false,
    advancing: false,
  },
  _orders: [] as UiOrder[],
  _activeSeq: 0,
  onShow() {
    // 原生 Tab 页：每次显示都同步自定义 TabBar 的角色 / 高亮
    this.getTabBar()?.init?.();
    void this.refresh();
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const [res, kitchen, receivable, payable] = await Promise.all([api.orders(), v2.kitchenStatusV2(), v104.bills('receivable'), v104.bills('payable')]);
      const billRows = new Map<string, BillRow>();
      for (const b of [...receivable.items, ...payable.items]) billRows.set(b.id, decorateBill(b));
      const rows = [...billRows.values()];
      const all = (res.items as Order[]).map((o) => decorate(o, rows));
      this._orders = all;
      // 自动锁定：COOKING > PREPARING > PENDING；同级按下单先后
      const live = all.filter((o) => o.status in STAGE_RANK).sort((a, b) => STAGE_RANK[a.status as Stage] - STAGE_RANK[b.status as Stage] || a.createdAt.localeCompare(b.createdAt));
      const prev = this.data.activeId;
      const activeId = live.some((o) => o.id === prev) ? prev : (live[0]?.id ?? '');
      if (prev && activeId !== prev) this.resetOrderModals(); // 自动换单：旧单的弹层与加菜草稿一律作废
      if (prev && prev !== activeId && !live.some((o) => o.id === prev)) this.clearChecks(prev); // 这单已上菜 / 取消：顺手清掉勾选缓存
      this.setData({
        segs: [
          { key: 'pending', label: '待接单', list: all.filter((o) => o.seg === 'pending') },
          { key: 'active', label: '进行中', list: all.filter((o) => o.seg === 'active') },
          { key: 'done', label: '已完成', list: all.filter((o) => o.seg === 'done') },
        ],
        kitchen,
        chefStatusText: BOARD_OPTIONS.find((b) => b.key === kitchen.chefStatus)?.label ?? kitchen.chefStatus,
        board: (BOARD_OPTIONS.some((b) => b.key === kitchen.chefStatus) ? kitchen.chefStatus : 'OPEN') as BoardKey,
        pills: live.map((o) => ({ id: o.id, label: o.dishSummary, statusText: o.statusText })),
        activeId,
        activeIndex: Math.max(0, live.findIndex((o) => o.id === activeId)),
      });
      this.applySeg();
      await this.loadWorkbench(all.find((o) => o.id === activeId) ?? null);
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  /** 拉当前单的 chefView（封面 / 菜谱 / 计划消耗）+ 厨房买菜清单；在途令牌：切单 / 刷新重叠只认最后一次 */
  async loadWorkbench(order: UiOrder | null) {
    const token = (this._activeSeq = (this._activeSeq || 0) + 1);
    if (!order) {
      this._activeSeq = (this._activeSeq || 0) + 1; // 空选：之前在途的回包也作废
      this.setData({ ...this.emptyActive(), activeLoading: false });
      return;
    }
    // 换了单（或还没拉到过）：先清旧单视图再等回包，避免旧单界面配着新 activeId
    if (this.data.active?.id !== order.id) this.setData({ ...this.emptyActive(), praiseOpen: false, fifoOpen: false });
    this.setData({ activeLoading: true });
    try {
      const [view, list] = await Promise.all([v2.chefViewV2(order.id), v2.shoppingList().catch(() => EMPTY_LIST)]);
      if (token !== this._activeSeq || order.id !== this.data.activeId) return; // 过期回包：丢弃
      this.applyView(order.id, view, list);
    } catch {
      if (token !== this._activeSeq || order.id !== this.data.activeId) return;
      this.setData({ ...this.emptyActive(), wbError: true });
    } finally {
      if (token === this._activeSeq) this.setData({ activeLoading: false });
    }
  },
  /** 当前单视图的空状态（不含弹层开关） */
  emptyActive() {
    return { stage: '' as '' | Stage, stageCn: '', wbError: false, active: null as ActiveView | null, buy: [] as BuyRow[], cook: [] as CookDish[], checks: {} as Record<string, boolean>, doneCount: 0, totalCount: 0, progressPct: 0, planned: [] as FifoRow[], inventoryDeducted: false };
  },
  /** 写操作前置守卫：详情在途 / 视图与选中单不一致时拦住，并温和提示 */
  canOperate() {
    const d = this.data;
    if (d.activeLoading || !d.active || d.active.id !== d.activeId) {
      wx.showToast({ title: d.activeId ? '这一单的详情还在加载，稍等一下再点' : '现在没有在处理的订单', icon: 'none' });
      return false;
    }
    return true;
  },
  applyView(orderId: string, view: ChefViewV2, list: ShoppingList) {
    const raw = view.order as { status: string; dinerNickname: string; note: string | null; inventoryDeducted: boolean };
    const stage: '' | Stage = raw.status in STAGE_RANK ? (raw.status as Stage) : '';
    const dishes = (view.items as unknown as ViewItem[]).map((it) => ({ id: it.id, name: it.dishNameSnapshot, quantity: it.quantity, tasteText: (it.tasteTags ?? []).join('、'), coverUrl: it.coverUrl ?? null, slotType: it.slotType ?? 'OTHER', note: fmtWarmCopy(it.itemNote) }));
    const bills = (view.bills as CustomerBillView[]).map(decorateBill);
    const checks: Record<string, boolean> = {};
    for (const k of readChecks(orderId)) checks[k] = true;
    const cook = stage === 'COOKING' ? this.withChecks(view, checks) : [];
    const planned = (view.plannedConsumptions ?? []).map((c: PlannedConsumption) => fifoRow(c));
    this.setData({
      stage,
      stageCn: stage ? STAGE_CN[stage] : '',
      wbError: false,
      active: { id: orderId, stage, dinerNickname: raw.dinerNickname, note: fmtWarmCopy(raw.note), dishes, bills },
      buy: stage === 'PREPARING' ? buildBuy(view, list) : [],
      cook,
      checks,
      ...this.countChecks(cook),
      planned,
      inventoryDeducted: !!raw.inventoryDeducted,
      praiseOpen: false,
      fifoOpen: false,
    });
  },
  onSwitchActive(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.activeId || this.data.advancing) {
      if (this.data.switcherOpen) this.setData({ switcherOpen: false });
      return;
    }
    this._activeSeq = (this._activeSeq || 0) + 1; // 旧单在途回包立即作废
    const activeIndex = Math.max(0, this.data.pills.findIndex((p) => p.id === id));
    this.setData({ activeId: id, activeIndex, ...this.emptyActive(), fifoSubmitting: false, fifoAllSkipped: false, activeLoading: true, ...this.orderModalsReset() });
    void this.loadWorkbench((this._orders || []).find((o) => o.id === id) ?? null);
  },
  onStepActive(e: WechatMiniprogram.TouchEvent<{ dir: number }>) {
    const pills = this.data.pills;
    if (pills.length <= 1 || this.data.advancing) return;
    const dir = Number(e.currentTarget.dataset.dir) || 1;
    const cur = Math.max(0, pills.findIndex((p) => p.id === this.data.activeId));
    const next = pills[(cur + dir + pills.length) % pills.length];
    if (next) this.onSwitchActive({ currentTarget: { dataset: { id: next.id } } } as never);
  },
  onOpenSwitcher() {
    if (this.data.pills.length > 1) this.setData({ switcherOpen: true });
  },
  onCloseSwitcher() {
    this.setData({ switcherOpen: false });
  },
  onToggleBoard() {
    this.setData({ boardOpen: !this.data.boardOpen });
  },
  /** 依附于当前订单的弹层与草稿的空状态（手动切单 / 自动换单 / 加菜关闭与失配时统一用） */
  orderModalsReset() {
    return { praiseOpen: false, fifoOpen: false, addOpen: false, addLoading: false, switcherOpen: false, addOrderId: '', menuDishes: [] as AddDish[], addCount: 0 };
  },
  resetOrderModals() {
    this.setData(this.orderModalsReset());
  },

  // ---------- 阶段 1 → 2：接单；阶段 2 → 3：开始做菜（不弹实耗确认） ----------
  async onAccept() {
    await this.advance('PREPARING');
  },
  async onStartCooking() {
    await this.advance('COOKING');
  },
  async advance(next: 'PREPARING' | 'COOKING') {
    if (!this.canOperate() || this.data.advancing) return; // 加载态守卫 + 防连点
    this.setData({ advancing: true });
    try {
      await v104.updateOrderStatus(this.data.activeId, next);
      wx.showToast({ title: next === 'PREPARING' ? '已接单，先看看要买什么' : '开始做菜啦，照着清单一步步来', icon: 'none' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ advancing: false });
    }
  },

  // ---------- 阶段 2：已采购（单项 / 全部） ----------
  async onBuyOne(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    const row = this.data.buy.find((b) => b.ingredientId === id);
    if (!row || this.data.buyLock || !this.canOperate()) return; // 防连点锁
    await this.checkout([row], `「${row.name}」已入库`);
  },
  async onBuyAll() {
    if (this.data.buyLock || !this.data.buy.length || !this.canOperate()) return;
    await this.checkout(this.data.buy, `${this.data.buy.length} 项都已入库`);
  },
  async checkout(rows: BuyRow[], toast: string) {
    this.setData({ buyLock: rows[0].ingredientId, buy: this.data.buy.map((b) => ({ ...b, buying: rows.some((r) => r.ingredientId === b.ingredientId) })) });
    try {
      const payload = checkoutPayload(rows);
      if (!payload.batchItems.length && !payload.seasoningIngredientIds.length) {
        wx.showToast({ title: '这项不用补货', icon: 'none' });
        return;
      }
      await v2.checkout(payload);
      wx.showToast({ title: toast, icon: 'success' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ buyLock: '', buy: this.data.buy.map((b) => ({ ...b, buying: false })) });
    }
  },

  // ---------- 阶段 2：临时加道菜（0 自由文本：步进器 + 预设口味） ----------
  async onOpenAdd() {
    if (this.data.addOpen || !this.canOperate()) return;
    const orderId = this.data.activeId;
    // 每次打开都从空草稿开始，并记下绑定单；上一单 / 上一轮的勾选不带进来
    this.setData({ addOpen: true, addLoading: true, addOrderId: orderId, menuDishes: [], addCount: 0 });
    try {
      const m = await api.menu();
      if (!this.data.addOpen || this.data.addOrderId !== orderId) return; // 菜单回包前已关掉或换了单：丢弃
      const slotByCat: Record<string, string> = {};
      for (const c of m.categories ?? []) slotByCat[c.id] = c.slotType || 'OTHER';
      this.setData({ menuDishes: m.dishes.filter((d: MenuDish) => d.isActive).map((d) => ({ id: d.id, name: d.name, coverUrl: d.coverUrl, slotType: slotByCat[d.categoryId] || 'OTHER', quantity: 0, tasteChips: (d.tasteOptions ?? []).map((tag) => ({ tag, on: false })) })) });
    } catch {
      /* handled */
    } finally {
      if (this.data.addOrderId === orderId) this.setData({ addLoading: false });
    }
  },
  patchDish(id: string, fn: (d: AddDish) => AddDish) {
    const menuDishes = this.data.menuDishes.map((d) => (d.id === id ? fn(d) : d));
    this.setData({ menuDishes, addCount: menuDishes.reduce((s, d) => s + d.quantity, 0) });
  },
  onAddMinus(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    if (id) this.patchDish(id, (d) => ({ ...d, quantity: Math.max(0, d.quantity - 1) }));
  },
  onAddPlus(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    if (id) this.patchDish(id, (d) => ({ ...d, quantity: Math.min(MAX_ADD_QTY, d.quantity + 1) }));
  },
  onAddTaste(e: WechatMiniprogram.TouchEvent<{ id: string; tag: string }>) {
    const { id, tag } = e.currentTarget.dataset;
    if (!id || !tag) return;
    this.patchDish(id, (d) => ({ ...d, tasteChips: d.tasteChips.map((c) => (c.tag === tag ? { ...c, on: !c.on } : c)) }));
  },
  onAddClose() {
    if (this.data.addSubmitting) return;
    this.setData({ addOpen: false, addOrderId: '', menuDishes: [], addCount: 0 });
  },
  async onAddSubmit() {
    // 草稿必须仍属于当前显示的这一单；对不上（切过单 / 没开过弹窗）就把草稿整个作废，绝不写到别的单上
    const targetOrderId = this.data.addOrderId;
    if (!targetOrderId || targetOrderId !== this.data.activeId || this.data.active?.id !== targetOrderId) {
      this.resetOrderModals();
      return;
    }
    if (this.data.addSubmitting || !this.canOperate()) return; // 加载态守卫 + 防连点
    const items = this.data.menuDishes.filter((d) => d.quantity > 0).map((d) => ({ dishId: d.id, quantity: d.quantity, tasteTags: d.tasteChips.filter((c) => c.on).map((c) => c.tag) }));
    const bad = addItemsError(items);
    if (bad) {
      wx.showToast({ title: bad, icon: 'none' });
      return;
    }
    this.setData({ addSubmitting: true });
    try {
      await v104.addOrderItems(targetOrderId, items);
      this.setData({ addOpen: false, addOrderId: '', menuDishes: [], addCount: 0 });
      wx.showToast({ title: `已加 ${items.length} 道菜`, icon: 'success' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ addSubmitting: false });
    }
  },

  // ---------- 阶段 3：制作待办（勾选态按 orderId 持久化） ----------
  withChecks(view: ChefViewV2, checks: Record<string, boolean>): CookDish[] {
    const items = view.items as unknown as Array<{ id: string; dishNameSnapshot: string; quantity: number; tasteTags: string[] | null; coverUrl: string | null; slotType: string | null; steps: Array<{ stepOrder: number; instruction: string; imageUrl: string | null }> | null; ingredients: Array<{ ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; requiredQty: number; isOptional: boolean }> | null }>;
    return items.map((it) => {
      const k = `${it.id}:`;
      return {
        id: it.id,
        name: it.dishNameSnapshot,
        quantity: it.quantity,
        tasteText: (it.tasteTags ?? []).join('、'),
        coverUrl: it.coverUrl ?? null,
        slotType: it.slotType ?? 'OTHER',
        ingredients: (it.ingredients ?? []).map((g) => ({ key: `${k}g:${g.ingredientId}`, name: g.name, iconKey: g.iconKey, imageUrl: g.imageUrl, qtyText: qtyText(g.requiredQty), unit: g.unit, isOptional: !!g.isOptional, checked: !!checks[`${k}g:${g.ingredientId}`] })),
        steps: (it.steps ?? []).map((s) => ({ key: `${k}s:${s.stepOrder}`, stepOrder: s.stepOrder, stepLabel: stepLabel(s.stepOrder), instruction: s.instruction, imgSrc: resolveMediaUrl(s.imageUrl), checked: !!checks[`${k}s:${s.stepOrder}`] })),
      };
    });
  },
  countChecks(cook: CookDish[]) {
    let doneCount = 0;
    let totalCount = 0;
    for (const d of cook) for (const row of [...d.ingredients, ...d.steps]) {
      totalCount++;
      if (row.checked) doneCount++;
    }
    return { doneCount, totalCount, progressPct: totalCount ? Math.round((doneCount / totalCount) * 100) : 0 };
  },
  onToggleCheck(e: WechatMiniprogram.TouchEvent<{ key: string }>) {
    const key = e.currentTarget.dataset.key;
    if (!key || !this.canOperate()) return;
    const checks: Record<string, boolean> = { ...this.data.checks, [key]: !this.data.checks[key] };
    const mark = (d: CookDish): CookDish => ({ ...d, ingredients: d.ingredients.map((r) => ({ ...r, checked: !!checks[r.key] })), steps: d.steps.map((r) => ({ ...r, checked: !!checks[r.key] })) });
    const cook = this.data.cook.map(mark);
    this.setData({ checks, cook, ...this.countChecks(cook) });
    try {
      wx.setStorageSync(checksKey(this.data.activeId), Object.keys(checks).filter((k) => checks[k]));
    } catch {
      /* 存储满了也不影响本次做饭 */
    }
  },
  clearChecks(orderId: string) {
    try {
      wx.removeStorageSync(checksKey(orderId));
    } catch {
      /* handled */
    }
  },

  // ---------- 阶段 4：制作完毕 → 暖心表扬 → 实耗确认 ----------
  onFinishCooking() {
    if (this.data.advancing || !this.canOperate()) return;
    this.setData({
      praiseOpen: true,
      praiseText: pickPraise(),
      praiseDishes: (this.data.active?.dishes ?? []).map((d) => `${d.name} ×${d.quantity}`),
      praiseHasDeduct: this.data.planned.length > 0 && !this.data.inventoryDeducted,
    });
  },
  onPraiseClose() {
    if (!this.data.advancing) this.setData({ praiseOpen: false });
  },
  onPraiseDeduct() {
    if (!this.canOperate()) return;
    this.setData({ praiseOpen: false, fifoOpen: true, planned: this.data.planned.map((r) => ({ ...r, skipped: false })), fifoAllSkipped: false });
  },
  onPraiseServe() {
    void this.serve();
  },
  async serve(consumptions?: Array<{ ingredientId: string; qty: number }>) {
    if (!this.canOperate() || this.data.advancing) return; // 加载态守卫 + 防连点
    const id = this.data.activeId;
    this.setData({ advancing: true });
    try {
      if (consumptions) {
        await v2.updateOrderStatusWithDeduction(id, 'SERVED', consumptions);
        wx.showToast({ title: '开饭啦，库存已更新', icon: 'none' });
      } else {
        await v104.updateOrderStatus(id, 'SERVED');
        wx.showToast({ title: '开饭啦！', icon: 'success' });
      }
      this.clearChecks(id);
      this.setData({ praiseOpen: false, fifoOpen: false });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ advancing: false });
    }
  },
  onFifoMinus(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    this.stepFifo(e.currentTarget.dataset.id, -1);
  },
  onFifoPlus(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    this.stepFifo(e.currentTarget.dataset.id, 1);
  },
  stepFifo(id: string | undefined, dir: -1 | 1) {
    if (!id) return;
    this.setData({ planned: this.data.planned.map((r) => (r.ingredientId === id && !r.skipped ? { ...r, qtyText: stepQty(Number(r.qtyText), r.step * dir) } : r)) });
  },
  onFifoQty(e: WechatMiniprogram.Input<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    this.setData({ planned: this.data.planned.map((r) => (r.ingredientId === id && !r.skipped ? { ...r, qtyText: e.detail.value } : r)) });
  },
  onFifoSkip(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    this.patchFifo((r) => (r.ingredientId === id ? { ...r, skipped: !r.skipped } : r));
  },
  onFifoSkipAll() {
    const all = this.data.planned.every((r) => r.skipped);
    this.patchFifo((r) => ({ ...r, skipped: !all }));
  },
  patchFifo(fn: (r: FifoRow) => FifoRow) {
    const planned = this.data.planned.map(fn);
    this.setData({ planned, fifoAllSkipped: planned.length > 0 && planned.every((r) => r.skipped) });
  },
  /** 返回：实耗弹窗 → 回到表扬弹窗 */
  onFifoBack() {
    if (!this.data.fifoSubmitting) this.setData({ fifoOpen: false, praiseOpen: true });
  },
  onFifoClose() {
    if (!this.data.fifoSubmitting) this.setData({ fifoOpen: false });
  },
  async onFifoConfirm() {
    if (this.data.fifoSubmitting || this.data.advancing || !this.canOperate()) return; // 防连点
    const { consumptions, badName } = toConsumptions(this.data.planned);
    if (badName) {
      wx.showToast({ title: `「${badName}」实耗要填 0 到 99999 之间的数`, icon: 'none' });
      return;
    }
    this.setData({ fifoSubmitting: true });
    try {
      await this.serve(consumptions);
    } finally {
      this.setData({ fifoSubmitting: false });
    }
  },
  noop() {},

  // ---------- 营业牌 / 全部订单 ----------
  onBoardPick(e: WechatMiniprogram.TouchEvent<{ key: BoardKey }>) {
    const key = e.currentTarget.dataset.key;
    if (!key || this.data.boardSaving) return;
    this.setData({ board: key });
    void this.saveBoard();
  },
  async saveBoard() {
    if (this.data.boardSaving) return; // 防连点
    this.setData({ boardSaving: true });
    try {
      const r = await v2.setChefStatus({ chefStatus: this.data.board });
      this.setData({ chefStatusText: BOARD_OPTIONS.find((b) => b.key === r.chefStatus)?.label ?? r.chefStatus, boardOpen: false });
      if (r.chefStatus === 'STRIKE_SWAP') {
        wx.showToast({ title: '已甩锅，切回食客视角', icon: 'none' });
        const sw = await api.switchRole('DINER');
        setToken(sw.token);
        setRole(sw.currentRole);
        goRoleHome(sw.currentRole);
        return;
      }
      wx.showToast({ title: '营业牌已更新', icon: 'none' });
    } catch {
      /* handled */
    } finally {
      this.setData({ boardSaving: false });
    }
  },
  onToggleList() {
    this.setData({ listOpen: !this.data.listOpen });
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
  onOpenDetail(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: `/pages/chef/order-detail/index?id=${encodeURIComponent(id)}` });
  },
});
