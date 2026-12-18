import { useEffect, useRef, useState } from 'react';
import { api, CHEF_STATUS_LABEL, MEAL_LABEL, ORDER_STATUS_LABEL, PAYMENT_LABEL, paymentEmoji, fmtTime, type Order, type KitchenStatusV2, type WishList, type BillsView } from '../../services/api';
import { useAsync, useLock } from '../../lib/hooks';
import { navigate } from '../../lib/router';
import { BottomSheet } from '../../components/BottomSheet';
import { DishCover } from '../../components/DishCover';
import { PhotoViewer } from './common';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead } from '../Menu';

const BOARD = [
  { k: 'OPEN', icon: '🔥', text: '火力全开' },
  { k: 'TIRED_QUICK_ONLY', icon: '💛', text: '快手菜' },
  { k: 'STRIKE_SWAP', icon: '🪧', text: '罢工甩锅' },
] as const;
const FLOW = ['PENDING', 'PREPARING', 'COOKING', 'SERVED'];

function Progress({ status }: { status: string }) {
  const idx = FLOW.indexOf(status);
  return (
    <div className="progress" aria-label={`订单状态：${ORDER_STATUS_LABEL[status] ?? status}`}>
      {FLOW.map((s, i) => (
        <span key={s} style={{ display: 'contents' }}>
          <span className={`dot ${i <= idx ? 'done' : ''}`} />
          {i < FLOW.length - 1 && <span className={`bar ${i < idx ? 'done' : ''}`} />}
        </span>
      ))}
    </div>
  );
}

/** 🪧 今日营业牌：三态切换 + 留言（失焦或点保存提交） */
function ChefBoard() {
  const st = useAsync<KitchenStatusV2>(() => api.kitchenStatus(), []);
  const [note, setNote] = useState('');
  const [busy, run] = useLock();
  // noteRef 始终是输入框当前的值；serverNoteRef 是服务器最近一次确认的留言
  const noteRef = useRef('');
  noteRef.current = note;
  const serverNoteRef = useRef<string | null>(null);
  useEffect(() => {
    if (!st.data) return;
    const n = st.data.chefStatusNote ?? '';
    const prev = serverNoteRef.current;
    serverNoteRef.current = n;
    // 刷新回来只回填「用户没在改」的输入框：在途期间敲了新文字就不覆盖
    if (prev === null || noteRef.current.trim() === prev) setNote(n);
  }, [st.data]);
  const cur = st.data?.chefStatus ?? 'OPEN';
  const savedNote = st.data?.chefStatusNote ?? '';
  const dirty = note.trim() !== savedNote;
  const submit = (status: string) => save({ chefStatus: status, chefStatusNote: note.trim() || undefined });

  const save = (next: { chefStatus: string; chefStatusNote?: string }) => run(async () => {
    const submitted = next.chefStatusNote ?? '';
    try {
      const k = await api.setChefStatus(next);
      serverNoteRef.current = k.chefStatusNote ?? '';
      // 以服务器返回的最新留言回填输入框；请求在途期间用户又敲了字（与提交值不同）就不动输入框
      if (noteRef.current.trim() === submitted) setNote(k.chefStatusNote ?? '');
      toast(next.chefStatus === 'STRIKE_SWAP' ? `已挂「${CHEF_STATUS_LABEL[k.chefStatus]}」，已喊人来接棒` : `营业牌已更新：${CHEF_STATUS_LABEL[k.chefStatus]}`, 'ok');
      await st.reload();
    } catch (e) { toastError(e); }
  });
  return (
    <div className={`board ${cur === 'TIRED_QUICK_ONLY' ? 'tired' : cur === 'STRIKE_SWAP' ? 'strike' : ''}`}>
      <div className="row-between">
        <h3>🪧 今日营业牌</h3>
        <span className="tiny" style={{ opacity: 0.9 }}>{CHEF_STATUS_LABEL[cur]}</span>
      </div>
      <div className="seg board-seg" style={{ marginTop: 10, background: 'rgba(255,255,255,0.22)' }}>
        {BOARD.map((b) => (
          <button key={b.k} type="button" className={cur === b.k ? 'on' : ''} disabled={busy} onPointerDown={(e) => e.preventDefault()} onClick={() => { if (cur === b.k && !dirty) return; submit(b.k); }}>
            {b.icon} {b.text}
          </button>
        ))}
      </div>
      <div className="row" style={{ marginTop: 10, gap: 8 }}>
        <input className="input grow" style={{ background: 'rgba(255,255,255,0.92)', minHeight: 40, padding: '8px 12px' }} maxLength={100} placeholder={cur === 'STRIKE_SWAP' ? '喊谁来接棒？留句话' : '给食客留句话（可选）'} value={note}
          onChange={(e) => setNote(e.target.value)} onBlur={() => { if (dirty) void submit(cur); }} />
        <button type="button" className="btn sm" style={{ background: 'rgba(255,255,255,0.92)', color: 'var(--brand-deep)' }} disabled={busy} onPointerDown={(e) => e.preventDefault()} onClick={() => submit(cur)}>保存</button>
      </div>
      {st.error && <p className="tiny" style={{ marginTop: 6 }}>营业牌没刷新出来：{st.error}</p>}
    </div>
  );
}

/** ✨ 待接招许愿卡 */
function WishCards({ onChanged }: { onChanged: () => void }) {
  const list = useAsync<WishList>(() => api.wishes.list('OPEN'), []);
  const [accept, setAccept] = useState<string | null>(null);
  const [decline, setDecline] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [viewer, setViewer] = useState<string | null>(null);
  const [busy, run] = useLock();
  const items = list.data?.items ?? [];
  if (list.data && items.length === 0) return null;
  return (
    <section>
      <div className="section-title"><span>✨ 待接招许愿</span><span className="tiny muted">{items.length} 条</span></div>
      {items.map((w) => (
        <div key={w.id} className="card stack" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 10 }}>
            <DishCover coverUrl={w.referenceImageUrl} size={56} style={{ cursor: 'zoom-in' }} />
            <div className="grow">
              <div style={{ fontWeight: 700 }}>{w.dishName}</div>
              <div className="tiny muted">{w.dinerNickname} 悬赏 {paymentEmoji(w.bountyPaymentType)}{w.bountyAmount} {PAYMENT_LABEL[w.bountyPaymentType]} · {fmtTime(w.createdAt)}</div>
              {w.note && <div className="small" style={{ marginTop: 2 }}>📝 {w.note}</div>}
            </div>
            {w.referenceImageUrl && <button type="button" className="btn sm ghost" onClick={() => setViewer(w.referenceImageUrl)}>看图</button>}
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="btn sm" onClick={() => setAccept(w.id)}>一键接招转新菜</button>
            <button type="button" className="btn sm secondary" onClick={() => navigate(`/chef/dish-edit?wishId=${w.id}`)}>去补菜谱并接招</button>
            <button type="button" className="btn sm ghost" onClick={() => { setReply(''); setDecline(w.id); }}>温柔退回</button>
          </div>
        </div>
      ))}
      <BottomSheet open={!!accept} title="接招转新菜？" onClose={() => setAccept(null)}
        foot={<>
          <button type="button" className="btn secondary grow" onClick={() => setAccept(null)}>再想想</button>
          <button type="button" className="btn grow" disabled={busy} onClick={() => accept && run(async () => {
            const w = items.find((x) => x.id === accept);
            try {
              await api.wishes.resolve(accept, { action: 'ACCEPTED' });
              toast(`已接招「${w?.dishName ?? ''}」，正式菜品建好了`, 'ok');
              setAccept(null); onChanged(); await list.reload();
            } catch (e) { toastError(e); }
          })}>{busy ? '处理中…' : '确认接招'}</button>
        </>}>
        <p className="small">会按许愿的菜名、悬赏方式和数量直接建一道在售新菜（暂无配料与菜谱，之后可在厨房里补）。</p>
      </BottomSheet>
      <BottomSheet open={!!decline} title="温柔退回" onClose={() => setDecline(null)}
        foot={<>
          <button type="button" className="btn secondary grow" onClick={() => setDecline(null)}>再想想</button>
          <button type="button" className="btn danger grow" disabled={busy || !reply.trim()} onClick={() => decline && run(async () => {
            try { await api.wishes.resolve(decline, { action: 'DECLINED', chefReply: reply.trim() }); toast('已退回，TA 能看到你的回复', 'ok'); setDecline(null); await list.reload(); }
            catch (e) { toastError(e); }
          })}>{busy ? '提交中…' : '退回'}</button>
        </>}>
        <div className="field">
          <label htmlFor="wish-reply">回复 TA（必填）</label>
          <textarea id="wish-reply" className="textarea" maxLength={200} placeholder="比如：这周食材不好买，下次一定 🙏" value={reply} onChange={(e) => setReply(e.target.value)} />
        </div>
      </BottomSheet>
      <PhotoViewer src={viewer} alt="参考图" onClose={() => setViewer(null)} />
    </section>
  );
}

function OrderCard({ o, bills, onOpen }: { o: Order; bills: BillsView | null; onOpen: (o: Order) => void }) {
  // 账单列表没回来（加载中 / 失败）时写「…」不猜；列表里匹配不到（待接单的单还没有收账大厨等）一律「去详情看」，绝不写假「无」
  const own = bills?.items.filter((b) => b.orderId === o.id && b.status !== 'VOIDED');
  const sum = (own ?? []).reduce<Record<string, number>>((m, b) => { m[b.paymentType] = (m[b.paymentType] ?? 0) + b.amount; return m; }, {});
  const noteParts = o.items.flatMap((it) => [...it.tasteTags, it.itemNote]).filter(Boolean);
  return (
    <div className="card stack" style={{ gap: 8 }} role="button" tabIndex={0} onClick={() => onOpen(o)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(o); }}>
      <div className="row-between">
        <span className="small" style={{ fontWeight: 700 }}>{MEAL_LABEL[o.mealType] ?? o.mealType} · {fmtTime(o.createdAt)}</span>
        <span className={`badge ${o.status === 'SERVED' ? 'ok' : o.status === 'CANCELLED' ? 'gray' : 'warn'}`}>{ORDER_STATUS_LABEL[o.status] ?? o.status}</span>
      </div>
      {o.items.map((it) => (
        <div key={it.id} className="row" style={{ gap: 8 }}>
          <DishCover coverUrl={null} size={36} />
          <div className="grow">
            <div className="small" style={{ fontWeight: 600 }}>{it.dishNameSnapshot} × {it.quantity}</div>
            <div className="tiny muted">{[...it.tasteTags, it.itemNote].filter(Boolean).join(' · ') || '无备注'}</div>
          </div>
          <span className="tiny">{paymentEmoji(it.paymentTypeSnapshot)}{it.unitPriceSnapshot * it.quantity}</span>
        </div>
      ))}
      <Progress status={o.status} />
      {noteParts.length > 0 && <div className="tiny muted">口味：{noteParts.join(' · ')}</div>}
      {o.note && <div className="tiny muted">📝 {o.note}</div>}
      <div className="row-between" style={{ background: 'var(--brand-softer)', borderRadius: 10, padding: '6px 10px' }}>
        <span className="tiny muted">账单</span>
        <span className="small" style={{ fontWeight: 600 }}>
          {!own ? '…' : own.length === 0 ? '去详情看' : Object.entries(sum).map(([t, n]) => `${paymentEmoji(t)}${n} ${PAYMENT_LABEL[t]}`).join('  ')}
          {!!own && own.length > 0 && <span className="tiny muted"> · {own.every((b) => b.status === 'COMPLETED') ? '已核销' : own.some((b) => b.status === 'CONVERTED') ? '已换算' : '待核销'}</span>}
        </span>
      </div>
      {o.inventoryDeducted && <span className="badge ok">已扣库</span>}
    </div>
  );
}

export function ChefOrdersPage() {
  const orders = useAsync(() => api.orders(), []);
  const bills = useAsync<BillsView>(() => api.bills('receivable'), []);
  const [seg, setSeg] = useState<'PENDING' | 'ACTIVE' | 'DONE'>('PENDING');
  const items = (orders.data?.items ?? []).filter((o) => o.status !== 'CANCELLED');
  const groups = {
    PENDING: items.filter((o) => o.status === 'PENDING'),
    ACTIVE: items.filter((o) => o.status === 'PREPARING' || o.status === 'COOKING'),
    DONE: items.filter((o) => o.status === 'SERVED'),
  };
  const NAMES = { PENDING: '待接单', ACTIVE: '进行中', DONE: '已完结' };
  const EMPTY = { PENDING: '没有待接的单，歇口气', ACTIVE: '没有在做的单', DONE: '还没有完结的单' };
  const refresh = () => { void orders.reload(); void bills.reload(); };
  return (
    <>
      <PageHead title="接单" sub="接招、开火、开饭，一页三联动" />
      <div className="stack">
        <ChefBoard />
        <WishCards onChanged={refresh} />
        {orders.error && <ErrorBox msg={orders.error} onRetry={orders.reload} />}
        <div className="seg">
          {(Object.keys(NAMES) as Array<keyof typeof NAMES>).map((k) => (
            <button key={k} type="button" className={seg === k ? 'on' : ''} onClick={() => setSeg(k)}>{NAMES[k]} {orders.data ? groups[k].length : ''}</button>
          ))}
        </div>
        <section>
          {orders.data && groups[seg].length === 0 && <div className="empty">{EMPTY[seg]}</div>}
          {groups[seg].map((o) => <OrderCard key={o.id} o={o} bills={bills.data} onOpen={(x) => navigate(`/chef/orders/${x.id}`)} />)}
        </section>
      </div>
    </>
  );
}
