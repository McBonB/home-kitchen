import { PAYMENT_TYPES, type PaymentType } from '../../../shared/constants';
import { wishes, createWish, uploadMedia, resolveMediaUrl, PAYMENT_LABEL, WISH_STATUS_LABEL, type Wish } from '../../../services/api';
import { fmtTime } from '../../../services/fmt';

const PAYMENT_LABELS = PAYMENT_TYPES.map((t) => PAYMENT_LABEL[t]);
const AMOUNTS = [1, 2, 3, 5, 9];
const STATUS_TABS: Array<{ key: '' | 'OPEN' | 'ACCEPTED' | 'DECLINED'; label: string }> = [
  { key: '', label: '全部' },
  { key: 'OPEN', label: '待接招' },
  { key: 'ACCEPTED', label: '已接招' },
  { key: 'DECLINED', label: '已退回' },
];

interface WishRow extends Wish {
  statusText: string;
  bountyText: string;
  refSrc: string;
  timeText: string;
  open: boolean;
}

function decorate(w: Wish): WishRow {
  return {
    ...w,
    statusText: WISH_STATUS_LABEL[w.status] ?? w.status,
    bountyText: `${w.bountyAmount} ${PAYMENT_LABEL[w.bountyPaymentType] ?? w.bountyPaymentType}`,
    refSrc: resolveMediaUrl(w.referenceImageUrl),
    timeText: fmtTime(w.createdAt),
    open: w.status === 'OPEN',
  };
}

function emptyForm() {
  return { dishName: '', referenceImageUrl: null as string | null, refSrc: '', bountyPaymentType: 'HUG' as PaymentType, bountyAmount: 1, note: '' };
}

/** ✨ 想吃许愿池（普通子页）：许愿列表 + 提交弹窗（参考图上传、悬赏方式与数量、备注，防双击）。 */
Page({
  data: {
    tabs: STATUS_TABS,
    tab: '' as '' | 'OPEN' | 'ACCEPTED' | 'DECLINED',
    items: [] as WishRow[],
    openCount: 0,
    loading: true,
    formOpen: false,
    form: emptyForm(),
    paymentLabels: PAYMENT_LABELS,
    paymentIndex: PAYMENT_TYPES.indexOf('HUG'),
    amounts: AMOUNTS,
    submitting: false,
  },
  onShow() {
    void this.refresh();
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const r = await wishes.list(this.data.tab || undefined);
      this.setData({ items: r.items.map(decorate), openCount: r.openCount });
    } catch {
      /* Toast 已由 api 层处理 */
    } finally {
      this.setData({ loading: false });
    }
  },
  onTab(e: WechatMiniprogram.TouchEvent<{ key: '' | 'OPEN' | 'ACCEPTED' | 'DECLINED' }>) {
    const key = e.currentTarget.dataset.key ?? '';
    if (key === this.data.tab) return;
    this.setData({ tab: key });
    void this.refresh();
  },

  // ---------- 提交弹窗 ----------
  onOpenForm() {
    this.setData({ formOpen: true, form: emptyForm(), paymentIndex: PAYMENT_TYPES.indexOf('HUG') });
  },
  onCloseForm() {
    if (this.data.submitting) return;
    this.setData({ formOpen: false });
  },
  noop() {},
  onInputName(e: WechatMiniprogram.Input) {
    this.setData({ form: { ...this.data.form, dishName: e.detail.value } });
  },
  onInputNote(e: WechatMiniprogram.TextareaInput) {
    this.setData({ form: { ...this.data.form, note: e.detail.value } });
  },
  async onPickRef() {
    try {
      const res = await new Promise<WechatMiniprogram.ChooseMediaSuccessCallbackResult>((resolve, reject) =>
        wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['album', 'camera'], sizeType: ['compressed'], success: resolve, fail: reject }),
      );
      const file = res.tempFiles[0];
      if (!file) return;
      wx.showLoading({ title: '压缩中…', mask: true });
      try {
        const up = await uploadMedia(file.tempFilePath);
        this.setData({ form: { ...this.data.form, referenceImageUrl: up.url, refSrc: resolveMediaUrl(up.url) } });
      } finally {
        wx.hideLoading();
      }
    } catch (e) {
      if (!(e as { errMsg?: string }).errMsg?.includes('cancel') && !(e instanceof Error && e.name === 'ApiError')) wx.showToast({ title: '选图失败，再试一次', icon: 'none' });
    }
  },
  onRemoveRef() {
    this.setData({ form: { ...this.data.form, referenceImageUrl: null, refSrc: '' } });
  },
  onPreviewRef(e: WechatMiniprogram.TouchEvent<{ src: string }>) {
    const src = e.currentTarget.dataset.src;
    if (src) wx.previewImage({ urls: [src] });
  },
  onPickPayment(e: WechatMiniprogram.PickerChange) {
    const paymentIndex = Number(e.detail.value);
    this.setData({ paymentIndex, form: { ...this.data.form, bountyPaymentType: PAYMENT_TYPES[paymentIndex] } });
  },
  onPickAmount(e: WechatMiniprogram.TouchEvent<{ n: number }>) {
    const n = Number(e.currentTarget.dataset.n);
    if (n >= 1 && n <= 99) this.setData({ form: { ...this.data.form, bountyAmount: n } });
  },
  onInputAmount(e: WechatMiniprogram.Input) {
    const n = Number(e.detail.value);
    if (n >= 1 && n <= 99) this.setData({ form: { ...this.data.form, bountyAmount: n } });
  },
  async onSubmit() {
    if (!this.data.formOpen || this.data.submitting) return; // 防双击
    const f = this.data.form;
    const dishName = f.dishName.trim();
    if (!dishName) return void wx.showToast({ title: '先写想吃的菜名', icon: 'none' });
    this.setData({ submitting: true });
    try {
      await createWish({ dishName, referenceImageUrl: f.referenceImageUrl, bountyPaymentType: f.bountyPaymentType, bountyAmount: f.bountyAmount, note: f.note.trim() || null });
      wx.showToast({ title: '许愿成功，等大厨接招 ✨', icon: 'none' });
      this.setData({ formOpen: false });
      await this.refresh();
    } catch {
      /* Toast 已由 api 层处理 */
    } finally {
      this.setData({ submitting: false });
    }
  },
});
