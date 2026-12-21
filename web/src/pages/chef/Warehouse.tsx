import { useState } from 'react';
import { api, fmtHoursLeft, fmtNaturalDaysLeft, fmtTime, logReasonLabel, stockLabel, zoneLabel, type Inventory, type InventoryItem, type InventoryLogItem, } from '../../services/api';
import { useAsync, useLock } from '../../lib/hooks';
import { navigate } from '../../lib/router';
import { BottomSheet } from '../../components/BottomSheet';
import { IngredientBadge } from '../../components/IngredientBadge';
import { FridgeAlertBanner } from '../../components/FridgeAlertBanner';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead, Stepper } from '../Menu';

const ZONES = ['FRIDGE', 'FREEZER', 'PANTRY', 'SEASONING'] as const;
type Zone = (typeof ZONES)[number];
/** 后端 ExpiryBadge：24 小时内到期 CRITICAL（红）、临期窗口 WARNING（黄）、其余 FRESH（绿）、无有效批次 EMPTY */
const BADGE: Record<string, { cls: string; text: string }> = { CRITICAL: { cls: 'danger', text: '红' }, WARNING: { cls: 'warn', text: '黄' }, FRESH: { cls: 'ok', text: '绿' }, EMPTY: { cls: 'gray', text: '空' } };

function ExpiryBadge({ it }: { it: InventoryItem }) {
  const b = BADGE[it.expiryBadge] ?? BADGE.FRESH!;
  // 有最早到期时刻就按东八区自然日倒计时；没有（已无有效批次 / 调料）退回小时数或「—」
  const left = it.earliestExpiresAt ? fmtNaturalDaysLeft(it.earliestExpiresAt) : it.hoursLeft !== null ? fmtHoursLeft(it.hoursLeft) : '—';
  return <span className={`badge ${b.cls}`}>{b.text} · {left}</span>;
}

/** 盘点调整：改余量 / 销毁 */
function AdjustSheet({ batch, ingredient, onClose, onDone }: { batch: InventoryItem['batches'][number]; ingredient: InventoryItem; onClose: () => void; onDone: () => void }) {
  const [qty, setQty] = useState(batch.remainingQty);
  const [discard, setDiscard] = useState(false);
  const [note, setNote] = useState('');
  const [busy, run] = useLock();
  return (
    <BottomSheet open title={`盘点 · ${ingredient.name}`} onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        {discard
          ? <button type="button" className="btn danger grow" disabled={busy} onClick={() => run(async () => { try { await api.updateInventoryBatch(batch.id, { remainingQty: 0, discard: true, note: note.trim() || undefined }); toast('已销毁这批', 'ok'); onDone(); } catch (e) { toastError(e); } })}>{busy ? '处理中…' : '确认销毁'}</button>
          : <button type="button" className="btn grow" disabled={busy} onClick={() => run(async () => { try { await api.updateInventoryBatch(batch.id, { remainingQty: qty, note: note.trim() || undefined }); toast(`余量改为 ${qty} ${ingredient.unit}`, 'ok'); onDone(); } catch (e) { toastError(e); } })}>{busy ? '保存中…' : '保存'}</button>}
      </>}>
      <div className="stack">
        <p className="tiny muted">这批入库 {batch.initialQty} {ingredient.unit}，到期 {fmtTime(batch.expiresAt)}。</p>
        <div className="row-between"><span className="small">实际还剩</span><Stepper value={qty} min={0} max={9999} onChange={setQty} /></div>
        <input type="range" aria-label="余量" min={0} max={Math.max(batch.initialQty, qty)} step={0.5} value={qty} onChange={(e) => setQty(Number(e.target.value))} />
        <label className="switch"><span>整批销毁（过期 / 坏了）</span><input type="checkbox" checked={discard} onChange={(e) => setDiscard(e.target.checked)} /></label>
        <div className="field"><label htmlFor="adj-note">备注</label><input id="adj-note" className="input" maxLength={100} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      </div>
    </BottomSheet>
  );
}

/** 入库 */
function BatchInSheet({ all, onClose, onDone }: { all: InventoryItem[]; onClose: () => void; onDone: () => void }) {
  const batchItems = all.filter((i) => i.trackingMode === 'BATCH');
  const [ingId, setIngId] = useState('');
  const [qty, setQty] = useState(1);
  const [days, setDays] = useState(7);
  const [busy, run] = useLock();
  const ing = batchItems.find((i) => i.id === ingId) ?? null;
  const pick = (id: string) => { setIngId(id); const d = batchItems.find((i) => i.id === id)?.defaultShelfLifeDays; if (d !== undefined) setDays(d); };
  return (
    <BottomSheet open title="＋ 入库" onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || !ing || qty <= 0} onClick={() => ing && run(async () => {
          try { await api.addInventoryBatch({ ingredientId: ing.id, qty, shelfLifeDays: days }); toast(`入库 ${ing.name} ${qty} ${ing.unit}`, 'ok'); onDone(); }
          catch (e) { toastError(e); }
        })}>{busy ? '提交中…' : '确认入库'}</button>
      </>}>
      <div className="stack">
        <div className="field"><label htmlFor="in-ing">食材（只列按批次管理的）</label>
          <select id="in-ing" className="select" value={ingId} onChange={(e) => pick(e.target.value)}>
            <option value="">选一个</option>
            {batchItems.map((i) => <option key={i.id} value={i.id}>{zoneLabel(i.storageZone)} · {i.name}（现有 {i.availableQty} {i.unit}）</option>)}
          </select>
        </div>
        <div className="row-between"><span className="small">数量{ing && `（${ing.unit}）`}</span><Stepper value={qty} min={1} max={9999} onChange={setQty} /></div>
        <div className="field"><label htmlFor="in-days">保质期天数（默认 {ing?.defaultShelfLifeDays ?? '—'} 天，可微调）</label><input id="in-days" className="input" type="number" inputMode="numeric" min={1} max={3650} value={days} onChange={(e) => setDays(Math.max(1, Math.floor(Number(e.target.value) || 1)))} /></div>
        {batchItems.length === 0 && <div className="tiny muted">食材字典里还没有按批次管理的食材，先去「厨房 → 原材料字典」加。</div>}
      </div>
    </BottomSheet>
  );
}

function LogsSheet({ all, onClose }: { all: InventoryItem[]; onClose: () => void }) {
  const logs = useAsync(() => api.inventoryLogs({ limit: 50 }), []);
  const names = new Map(all.map((i) => [i.id, i] as const));
  return (
    <BottomSheet open title="📋 最近库存流水" onClose={onClose} foot={<button type="button" className="btn grow" onClick={onClose}>好</button>}>
      {logs.error && <ErrorBox msg={logs.error} onRetry={logs.reload} />}
      {logs.data && logs.data.items.length === 0 && <div className="empty">还没有流水</div>}
      {logs.data?.items.map((l: InventoryLogItem) => (
        <div key={l.id} className="row" style={{ gap: 8, padding: '7px 0', borderBottom: '1px solid var(--line)' }}>
          <IngredientBadge imageUrl={l.ingredient.imageUrl} iconKey={l.ingredient.iconKey} storageZone={l.ingredient.storageZone} />
          <div className="grow">
            <div className="small" style={{ fontWeight: 600 }}>{names.get(l.ingredientId)?.name ?? l.ingredient.name} <span className={l.deltaQty < 0 ? 'debt' : 'lead'}>{l.deltaQty > 0 ? '+' : ''}{l.deltaQty} {l.ingredient.unit}</span></div>
            <div className="tiny muted">{logReasonLabel(l.reason)} · {l.note ? `${l.note} · ` : ''}{fmtTime(l.createdAt)}</div>
          </div>
        </div>
      ))}
    </BottomSheet>
  );
}

export function ChefWarehousePage() {
  const [zone, setZone] = useState<Zone | 'ALL'>('ALL');
  const inv = useAsync<Inventory>(() => api.inventory(), []);
  const [inOpen, setInOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [adjust, setAdjust] = useState<{ ing: InventoryItem; batch: InventoryItem['batches'][number] } | null>(null);
  const [busy, run] = useLock();
  const items = inv.data?.zones.flatMap((z) => z.items) ?? [];
  const list = zone === 'ALL' ? items : items.filter((i) => i.storageZone === zone);
  const tips = items.filter((i) => i.unlinkedExpiringTip);
  const reload = () => void inv.reload();
  const cycle = (i: InventoryItem) => run(async () => {
    const order = ['SUFFICIENT', 'LOW', 'OUT'];
    const next = order[(order.indexOf(i.stockStatus) + 1) % order.length]!;
    try { await api.updateIngredientStockStatus(i.id, next); toast(`${i.name} → ${stockLabel(next)}`, 'ok'); reload(); }
    catch (e) { toastError(e); }
  });
  return (
    <>
      <PageHead title="仓库" sub="先进先出，临期先吃" right={<>
        <button type="button" className="btn sm secondary" onClick={() => setLogsOpen(true)}>📋 流水</button>
        <button type="button" className="btn sm" onClick={() => setInOpen(true)}>＋ 入库</button>
      </>} />
      <FridgeAlertBanner mode="expired-only" onTidied={reload} />
      <div className="stack">
        <div className="chip-row">
          <button type="button" className={`chip ${zone === 'ALL' ? 'on' : ''}`} onClick={() => setZone('ALL')}>全部</button>
          {ZONES.map((z) => <button key={z} type="button" className={`chip ${zone === z ? 'on' : ''}`} onClick={() => setZone(z)}>{zoneLabel(z)}{inv.data && <span className="tiny" style={{ marginLeft: 4 }}>{inv.data.zones.find((x) => x.zone === z)?.items.length ?? 0}</span>}</button>)}
        </div>
        {tips.length > 0 && (
          <div className="card row" style={{ gap: 10, background: 'var(--brand-softer)' }}>
            <span>🌱</span>
            <div className="grow small"><b>临期提醒</b>：{tips.map((t) => t.name).join('、')} 快到期了，还没有菜谱用到它。</div>
            <button type="button" className="btn sm secondary" onClick={() => navigate('/chef/dish-edit')}>去录一道菜</button>
          </div>
        )}
        {inv.error && <ErrorBox msg={inv.error} onRetry={inv.reload} />}
        {inv.data && list.length === 0 && <div className="empty">这个分区是空的</div>}
        {list.map((i) => (
          <div key={i.id} className="card stack" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 10 }}>
              <IngredientBadge imageUrl={i.imageUrl} iconKey={i.iconKey} storageZone={i.storageZone} size={40} />
              <div className="grow">
                <div style={{ fontWeight: 700 }}>{i.name} <span className="tiny muted">{zoneLabel(i.storageZone)}</span></div>
                {i.trackingMode === 'BATCH'
                  ? <div className="tiny muted">共 {i.availableQty} {i.unit} · {i.batches.filter((b) => b.remainingQty > 0).length} 个有效批次</div>
                  : <button type="button" className={`stock-btn ${i.stockStatus.toLowerCase()}`} disabled={busy} onClick={() => cycle(i)}>{stockLabel(i.stockStatus)} · 点我切换</button>}
              </div>
              {i.trackingMode === 'BATCH' && <ExpiryBadge it={i} />}
            </div>
            {i.trackingMode === 'BATCH' && i.batches.map((b) => (
              <button type="button" key={b.id} className="list-row row" style={{ gap: 8, width: '100%', textAlign: 'left' }} onClick={() => setAdjust({ ing: i, batch: b })}>
                <span className="small grow">剩 <b>{b.remainingQty}</b> / {b.initialQty} {i.unit}<span className="tiny muted"> · {fmtTime(b.purchasedAt)} 入</span></span>
                <span className={`badge ${b.isExpiring ? 'warn' : 'ok'}`}>{b.isExpiring ? '临期' : '新鲜'} · {fmtNaturalDaysLeft(b.expiresAt)}</span>
              </button>
            ))}
            {i.trackingMode === 'BATCH' && i.batches.length === 0 && <div className="tiny muted">没有有效批次，去「买菜」或「入库」</div>}
          </div>
        ))}
      </div>
      {inOpen && <BatchInSheet all={items} onClose={() => setInOpen(false)} onDone={() => { setInOpen(false); reload(); }} />}
      {logsOpen && <LogsSheet all={items} onClose={() => setLogsOpen(false)} />}
      {adjust && <AdjustSheet batch={adjust.batch} ingredient={adjust.ing} onClose={() => setAdjust(null)} onDone={() => { setAdjust(null); reload(); }} />}
    </>
  );
}
