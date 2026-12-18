import { useState } from 'react';
import { api, ORDER_STATUS_LABEL, PAYMENT_LABEL, MEAL_LABEL, paymentEmoji, fmtTime, isPaymentType, type Order, type MenuV2, type BillsView, type PaymentType } from '../services/api';
import { useApp } from '../lib/app-context';
import { useAsync, useLock } from '../lib/hooks';
import { BottomSheet } from '../components/BottomSheet';
import { DishCover } from '../components/DishCover';
import { toast, toastError } from '../components/Toast';
import { ErrorBox, PageHead, Stepper } from './Menu';

const FLOW = ['PENDING', 'PREPARING', 'COOKING', 'SERVED'];

function Progress({ status }: { status: string }) {
  const idx = status === 'CANCELLED' ? -1 : FLOW.indexOf(status);
  return (
    <>
      <div className="progress" aria-label={`订单状态：${ORDER_STATUS_LABEL[status] ?? status}`}>
        {FLOW.map((s, i) => (
          <span key={s} className="row" style={{ display: 'contents' }}>
            <span className={`dot ${i <= idx ? 'done' : ''}`} />
            {i < FLOW.length - 1 && <span className={`bar ${i < idx ? 'done' : ''}`} />}
          </span>
        ))}
      </div>
      <div className="progress-labels">{FLOW.map((s, i) => <span key={s} className={i === idx ? 'on' : ''}>{ORDER_STATUS_LABEL[s]}</span>)}</div>
    </>
  );
}

function OrderCard({ o, bills, onAdd, onCancel }: { o: Order; bills: BillsView | null; onAdd: (o: Order) => void; onCancel: (o: Order) => void }) {
  const own = bills?.items.filter((b) => b.orderId === o.id && b.status !== 'VOIDED') ?? [];
  const canAdd = o.status === 'PENDING' || o.status === 'PREPARING';
  const canCancel = o.status === 'PENDING' || o.status === 'PREPARING';
  return (
    <div className="card stack" style={{ gap: 8 }}>
      <div className="row-between">
        <span className="small" style={{ fontWeight: 700 }}>{MEAL_LABEL[o.mealType] ?? o.mealType} · {fmtTime(o.createdAt)}</span>
        <span className={`badge ${o.status === 'SERVED' ? 'ok' : o.status === 'CANCELLED' ? 'gray' : 'warn'}`}>{ORDER_STATUS_LABEL[o.status] ?? o.status}</span>
      </div>
      <Progress status={o.status} />
      <div>
        {o.items.map((it) => (
          <div key={it.id} className="row" style={{ gap: 8, padding: '4px 0' }}>
            <DishCover coverUrl={null} size={36} />
            <div className="grow">
              <div className="small" style={{ fontWeight: 600 }}>{it.dishNameSnapshot} × {it.quantity}</div>
              <div className="tiny muted">{[...it.tasteTags, it.itemNote].filter(Boolean).join(' · ') || '无备注'}</div>
            </div>
            <span className="tiny">{paymentEmoji(it.paymentTypeSnapshot)}{it.unitPriceSnapshot * it.quantity} {PAYMENT_LABEL[it.paymentTypeSnapshot]}</span>
          </div>
        ))}
      </div>
      {o.note && <div className="tiny muted">📝 {o.note}</div>}
      {own.length > 0 && (
        <div className="row-between" style={{ background: 'var(--brand-softer)', borderRadius: 10, padding: '6px 10px' }}>
          <span className="tiny muted">本单账单</span>
          <span className="small" style={{ fontWeight: 600 }}>
            {Object.entries(own.reduce<Record<string, number>>((m, b) => { m[b.paymentType] = (m[b.paymentType] ?? 0) + b.amount; return m; }, {})).map(([t, n]) => `${paymentEmoji(t)}${n}`).join('  ')}
            <span className="tiny muted"> · {own.every((b) => b.status === 'COMPLETED') ? '已核销' : own.some((b) => b.status === 'CONVERTED') ? '已换算' : '待大厨核销'}</span>
          </span>
        </div>
      )}
      <div className="row">
        {canAdd && <button type="button" className="btn sm secondary" onClick={() => onAdd(o)}>＋ 加菜</button>}
        {canCancel && <button type="button" className="btn sm danger" onClick={() => onCancel(o)}>取消订单</button>}
      </div>
    </div>
  );
}

export function OrdersPage() {
  const orders = useAsync(() => api.orders(), []);
  const bills = useAsync<BillsView>(() => api.bills('payable'), []);
  const [addTarget, setAddTarget] = useState<Order | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Order | null>(null);
  const [cancelBusy, cancel] = useLock();

  const items = orders.data?.items ?? [];
  const active = items.filter((o) => o.status !== 'SERVED' && o.status !== 'CANCELLED');
  const history = items.filter((o) => o.status === 'SERVED' || o.status === 'CANCELLED');

  const doCancel = (o: Order) => cancel(async () => {
    try { await api.cancelOrder(o.id); toast('订单已取消，账单会原路退回', 'ok'); setCancelTarget(null); await orders.reload(); await bills.reload(); }
    catch (e) { toastError(e); }
  });

  return (
    <>
      <PageHead title="订单" sub="进行中的单和大厨的手艺都在这" />
      {orders.error && <ErrorBox msg={orders.error} onRetry={orders.reload} />}
      <div className="stack">
        <section>
          <div className="section-title"><span>进行中</span><span className="tiny muted">{active.length} 单</span></div>
          {orders.data && active.length === 0 && <div className="empty">没有进行中的订单，去点菜吧</div>}
          {active.map((o) => <OrderCard key={o.id} o={o} bills={bills.data} onAdd={setAddTarget} onCancel={setCancelTarget} />)}
        </section>
        <section>
          <div className="section-title"><span>历史订单</span></div>
          {orders.data && history.length === 0 && <div className="empty">还没有历史订单</div>}
          {history.map((o) => <OrderCard key={o.id} o={o} bills={bills.data} onAdd={setAddTarget} onCancel={setCancelTarget} />)}
        </section>
      </div>

      <AddItemsSheet order={addTarget} onClose={() => setAddTarget(null)} onDone={() => { setAddTarget(null); void orders.reload(); void bills.reload(); }} />
      <BottomSheet open={!!cancelTarget} title="取消订单？" onClose={() => setCancelTarget(null)}
        foot={<>
          <button type="button" className="btn secondary grow" onClick={() => setCancelTarget(null)}>再想想</button>
          <button type="button" className="btn danger grow" disabled={cancelBusy} onClick={() => cancelTarget && doCancel(cancelTarget)}>确认取消</button>
        </>}>
        <p className="small">烹饪前可以取消，已扣的金币和账单会原路退回。确定取消这单吗？</p>
        {cancelTarget && <p className="tiny muted" style={{ marginTop: 6 }}>{cancelTarget.items.map((i) => `${i.dishNameSnapshot}×${i.quantity}`).join('、')}</p>}
      </BottomSheet>
    </>
  );
}

function AddItemsSheet({ order, onClose, onDone }: { order: Order | null; onClose: () => void; onDone: () => void }) {
  const { me } = useApp();
  const menu = useAsync(() => api.menu(), []);
  const [lines, setLines] = useState<Map<string, number>>(new Map());
  const [busy, run] = useLock();
  const allowed = me.allowedPaymentTypes.filter(isPaymentType);
  const dishes = (menu.data as MenuV2 | null)?.dishes ?? [];
  const byId = new Map(dishes.map((d) => [d.id, d] as const));
  const qty = (id: string) => lines.get(id) ?? 0;
  const setQty = (id: string, n: number) => setLines((m) => { const x = new Map(m); if (n <= 0) x.delete(id); else x.set(id, n); return x; });
  const count = [...lines.values()].reduce((a, b) => a + b, 0);

  const submit = () => run(async () => {
    if (!order || lines.size === 0) return;
    try {
      const r = await api.addOrderItems(order.id, [...lines.entries()].map(([dishId, quantity]) => ({ dishId, quantity })));
      toast(`加了 ${r.addedCount} 份菜`, 'ok');
      onDone();
    } catch (e) { toastError(e); }
  });

  return (
    <BottomSheet open={!!order} title="加菜" onClose={onClose}
      foot={<>
        <div className="grow tiny muted">已选 {count} 份</div>
        <button type="button" className="btn" disabled={busy || count === 0} onClick={submit}>{busy ? '提交中…' : '加进这单'}</button>
      </>}>
      <div className="stack">
        {menu.error && <ErrorBox msg={menu.error} onRetry={menu.reload} />}
        <p className="tiny muted">只能加大厨允许的支付方式对应的菜；烹饪开始后就加不了啦。</p>
        {dishes.map((d) => {
          const ok = allowed.includes(d.defaultPaymentType as PaymentType);
          return (
            <div key={d.id} className="row" style={{ gap: 10 }}>
              <DishCover coverUrl={d.coverUrl} size={52} />
              <div className="grow">
                <div className="small" style={{ fontWeight: 600 }}>{d.name}</div>
                <div className="tiny muted">{paymentEmoji(d.defaultPaymentType)}{d.defaultPrice} {PAYMENT_LABEL[d.defaultPaymentType]} · ⏱ {d.cookMinutes} 分钟</div>
              </div>
              {ok ? <Stepper value={qty(d.id)} min={0} max={20} onChange={(n) => setQty(d.id, n)} /> : <span className="tiny muted">未开放</span>}
            </div>
          );
        })}
        {byId.size === 0 && !menu.loading && <div className="empty">菜单是空的</div>}
      </div>
    </BottomSheet>
  );
}
