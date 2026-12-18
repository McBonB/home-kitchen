import { useState } from 'react';
import { api, fmtTime, type RewardList, type RewardRedemption } from '../services/api';
import { useAsync, useLock } from '../lib/hooks';
import { BottomSheet } from '../components/BottomSheet';
import { toast, toastError } from '../components/Toast';
import { ErrorBox, PageHead } from './Menu';

export function RewardsPage() {
  const list = useAsync<RewardList>(() => api.rewards.list(true), []);
  const mine = useAsync(() => api.rewards.redemptions({ view: 'mine' }), []);
  const [seg, setSeg] = useState<'shop' | 'wallet'>('shop');
  const [walletSeg, setWalletSeg] = useState<'PENDING' | 'USED'>('PENDING');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, run] = useLock();
  const item = list.data?.items.find((i) => i.id === confirm) ?? null;
  const coins = list.data?.coinBalance ?? 0;
  const items = mine.data?.items ?? [];
  const shown = walletSeg === 'PENDING' ? items.filter((r) => r.status === 'PENDING') : items.filter((r) => r.status === 'USED');

  const redeem = () => run(async () => {
    try {
      const r = await api.rewards.redeem(confirm!);
      toast(`兑换成功，剩下 ${r.coinBalance} 枚金币`, 'ok');
      setConfirm(null);
      await list.reload(); await mine.reload();
    } catch (e) { toastError(e); }
  });

  return (
    <>
      <PageHead title="🎁 奖励商店" sub="金币换特权，大厨核销" back="/mine" />
      <div className="stack">
        <div className="coin-bar">
          <span className="ico">🪙</span>
          <div className="grow">
            <div style={{ fontWeight: 700 }}>{coins} 枚金币</div>
            <div className={`tiny ${coins < 0 ? 'debt' : 'muted'}`}>{coins < 0 ? `还赊着 ${-coins} 枚，兑换会先看余额` : list.data?.allowCoinDebt ? '小馆允许赊账，但兑换要够金币' : '兑换前先攒够金币'}</div>
          </div>
        </div>
        <div className="seg">
          <button type="button" className={seg === 'shop' ? 'on' : ''} onClick={() => setSeg('shop')}>可兑特权券</button>
          <button type="button" className={seg === 'wallet' ? 'on' : ''} onClick={() => setSeg('wallet')}>我的卡包</button>
        </div>
        {seg === 'shop' && (
          <div className="stack">
            {list.error && <ErrorBox msg={list.error} onRetry={list.reload} />}
            {list.data && list.data.items.length === 0 && <div className="empty">大厨还没上架特权券</div>}
            {list.data?.items.map((i) => (
              <div key={i.id} className="card row" style={{ gap: 10 }}>
                <span style={{ fontSize: 26 }}>🎟️</span>
                <div className="grow">
                  <div style={{ fontWeight: 700 }}>{i.title}</div>
                  {i.description && <div className="tiny muted">{i.description}</div>}
                </div>
                <button type="button" className="btn sm" disabled={coins < i.coinCost || busy} onClick={() => setConfirm(i.id)}>🪙 {i.coinCost}</button>
              </div>
            ))}
          </div>
        )}
        {seg === 'wallet' && (
          <div className="stack">
            <div className="seg">
              <button type="button" className={walletSeg === 'PENDING' ? 'on' : ''} onClick={() => setWalletSeg('PENDING')}>待使用</button>
              <button type="button" className={walletSeg === 'USED' ? 'on' : ''} onClick={() => setWalletSeg('USED')}>已核销</button>
            </div>
            {mine.error && <ErrorBox msg={mine.error} onRetry={mine.reload} />}
            {mine.data && shown.length === 0 && <div className="empty">{walletSeg === 'PENDING' ? '没有待使用的券' : '还没有核销记录'}</div>}
            {shown.map((r) => <RedemptionCard key={r.id} r={r} />)}
          </div>
        )}
      </div>
      <BottomSheet open={!!item} title="确认兑换" onClose={() => setConfirm(null)}
        foot={<>
          <button type="button" className="btn secondary grow" onClick={() => setConfirm(null)}>再想想</button>
          <button type="button" className="btn grow" disabled={busy} onClick={redeem}>{busy ? '兑换中…' : `确认花 ${item?.coinCost ?? 0} 金币`}</button>
        </>}>
        {item && <p className="small">用 <span className="lead">{item.coinCost} 枚金币</span> 兑换「{item.title}」，兑换后由大厨核销。金币不退，确定吗？</p>}
      </BottomSheet>
    </>
  );
}

function RedemptionCard({ r }: { r: RewardRedemption }) {
  return (
    <div className="card row" style={{ gap: 10 }}>
      <span style={{ fontSize: 24 }}>{r.status === 'USED' ? '✅' : '🎟️'}</span>
      <div className="grow">
        <div style={{ fontWeight: 700 }}>{r.rewardTitle}</div>
        <div className="tiny muted">{fmtTime(r.createdAt)} 兑换 · 花 {r.coinCost} 金币{r.status === 'USED' ? ` · ${r.verifiedByNickname || '大厨'} 已核销` : ' · 找大厨核销'}</div>
      </div>
      <span className={`badge ${r.status === 'USED' ? 'ok' : 'warn'}`}>{r.status === 'USED' ? '已核销' : '待使用'}</span>
    </div>
  );
}
