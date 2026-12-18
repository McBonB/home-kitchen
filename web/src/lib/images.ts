import { ASSET_BASE } from '../services/api';

/** 小程序资产路径（/assets/…）→ H5 托管路径（/kitchen/assets/…） */
export function assetUrl(p: string): string {
  if (!p) return '';
  if (p.startsWith('/assets/')) return `${ASSET_BASE}${p.slice('/assets'.length)}`;
  return p;
}
