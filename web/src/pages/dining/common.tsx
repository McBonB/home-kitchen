import { type RefObject } from 'react';
import { uploadMedia } from '../../services/api';
import { useLock } from '../../lib/hooks';
import { toast, toastError } from '../../components/Toast';

interface Props { onFile: RefObject<HTMLInputElement | null>; onUrl: (url: string) => void; label: string }

/** 选图即上传（复用 /media/upload）；上传中按钮禁用防连点。 */
export function PhotoPicker({ onFile, onUrl, label }: Props) {
  const [busy, run] = useLock();
  return (
    <>
      <input ref={onFile} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void run(async () => { try { onUrl((await uploadMedia(f)).url); toast('图片上传好了', 'ok'); } catch (err) { toastError(err); } }); }} />
      <button type="button" className="btn sm secondary" disabled={busy} onClick={() => onFile.current?.click()}>{busy ? '上传中…' : `📷 ${label}`}</button>
    </>
  );
}

export const STARS = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);
