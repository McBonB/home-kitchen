import { useEffect, useState } from 'react';
import { api, MEAL_LABEL, ORDER_STATUS_LABEL, PAYMENT_LABEL, paymentEmoji, fmtTime, type ChefView, type PlannedConsumption, type Deduction, type PaymentType, type CustomerBillView } from '../../services/api';
import { useApp } from '../../lib/app-context';
import { useAsync, useLock } from '../../lib/hooks';
import { usePath, matchPath } from '../../lib/router';
import { BottomSheet } from '../../components/BottomSheet';
import { DishCover } from '../../components/DishCover';
import { IngredientBadge } from '../../components/IngredientBadge';
import { ConfirmSheet, PhotoViewer } from './common';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead, Stepper } from '../Menu';

const FLOW = ['PENDING', 'PREPARING', 'COOKING', 'SERVED'];
const NEXT: Record<string, { status: string; label: string } | null> = {
  PENDING: { status: 'PREPARING', label: '接单 · 开始备菜' },
  PREPARING: { status: 'COOKING', label: '🔥 开火烹饪' },
  COOKING: { status: 'SERVED', label: '🍚 开饭啦' },
  SERVED: null,
};

function Progress({ status }: { status: string }) {
  const idx = FLOW.indexOf(status);
  return (
    <>
      <div className="progress" aria-label={`订单状态：${ORDER_STATUS_LABEL[status] ?? status}`}>
        {FLOW.map((s, i) => (
          <span key={s} style={{ display: 'contents' }}>
            <span className={`dot ${i <= idx ? 'done' : ''}`} />
            {i < FLOW.length - 1 && <span className={`bar ${i < idx ? 'done' : ''}`} />}
          </span>
        ))}
      </div>
      <div className="progress-labels">{FLOW.map((s, i) => <span key={s} className={i === idx ? 'on' : ''}>{ORDER_STATUS_LABEL[s]}</span>)}</div>
    </>
  );
}

/** ② 仓库实时核验 */
function IngredientCheck({ v }: { v: ChefView }) {
  const { availableIngredients: ok, missingIngredients: miss } = v.ingredientSummary;
  const Row = ({ ing, missing }: { ing: (typeof ok)[number] & { missingQty?: number }; missing?: boolean }) => (
    <div className="row" style={{ gap: 8, padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
      <IngredientBadge imageUrl={ing.imageUrl} iconKey={ing.iconKey} storageZone={ing.storageZone} />
      <div className="grow">
        <div className="small" style={{ fontWeight: 600 }}>{ing.name}{ing.trackingMode === 'STATUS' && <span className="tiny muted"> · 常备</span>}</div>
        <div className="tiny muted">需 {ing.requiredQty} {ing.unit} · {ing.trackingMode === 'STATUS' ? '按常备状态' : `仓库可用 ${ing.availableQty} ${ing.unit}`}</div>
      </div>
      <span className={`badge ${missing ? 'warn' : 'ok'}`}>{missing ? `缺 ${ing.missingQty} ${ing.unit}` : '够'}</span>
    </div>
  );
  if (ok.length + miss.length === 0) return <div className="tiny muted">这些菜没登记配料，不用核对仓库。</div>;
  return (
    <div>
      {miss.length > 0 && (
        <>
          <div className="section-title" style={{ marginBottom: 2 }}><span className="small" style={{ color: 'var(--warn)' }}>缺口需买</span></div>
          {miss.map((i) => <Row key={i.ingredientId} ing={i} missing />)}
        </>
      )}
      {ok.length > 0 && (
        <>
          <div className="section-title" style={{ marginBottom: 2 }}><span className="small" style={{ color: 'var(--ok)' }}>仓库已有</span></div>
          {ok.map((i) => <Row key={i.ingredientId} ing={i} />)}
        </>
      )}
    </div>
  );
}

/** FIFO 实耗确认弹层：可微调消耗量或置 0 跳过 */
function DeductSheet({ plan, busy, onClose, onSubmit }: { plan: PlannedConsumption[]; busy: boolean; onClose: () => void; onSubmit: (consumptions: Array<{ ingredientId: string; qty: number }>) => void }) {
  const [qty, setQty] = useState<Record<string, string>>({});
  useEffect(() => { setQty(Object.fromEntries(plan.map((p) => [p.ingredientId, String(p.plannedQty)]))); }, [plan]);
  const num = (id: string, def: number) => { const n = Number(qty[id]); return Number.isFinite(n) && n >= 0 ? n : def; };
  return (
    <BottomSheet open title="🔥 实耗确认（按先进先出扣库）" onClose={onClose}
      foot={<>
        <div className="grow tiny muted">{plan.length} 项食材</div>
        <button type="button" className="btn" disabled={busy} onClick={() => onSubmit(plan.map((p) => ({ ingredientId: p.ingredientId, qty: num(p.ingredientId, p.plannedQty) })))}>{busy ? '扣库中…' : '确认并推进'}</button>
      </>}>
      <p className="tiny muted">按到期最早的批次先扣。实际用量不一样可以改，这次没用到的填 0 跳过。</p>
      {plan.map((p) => (
        <div key={p.ingredientId} className="row" style={{ gap: 8, padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
          <IngredientBadge imageUrl={p.imageUrl} iconKey={p.iconKey} />
          <div className="grow">
            <div className="small" style={{ fontWeight: 600 }}>{p.name}</div>
            <div className="tiny muted">可用 {p.availableQty} {p.unit}{p.availableQty + 1e-9 < p.plannedQty && <span style={{ color: 'var(--warn)' }}> · 不够，会扣到 0 止损</span>}</div>
          </div>
          <Stepper value={num(p.ingredientId, 0)} min={0} max={9999} onChange={(n) => setQty((q) => ({ ...q, [p.ingredientId]: String(n) }))} />
        </div>
      ))}
    </BottomSheet>
  );
}

/** 盘差止损提示 */
function ShortfallSheet({ d, names, onClose }: { d: Deduction; names: Map<string, string>; onClose: () => void }) {
  return (
    <BottomSheet open title="已推进，但有盘差" onClose={onClose}
      foot={<button type="button" className="btn grow" onClick={onClose}>知道了</button>}>
      <p className="small">仓库余量不够，这次按实际能扣的扣到 0 止损，没扣到的部分记在流水里：</p>
      {d.shortfalls.map((s) => (
        <div key={s.ingredientId} className="row-between small" style={{ padding: '6px 0' }}>
          <span>{names.get(s.ingredientId) ?? '食材'}</span>
          <span className="muted">计划 {s.plannedQty} · 实扣 {s.deductedQty} · <span style={{ color: 'var(--danger)' }}>缺 {s.shortfallQty}</span></span>
        </div>
      ))}
      <p className="tiny muted" style={{ marginTop: 6 }}>去「买菜」把缺口补上吧。</p>
    </BottomSheet>
  );
}

const ALL_PAYMENT_TYPES: PaymentType[] = ['COIN', 'HUG', 'KISS', 'SLEEP'];

/** ③ 开饭前改判支付：面向食客本单，四种支付方式都给 */

function ReassignSheet({ v, onClose, onDone }: { v: ChefView; onClose: () => void; onDone: () => void }) {
  const [type, setType] = useState<PaymentType>('HUG');
  const [amount, setAmount] = useState(1);
  const [remark, setRemark] = useState('');
  const [busy, run] = useLock();
  useEffect(() => {
    const first = v.bills[0];
    if (first) { setType(first.paymentType as PaymentType); setAmount(Math.max(1, first.amount)); }
  }, [v]);
  const submit = () => run(async () => {
    try { await api.reassignBill(v.order.id, { paymentType: type, amount, remark: remark.trim() || undefined }); toast('本单账单已改判', 'ok'); onDone(); }
    catch (e) { toastError(e); }
  });
  return (
    <BottomSheet open title="改判支付" onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || amount < 1} onClick={submit}>{busy ? '提交中…' : '确认改判'}</button>
      </>}>
      <div className="stack">
        <p className="tiny muted">整单换成一种支付方式与数量（开饭前有效；金币会多退少补）。</p>
        <div className="field"><label>支付方式</label>
          <div className="chip-row">
            {ALL_PAYMENT_TYPES.map((t) => <button key={t} type="button" className={`chip ${type === t ? 'on' : ''}`} onClick={() => setType(t as PaymentType)}>{paymentEmoji(t)}{PAYMENT_LABEL[t]}</button>)}
          </div>
        </div>
        <div className="row-between"><span className="small">数量</span><Stepper value={amount} min={1} max={9999} onChange={setAmount} /></div>
        <div className="field"><label htmlFor="reassign-remark">备注</label><input id="reassign-remark" className="input" maxLength={200} value={remark} onChange={(e) => setRemark(e.target.value)} /></div>
      </div>
    </BottomSheet>
  );
}

function BillRow({ b, onChanged, editable }: { b: CustomerBillView; onChanged: () => void; editable: boolean }) {
  const { me } = useApp();
  const [busy, run] = useLock();
  // chef-view 的 bills[] 不带 canVerify / canUnverify，按后端同一规则现场推导：我是这笔账的收账大厨、不是我欠自己的、不是金币账
  // （待接单订单的账单还没有收账大厨；金币账不走核销）。只看状态，不看订单是否已开饭：已开饭的待核销亲密账照样能核销 / 撤销
  const mine = !!b.creditorChefId && b.creditorChefId === me.user.id && b.dinerId !== me.user.id && b.paymentType !== 'COIN';
  const canVerify = mine && b.status === 'PENDING';
  const canUnverify = mine && b.status === 'COMPLETED';
  const next = b.status === 'COMPLETED' ? 'PENDING' : 'COMPLETED';
  return (
    <div className="row" style={{ gap: 8, padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
      <div className="grow">
        <div className="small" style={{ fontWeight: 600 }}>{paymentEmoji(b.paymentType)}{b.amount} {PAYMENT_LABEL[b.paymentType]}<span className="tiny muted"> · {b.dinerNickname}</span></div>
        {b.remark && <div className="tiny muted">{b.remark}</div>}
      </div>
      <span className={`badge ${b.status === 'COMPLETED' ? 'ok' : b.status === 'CONVERTED' ? 'gray' : 'warn'}`}>{b.status === 'PENDING' ? '待核销' : b.status === 'COMPLETED' ? '已核销' : b.status === 'CONVERTED' ? '已换算' : '已作废'}</span>
      {editable && (canVerify || canUnverify) && (
        <button type="button" className={`btn sm ${canUnverify ? 'ghost' : ''}`} disabled={busy} onClick={() => run(async () => {
          try { await api.updateBillStatus(b.id, next); toast(next === 'COMPLETED' ? '已核销' : '已撤销核销', 'ok'); onChanged(); }
          catch (e) { toastError(e); }
        })}>{busy ? '…' : canUnverify ? '撤销' : '核销'}</button>
      )}
    </div>
  );
}

export function ChefOrderDetailPage() {
  const path = usePath();
  const id = matchPath('/chef/orders/:id', path)?.id ?? '';
  const view = useAsync<ChefView>(() => api.chefView(id), [id]);
  const [deduct, setDeduct] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [reassign, setReassign] = useState(false);
  const [viewer, setViewer] = useState<string | null>(null);
  const [short, setShort] = useState<Deduction | null>(null);
  const [busy, run] = useLock();
  const v = view.data;
  const live = !!v && v.order.status !== 'SERVED' && v.order.status !== 'CANCELLED';
  // 已开饭的单账单仍可核销 / 撤销；只有「改判支付」限开饭前
  const billEditable = !!v && v.order.status !== 'CANCELLED';
  const next = v ? NEXT[v.order.status] : null;

  const ingNames = new Map((v?.items ?? []).flatMap((it) => it.ingredients.map((i) => [i.ingredientId, i.name] as const)));
  const after = async (msg: string, d?: Deduction) => {
    toast(msg, 'ok');
    setDeduct(false); setCancel(false); setReassign(false);
    await view.reload();
    if (d && d.shortfalls.length) setShort(d);
  };
  const advance = (deductInventory: boolean, consumptions?: Array<{ ingredientId: string; qty: number }>) => run(async () => {
    if (!v || !next) return;
    try {
      const r = await api.updateOrderStatus(v.order.id, next.status, consumptions ? { consumptions } : { deductInventory });
      await after(next.status === 'SERVED' ? '开饭啦！' : `已${ORDER_STATUS_LABEL[next.status]}`, r.deduction);
    } catch (e) { toastError(e); await view.reload(); }
  });
  const onNext = () => {
    if (!v || !next) return;
    // 开火 / 开饭且还没扣过库：先弹 FIFO 实耗确认；没有需要扣的食材直接推进
    if ((next.status === 'COOKING' || next.status === 'SERVED') && !v.order.inventoryDeducted && v.plannedConsumptions.length > 0) setDeduct(true);
    else void advance(false);
  };

  return (
    <>
      <PageHead title="订单详情" sub={v ? `${v.order.dinerNickname} · ${MEAL_LABEL[v.order.mealType] ?? ''} · ${fmtTime(v.order.createdAt)}` : '加载中…'} back="/chef/orders" />
      {view.error && <ErrorBox msg={view.error} onRetry={view.reload} />}
      {v && (
        <div className="stack">
          <div className="card stack" style={{ gap: 10 }}>
            <div className="row-between">
              <span className={`badge ${v.order.status === 'SERVED' ? 'ok' : 'warn'}`}>{v.order.statusLabel}</span>
              <span className="tiny muted">{v.order.inventoryDeducted ? '✓ 已扣库' : '未扣库'}</span>
            </div>
            <Progress status={v.order.status} />
            <div className="row">
              {next && <button type="button" className="btn grow" disabled={busy} onClick={onNext}>{busy ? '处理中…' : next.label}</button>}
              {(v.order.status === 'PENDING' || v.order.status === 'PREPARING') && (
                <button type="button" className="btn danger" disabled={busy} onClick={() => setCancel(true)}>取消</button>
              )}
            </div>
          </div>

          {/* ① 食客菜单 */}
          <section>
            <div className="section-title"><span>① 这单要做的</span></div>
            {v.items.map((it) => (
              <div key={it.id} className="card stack" style={{ gap: 6 }}>
                <div className="row" style={{ gap: 10 }}>
                  <DishCover coverUrl={it.coverUrl} slotType={it.slotType} size={56} />
                  <div className="grow">
                    <div style={{ fontWeight: 700 }}>{it.dishNameSnapshot} × {it.quantity}</div>
                    <div className="tiny muted">{paymentEmoji(it.paymentTypeSnapshot)}{it.unitPriceSnapshot * it.quantity} {PAYMENT_LABEL[it.paymentTypeSnapshot]}{it.tasteTags.length > 0 && ` · ${it.tasteTags.join(' / ')}`}</div>
                    {it.itemNote && <div className="small">📝 {it.itemNote}</div>}
                  </div>
                </div>
                {/* 分步图文菜谱（归在 ① 里，每道菜各自一段） */}
                {it.steps.length > 0 && (
                  <div className="steps">
                    {it.steps.map((s) => (
                      <div key={s.stepOrder} className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
                        <span className="step-no">{s.stepOrder}</span>
                        <div className="grow small">{s.instruction}</div>
                        {s.imageUrl && <button type="button" aria-label="放大菜谱图" onClick={() => setViewer(s.imageUrl)}><DishCover coverUrl={s.imageUrl} size={56} /></button>}
                      </div>
                    ))}
                  </div>
                )}
                {it.steps.length === 0 && <div className="tiny muted">这道菜还没写菜谱</div>}
                {it.ingredients.length > 0 && (
                  <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                    {it.ingredients.map((ing) => (
                      <span key={ing.ingredientId} className="chip" style={{ minHeight: 26 }}>
                        <IngredientBadge imageUrl={ing.imageUrl} iconKey={ing.iconKey} storageZone={undefined} size={20} />
                        {ing.name} {ing.requiredQty}{ing.unit}{ing.isOptional ? '·可选' : ''}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {v.order.note && <div className="tiny muted" style={{ textAlign: 'center' }}>整单备注：{v.order.note}</div>}
          </section>

          {/* ② 仓库核验 */}
          <section className="card">
            <div className="section-title"><span>② 仓库核验</span><span className="tiny muted">{fmtTime(v.ingredientSummary.checkedAt)}</span></div>
            <IngredientCheck v={v} />
          </section>

          {/* ③ 本单账单 */}
          <section className="card">
            <div className="section-title"><span>③ 本单账单</span>{live && <button type="button" className="link" onClick={() => setReassign(true)}>改判支付</button>}</div>
            {v.bills.length === 0 ? <div className="tiny muted">这单还没有账单</div> : v.bills.map((b) => <BillRow key={b.id} b={b} editable={billEditable} onChanged={() => void view.reload()} />)}
          </section>
        </div>
      )}

      {v && deduct && <DeductSheet plan={v.plannedConsumptions} busy={busy} onClose={() => setDeduct(false)} onSubmit={(c) => advance(true, c)} />}
      <ConfirmSheet open={cancel} title="取消这单？" text="已扣的金币和账单会原路退回。" confirmText="确认取消" danger busy={busy} onClose={() => setCancel(false)}
        onConfirm={() => run(async () => { try { await api.cancelOrder(v!.order.id); await after('订单已取消'); } catch (e) { toastError(e); } })} />
      {v && reassign && <ReassignSheet v={v} onClose={() => setReassign(false)} onDone={() => { setReassign(false); void view.reload(); }} />}
      {short && <ShortfallSheet d={short} names={ingNames} onClose={() => setShort(null)} />}
      <PhotoViewer src={viewer} alt="菜谱图" onClose={() => setViewer(null)} />
    </>
  );
}
