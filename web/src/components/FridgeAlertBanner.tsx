import { useState } from 'react';
import { api, zoneLabel, type ExpiredBatchView, type FridgeStatus } from '../services/api';
import { useAsync, useLock } from '../lib/hooks';
import { BottomSheet } from './BottomSheet';
import { IngredientBadge } from './IngredientBadge';
import { toast, toastError } from './Toast';

interface Props {
  /** expired-only：只在有过期待整理时出红卡（点菜 / 仓库）；full：额外在无过期时给临期温和提示（出去吃） */
  mode: 'expired-only' | 'full';
  /** 外部已有状态就传进来，省一次请求；整理后仍会重新拉取 */
  status?: FridgeStatus | null;
  onTidied?: () => void;
}

function ExpiredRow({ b }: { b: ExpiredBatchView }) {
  return (
    <div className="row" style={{ gap: 10, padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
      <IngredientBadge imageUrl={b.imageUrl} iconKey={b.iconKey} storageZone={b.storageZone} size={36} />
      <div className="grow">
        <div className="small" style={{ fontWeight: 700 }}>{b.ingredientName} <span className="tiny muted">{zoneLabel(b.storageZone)}</span></div>
        <div className="tiny muted">{b.expiryDateKey} 到期 · 已过期 {b.expiredDays} 天{b.alreadySwept ? ' · 已自动销毁，待确认' : ''}</div>
      </div>
      <span className="debt small">坏 {b.qty} {b.unit}</span>
    </div>
  );
}

/** 冰箱保质期提醒：过期红卡 → 明细弹层 → 一键整理；临期温和提示条。纯提示，不阻断页面。 */
export function FridgeAlertBanner({ mode, status: outer, onTidied }: Props) {
  const [listOpen, setListOpen] = useState(false);
  const [busy, run] = useLock();
  const inner = useAsync<FridgeStatus>(() => api.fridgeStatus(), []);
  const status = outer ?? inner.data;
  const reload = () => void inner.reload();

  if (!status) return null;
  const { expiredPendingCount, expiredBatches, expiringItems } = status;
  const first = expiredBatches[0];

  const tidy = () => run(async () => {
    try {
      const r = await api.tidyFridge();
      toast(r.tidiedCount > 0 ? `已清理 ${r.tidiedCount} 批过期食材` : '没有需要整理的过期食材', 'ok');
      setListOpen(false);
      reload();
      onTidied?.();
    } catch (e) { toastError(e); }
  });

  if (expiredPendingCount > 0) {
    return (
      <>
        <button type="button" className="fridge-alert danger" onClick={() => setListOpen(true)}>
          <span className="ico">🧊</span>
          <span className="grow small">
            <b>冰箱有 {expiredPendingCount} 批食材已过期</b>
            {first && <>（如 {first.ingredientName}已过期 {first.expiredDays} 天）</>}
            <span className="link">，一键整理 →</span>
          </span>
        </button>
        <BottomSheet open={listOpen} title={`⚠️ 已过期待整理 · ${expiredPendingCount} 批`}
          onClose={() => setListOpen(false)}
          foot={<button type="button" className="btn danger grow" disabled={busy} onClick={tidy}>{busy ? '整理中…' : '🧹 一键整理冰箱（全部清空）'}</button>}>
          <p className="tiny muted" style={{ marginBottom: 4 }}>按东八区自然日算，这些批次过了保质期、不能再吃了。整理后记为过期损耗，不影响没过期的菜。</p>
          {expiredBatches.map((b) => <ExpiredRow key={b.id} b={b} />)}
        </BottomSheet>
      </>
    );
  }

  if (mode === 'full') {
    const soon = expiringItems.filter((i) => i.daysLeft <= 1);
    if (soon.length === 0) return null;
    return (
      <div className="fridge-alert soft">
        <span className="ico">🧊</span>
        <span className="grow small">冰箱里 {soon.map((i) => `${i.ingredientName}${i.daysLeft <= 0 ? '今日到期' : '明日到期'}`).join('、')}，出去吃前留意下哦</span>
      </div>
    );
  }
  return null;
}
