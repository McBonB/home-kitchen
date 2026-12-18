import { useState } from 'react';
import { api, COIN_REASON_LABEL, BILL_STATUS_LABEL, paymentEmoji, PAYMENT_LABEL, fmtTime, type BillsView } from '../services/api';
import { useApp } from '../lib/app-context';
import { useAsync, useLock } from '../lib/hooks';
import { navigate } from '../lib/router';
import { BottomSheet } from '../components/BottomSheet';
import { toast, toastError } from '../components/Toast';
import { ErrorBox, PageHead } from './Menu';

export function MinePage() {
  const { me, refreshMe, switchRole, logout } = useApp();
  const coin = useAsync(() => api.dailyCoinStatus(), []);
  const ledger = useAsync(() => api.coinLedger(), []);
  const bills = useAsync<BillsView>(() => api.bills('payable'), []);
  const [nickOpen, setNickOpen] = useState(false);
  const [roleBusy, switchRun] = useLock();

  const pending = bills.data?.items.filter((b) => b.status === 'PENDING') ?? [];
  const summary = bills.data?.pendingSummary ?? { COIN: 0, HUG: 0, KISS: 0, SLEEP: 0 };
  const debt = coin.data && coin.data.coinBalance < 0;

  return (
    <>
      <PageHead title="我的" />
      <div className="stack">
        <button type="button" className="card row" style={{ textAlign: 'left', width: '100%' }} onClick={() => setNickOpen(true)}>
          <span style={{ fontSize: 30 }}>{me.currentRole === 'CHEF' ? '👨‍🍳' : '🍽️'}</span>
          <div className="grow">
            <div style={{ fontWeight: 700, fontSize: 16 }}>{me.user.nickname || '还没起昵称'} <span className="tiny" style={{ color: 'var(--brand)' }}>✎</span></div>
            <div className="tiny muted">{me.kitchen.name} · 当前{me.currentRole === 'CHEF' ? '大厨' : '食客'}视角</div>
          </div>
        </button>

        {coin.data && (
          <div className="coin-bar">
            <span className="ico">🪙</span>
            <div className="grow">
              <div style={{ fontWeight: 700 }}>{coin.data.coinBalance} 枚金币</div>
              {debt ? (
                <div className="tiny debt">赊着 {-coin.data.coinBalance} 枚，领币或等大厨调整后还上</div>
              ) : (
                <div className="tiny muted">{coin.data.claimed ? '今天的金币领过了' : '今天还没领币，去点菜页领 1 枚'}</div>
              )}
            </div>
            <button type="button" className="btn sm secondary" disabled={coin.data.claimed} onClick={() => navigate('/')}>{coin.data.claimed ? '今日已领' : '去领币'}</button>
          </div>
        )}

        <div className="card stack">
          <div className="row-between"><span className="small" style={{ fontWeight: 700 }}>🧾 我的账单</span><span className="tiny muted">核销由大厨操作，这里只看</span></div>
          {bills.error && <ErrorBox msg={bills.error} onRetry={bills.reload} />}
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {(['COIN', 'HUG', 'KISS', 'SLEEP'] as const).map((t) => (
              <span key={t} className={`chip ${summary[t] > 0 ? 'on' : ''}`}>{paymentEmoji(t)} {PAYMENT_LABEL[t]} {summary[t] ?? 0}</span>
            ))}
          </div>
          {bills.data && pending.length === 0 && <div className="tiny muted">不欠账，清爽</div>}
          {pending.slice(0, 20).map((b) => (
            <div key={b.id} className="row-between" style={{ padding: '4px 0', borderBottom: '1px solid var(--line)' }}>
              <div className="grow">
                <div className="small">{b.dishSummary || '手动账单'}</div>
                <div className="tiny muted">欠 {b.creditorChefNickname || '大厨'} · {fmtTime(b.createdAt)}</div>
              </div>
              <span className="small" style={{ fontWeight: 600 }}>{paymentEmoji(b.paymentType)}{b.amount}</span>
            </div>
          ))}
        </div>

        <div className="card stack">
          <div className="small" style={{ fontWeight: 700 }}>🪙 金币收支</div>
          {ledger.error && <ErrorBox msg={ledger.error} onRetry={ledger.reload} />}
          {ledger.data && ledger.data.items.length === 0 && <div className="tiny muted">还没有金币流水</div>}
          {ledger.data?.items.slice(0, 20).map((t) => (
            <div key={t.id} className="row-between" style={{ padding: '4px 0' }}>
              <div><div className="small">{COIN_REASON_LABEL[t.reason] ?? t.reason}</div><div className="tiny muted">{fmtTime(t.createdAt)}</div></div>
              <span className="small" style={{ fontWeight: 700, color: t.delta >= 0 ? 'var(--ok)' : 'var(--danger)' }}>{t.delta >= 0 ? '+' : ''}{t.delta}</span>
            </div>
          ))}
        </div>

        <button type="button" className="card row" style={{ width: '100%', textAlign: 'left' }} onClick={() => navigate('/rewards')}>
          <span style={{ fontSize: 24 }}>🎁</span>
          <div className="grow"><div style={{ fontWeight: 700 }}>奖励商店</div><div className="tiny muted">用金币兑换特权券</div></div>
          <span className="muted">›</span>
        </button>

        <button type="button" className="btn secondary block" disabled={roleBusy} onClick={() => switchRun(async () => {
          try { await switchRole(me.currentRole === 'CHEF' ? 'DINER' : 'CHEF'); await refreshMe(); toast(me.currentRole === 'CHEF' ? '切回食客视角' : '切到大厨视角', 'ok'); navigate(me.currentRole === 'CHEF' ? '/' : '/chef/orders'); }
          catch (e) { toastError(e); }
        })}>{me.currentRole === 'CHEF' ? '🍽 切回食客视角' : '👨‍🍳 今日我来掌勺（切换大厨视角）'}</button>
        <button type="button" className="btn ghost block" onClick={logout}>退出登录</button>
        <p className="tiny" style={{ textAlign: 'center', color: 'var(--text-3)' }}>{BILL_STATUS_LABEL.PENDING}的账单要收账大厨勾选才算还清</p>
      </div>

      <BottomSheet open={nickOpen} title="改昵称" onClose={() => setNickOpen(false)} foot={<NicknameForm onDone={async () => { setNickOpen(false); await refreshMe(); }} />}>
        <p className="small muted">昵称就是你在小馆里的名字。同一昵称在不同手机浏览器登录会自动认出你，账单与金币自动接上；小馆里已有人用的昵称不能重复取。</p>
      </BottomSheet>
    </>
  );
}

function NicknameForm({ onDone }: { onDone: () => Promise<void> }) {
  const { me } = useApp();
  const [nick, setNick] = useState(me.user.nickname ?? '');
  const [busy, run] = useLock();
  return (
    <div className="row" style={{ width: '100%' }}>
      <input className="input grow" maxLength={24} value={nick} onChange={(e) => setNick(e.target.value)} placeholder="1~24 个字" aria-label="新昵称" />
      <button type="button" className="btn" disabled={busy || !nick.trim()} onClick={() => run(async () => {
        try { await api.updateProfile(nick.trim()); toast('昵称改好了', 'ok'); await onDone(); }
        catch (e) { toastError(e); }
      })}>{busy ? '保存中…' : '保存'}</button>
    </div>
  );
}
