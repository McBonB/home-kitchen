import { getDefaultIngredientCover, ingredientIconAssetPath } from '../../shared/ingredient-icons';
import { resolveMediaUrl } from '../../services/api';

/**
 * 原材料图示徽章：imageUrl（自定义实拍图）?? 内置 SVG(iconKey) ?? 分区默认图，加载失败逐级兜底，绝不留白。
 *
 * 降级阶梯严格单向：stage 0(实拍图) → 1(内置图标) → 2(分区默认图) → 3(文字占位)，只增不减；
 * 任一级加载失败只会前进到下一个可用级，所以绝不可能在两级之间来回跳动，最终必落到文字兜底。
 * properties 变化时整条阶梯重置。
 */
const STAGE_CUSTOM = 0;
const STAGE_ICON = 1;
const STAGE_ZONE = 2;
const STAGE_BROKEN = 3;

Component({
  properties: {
    imageUrl: { type: String, value: '' },
    iconKey: { type: String, value: '' },
    storageZone: { type: String, value: 'PANTRY' },
    /** 边长，单位 rpx */
    size: { type: Number, value: 72 },
    /** 右下角名称（可选） */
    label: { type: String, value: '' },
  },
  data: { src: '', stage: STAGE_CUSTOM, broken: false },
  lifetimes: {
    attached() {
      if (!this.data.src && !this.data.broken) this.enterStage(this.firstStage(), true);
    },
  },
  observers: {
    'imageUrl, iconKey, storageZone'() {
      // 换图 / 换图标 / 换分区：整条阶梯显式归零后重新尝试，不受上一轮已跌到的级位拖累
      this.enterStage(this.firstStage(), true);
    },
  },
  methods: {
    clean(v: string): string {
      const s = (v || '').trim();
      return s && s !== 'null' && s !== 'undefined' ? s : '';
    },
    /** 第一个「有图可试」的级：有实拍图从 0 开始，没实拍图但有图标从 1 开始，否则从 2 开始。 */
    firstStage(): number {
      if (this.clean(this.properties.imageUrl)) return STAGE_CUSTOM;
      if (this.clean(this.properties.iconKey)) return STAGE_ICON;
      return STAGE_ZONE;
    },
    srcFor(stage: number): string {
      const imageUrl = this.clean(this.properties.imageUrl);
      const iconKey = this.clean(this.properties.iconKey);
      const storageZone = this.clean(this.properties.storageZone) || 'PANTRY';
      if (stage === STAGE_CUSTOM && imageUrl) return resolveMediaUrl(imageUrl);
      if (stage === STAGE_ICON && iconKey) return ingredientIconAssetPath(iconKey);
      return getDefaultIngredientCover(storageZone);
    },
    /**
     * 进入指定级：默认只在比当前更靠后时才允许（单次加载失败序列严格单向递增到 broken(3)，不循环）；
     * `reset=true` 仅在 properties 变化时使用，先把阶梯归零再进入。
     */
    enterStage(stage: number, reset = false) {
      const cur = reset ? STAGE_CUSTOM : this.data.stage;
      const next = stage < cur ? cur : stage;
      if (next >= STAGE_BROKEN) {
        this.setData({ src: '', stage: STAGE_BROKEN, broken: true });
        return;
      }
      this.setData({ src: this.srcFor(next), stage: next, broken: false });
    },
    onError() {
      // 当前级加载失败：严格前进一级（跳过没有图的级），直到文字占位
      this.enterStage(this.data.stage + 1);
    },
  },
});
