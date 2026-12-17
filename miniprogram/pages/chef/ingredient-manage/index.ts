import { STORAGE_ZONES, TRACKING_MODES } from '../../../shared/constants';
import { INGREDIENT_ICONS, IngredientIconPreset, getIngredientIcon, matchIngredientIcon } from '../../../shared/ingredient-icons';
import { api, Ingredient, uploadMedia } from '../../../services/api';
import { buildIngredientSavePayload } from './payload';

const ZONE_LABEL: Record<string, string> = { FRIDGE: '冷藏', FREEZER: '冷冻', PANTRY: '常温', SEASONING: '调料' };
const MODE_LABEL: Record<string, string> = { BATCH: '按批次（有保质期）', STATUS: '常备（够/少/没）' };
const ZONES = [{ key: '', label: '全部' }, ...STORAGE_ZONES.map((z) => ({ key: z, label: ZONE_LABEL[z] }))];
const ZONE_LABELS = STORAGE_ZONES.map((z) => ZONE_LABEL[z]);
const MODE_LABELS = TRACKING_MODES.map((m) => MODE_LABEL[m]);

function emptyForm() {
  return { id: '', name: '', unit: '份', iconKey: null as string | null, imageUrl: null as string | null, storageZone: 'FRIDGE', trackingMode: 'BATCH', defaultShelfLifeDays: 7, expiryWarnDays: 2 };
}

Page({
  data: {
    zones: ZONES,
    zone: '',
    query: '',
    items: [] as Ingredient[],
    loading: true,
    editing: false,
    saving: false,
    form: emptyForm(),
    /** 按名称实时匹配到的推荐图标 */
    suggested: null as IngredientIconPreset | null,
    icons: INGREDIENT_ICONS,
    zoneLabels: ZONE_LABELS,
    zoneIndex: 0,
    modeLabels: MODE_LABELS,
    modeIndex: 0,
  },

  onShow() {
    void this.refresh();
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const res = await api.ingredients({ storageZone: this.data.zone || undefined, q: this.data.query || undefined });
      this.setData({ items: res.items.map((i) => ({ ...i, iconName: getIngredientIcon(i.iconKey)?.name ?? '' })) });
    } catch {
      /* Toast 已由 api 层处理 */
    } finally {
      this.setData({ loading: false });
    }
  },
  onPickZone(e: WechatMiniprogram.TouchEvent<{ key: string }>) {
    this.setData({ zone: e.currentTarget.dataset.key }, () => void this.refresh());
  },
  onQuery(e: WechatMiniprogram.Input) {
    this.setData({ query: e.detail.value }, () => void this.refresh());
  },

  // ---------- 新增 / 编辑 ----------
  onNew() {
    // 新开一张空表单：上一次的手选状态必须清掉，否则这次新增不再自动匹配图标
    this.manualPicked = false;
    this.setData({ editing: true, form: emptyForm(), suggested: null, zoneIndex: 0, modeIndex: 0 });
  },
  onEdit(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const it = this.data.items.find((i) => i.id === e.currentTarget.dataset.id);
    if (!it) return;
    // 编辑已有项：库里已有图标的，视同用户已手选，改名时自动匹配不得覆盖；本来就没图标的，改名时照常自动匹配
    this.manualPicked = it.iconKey !== null;
    this.setData({
      editing: true,
      form: { id: it.id, name: it.name, unit: it.unit, iconKey: it.iconKey, imageUrl: it.imageUrl, storageZone: it.storageZone, trackingMode: it.trackingMode, defaultShelfLifeDays: it.defaultShelfLifeDays, expiryWarnDays: it.expiryWarnDays },
      suggested: matchIngredientIcon(it.name),
      zoneIndex: Math.max(0, STORAGE_ZONES.indexOf(it.storageZone as (typeof STORAGE_ZONES)[number])),
      modeIndex: Math.max(0, TRACKING_MODES.indexOf(it.trackingMode as (typeof TRACKING_MODES)[number])),
    });
  },
  onClose() {
    this.manualPicked = false;
    this.setData({ editing: false });
  },
  noop() {},
  /** 输入名称时实时自动匹配：推荐图标跟着变；用户没手选过就直接采用推荐 */
  onName(e: WechatMiniprogram.Input) {
    const name = e.detail.value;
    const suggested = matchIngredientIcon(name);
    const form = this.data.form;
    this.setData({ form: { ...form, name, iconKey: this.manualPicked ? form.iconKey : suggested?.iconKey ?? null }, suggested });
  },
  /** 用户是否在网格里手选过图标（手选过就不再被自动匹配覆盖） */
  manualPicked: false,
  onPickIcon(e: WechatMiniprogram.TouchEvent<{ key: string }>) {
    this.manualPicked = true;
    // 选了内置图标就不再用实拍图（实拍图优先级更高，会盖住图标）
    this.setData({ form: { ...this.data.form, iconKey: e.currentTarget.dataset.key, imageUrl: null } });
  },
  async onPickPhoto(e: WechatMiniprogram.TouchEvent<{ source: 'camera' | 'album' }>) {
    try {
      const res = await new Promise<WechatMiniprogram.ChooseMediaSuccessCallbackResult>((resolve, reject) =>
        wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: [e.currentTarget.dataset.source], sizeType: ['compressed'], success: resolve, fail: reject }),
      );
      const file = res.tempFiles[0];
      if (!file) return;
      wx.showLoading({ title: '压缩中…', mask: true });
      try {
        const up = await uploadMedia(file.tempFilePath);
        this.setData({ form: { ...this.data.form, imageUrl: up.url } });
      } finally {
        wx.hideLoading();
      }
    } catch (err) {
      if (!(err as { errMsg?: string }).errMsg?.includes('cancel') && !(err instanceof Error)) wx.showToast({ title: '选图失败，再试一次', icon: 'none' });
    }
  },
  onRemovePhoto() {
    this.setData({ form: { ...this.data.form, imageUrl: null } });
  },
  onField(e: WechatMiniprogram.Input<{ key: 'unit' | 'defaultShelfLifeDays' | 'expiryWarnDays' }>) {
    const key = e.currentTarget.dataset.key;
    const form = { ...this.data.form, [key]: key === 'unit' ? e.detail.value : Number(e.detail.value) };
    this.setData({ form });
  },
  onPickZoneField(e: WechatMiniprogram.PickerChange) {
    const zoneIndex = Number(e.detail.value);
    this.setData({ zoneIndex, form: { ...this.data.form, storageZone: STORAGE_ZONES[zoneIndex] } });
  },
  onPickMode(e: WechatMiniprogram.PickerChange) {
    const modeIndex = Number(e.detail.value);
    this.setData({ modeIndex, form: { ...this.data.form, trackingMode: TRACKING_MODES[modeIndex] } });
  },
  async onSave() {
    if (this.data.saving) return; // 重入守卫：连点只发一次请求
    const f = this.data.form;
    if (!f.name.trim()) return void wx.showToast({ title: '先写名称', icon: 'none' });
    // 显式白名单构造 payload（不含 id 等表单内部字段）：两个接口的 schema 都是 .strict()
    const payload = buildIngredientSavePayload(f);
    this.setData({ saving: true });
    try {
      if (f.id) await api.updateIngredient(f.id, payload);
      else await api.createIngredient(payload);
      this.manualPicked = false;
      this.setData({ editing: false });
      wx.showToast({ title: f.id ? '已保存' : '已添加', icon: 'success' });
      await this.refresh();
    } catch (e) {
      // 重名（409）时留在表单里改名，其余 Toast 已由 api 层处理
      void e;
    } finally {
      this.setData({ saving: false });
    }
  },
});
