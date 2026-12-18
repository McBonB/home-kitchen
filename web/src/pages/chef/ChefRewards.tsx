import { useEffect, useState } from 'react';
import { api, fmtTime, type RewardItem, type RewardRedemption } from '../../services/api';
import { useAsync, useLock } from '../../lib/hooks';
import { BottomSheet } from '../../components/BottomSheet';
import { ConfirmSheet } from './common';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead, Stepper } from '../Menu';

function EditSheet({ item, onClose, onDone }: { item: RewardItem | null | 'new'; onClose: () => void; onDone: () => void }) {
  const isNew = item === 'new';
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [cost, setCost] = useState(5);
  const [active, setActive] = useState(true);
  const [busy, run] = useLock();
  useEffect(() => { const it = item && item !== 'new' ? item : null; setTitle(it?.title ?? ''); setDesc(it?.description ?? ''); setCost(it?.coinCost ?? 5); setActive(it?.isActive ?? true); }, [item]);
  const submit = () => run(async () => {
    try {
      const data = { title: title.trim(), description: desc.trim() || null, coinCost: cost, isActive: active };
      if (isNew) await api.rewards.create(data); else await api.rewards.update((item as RewardItem).id, data);
      toast(isNew ? '特权券上架了' : '特权券改好了', 'ok'); onDone();
    } catch (e) { toastError(e); }
  });
  return (
    <BottomSheet open={!!item} title={isNew ? '新增特权券' : '编辑特权券'} onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || !title.trim()} onClick={submit}>{busy ? '保存中…' : '保存'}</button>
      </>}>
      <div className="stack">
        <div className="field"><label htmlFor="r-title">名称</label><input id="r-title" className="input" maxLength={40} value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="field"><label htmlFor="r-desc">说明</label><textarea id="r-desc" className="textarea" maxLength={200} value={desc ?? ''} onChange={(e) => setDesc(e.target.value)} /></div>
        <div className="row-between"><span className="small">金币价</span><span className="row" style={{ gap: 6 }}><Stepper value={cost} min={1} max={999} onChange={setCost} /> 🪙</span></div>
        <label className="switch"><span>在售</span><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /></label>
      </div>
    </BottomSheet>
  );
}

export function ChefRewardsPage() {
  const seg = useState<'pending' | 'config'>('pending');
  const [tab, setTab] = seg;
  const reds = useAsync<{ items: RewardRedemption[] }>(() => api.rewards.redemptions({ view: 'all' }), []);
  const items = useAsync(() => api.rewards.list(false), []);
  const [edit, setEdit] = useState<RewardItem | null | 'new'>(null);
  const [verify, setVerify] = useState<RewardRedemption | null>(null);
  const [usedOpen, setUsedOpen] = useState(false);
  const [busy, run] = useLock();
  const pending = (reds.data?.items ?? []).filter((r) => r.status === 'PENDING');
  const used = (reds.data?.items ?? []).filter((r) => r.status === 'USED');
  const reload = () => { void reds.reload(); void items.reload(); };
  const toggle = (it: RewardItem) => run(async () => { try { await api.rewards.update(it.id, { isActive: !it.isActive }); toast(it.isActive ? '已下架' : '已上架', 'ok'); reload(); } catch (e) { toastError(e); } });
  return (
    <>
      <PageHead title="🎁 大厨奖励商店" sub="核销特权券，配置能兑什么" back="/chef/kitchen" right={tab === 'config' && <button type="button" className="btn sm" onClick={() => setEdit('new')}>＋ 新增</button>} />
      <div className="stack">
        <div className="seg">
          <button type="button" className={tab === 'pending' ? 'on' : ''} onClick={() => setTab('pending')}>🎫 待核销卡包{reds.data && pending.length > 0 ? `（${pending.length}）` : ''}</button>
          <button type="button" className={tab === 'config' ? 'on' : ''} onClick={() => setTab('config')}>⚙️ 特权券配置</button>
        </div>
        {reds.error && tab === 'pending' && <ErrorBox msg={reds.error} onRetry={reds.reload} />}
        {items.error && tab === 'config' && <ErrorBox msg={items.error} onRetry={items.reload} />}

        {tab === 'pending' && (
          <>
            {reds.data && pending.length === 0 && <div className="empty">没有人等着核销</div>}
            {pending.map((r) => (
              <div key={r.id} className="card row" style={{ gap: 10 }}>
                <span style={{ fontSize: 28 }}>🎫</span>
                <div className="grow">
                  <div style={{ fontWeight: 700 }}>{r.rewardTitle}</div>
                  <div className="tiny muted">{r.dinerNickname} · {fmtTime(r.createdAt)} 兑换 · 🪙{r.coinCost}</div>
                </div>
                <button type="button" className="btn sm" disabled={busy} onClick={() => setVerify(r)}>核销</button>
              </div>
            ))}
            {used.length > 0 && (
              <button type="button" className="btn sm ghost" onClick={() => setUsedOpen(true)}>已核销记录（{used.length}）</button>
            )}
          </>
        )}

        {tab === 'config' && (
          <>
            {items.data && items.data.items.length === 0 && <div className="empty">还没有特权券</div>}
            {items.data?.items.map((it) => (
              <div key={it.id} className="card row" style={{ gap: 10 }}>
                <div className="grow">
                  <div style={{ fontWeight: 700 }}>{it.title} <span className={`badge ${it.isActive ? 'ok' : 'gray'}`}>{it.isActive ? '在售' : '已下架'}</span></div>
                  <div className="tiny muted">🪙 {it.coinCost}{it.description && ` · ${it.description}`}</div>
                </div>
                <button type="button" className="btn sm secondary" onClick={() => setEdit(it)}>编辑</button>
                <button type="button" className={`btn sm ${it.isActive ? 'ghost' : ''}`} disabled={busy} onClick={() => toggle(it)}>{it.isActive ? '下架' : '上架'}</button>
              </div>
            ))}
          </>
        )}
      </div>
      <ConfirmSheet open={!!verify} title="核销这张特权券？" busy={busy} onClose={() => setVerify(null)} confirmText="确认核销"
        onConfirm={() => verify && run(async () => { try { await api.rewards.verify(verify.id); toast('核销成功', 'ok'); setVerify(null); reload(); } catch (e) { toastError(e); } })}>
        {verify && <p className="small" style={{ marginTop: 6 }}>{verify.dinerNickname} 的「{verify.rewardTitle}」</p>}
      </ConfirmSheet>
      <BottomSheet open={usedOpen} title="已核销记录" onClose={() => setUsedOpen(false)} foot={<button type="button" className="btn grow" onClick={() => setUsedOpen(false)}>好</button>}>
        {used.map((r) => <div key={r.id} className="row-between small" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}><span>🎫 {r.rewardTitle} · {r.dinerNickname}</span><span className="tiny muted">{fmtTime(r.usedAt)} · {r.verifiedByNickname ?? '—'}</span></div>)}
      </BottomSheet>
      <EditSheet item={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />
    </>
  );
}
