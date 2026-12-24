import { useEffect, useRef, useState } from 'react';
import { api, PAYMENT_LABEL, paymentEmoji, fmtTime, fmtDate, type KitchenInviteInfo, type KitchenStatusV2, type KitchenMemberView, type PaymentType } from '../../services/api';
import { useAsync, useLock } from '../../lib/hooks';
import { ConfirmSheet } from './common';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead, Stepper } from '../Menu';

const TYPES: PaymentType[] = ['COIN', 'HUG', 'KISS', 'SLEEP'];
const MODES = [{ k: 'DOWNGRADE_ONE', t: '降一档' }, { k: 'FREE', t: '免单' }, { k: 'OFF', t: '关闭' }];
interface Hooks { webhookUrls: string[]; recentLogs: Array<{ id: string; eventType: string; status: string; retryCount: number; errorMessage: string | null; createdAt: string }> }

export function ChefSettingsPage() {
  const ks = useAsync<KitchenStatusV2>(() => api.kitchenStatus(), []);
  const members = useAsync<{ items: KitchenMemberView[] }>(() => api.kitchenMembers(), []);
  const hooks = useAsync<Hooks>(() => api.getWebhooks(), []);
  const invite = useAsync<KitchenInviteInfo>(() => api.kitchenInvite(), []);
  const [rotateOpen, setRotateOpen] = useState(false);
  const [allow, setAllow] = useState<Record<string, PaymentType[]>>({});
  const [debt, setDebt] = useState(false);
  const [mode, setMode] = useState('');
  const [hour, setHour] = useState(8);
  const [urls, setUrls] = useState<string[]>([]);
  const [busy, run] = useLock();
  const [testOpen, setTestOpen] = useState(false);
  useEffect(() => {
    if (ks.data) { setDebt(ks.data.allowCoinDebt); setMode(ks.data.rescueDiscountMode); setHour(ks.data.expiryDigestHour); }
  }, [ks.data]);
  useEffect(() => { if (members.data) setAllow(Object.fromEntries(members.data.items.map((m) => [m.userId, [...m.allowedPaymentTypes]]))); }, [members.data]);
  // 输入框动过之后就不再被重新拉取覆盖（「一键测通」会刷新日志）；保存成功后回到跟随服务器
  const urlsTouched = useRef(false);
  useEffect(() => { if (hooks.data && !urlsTouched.current) setUrls(hooks.data.webhookUrls); }, [hooks.data]);
  const editUrls = (fn: (x: string[]) => string[]) => { urlsTouched.current = true; setUrls(fn); };
  // 有人一种支付方式都没留：按钮置灰，提交函数里再拦一次，绝不弹「已保存」
  const someoneEmpty = !!members.data && members.data.items.some((m) => (allow[m.userId] ?? []).length === 0);

  const saveMembers = () => run(async () => {
    if (!members.data || someoneEmpty) return;
    try {
      for (const m of members.data.items) {
        const next = allow[m.userId] ?? [];
        if (next.length && next.join() !== m.allowedPaymentTypes.join()) await api.setMemberPaymentMethods(m.userId, next);
      }
      toast('成员支付方式已保存', 'ok'); await members.reload();
    } catch (e) { toastError(e); }
  });
  const saveDebt = (v: boolean) => run(async () => { try { await api.setCoinDebt(v); setDebt(v); toast(v ? '已开启金币赊账' : '已关闭金币赊账', 'ok'); } catch (e) { toastError(e); } });
  const saveV2 = (patch: { rescueDiscountMode?: string; expiryDigestHour?: number }) => run(async () => {
    try { const r = await api.setV2Settings(patch); setMode(r.rescueDiscountMode); setHour(r.expiryDigestHour); toast('设置已保存', 'ok'); }
    catch (e) { toastError(e); }
  });
  /** 复制邀请码：剪贴板不可用（非安全上下文 / 被拒）时提示手抄，不假装复制成功 */
  const copyInvite = async () => {
    const code = invite.data?.inviteCode;
    if (!code) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(code);
      toast('邀请码已复制', 'ok');
    } catch { toast(`复制不了，请手动抄写：${code}`, 'err', 4000); }
  };
  const rotate = () => run(async () => {
    try { const r = await api.rotateKitchenInvite(); await invite.reload(); toast(`邀请码已重置为 ${r.inviteCode}`, 'ok'); setRotateOpen(false); }
    catch (e) { toastError(e); }
  });
  const toggle = (uid: string, t: PaymentType) => setAllow((a) => { const cur = a[uid] ?? []; return { ...a, [uid]: cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t] }; });

  return (
    <>
      <PageHead title="⚙️ 小馆设置" sub="支付方式、赊账、急救区、播报与推送" back="/chef/kitchen" />
      <div className="stack">
        {ks.error && <ErrorBox msg={ks.error} onRetry={ks.reload} />}
        {members.error && <ErrorBox msg={members.error} onRetry={members.reload} />}

        <section className="card stack" style={{ gap: 10 }} aria-label="家庭邀请码">
          <div className="row-between"><span style={{ fontWeight: 700 }}>家庭邀请码</span>
            <span className="row" style={{ gap: 6 }}>
              <button type="button" className="btn sm secondary" disabled={!invite.data} onClick={copyInvite}>复制邀请码</button>
              <button type="button" className="btn sm ghost" disabled={busy || !invite.data} onClick={() => setRotateOpen(true)}>重置邀请码</button>
            </span>
          </div>
          {invite.error && <ErrorBox msg={invite.error} onRetry={invite.reload} />}
          {invite.data && (
            <>
              <div className="invite-row">
                <span className="invite-code">{invite.data.inviteCode}</span>
                <div className="invite-meta">
                  <span>🏠 {invite.data.kitchenName}</span>
                  <span>👥 {invite.data.memberCount} 位成员</span>
                  <span>⏳ {fmtDate(invite.data.expiresAt)} 前有效</span>
                </div>
              </div>
              <p className="tiny muted">7 天内有效，过期自动换新。家人在网页登录页选「家庭邀请码」填入即可进这个小馆；重置后旧码立刻失效。</p>
            </>
          )}
          {!invite.data && !invite.error && <div className="tiny muted">邀请码读取中…</div>}
        </section>

        <section className="card stack" style={{ gap: 10 }}>
          <div className="row-between"><span style={{ fontWeight: 700 }}>成员支付方式</span><button type="button" className="btn sm" disabled={busy || someoneEmpty} onClick={saveMembers}>保存</button></div>
          <p className="tiny muted">{someoneEmpty ? '每人至少保留一种支付方式，全不选保存不了' : '每人至少留一种；结算时只显示勾选的。'}</p>
          {members.data?.items.map((m) => {
            const cur = allow[m.userId] ?? [];
            return (
              <div key={m.userId} className="stack" style={{ gap: 6, padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
                <div className="row-between small"><b>{m.nickname ?? '（未命名）'}</b><span className="tiny muted">🪙 {m.coinBalance}{m.currentRole === 'CHEF' && <span className="badge" style={{ marginLeft: 6 }}>大厨</span>}</span></div>
                <div className="chip-row">
                  {TYPES.map((t) => (
                    <button key={t} type="button" className={`chip ${cur.includes(t) ? 'on' : ''}`} aria-pressed={cur.includes(t)} onClick={() => toggle(m.userId, t)}>{paymentEmoji(t)}{PAYMENT_LABEL[t]}</button>
                  ))}
                </div>
              </div>
            );
          })}
        </section>

        <section className="card stack" style={{ gap: 10 }}>
          <div className="switch"><span><b>金币赊账</b><br /><span className="tiny muted">金币不够也能先点菜，欠着下回还</span></span><input type="checkbox" checked={debt} disabled={busy} onChange={(e) => saveDebt(e.target.checked)} /></div>
          <div className="field"><label><b>🔥 冰箱急救区特惠</b></label>
            <div className="seg">{MODES.map((m) => <button key={m.k} type="button" className={mode === m.k ? 'on' : ''} disabled={busy} onClick={() => saveV2({ rescueDiscountMode: m.k })}>{m.t}</button>)}</div>
          </div>
          <div className="row-between"><span className="small"><b>每日临期播报</b></span><span className="row small" style={{ gap: 6 }}><Stepper value={hour} min={0} max={23} onChange={(n) => setHour(n)} /> 点<button type="button" className="btn sm secondary" disabled={busy} onClick={() => saveV2({ expiryDigestHour: hour })}>保存</button></span></div>
        </section>

        <section className="card stack" style={{ gap: 10 }}>
          <div className="row-between"><span style={{ fontWeight: 700 }}>Webhook 推送</span>
            <span className="row" style={{ gap: 6 }}>
              <button type="button" className="btn sm secondary" disabled={busy} onClick={() => setTestOpen(true)}>一键测通</button>
              <button type="button" className="btn sm" disabled={busy} onClick={() => run(async () => { try { await api.setWebhooks(urls.map((u) => u.trim()).filter(Boolean)); urlsTouched.current = false; toast('推送地址已保存', 'ok'); await hooks.reload(); } catch (e) { toastError(e); } })}>保存</button>
            </span>
          </div>
          {hooks.error && <ErrorBox msg={hooks.error} onRetry={hooks.reload} />}
          {urls.map((u, i) => (
            <div key={i} className="row" style={{ gap: 6 }}>
              <input className="input grow" type="url" placeholder="https://…" value={u} onChange={(e) => editUrls((x) => x.map((y, j) => j === i ? e.target.value : y))} />
              <button type="button" className="btn sm danger" onClick={() => editUrls((x) => x.filter((_, j) => j !== i))}>删</button>
            </div>
          ))}
          {urls.length < 5 && <button type="button" className="btn sm ghost" onClick={() => editUrls((x) => [...x, ''])}>＋ 加地址</button>}
          <div className="section-title" style={{ marginBottom: 0 }}><span className="small">最近通知日志</span></div>
          {hooks.data && hooks.data.recentLogs.length === 0 && <div className="tiny muted">还没有通知</div>}
          {hooks.data?.recentLogs.map((l) => (
            <div key={l.id} className="row-between small" style={{ padding: '5px 0', borderBottom: '1px solid var(--line)' }}>
              <span>{l.eventType}</span>
              <span className="tiny muted"><span className={`badge ${l.status === 'SENT' ? 'ok' : 'warn'}`}>{l.status}</span> {l.retryCount > 0 && `重试 ${l.retryCount}`} · {fmtTime(l.createdAt)}{l.errorMessage && <div className="tiny" style={{ color: 'var(--danger)' }}>{l.errorMessage}</div>}</span>
            </div>
          ))}
        </section>
      </div>
      <ConfirmSheet open={rotateOpen} title="重置邀请码？" danger confirmText="重置" busy={busy} onClose={() => setRotateOpen(false)} onConfirm={rotate}
        text="重置后旧邀请码立刻失效，已经进馆的成员不受影响；需要把新码重新告诉家人。" />
      <ConfirmSheet open={testOpen} title="发一条测试通知？" text="会往已保存的每个 Webhook 地址推一条「Webhook 测通」。" confirmText="发送" busy={busy} onClose={() => setTestOpen(false)}
        onConfirm={() => run(async () => { try { const r = await api.testWebhook(); toast(r.sent ? `测通成功：${r.results.length} 个地址` : '没发出去，看日志里的原因', r.sent ? 'ok' : 'err'); setTestOpen(false); await hooks.reload(); } catch (e) { toastError(e); } })} />
    </>
  );
}
