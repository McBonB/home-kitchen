import { useEffect, useRef, useState } from 'react';
import { api, uploadMedia, PAYMENT_LABEL, WISH_STATUS_LABEL, paymentEmoji, type Wish, type WishStatus, type PaymentType } from '../services/api';
import { useAsync, useLock } from '../lib/hooks';
import { BottomSheet } from '../components/BottomSheet';
import { toast, toastError } from '../components/Toast';
import { ErrorBox, PageHead } from './Menu';

type Filter = 'ALL' | WishStatus;
const FILTERS: Array<{ key: Filter; label: string }> = [{ key: 'ALL', label: '全部' }, { key: 'OPEN', label: '待接招' }, { key: 'ACCEPTED', label: '已接招' }, { key: 'DECLINED', label: '已退回' }];

export function WishPage() {
  const [filter, setFilter] = useState<Filter>('ALL');
  const list = useAsync(() => api.wishes.list(filter === 'ALL' ? undefined : filter), [filter]);
  const [createOpen, setCreateOpen] = useState(false);
  const [viewer, setViewer] = useState<string | null>(null);

  return (
    <>
      <PageHead title="✨ 许愿池" sub="菜单没有的菜，丢进来等大厨接招" back="/" />
      <div className="stack">
        <div className="seg">
          {FILTERS.map((f) => <button key={f.key} type="button" className={filter === f.key ? 'on' : ''} onClick={() => setFilter(f.key)}>{f.label}{f.key === 'OPEN' && list.data && list.data.openCount > 0 ? ` ${list.data.openCount}` : ''}</button>)}
        </div>
        {list.error && <ErrorBox msg={list.error} onRetry={list.reload} />}
        {list.data && list.data.items.length === 0 && <div className="empty">还没有许愿，点右下角「许个愿」</div>}
        {list.data?.items.map((w) => <WishCard key={w.id} wish={w} onPreview={setViewer} />)}
        <button type="button" className="btn lg" onClick={() => setCreateOpen(true)}>✨ 许个愿</button>
      </div>
      <CreateWishSheet open={createOpen} onClose={() => setCreateOpen(false)} onDone={() => { setCreateOpen(false); setFilter('ALL'); void list.reload(); }} />
      {viewer && <div className="viewer" role="dialog" aria-label="参考图预览" onClick={() => setViewer(null)}><img src={viewer} alt="" /></div>}
    </>
  );
}

function WishCard({ wish: w, onPreview }: { wish: Wish; onPreview: (u: string) => void }) {
  return (
    <div className="card stack" style={{ gap: 8 }}>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div className="grow">
          <div style={{ fontWeight: 700, fontSize: 15 }}>{w.dishName}</div>
          <div className="tiny muted">{w.dinerNickname} · {new Date(w.createdAt).toLocaleDateString('zh-CN')}</div>
        </div>
        <span className={`badge ${w.status === 'ACCEPTED' ? 'ok' : w.status === 'DECLINED' ? 'gray' : 'warn'}`}>{WISH_STATUS_LABEL[w.status]}</span>
      </div>
      <div className="row" style={{ gap: 8 }}>
        {w.referenceImageUrl && <button type="button" className="cover" style={{ width: 72, height: 72, padding: 0 }} aria-label="点击放大参考图" onClick={() => onPreview(w.referenceImageUrl!)}><img src={w.referenceImageUrl} alt="参考图" /></button>}
        <div className="grow stack" style={{ gap: 4 }}>
          <div className="small">悬赏 <span className="lead">{paymentEmoji(w.bountyPaymentType)}{w.bountyAmount} {PAYMENT_LABEL[w.bountyPaymentType]}</span></div>
          {w.note && <div className="small muted">“{w.note}”</div>}
          {w.chefReply && <div className="small" style={{ background: 'var(--brand-softer)', borderRadius: 10, padding: '6px 10px' }}>👨‍🍳 {w.chefReply}</div>}
          {w.convertedDish && (
            <span className="badge ok">✅ 已转成菜单菜品「{w.convertedDish.name}」{w.convertedDish.isActive ? '' : '（已下架）'}</span>
          )}
        </div>
      </div>
    </div>
  );
}

function CreateWishSheet({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [dishName, setDishName] = useState('');
  const [img, setImg] = useState<string | null>(null);
  const [bountyType, setBountyType] = useState<PaymentType>('HUG');
  const [bountyAmount, setBountyAmount] = useState(1);
  const [note, setNote] = useState('');
  const [busy, run] = useLock();
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setDishName(''); setImg(null); setBountyType('HUG'); setBountyAmount(1); setNote(''); } }, [open]);

  const upload = async (file: File) => {
    try { const m = await uploadMedia(file); setImg(m.url); toast('图片上传好了', 'ok'); }
    catch (e) { toastError(e); }
  };
  const submit = () => run(async () => {
    if (!dishName.trim()) { toast('先写想吃的菜名', 'err'); return; }
    try {
      await api.wishes.create({ dishName: dishName.trim(), referenceImageUrl: img, bountyPaymentType: bountyType, bountyAmount, note: note.trim() || null });
      toast('许愿成功，等大厨接招', 'ok');
      onDone();
    } catch (e) { toastError(e); }
  });

  return (
    <BottomSheet open={open} title="✨ 许个愿" onClose={onClose}
      foot={<button type="button" className="btn grow" disabled={busy} onClick={submit}>{busy ? '提交中…' : '丢进许愿池'}</button>}>
      <div className="stack">
        <div className="field">
          <label htmlFor="wish-name">想吃的菜</label>
          <input id="wish-name" className="input" maxLength={40} placeholder="比如：酸菜鱼、番茄牛腩" value={dishName} onChange={(e) => setDishName(e.target.value)} />
        </div>
        <div className="field">
          <label>参考图（可选）</label>
          <div className="row">
            {img ? (
              <>
                <div className="cover" style={{ width: 72, height: 72 }}><img src={img} alt="" /></div>
                <button type="button" className="link" onClick={() => setImg(null)}>换一张</button>
              </>
            ) : (
              <button type="button" className="btn secondary sm" onClick={() => fileRef.current?.click()}>📷 拍照 / 选图</button>
            )}
            <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
          </div>
        </div>
        <div className="field">
          <label>悬赏</label>
          <div className="row">
            <div className="chip-row grow">
              {(['HUG', 'KISS', 'SLEEP', 'COIN'] as const).map((t) => (
                <button key={t} type="button" className={`chip ${bountyType === t ? 'on' : ''}`} onClick={() => setBountyType(t)}>{paymentEmoji(t)} {PAYMENT_LABEL[t]}</button>
              ))}
            </div>
            <input className="input" style={{ width: 72, textAlign: 'center', padding: '8px 6px' }} type="number" inputMode="numeric" min={1} max={99} value={bountyAmount} onChange={(e) => setBountyAmount(Math.max(1, Math.min(99, Number(e.target.value) || 1)))} aria-label="悬赏数量" />
          </div>
        </div>
        <div className="field">
          <label htmlFor="wish-note">备注</label>
          <textarea id="wish-note" className="textarea" maxLength={200} placeholder="想说的话，比如：上次外面吃的那家太咸了" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <p className="tiny" style={{ color: 'var(--text-3)' }}>点一次就够了，提交中按钮会锁住。</p>
      </div>
    </BottomSheet>
  );
}
