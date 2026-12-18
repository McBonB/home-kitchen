import { useEffect, useState, type CSSProperties } from 'react';
import { getDefaultDishCover } from '../../../shared/ingredient-icons';
import { assetUrl } from '../lib/images';

interface Props {
  coverUrl: string | null | undefined;
  slotType?: string | null;
  size?: number | string;
  className?: string;
  style?: CSSProperties;
}

/** 菜品封面：有实拍图显实拍图，缺失或加载失败自动兜底到按 slotType 分类的默认占位图。 */
export function DishCover({ coverUrl, slotType, size = 84, className = 'cover', style }: Props) {
  const fallback = assetUrl(getDefaultDishCover(slotType));
  const [src, setSrc] = useState(coverUrl || fallback);
  useEffect(() => { setSrc(coverUrl || fallback); }, [coverUrl, fallback]);
  const dim = typeof size === 'number' ? `${size}px` : size;
  return (
    <div className={className} style={{ width: dim, height: dim, ...style }}>
      <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => { if (src !== fallback) setSrc(fallback); }} />
    </div>
  );
}
