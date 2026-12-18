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
export function toastError(e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e);
  // 参数校验失败：后端 message 是笼统的「请求参数不合法」，真正原因在 details 里，拼给用户看
  const detail = e instanceof ApiError ? e.details[0] : undefined;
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
