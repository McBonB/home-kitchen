import { getDefaultIngredientCover, ingredientIconAssetPath } from '../../shared/ingredient-icons';
import { resolveMediaUrl } from '../../services/api';

/**
 * 原材料图示徽章：imageUrl（自定义实拍图）?? 内置 SVG(iconKey) ?? 分区默认图，加载失败逐级兜底，绝不留白。
 */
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
  data: { src: '', fallback: false, broken: false },
  observers: {
    'imageUrl, iconKey, storageZone'() {
      this.setData({ src: this.firstChoice(), fallback: false, broken: false });
    },
  },
  methods: {
    firstChoice(): string {
      const { imageUrl, iconKey, storageZone } = this.properties;
      if (imageUrl) return resolveMediaUrl(imageUrl);
      if (iconKey) return ingredientIconAssetPath(iconKey);
      return getDefaultIngredientCover(storageZone);
    },
    onError() {
      // 实拍图挂了 → 内置图标 → 分区默认图 → 文字占位
      const { imageUrl, iconKey, storageZone } = this.properties;
      const iconSrc = iconKey ? ingredientIconAssetPath(iconKey) : '';
      const zoneSrc = getDefaultIngredientCover(storageZone);
      const cur = this.data.src;
      if (imageUrl && iconSrc && cur !== iconSrc) this.setData({ src: iconSrc });
      else if (cur !== zoneSrc) this.setData({ src: zoneSrc, fallback: true });
      else this.setData({ broken: true });
    },
  },
});
