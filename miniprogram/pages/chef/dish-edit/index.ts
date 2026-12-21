import { PAYMENT_TYPES } from '../../../shared/constants';
import { api, ApiError, DishInput, DishIngredientInput, Ingredient, MenuCategory, RecipeStepInput, resolveMediaUrl, uploadMedia, wishes, resolveWish, type Wish } from '../../../services/api';

const PAYMENT_LABEL: Record<string, string> = { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '哄睡' };
const PAYMENT_LABELS = PAYMENT_TYPES.map((t) => PAYMENT_LABEL[t]);

interface IngRow extends DishIngredientInput { name: string; unit: string; iconKey: string | null; imageUrl: string | null; storageZone?: string }
interface StepRow extends RecipeStepInput { imgSrc: string }

function emptyForm() {
  return {
    id: '', name: '', categoryId: '', coverUrl: null as string | null, cookMinutes: 20, defaultPaymentType: 'HUG', defaultPrice: 1,
    isActive: true, ingredients: [] as IngRow[], steps: [] as StepRow[],
  };
}

Page({
  data: {
    form: emptyForm(),
    coverSrc: '',
    tasteText: '',
    categories: [] as MenuCategory[],
    categoryNames: [] as string[],
    categoryIndex: -1,
    paymentLabels: PAYMENT_LABELS,
    paymentIndex: 1,
    allIngredients: [] as Ingredient[],
    pickerVisible: false,
    pickerQuery: '',
    pickerItems: [] as Array<Ingredient & { added: boolean }>,
    saving: false,
    wishTip: '',
  },
  /** 保存成功后延迟 navigateBack 的定时器；非空即「已在退出中」，与 saving 一起构成终态锁。 */
  navTimer: null as ReturnType<typeof setTimeout> | null,
  /** 从「待接招许愿」进来：接招的许愿（保存新菜成功后自动回写 ACCEPTED + convertedDishId） */
  wish: null as Wish | null,

  onUnload() {
    if (this.navTimer) {
      clearTimeout(this.navTimer);
      this.navTimer = null;
    }
  },
  /** 定时退回上一页；同一页面生命周期内只调度一次。 */
  scheduleNavigateBack(delay: number) {
    if (this.navTimer) return;
    this.navTimer = setTimeout(() => {
      this.navTimer = null;
      wx.navigateBack();
    }, delay);
  },

  async onLoad(query: Record<string, string | undefined>) {
    const catPromise = api.categories();
    const ingPromise = api.ingredients();
    if (query.id) {
      try {
        const [cat, ings, dish] = await Promise.all([catPromise, ingPromise, api.dish(query.id)]);
        this.setCategories(cat.items, dish.categoryId);
        this.setData({
          allIngredients: ings.items,
          form: {
            id: dish.id, name: dish.name, categoryId: dish.categoryId, coverUrl: dish.coverUrl, cookMinutes: dish.cookMinutes,
            defaultPaymentType: dish.defaultPaymentType, defaultPrice: dish.defaultPrice, isActive: dish.isActive,
            ingredients: dish.ingredients.map((l) => ({ ...l, quantity: l.quantity })),
            steps: dish.steps.map((s) => ({ instruction: s.instruction, imageUrl: s.imageUrl, imgSrc: resolveMediaUrl(s.imageUrl) })),
          },
          coverSrc: resolveMediaUrl(dish.coverUrl),
          tasteText: dish.tasteOptions.join(','),
          paymentIndex: Math.max(0, PAYMENT_TYPES.indexOf(dish.defaultPaymentType as (typeof PAYMENT_TYPES)[number])),
        });
        wx.setNavigationBarTitle({ title: '编辑菜品' });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          wx.showToast({ title: '这道菜不在当前厨房', icon: 'none' });
          this.scheduleNavigateBack(800);
        }
      }
    } else {
      const [cat, ings] = await Promise.all([catPromise, ingPromise]);
      this.setCategories(cat.items, '');
      // 许愿接招：按 wishId 预填菜名 / 封面 / 默认支付与标价
      const wish = query.wishId ? await wishes.list().then((r) => r.items.find((w) => w.id === query.wishId && w.status === 'OPEN') ?? null).catch(() => null) : null;
      this.wish = wish ?? null;
      this.setData({ wishTip: wish?.dishName ?? '' });
      this.setData({
        allIngredients: ings.items,
        form: wish
          ? { ...emptyForm(), name: wish.dishName, coverUrl: wish.referenceImageUrl, defaultPaymentType: wish.bountyPaymentType, defaultPrice: wish.bountyAmount }
          : emptyForm(),
        coverSrc: resolveMediaUrl(wish?.referenceImageUrl),
        paymentIndex: wish ? Math.max(0, PAYMENT_TYPES.indexOf(wish.bountyPaymentType)) : 1,
      });
      wx.setNavigationBarTitle({ title: wish ? '补菜谱并接招' : '新增菜品' });
    }
  },

  setCategories(categories: MenuCategory[], selectedId: string) {
    const categoryIndex = categories.findIndex((c) => c.id === selectedId);
    this.setData({ categories, categoryNames: categories.map((c) => c.name), categoryIndex });
  },

  onInput(e: WechatMiniprogram.Input<{ key: 'name' | 'cookMinutes' | 'defaultPrice' }>) {
    const key = e.currentTarget.dataset.key;
    const form = { ...this.data.form, [key]: key === 'name' ? e.detail.value : Number(e.detail.value) };
    this.setData({ form });
  },
  onInputTaste(e: WechatMiniprogram.Input) {
    this.setData({ tasteText: e.detail.value });
  },
  onPickCategory(e: WechatMiniprogram.PickerChange) {
    const categoryIndex = Number(e.detail.value);
    const c = this.data.categories[categoryIndex];
    if (c) this.setData({ categoryIndex, form: { ...this.data.form, categoryId: c.id } });
  },
  onPickPayment(e: WechatMiniprogram.PickerChange) {
    const paymentIndex = Number(e.detail.value);
    this.setData({ paymentIndex, form: { ...this.data.form, defaultPaymentType: PAYMENT_TYPES[paymentIndex] } });
  },
  onToggleActive(e: WechatMiniprogram.SwitchChange) {
    this.setData({ form: { ...this.data.form, isActive: e.detail.value } });
  },

  // ---------- 图片 ----------
  async chooseAndUpload(sourceType: ('camera' | 'album')[]): Promise<string | null> {
    try {
      const res = await new Promise<WechatMiniprogram.ChooseMediaSuccessCallbackResult>((resolve, reject) =>
        wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType, sizeType: ['compressed'], success: resolve, fail: reject }),
      );
      const file = res.tempFiles[0];
      if (!file) return null;
      wx.showLoading({ title: '压缩中…', mask: true });
      try {
        const up = await uploadMedia(file.tempFilePath);
        return up.url;
      } finally {
        wx.hideLoading();
      }
    } catch (e) {
      if ((e as { errMsg?: string }).errMsg?.includes('cancel')) return null;
      if (!(e instanceof ApiError)) wx.showToast({ title: '选图失败，再试一次', icon: 'none' });
      return null;
    }
  },
  async onPickCover(e: WechatMiniprogram.TouchEvent<{ source: 'camera' | 'album' }>) {
    const url = await this.chooseAndUpload([e.currentTarget.dataset.source]);
    if (url) this.setData({ form: { ...this.data.form, coverUrl: url }, coverSrc: resolveMediaUrl(url) });
  },
  onRemoveCover() {
    this.setData({ form: { ...this.data.form, coverUrl: null }, coverSrc: '' });
  },

  // ---------- 配料 ----------
  onOpenIngredientPicker() {
    if (!this.data.allIngredients.length) {
      wx.showToast({ title: '先去「原材料字典」录食材', icon: 'none' });
      return;
    }
    this.setData({ pickerVisible: true, pickerQuery: '' }, () => this.filterPicker(''));
  },
  filterPicker(q: string) {
    const added = new Set(this.data.form.ingredients.map((i) => i.ingredientId));
    const items = this.data.allIngredients
      .filter((i) => !q || i.name.includes(q))
      .map((i) => ({ ...i, added: added.has(i.id) }));
    this.setData({ pickerItems: items });
  },
  onPickerQuery(e: WechatMiniprogram.Input) {
    this.filterPicker(e.detail.value);
    this.setData({ pickerQuery: e.detail.value });
  },
  onPickIngredient(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const ing = this.data.allIngredients.find((i) => i.id === e.currentTarget.dataset.id);
    if (!ing) return;
    if (this.data.form.ingredients.some((i) => i.ingredientId === ing.id)) {
      wx.showToast({ title: '已经加过了', icon: 'none' });
      return;
    }
    const row: IngRow = { ingredientId: ing.id, quantity: 1, isOptional: false, name: ing.name, unit: ing.unit, iconKey: ing.iconKey, imageUrl: ing.imageUrl, storageZone: ing.storageZone };
    this.setData({ form: { ...this.data.form, ingredients: [...this.data.form.ingredients, row] } });
    this.filterPicker(this.data.pickerQuery);
  },
  onClosePicker() {
    this.setData({ pickerVisible: false });
  },
  noop() {},
  onInputQty(e: WechatMiniprogram.Input<{ index: number }>) {
    const index = Number(e.currentTarget.dataset.index);
    const ingredients = this.data.form.ingredients.map((i, n) => (n === index ? { ...i, quantity: Number(e.detail.value) } : i));
    this.setData({ form: { ...this.data.form, ingredients } });
  },
  onToggleOptional(e: WechatMiniprogram.SwitchChange<{ index: number }>) {
    const index = Number(e.currentTarget.dataset.index);
    const ingredients = this.data.form.ingredients.map((i, n) => (n === index ? { ...i, isOptional: e.detail.value } : i));
    this.setData({ form: { ...this.data.form, ingredients } });
  },
  onRemoveIngredient(e: WechatMiniprogram.TouchEvent<{ index: number }>) {
    const index = Number(e.currentTarget.dataset.index);
    this.setData({ form: { ...this.data.form, ingredients: this.data.form.ingredients.filter((_, n) => n !== index) } });
  },

  // ---------- 菜谱步骤 ----------
  onAddStep() {
    this.setData({ form: { ...this.data.form, steps: [...this.data.form.steps, { instruction: '', imageUrl: null, imgSrc: '' }] } });
  },
  onInputStep(e: WechatMiniprogram.TextareaInput<{ index: number }>) {
    const index = Number(e.currentTarget.dataset.index);
    const steps = this.data.form.steps.map((s, n) => (n === index ? { ...s, instruction: e.detail.value } : s));
    this.setData({ form: { ...this.data.form, steps } });
  },
  async onPickStepImage(e: WechatMiniprogram.TouchEvent<{ index: number }>) {
    const index = Number(e.currentTarget.dataset.index);
    const url = await this.chooseAndUpload(['camera', 'album']);
    if (!url) return;
    const steps = this.data.form.steps.map((s, n) => (n === index ? { ...s, imageUrl: url, imgSrc: resolveMediaUrl(url) } : s));
    this.setData({ form: { ...this.data.form, steps } });
  },
  onMoveStep(e: WechatMiniprogram.TouchEvent<{ index: number; dir?: 'down' }>) {
    const index = Number(e.currentTarget.dataset.index);
    const to = e.currentTarget.dataset.dir === 'down' ? index + 1 : index - 1;
    const steps = [...this.data.form.steps];
    if (to < 0 || to >= steps.length) return;
    [steps[index], steps[to]] = [steps[to], steps[index]];
    this.setData({ form: { ...this.data.form, steps } });
  },
  onRemoveStep(e: WechatMiniprogram.TouchEvent<{ index: number }>) {
    const index = Number(e.currentTarget.dataset.index);
    this.setData({ form: { ...this.data.form, steps: this.data.form.steps.filter((_, n) => n !== index) } });
  },

  // ---------- 保存 ----------
  async onSave() {
    // 重入守卫：请求进行中（saving）或保存成功后正在退出（navTimer）都拒绝再次提交
    if (this.data.saving || this.navTimer) return;
    const f = this.data.form;
    if (!f.name.trim()) return void wx.showToast({ title: '先写菜名', icon: 'none' });
    if (!f.categoryId) return void wx.showToast({ title: '先选分类', icon: 'none' });
    // 耗时清空后 Number('') = 0：前端先拦住，别让接口回一个模糊的 400
    if (!Number.isInteger(f.cookMinutes) || f.cookMinutes < 1) return void wx.showToast({ title: '请填写烹饪耗时（至少 1 分钟）', icon: 'none' });
    const bad = f.ingredients.find((i) => !(i.quantity > 0));
    if (bad) return wx.showToast({ title: `「${bad.name}」的用量要大于 0`, icon: 'none' });
    if (f.steps.some((s) => !s.instruction.trim())) return wx.showToast({ title: '有步骤还没写内容', icon: 'none' });
    const payload: DishInput = {
      name: f.name.trim(), categoryId: f.categoryId, coverUrl: f.coverUrl, cookMinutes: f.cookMinutes, defaultPaymentType: f.defaultPaymentType,
      defaultPrice: f.defaultPrice, tasteOptions: this.data.tasteText.split(/[,，、]/).map((s) => s.trim()).filter(Boolean), isActive: f.isActive,
      ingredients: f.ingredients.map(({ ingredientId, quantity, isOptional }) => ({ ingredientId, quantity, isOptional })),
      steps: f.steps.map(({ instruction, imageUrl }) => ({ instruction: instruction.trim(), imageUrl })),
    };
    this.setData({ saving: true });
    try {
      const saved = await (f.id ? api.updateDish(f.id, payload) : api.createDish(payload));
      // 许愿接招：新菜建好后把许愿标记为已接招并绑定这道菜（失败只提示，不拦退出，大厨可在接单台重试）
      let wishWritebackFailed = false;
      if (!f.id && this.wish) {
        try {
          await resolveWish(this.wish.id, { action: 'ACCEPTED', convertedDishId: saved.id });
        } catch {
          wishWritebackFailed = true;
        }
      }
      // 许愿回写失败时保留「菜已建好但回写失败」的提示，不被下面的成功 Toast 顶掉；大厨可到接单台重试
      if (wishWritebackFailed) {
        wx.showToast({ title: '菜已保存，但许愿回写失败，请回接单台重试', icon: 'none', duration: 2500 });
      } else {
        wx.showToast({ title: f.id ? '已保存' : this.wish ? '接招成功，新菜已上架' : '已创建', icon: 'success' });
      }
      // 成功即终态：saving 绝不复原为 false，直到 500ms 后 navigateBack 退出页面，
      // 否则请求返回到真正退出之间的窗口里再点一下会发第 2 次请求、再退一层。
      this.scheduleNavigateBack(500);
    } catch {
      /* Toast 已由 api 层处理 */
      this.setData({ saving: false }); // 只有失败才解锁，允许用户改正后重试
    }
  },
});
