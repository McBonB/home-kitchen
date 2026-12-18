import { useEffect, useRef, type ReactNode } from 'react';
import { uploadMedia, type PaymentType } from '../../services/api';
import { useApp } from '../../lib/app-context';
import { useLock } from '../../lib/hooks';
import { navigate } from '../../lib/router';
import { BottomSheet } from '../../components/BottomSheet';
import { toast, toastError } from '../../components/Toast';

/** 二次确认弹层（统一走 BottomSheet，带防重锁） */
export function ConfirmSheet({ open, title, text, confirmText = '确定', danger = false, busy, onConfirm, onClose, children }: {
  open: boolean; title: string; text?: ReactNode; confirmText?: string; danger?: boolean; busy: boolean; onConfirm: () => void; onClose: () => void; children?: ReactNode;
}) {
  return (
    <BottomSheet open={open} title={title} onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>再想想</button>
        <button type="button" className={`btn grow ${danger ? 'danger' : ''}`} disabled={busy} onClick={onConfirm}>{busy ? '处理中…' : confirmText}</button>
      </>}>
      {text && <p className="small">{text}</p>}
      {children}
    </BottomSheet>
  );
}

/** 全屏看图：点任意处关闭 */
export function PhotoViewer({ src, alt, onClose }: { src: string | null; alt: string; onClose: () => void }) {
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [src, onClose]);
  if (!src) return null;
  return <div className="viewer" role="dialog" aria-label={alt} onClick={onClose}><img src={src} alt={alt} /></div>;
}

/** 「切回食客视角」：换 token + 落到点菜页 */
export function useSwitchToDiner(): [boolean, () => void] {
  const { switchRole, refreshMe } = useApp();
  const [busy, run] = useLock();
  const go = () => run(async () => {
    try { await switchRole('DINER'); await refreshMe(); toast('已切回食客视角', 'ok'); navigate('/'); }
    catch (e) { toastError(e); }
  });
  return [busy, go];
}

/** 拍照 / 选图上传：渲染一个隐藏 file input，children 拿到「打开选图」函数与上传中状态 */
export function Uploader({ onDone, capture, children }: { onDone: (url: string) => void; capture?: 'environment' | 'user'; children: (pick: () => void, busy: boolean) => ReactNode }) {
  const ref = useRef<HTMLInputElement | null>(null);
  const [busy, run] = useLock();
  return (
    <>
      <input ref={ref} type="file" accept="image/*" capture={capture} hidden onChange={async (e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        try { const m = await run(() => uploadMedia(f)); if (m) { onDone(m.url); toast('照片上传好了', 'ok'); } }
        catch (err) { toastError(err); }
      }} />
      {children(() => ref.current?.click(), busy)}
    </>
  );
}

export function isIntimate(t: string | null | undefined): t is Exclude<PaymentType, 'COIN'> {
  return t === 'HUG' || t === 'KISS' || t === 'SLEEP';
}
