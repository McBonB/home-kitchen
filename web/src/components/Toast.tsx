import { useEffect, useState } from 'react';
import { ApiError } from '../services/api';

type ToastItem = { id: number; text: string; kind: 'info' | 'ok' | 'err' };
const listeners = new Set<(items: ToastItem[]) => void>();
let items: ToastItem[] = [];
let seq = 0;

export function toast(text: string, kind: ToastItem['kind'] = 'info', ms = 2200): void {
  const id = ++seq;
  items = [...items.slice(-2), { id, text, kind }];
  for (const l of listeners) l(items);
  window.setTimeout(() => {
    items = items.filter((t) => t.id !== id);
    for (const l of listeners) l(items);
  }, ms);
}
/** 常见英文校验词 → 中文（Zod 默认文案没走自定义 message 时兜底） */
const EN_TO_ZH: Array<[RegExp, string]> = [
  [/Number must be greater than or equal to (\d+(?:\.\d+)?)/, '数量不能少于 $1'],
  [/Number must be greater than (\d+(?:\.\d+)?)/, '数量须大于 $1'],
  [/Number must be less than or equal to (\d+(?:\.\d+)?)/, '数量不能超过 $1'],
  [/Number must be less than (\d+(?:\.\d+)?)/, '数量须小于 $1'],
  [/Number must be an integer/, '数量须是整数'],
  [/Required/i, '这一项必填'],
  [/Invalid url/i, '地址格式不对'],
  [/Expected string, received number/i, '格式不对'],
];
/** 把一条报错文案翻成给用户看的中文：翻英文校验词、剔掉内部环境变量提示 */
export function friendlyErrorText(raw: string): string {
  let s = raw;
  for (const [re, zh] of EN_TO_ZH) s = s.replace(re, zh);
  // 「（本地联调请设 XXX=true）」这类只给开发看的括注整段去掉；没括号的「请设 XXX=true」也去掉
  return s
    .replace(/\s*[（(][^()（）]*DEV_ALLOW_[A-Z_]+\s*=\s*\S*[^()（）]*[)）]/g, '')
    .replace(/\s*[^，。；;：:]*DEV_ALLOW_[A-Z_]+\s*=\s*\S+/g, '')
    .trim();
}
export function toastError(e: unknown): void {
  const raw = e instanceof Error ? e.message : String(e);
  const msg = friendlyErrorText(raw);
  // 参数校验失败：后端 message 是笼统的「请求参数不合法」，真正原因在 details 里，拼给用户看
  const detail = e instanceof ApiError ? friendlyErrorText(e.details[0] ?? '') : '';
  toast(detail ? `${msg}：${detail}` : msg || '出错了，稍后再试', 'err', 3600);
}

export function Toaster() {
  const [list, setList] = useState<ToastItem[]>(items);
  useEffect(() => {
    listeners.add(setList);
    return () => { listeners.delete(setList); };
  }, []);
  return (
    <div className="toast-wrap" aria-live="polite">
      {list.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
    </div>
  );
}
