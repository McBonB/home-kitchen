import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { api, stockLabel, type ShoppingList} from '../../services/api';
import { useAsync, useLock } from '../../lib/hooks';
import { BottomSheet } from '../../components/BottomSheet';
import { IngredientBadge } from '../../components/IngredientBadge';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead, Stepper } from '../Menu';

type Checked = Record<string, { qty: number; days: number }>;
type Manual = ShoppingList['manualItems'][number];
/** 定量食材「实际买回」：须大于 0（后端同一口径，0.05 这类小数也放行） */
const isValidBoughtQty = (q: number) => Number.isFinite(q) && q > 0;

function ManualSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('');
  const [qty, setQty] = useState(1);
  const [busy, run] = useLock();
  return (
    <BottomSheet open title="＋ 手加杂项" onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || !name.trim()} onClick={() => run(async () => {
          try { await api.addManualItem({ customName: name.trim(), unit: unit.trim() || undefined, neededQty: qty }); toast('加好了', 'ok'); onDone(); }
          catch (e) { toastError(e); }
        })}>{busy ? '提交中…' : '加进清单'}</button>
      </>}>
      <div className="stack">
        <div className="field"><label htmlFor="m-name">要买什么</label><input id="m-name" className="input" maxLength={50} value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field"><label htmlFor="m-unit">单位（可不填）</label><input id="m-unit" className="input" maxLength={10} placeholder="个 / 袋 / 瓶" value={unit} onChange={(e) => setUnit(e.target.value)} /></div>
        <div className="row-between"><span className="small">数量</span><Stepper value={qty} min={1} max={999} onChange={setQty} /></div>
      </div>
    </BottomSheet>
  );
}

/** qtyInput=false：常备调料按状态走，勾上就补足，没有「实买数量 / 保质期」可填 */
function BuyRow({ id, badge, title, sub, defQty, defDays, unit, c, setC, qtyInput = true }: {
  id: string; badge: ReactNode; title: string; sub: string; defQty: number; defDays: number; unit: string; c: Checked; setC: Dispatch<SetStateAction<Checked>>; qtyInput?: boolean;
}) {
  const on = !!c[id];
  const cur = c[id];
  return (
    <div className={`card stack ${on ? 'bought' : ''}`} style={{ gap: 8, padding: 12 }}>
      <div className="row" style={{ gap: 10 }}>
        <input type="checkbox" aria-label={`已买 ${title}`} checked={on} onChange={(e) => setC((x) => { const n = { ...x }; if (e.target.checked) n[id] = { qty: defQty, days: defDays }; else delete n[id]; return n; })} />
        {badge}
        <div className="grow">
          <div className="small" style={{ fontWeight: 600 }}>{title}</div>
          <div className="tiny muted">{sub}</div>
        </div>
      </div>
      {on && cur && qtyInput && (
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <label className="row small" style={{ gap: 6 }}>实际买回
            <input className="input" style={{ width: 84, minHeight: 36, padding: '6px 10px' }} type="number" inputMode="decimal" min={0} step={0.5} value={cur.qty}
              onChange={(e) => setC((x) => ({ ...x, [id]: { ...x[id]!, qty: Math.max(0, Number(e.target.value) || 0) } }))} /> {unit}
          </label>
          <label className="row small" style={{ gap: 6 }}>保质期
            <input className="input" style={{ width: 72, minHeight: 36, padding: '6px 10px' }} type="number" inputMode="numeric" min={1} max={3650} value={cur.days}
              onChange={(e) => setC((x) => ({ ...x, [id]: { ...x[id]!, days: Math.max(1, Math.floor(Number(e.target.value) || 1)) } }))} /> 天
          </label>
        </div>
      )}
    </div>
  );
}

export function ChefShoppingPage() {
  const list = useAsync<ShoppingList>(() => api.shoppingList(), []);
  const [checked, setChecked] = useState<Checked>({});
  const [manualOpen, setManualOpen] = useState(false);
  const [busy, run] = useLock();
  const d = list.data;
  // 清单刷新后只摘掉已经不在清单里的勾选（已入库 / 已删的），别的勾选保留；删一条杂项不清空其他行
  useEffect(() => {
    setChecked((c) => {
      const alive = new Set([...(d?.deficitItems ?? []).map((x) => x.ingredientId), ...(d?.seasoningItems ?? []).map((x) => `s:${x.ingredientId}`), ...(d?.manualItems ?? []).map((x) => `m:${x.id}`)]);
      const keep = Object.fromEntries(Object.entries(c).filter(([k]) => alive.has(k)));
      return Object.keys(keep).length === Object.keys(c).length ? c : keep;
    });
  }, [d]);
  const count = Object.keys(checked).length;
  const removeManual = (m: Manual) => run(async () => {
    try {
      await api.deleteManualItem(m.id); toast(`删掉「${m.name}」`, 'ok');
      setChecked((c) => { const n = { ...c }; delete n[`m:${m.id}`]; return n; });
      await list.reload();
    } catch (e) { toastError(e); }
  });
  const checkout = () => run(async () => {
    if (!d) return;
    // 定量食材实买数量须大于 0（与后端同一口径）：填 0 或清空的行要么改数量、要么取消勾选，不把 0 发给后端换 400
    const tooSmall = d.deficitItems.filter((x) => checked[x.ingredientId] && !isValidBoughtQty(checked[x.ingredientId]!.qty));
    if (tooSmall.length) { toast(`「${tooSmall[0]!.name}」实际买回数量要大于 0，没买到就取消勾选`, 'err', 3200); return; }
    try {
      const batchItems = d.deficitItems.filter((x) => checked[x.ingredientId]).map((x) => ({ ingredientId: x.ingredientId, actualBoughtQty: checked[x.ingredientId]!.qty, shelfLifeDays: checked[x.ingredientId]!.days }));
      const seasoningIngredientIds = d.seasoningItems.filter((x) => checked[`s:${x.ingredientId}`]).map((x) => x.ingredientId);
      const manualItemIds = d.manualItems.filter((x) => checked[`m:${x.id}`]).map((x) => x.id);
      const r = await api.checkoutShopping({ batchItems, seasoningIngredientIds, manualItemIds });
      toast(`入库完成：${r.batches.length} 批食材、调料 ${r.seasoningUpdated} 项、杂项 ${r.manualBought} 项`, 'ok', 3000);
      setChecked({});
      await list.reload();
    } catch (e) { toastError(e); }
  });
  const total = d ? d.deficitItems.length + d.seasoningItems.length + d.manualItems.length : 0;
  return (
    <>
      <PageHead title="买菜" sub="按缺口列清单，买完一键入库" right={<button type="button" className="btn sm secondary" onClick={() => setManualOpen(true)}>＋ 手加杂项</button>} />
      <div className="stack page-with-bar">
        {list.error && <ErrorBox msg={list.error} onRetry={list.reload} />}
        {d && total === 0 && <div className="empty">什么都不缺，冰箱是满的 🎉</div>}

        {d && d.deficitItems.length > 0 && (
          <section>
            <div className="section-title"><span>净缺口清单</span><span className="tiny muted">{d.deficitItems.length} 项</span></div>
            {d.deficitItems.map((x) => (
              <BuyRow key={x.ingredientId} id={x.ingredientId} c={checked} setC={setChecked} defQty={x.netMissingQty} defDays={x.defaultShelfLifeDays} unit={x.unit}
                badge={<IngredientBadge imageUrl={x.imageUrl} iconKey={x.iconKey} storageZone={x.storageZone} size={36} />} title={x.name}
                sub={`总需 ${x.totalNeeded} · 已有 ${x.availableQty} · 缺口 ${x.netMissingQty} ${x.unit}`} />
            ))}
          </section>
        )}

        {d && d.seasoningItems.length > 0 && (
          <section>
            <div className="section-title"><span>常备调料补货</span><span className="tiny muted">买回点「已买」即补足</span></div>
            {d.seasoningItems.map((x) => (
              <BuyRow key={x.ingredientId} id={`s:${x.ingredientId}`} c={checked} setC={setChecked} defQty={1} defDays={0} unit={x.unit} qtyInput={false}
                badge={<IngredientBadge imageUrl={x.imageUrl} iconKey={x.iconKey} storageZone="SEASONING" size={36} />} title={x.name} sub={`现在：${stockLabel(x.stockStatus)}`} />
            ))}
          </section>
        )}

        {d && d.manualItems.length > 0 && (
          <section>
            <div className="section-title"><span>手动杂项</span></div>
            {d.manualItems.map((m) => (
              <div key={m.id} className="card row" style={{ gap: 10, padding: 12 }}>
                <input type="checkbox" aria-label={`已买 ${m.name}`} checked={!!checked[`m:${m.id}`]} onChange={(e) => setChecked((x) => { const n = { ...x }; if (e.target.checked) n[`m:${m.id}`] = { qty: m.neededQty, days: 0 }; else delete n[`m:${m.id}`]; return n; })} />
                <IngredientBadge imageUrl={m.imageUrl} iconKey={m.iconKey} size={36} />
                <div className="grow small" style={{ fontWeight: 600 }}>{m.name} × {m.neededQty}{m.unit}</div>
                <button type="button" className="btn sm ghost" disabled={busy} onClick={() => removeManual(m)}>删</button>
              </div>
            ))}
          </section>
        )}
      </div>

      {d && count > 0 && (
        <div className="action-bar">
          <button type="button" className="btn lg" disabled={busy} onClick={checkout}>{busy ? '入库中…' : `采购完成 · 一键入库（${count} 项）`}</button>
        </div>
      )}
      {manualOpen && <ManualSheet onClose={() => setManualOpen(false)} onDone={() => { setManualOpen(false); void list.reload(); }} />}
    </>
  );
}
