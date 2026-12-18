import { useEffect, useState } from 'react';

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
  toast(msg || '出错了，稍后再试', 'err', 3000);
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
