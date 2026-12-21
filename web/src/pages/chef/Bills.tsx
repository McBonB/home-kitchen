import { useMemo, useRef, useState } from 'react';
import { api, BILL_STATUS_LABEL, PAYMENT_LABEL, INTIMATE_HINT, paymentEmoji, fmtTime, type BillsView, type ConvertibleDiner, type ReceiptSummary, type CustomerBillView, type PaymentType } from '../../services/api';
import { renderReceiptDataUrl, downloadReceiptPng, shareReceipt, type ReceiptPayload, type ReceiptPaymentType } from '../../services/receipt-canvas';
import { useAsync, useLock } from '../../lib/hooks';
import { BottomSheet } from '../../components/BottomSheet';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead, Stepper } from '../Menu';

type View = 'receivable' | 'payable';
type Seg = 'PENDING' | 'COMPLETED' | 'ALL';
const VIEW_TEXT: Record<View, string> = { receivable: 'TA 欠我的（可勾选核销）', payable: '我欠 TA 的（只读）' };
const SEG_TEXT: Record<Seg, string> = { PENDING: '待完成', COMPLETED: '已完成', ALL: '全部' };
const TYPES: PaymentType[] = ['COIN', 'HUG', 'KISS', 'SLEEP'];

/** 后端 receiptSummary → Canvas 小票 payload（时间戳独立一列，渲染时绝不与菜名重叠） */
export function toReceiptPayload(r: ReceiptSummary): ReceiptPayload {
  const d = new Date(r.exportedAt);
  const p = (n: number) => String(n).padStart(2, '0');
  return {
    kitchenName: r.kitchenName,
    dateText: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`,
    equivalentText: r.equivalentText,
    diners: r.diners.filter((x) => x.lines.length > 0).map((x) => ({
      nickname: x.nickname,
      hug: x.hug, kiss: x.kiss, sleep: x.sleep,
      equivalentText: x.equivalentText,
      lines: x.lines.map((l) => ({ paymentType: l.paymentType as ReceiptPaymentType, amount: l.amount, dishSummary: l.dishSummary, timeText: fmtTime(l.createdAt) })),
    })),
  };
}

/** 「下载 PNG」冷却时长：1.2 秒内连点只下载一次 */
const DOWNLOAD_COOLDOWN_MS = 1200;

/** 🧾 小票预览弹层 */
function ReceiptSheet({ open, summary, onClose, onChanged }: { open: boolean; summary: ReceiptSummary; onClose: () => void; onChanged: () => void }) {
  const payload = useMemo(() => toReceiptPayload(summary), [summary]);
  const dataUrl = useMemo(() => renderReceiptDataUrl(payload), [payload]);
  const [busy, run] = useLock();
  // 下载是同步的，useLock 在同一个微任务里就释放，挡不住连点：另加 1.2s 冷却
  const [cooling, setCooling] = useState(false);
  const lastDownloadAt = useRef(0);
  const download = () => {
    const now = Date.now();
    if (now - lastDownloadAt.current < DOWNLOAD_COOLDOWN_MS) return;
    lastDownloadAt.current = now;
    setCooling(true);
    window.setTimeout(() => setCooling(false), DOWNLOAD_COOLDOWN_MS);
    downloadReceiptPng(dataUrl);
    toast('已开始下载小票图', 'ok');
    onChanged();
  };
  if (!dataUrl) {
    return (
      <BottomSheet open={open} title="🧾 催账小票" onClose={onClose} foot={<button type="button" className="btn grow" onClick={onClose}>好</button>}>
        <p className="small">TA 目前不欠账啦，今天也要好好吃饭 ❤</p>
      </BottomSheet>
    );
  }
  return (
    <BottomSheet open={open} title="🧾 催账小票" onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" disabled={busy} onClick={() => run(async () => {
          const r = await shareReceipt(dataUrl, `${summary.kitchenName} 催账小票`);
          if (r === 'unsupported') toast('这台手机不支持直接分享，长按小票图即可保存或发微信');
          else if (r === 'failed') toast('分享没成功，长按小票图保存吧', 'err');
          else if (r === 'shared') toast('已分享', 'ok');
          onChanged();
        })}>分享</button>
        <button type="button" className="btn grow" disabled={cooling} onClick={download}>下载 PNG</button>
      </>}>
      <div className="stack" style={{ gap: 8 }}>
        <p className="tiny muted" style={{ textAlign: 'center' }}>长按小票图即可保存或发微信</p>
        <img src={dataUrl} alt="催账小票" style={{ width: '100%', height: 'auto', borderRadius: 8 }} />
      </div>
    </BottomSheet>
  );
}

/** 部分核销：滑杆 + 步进器 */
function PartialSheet({ bill, onClose, onDone }: { bill: CustomerBillView; onClose: () => void; onDone: () => void }) {
  const [n, setN] = useState(1);
  const [busy, run] = useLock();
  return (
    <BottomSheet open title="部分核销" onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || n < 1 || n >= bill.amount} onClick={() => run(async () => {
          try { await api.convertBills({ action: 'PARTIAL_COMPLETE', billId: bill.id, completeAmount: n }); toast(`核销了 ${n} ${PAYMENT_LABEL[bill.paymentType]}`, 'ok'); onDone(); }
          catch (e) { toastError(e); }
        })}>{busy ? '处理中…' : `核销 ${n} 个`}</button>
      </>}>
      <div className="stack" style={{ gap: 10 }}>
        <p className="small">这笔一共 {paymentEmoji(bill.paymentType)}{bill.amount} {PAYMENT_LABEL[bill.paymentType]}，先核销一部分，剩下的继续挂着。</p>
        <input type="range" min={1} max={Math.max(1, bill.amount - 1)} step={1} value={Math.min(n, bill.amount - 1)} onChange={(e) => setN(Number(e.target.value))} aria-label="核销数量" />
        <div className="row-between"><span className="small">这次核销</span><Stepper value={n} min={1} max={Math.max(1, bill.amount - 1)} onChange={setN} /></div>
      </div>
    </BottomSheet>
  );
}

/** 向下拆分确认 */
function SplitSheet({ bill, onClose, onDone }: { bill: CustomerBillView; onClose: () => void; onDone: () => void }) {
  const [n, setN] = useState(1);
  const [busy, run] = useLock();
  const to = bill.paymentType === 'SLEEP' ? 'KISS' : 'HUG';
  return (
    <BottomSheet open title="向下拆分" onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || n < 1 || n > bill.amount} onClick={() => run(async () => {
          try { await api.convertBills({ action: 'SPLIT_DOWN', billId: bill.id, splitCount: n }); toast(`拆出 ${n * 3} ${PAYMENT_LABEL[to]}`, 'ok'); onDone(); }
          catch (e) { toastError(e); }
        })}>{busy ? '处理中…' : `拆成 ${n * 3} ${PAYMENT_LABEL[to]}`}</button>
      </>}>
      <div className="stack" style={{ gap: 10 }}>
        <p className="small">1 {PAYMENT_LABEL[bill.paymentType]} → 3 {PAYMENT_LABEL[to]}。这笔有 {bill.amount} 个，最多拆 {bill.amount} 个。</p>
        <div className="row-between"><span className="small">拆几个</span><Stepper value={n} min={1} max={Math.max(1, bill.amount)} onChange={setN} /></div>
      </div>
    </BottomSheet>
  );
}

/** 一键换算升级确认 */
function MergeSheet({ diner, from, onClose, onDone }: { diner: ConvertibleDiner; from: 'HUG' | 'KISS'; onClose: () => void; onDone: () => void }) {
  const [count, setCount] = useState(1);
  const [busy, run] = useLock();
  const max = from === 'HUG' ? diner.mergeHugToKissCount : diner.mergeKissToSleepCount;
  const to = from === 'HUG' ? 'KISS' : 'SLEEP';
  return (
    <BottomSheet open title="一键换算升级" onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || count < 1 || count > max} onClick={() => run(async () => {
          try { await api.convertBills({ action: 'MERGE_UP', dinerId: diner.dinerId, fromType: from, targetCount: count }); toast(`${diner.nickname} 的 ${count * 3} ${PAYMENT_LABEL[from]}换成了 ${count} ${PAYMENT_LABEL[to]}`, 'ok'); onDone(); }
          catch (e) { toastError(e); }
        })}>{busy ? '处理中…' : `换 ${count} ${PAYMENT_LABEL[to]}`}</button>
      </>}>
      <div className="stack" style={{ gap: 10 }}>
        <p className="small">{INTIMATE_HINT}。只换 {diner.nickname} 欠你的、已开饭（或没挂订单）的账，最多 {max} 次。</p>
        <div className="row-between"><span className="small">换几次</span><Stepper value={count} min={1} max={Math.max(1, max)} onChange={setCount} /></div>
      </div>
    </BottomSheet>
  );
}

function BillCard({ b, receivable, onChanged }: { b: CustomerBillView; receivable: boolean; onChanged: () => void }) {
  const [busy, run] = useLock();
  const [partial, setPartial] = useState(false);
  const [split, setSplit] = useState(false);
  const toggle = () => run(async () => {
    try { await api.updateBillStatus(b.id, b.status === 'COMPLETED' ? 'PENDING' : 'COMPLETED'); toast(b.status === 'COMPLETED' ? '已撤销核销' : `已核销 ${paymentEmoji(b.paymentType)}${b.amount} ${PAYMENT_LABEL[b.paymentType]}`, 'ok'); onChanged(); }
    catch (e) { toastError(e); }
  });
  const locked = receivable && b.status === 'PENDING' && b.convertLockedReason;
  return (
    <div className="card stack" style={{ gap: 6 }}>
      <div className="row-between">
        <span style={{ fontWeight: 700, fontSize: 15 }}>{paymentEmoji(b.paymentType)}{b.amount} <span className="small">{PAYMENT_LABEL[b.paymentType]}</span></span>
        <span className={`badge ${b.status === 'COMPLETED' ? 'ok' : b.status === 'CONVERTED' ? 'gray' : b.status === 'VOIDED' ? 'gray' : 'warn'}`}>{BILL_STATUS_LABEL[b.status] ?? b.status}</span>
      </div>
      <div className="tiny muted">{receivable ? `${b.dinerNickname} 欠` : `欠 ${b.creditorChefNickname ?? '大厨'}`} · {fmtTime(b.createdAt)}</div>
      {b.dishSummary && <div className="small">{b.dishSummary}</div>}
      {b.remark && <div className="tiny muted">📝 {b.remark}</div>}
      {locked && <div className="tiny" style={{ color: 'var(--warn)' }}>🔒 {b.convertLockedReason}</div>}
      {receivable && b.status === 'PENDING' && b.paymentType === 'COIN' && <div className="tiny muted">金币账单由系统自动扣缴，不用手动核销</div>}
      {(b.canVerify || b.canUnverify || b.canSplit || b.canPartialComplete) && (
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {(b.canVerify || b.canUnverify) && (
            <button type="button" className={`btn sm ${b.canUnverify ? 'ghost' : ''}`} disabled={busy} aria-pressed={b.status === 'COMPLETED'} onClick={toggle}>
              {b.canUnverify ? '↩ 撤销核销' : `✓ ${b.canSplit || b.canPartialComplete ? '全部核销' : '核销'}`}
            </button>
          )}
          {b.canSplit && <button type="button" className="btn sm secondary" disabled={busy} onClick={() => setSplit(true)}>↓ 向下拆分</button>}
          {b.canPartialComplete && <button type="button" className="btn sm secondary" disabled={busy} onClick={() => setPartial(true)}>部分核销</button>}
        </div>
      )}
      {partial && <PartialSheet bill={b} onClose={() => setPartial(false)} onDone={() => { setPartial(false); onChanged(); }} />}
      {split && <SplitSheet bill={b} onClose={() => setSplit(false)} onDone={() => { setSplit(false); onChanged(); }} />}
    </div>
  );
}

export function ChefBillsPage() {
  const [view, setView] = useState<View>('receivable');
  const [seg, setSeg] = useState<Seg>('PENDING');
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [merge, setMerge] = useState<{ diner: ConvertibleDiner; from: 'HUG' | 'KISS' } | null>(null);
  const bills = useAsync<BillsView>(() => api.bills(view, seg === 'ALL' ? undefined : seg), [view, seg]);
  const reload = () => void bills.reload();
  const data = bills.data;
  const summary = data?.pendingSummary ?? { COIN: 0, HUG: 0, KISS: 0, SLEEP: 0 };
  const intimatePending = (summary.HUG ?? 0) + (summary.KISS ?? 0) + (summary.SLEEP ?? 0);
  const convertible = data?.convertibleByDiner ?? [];
  return (
    <>
      <PageHead title="顾客账单" sub="谁欠谁的，一笔一笔清" />
      <div className="stack">
        <div className="seg">
          {(Object.keys(VIEW_TEXT) as View[]).map((v) => <button key={v} type="button" className={view === v ? 'on' : ''} onClick={() => setView(v)}>{VIEW_TEXT[v]}</button>)}
        </div>
        <div className="chip-row">
          {(Object.keys(SEG_TEXT) as Seg[]).map((s) => <button key={s} type="button" className={`chip ${seg === s ? 'on' : ''}`} onClick={() => setSeg(s)}>{SEG_TEXT[s]}</button>)}
        </div>
        {bills.error && <ErrorBox msg={bills.error} onRetry={bills.reload} />}

        <div className="card stack" style={{ gap: 8 }}>
          <div className="row-between">
            <span style={{ fontWeight: 700 }}>四维未完成</span>
            {view === 'receivable' && (
              <button type="button" className="btn sm secondary" onClick={() => {
                if (intimatePending <= 0) toast('TA 目前不欠账啦');
                else setReceiptOpen(true);
              }}>🧾 生成催账小票</button>
            )}
          </div>
          <div className="grid-4">
            {TYPES.map((t) => (
              <div key={t} className="stat">
                <span className="stat-ico">{paymentEmoji(t)}</span>
                <span className="stat-n">{summary[t] ?? 0}</span>
                <span className="tiny muted">{PAYMENT_LABEL[t]}</span>
              </div>
            ))}
          </div>
        </div>

        {view === 'receivable' && (
          <section className="card stack" style={{ gap: 8 }}>
            <div className="section-title" style={{ margin: 0 }}><span>💞 一键换算升级</span><span className="tiny muted">仅已开饭的账</span></div>
            {convertible.length === 0 && <div className="tiny muted">{data ? '暂时没有可换算的亲密欠账' : '加载中…'}</div>}
            {convertible.map((c) => (
              <div key={c.dinerId} className="stack" style={{ gap: 6 }}>
                <div className="small" style={{ fontWeight: 600 }}>{c.nickname}：🤗 {c.hug} · 😘 {c.kiss} · 😴 {c.sleep}<span className="tiny muted"> · {c.equivalentText}</span></div>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <button type="button" className="btn sm secondary" disabled={!c.canMergeHugToKiss} onClick={() => setMerge({ diner: c, from: 'HUG' })}>🤗 3 拥抱 → 😘 1 亲吻</button>
                  <button type="button" className="btn sm secondary" disabled={!c.canMergeKissToSleep} onClick={() => setMerge({ diner: c, from: 'KISS' })}>😘 3 亲吻 → 😴 1 哄睡</button>
                </div>
              </div>
            ))}
          </section>
        )}

        <section>
          {data && data.items.length === 0 && <div className="empty">{view === 'receivable' ? '没有人欠你账' : '你不欠任何人账'}</div>}
          {data?.items.map((b) => <BillCard key={b.id} b={b} receivable={view === 'receivable'} onChanged={reload} />)}
        </section>
      </div>

      {data?.receiptSummary && <ReceiptSheet open={receiptOpen} summary={data.receiptSummary} onClose={() => setReceiptOpen(false)} onChanged={reload} />}
      {merge && <MergeSheet diner={merge.diner} from={merge.from} onClose={() => setMerge(null)} onDone={() => { setMerge(null); reload(); }} />}
    </>
  );
}
