import { getDefaultDishCover } from '../../shared/ingredient-icons';
import { resolveMediaUrl } from '../../services/api';

/** 菜品封面：有实拍图显实拍图，缺失或加载失败自动兜底到按 slotType 分类的默认占位图。 */
Component({
  properties: {
    coverUrl: { type: String, value: '' },
    slotType: { type: String, value: 'OTHER' },
    /** 宽、高，单位 rpx */
    width: { type: Number, value: 160 },
    height: { type: Number, value: 160 },
    radius: { type: Number, value: 20 },
    mode: { type: String, value: 'aspectFill' },
  },
  data: { src: '' },
  lifetimes: {
    attached() {
      this.updateSrc();
    },
  },
  observers: {
    'coverUrl, slotType'() {
      this.updateSrc();
    },
  },
  methods: {
    updateSrc() {
      const raw = (this.properties.coverUrl || '').trim();
      const valid = raw && raw !== 'null' && raw !== 'undefined' ? raw : '';
      this.setData({ src: valid ? resolveMediaUrl(valid) : getDefaultDishCover(this.properties.slotType) });
    },
    onError() {
      const fallback = getDefaultDishCover(this.properties.slotType);
      if (this.data.src !== fallback) this.setData({ src: fallback });
    },
  },
});
