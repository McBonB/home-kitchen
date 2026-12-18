import { useEffect, useState } from 'react';
import { getDefaultIngredientCover, getIngredientIcon } from '../../../shared/ingredient-icons';
import { assetUrl } from '../lib/images';

interface Props {
  imageUrl?: string | null;
  iconKey?: string | null;
  storageZone?: string | null;
  /** 右侧名称（可选） */
  label?: string;
  size?: number;
}

/**
 * 原材料图示徽章：imageUrl（自定义实拍图）?? 内置 SVG(iconKey) ?? 分区默认图，加载失败逐级单向兜底，绝不留白。
 */
export function IngredientBadge({ imageUrl, iconKey, storageZone = 'PANTRY', label, size = 28 }: Props) {
  const ladder = buildLadder(imageUrl, iconKey, storageZone);
  const [stage, setStage] = useState(0);
  useEffect(() => { setStage(0); }, [imageUrl, iconKey, storageZone]);
  const src = ladder[stage];
  if (!src) {
    return (
      <span className="ing" style={{ fontSize: size / 2.2 }}>
        <span className="txt" style={{ width: size, height: size }}>{label?.slice(0, 1) || '?'}</span>
        {label && label !== '' && <span className="small">{label}</span>}
      </span>
    );
  }
  return (
    <span className="ing">
      <img src={src} alt="" width={size} height={size} loading="lazy" decoding="async" draggable={false}
        onError={() => setStage((s) => Math.min(s + 1, ladder.length))} />
      {label && <span className="small">{label}</span>}
    </span>
  );
}

function buildLadder(imageUrl?: string | null, iconKey?: string | null, storageZone?: string | null): string[] {
  const out: string[] = [];
  if (imageUrl) out.push(imageUrl);
  if (iconKey && getIngredientIcon(iconKey)) out.push(assetUrl(`/assets/ingredients/${iconKey}.svg`));
  out.push(assetUrl(getDefaultIngredientCover(storageZone)));
  return out;
}
