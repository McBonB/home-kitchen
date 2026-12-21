import { useMemo, useState, type ReactNode } from 'react';
import { api, CHEF_STATUS_LABEL, MEAL_LABEL, PAYMENT_LABEL, INTIMATE_HINT, fmtHoursLeft, paymentEmoji, isPaymentType, ApiError, newIdempotencyKey, type MenuV2, type MenuDish, type RescueDish, type DailyCoinStatus } from '../services/api';
import { useApp, type CartLine } from '../lib/app-context';
import { useAsync, useLock } from '../lib/hooks';
import { navigate } from '../lib/router';
import { BottomSheet } from '../components/BottomSheet';
import { DishCover } from '../components/DishCover';
import { FridgeAlertBanner } from '../components/FridgeAlertBanner';
import { IngredientBadge } from '../components/IngredientBadge';
import { toast, toastError } from '../components/Toast';

export function PageHead({ title, sub, back, right }: { title: string; sub?: string; back?: string; right?: ReactNode }) {
  return (
    <div className="page-head row" style={{ gap: 10 }}>
      {back && <button type="button" className="sheet-close" aria-label="返回" onClick={() => navigate(back)}>‹</button>}
      <div className="grow">
        <h1 className="page-title">{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      {right && <div className="row" style={{ gap: 6, flexShrink: 0 }}>{right}</div>}
    </div>
  );
}

export function ErrorBox({ msg, onRetry }: { msg: string; onRetry?: () => void }) {
  return (
    <div className="error-box row-between">
      <span>{msg}</span>
      {onRetry && <button type="button" className="link" onClick={onRetry}>重试</button>}
    </div>
  );
}

export function Stepper({ value, min, max, step = 1, onChange }: { value: number; min: number; max: number; step?: number; onChange: (n: number) => void }) {
  return (
    <div className="stepper">
      <button type="button" aria-label="减一份" disabled={value <= min} onClick={() => onChange(Math.round((value - step) * 100) / 100)}>−</button>
      <span>{value}</span>
      <button type="button" aria-label="加一份" disabled={value >= max} onClick={() => onChange(Math.round((value + step) * 100) / 100)}>＋</button>
    </div>
  );
}

/** 一道可加购的菜：来自菜单，或来自急救区（带 rescue 特惠） */
interface Pick { dishId: string; name: string; coverUrl: string | null; slotType: string | null; tasteOptions: string[]; cookMinutes: number; ingredientCount: number; stepCount: number; defaultPaymentType: string; defaultPrice: number; rescue?: RescueDish }
const fromDish = (d: MenuDish, rescue?: RescueDish, slotType?: string | null): Pick => ({ dishId: d.id, name: d.name, coverUrl: d.coverUrl, slotType: slotType ?? null, tasteOptions: d.tasteOptions, cookMinutes: d.cookMinutes, ingredientCount: d.ingredientCount, stepCount: d.stepCount, defaultPaymentType: d.defaultPaymentType, defaultPrice: d.defaultPrice, rescue });
const fromRescue = (r: RescueDish): Pick => ({ dishId: r.dishId, name: r.name, coverUrl: r.coverUrl, slotType: r.slotType, tasteOptions: [], cookMinutes: r.cookMinutes, ingredientCount: 0, stepCount: 0, defaultPaymentType: r.originalPaymentType, defaultPrice: r.originalPrice, rescue: r });
interface PickForm { qty: number; tags: string[]; note: string }
const EMPTY_FORM: PickForm = { qty: 1, tags: [], note: '' };
function priceOf(p: Pick): { type: string; price: number } {
  return p.rescue ? { type: p.rescue.rescuePaymentType, price: p.rescue.rescuePrice } : { type: p.defaultPaymentType, price: p.defaultPrice };
}
function toLine(p: Pick, f: PickForm): Omit<CartLine, 'key'> {
  const { type, price } = priceOf(p);
  return { dishId: p.dishId, name: p.name, coverUrl: p.coverUrl, slotType: p.slotType, paymentType: type, unitPrice: price, quantity: f.qty, tasteTags: f.tags, itemNote: f.note.trim(), rescue: !!p.rescue };
}
export function sumByType(lines: Array<{ paymentType: string; unitPrice: number; quantity: number }>): string {
  const by = new Map<string, number>();
  for (const l of lines) by.set(l.paymentType, (by.get(l.paymentType) ?? 0) + l.unitPrice * l.quantity);
  return [...by.entries()].map(([t, n]) => `${paymentEmoji(t)}${n}`).join('  ');
}

export function MenuPage() {
  const { me, cart, addToCart, clearCart, switchRole } = useApp();
  const menu = useAsync(() => api.menu(), []);
  const coin = useAsync<DailyCoinStatus>(() => api.dailyCoinStatus(), []);
  const [pick, setPick] = useState<Pick | null>(null);
  const [form, setForm] = useState<PickForm>(EMPTY_FORM);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [catId, setCatId] = useState('');
  const [claimBusy, claim] = useLock();
  const [takeoverBusy, takeover] = useLock();

  const data: MenuV2 | null = menu.data;
  const categories = data?.categories ?? [];
  const activeCat = categories.find((c) => c.id === catId) ?? categories[0];
  const dishes = useMemo(() => (data?.dishes ?? []).filter((d) => d.categoryId === activeCat?.id), [data, activeCat]);
  const rescueByDish = useMemo(() => new Map((data?.rescueDishes ?? []).map((r) => [r.dishId, r] as const)), [data]);
  const cartCount = cart.reduce((n, l) => n + l.quantity, 0);
  const allowed = me.allowedPaymentTypes.filter(isPaymentType);

  const doClaim = () => claim(async () => {
    try { const r = await api.claimDailyCoin(); toast(`领到 ${r.amount} 枚金币，现在有 ${r.coinBalance} 枚`, 'ok'); await coin.reload(); }
    catch (e) { toastError(e); }
  });
  const openPick = (p: Pick) => { setForm(EMPTY_FORM); setPick(p); };
  const confirmPick = () => {
    if (!pick) return;
    addToCart(toLine(pick, form));
    toast(`已加购「${pick.name}」`, 'ok');
    setPick(null);
  };
  const quickAdd = (p: Pick) => { addToCart(toLine(p, EMPTY_FORM)); toast(`已加购「${p.name}」`, 'ok'); };

  return (
    <>
      <PageHead title="点菜" sub={data ? `${data.kitchen.name} · 今天想吃点啥` : '加载中…'} />
      <FridgeAlertBanner mode="expired-only" onTidied={() => void menu.reload()} />
      {menu.error && <ErrorBox msg={menu.error} onRetry={menu.reload} />}
      {data && (
        <div className="stack">
          <div className={`board ${data.kitchen.chefStatus === 'TIRED_QUICK_ONLY' ? 'tired' : data.kitchen.chefStatus === 'STRIKE_SWAP' ? 'strike' : ''}`}>
            <div className="row-between" style={{ alignItems: 'flex-start' }}>
              <div className="grow">
                <h3>🪧 {CHEF_STATUS_LABEL[data.kitchen.chefStatus] ?? data.kitchen.chefStatus}</h3>
                {data.kitchen.chefStatusNote && <p>{data.kitchen.chefStatusNote}</p>}
              </div>
              {data.kitchen.chefStatus === 'STRIKE_SWAP' && (
                <button type="button" className="btn sm" style={{ background: '#fff', color: 'var(--brand)' }} disabled={takeoverBusy} onClick={() => takeover(async () => {
                  // 营业牌只许大厨翻：先切大厨拿新 token（同小程序 onTakeOver 的顺序），再把牌子改回「火力全开」
                  try {
                    await switchRole('CHEF');
                    await api.setChefStatus({ chefStatus: 'OPEN', chefStatusNote: '' });
                    toast('你接棒当大厨啦，火力全开！', 'ok');
                    navigate('/chef/orders');
                  } catch (e) { toastError(e); }
                })}>{takeoverBusy ? '接棒中…' : '我来接棒当大厨'}</button>
              )}
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <button type="button" className="btn sm" style={{ background: 'rgba(255,255,255,.2)', color: '#fff' }} onClick={() => navigate('/blindbox')}>🎲 盲盒</button>
              <button type="button" className="btn sm" style={{ background: 'rgba(255,255,255,.2)', color: '#fff' }} onClick={() => navigate('/wish')}>✨ 许愿池</button>
            </div>
          </div>

          {coin.data && (
            <div className="coin-bar">
              <span className="ico">🪙</span>
              <div className="grow">
                <div style={{ fontWeight: 700 }}>现有 {coin.data.coinBalance} 枚金币</div>
                <div className="tiny muted">{coin.data.allowCoinDebt ? '金币不够也可以先赊着点' : '金币不够就点不了啦'}</div>
              </div>
              <button type="button" className="btn sm" disabled={coin.data.claimed || claimBusy} onClick={doClaim}>{coin.data.claimed ? '今天领过了' : '每日领 1 枚'}</button>
            </div>
          )}

          {data.rescueDishes.length > 0 && (
            <section>
              <div className="section-title"><span>🔥 冰箱急救区</span><span className="tiny muted">临期食材反查 · 特惠</span></div>
              <div className="hscroll">
                {data.rescueDishes.map((r) => (
                  <div key={r.dishId} className="rescue-card">
                    <div className="row" style={{ alignItems: 'flex-start' }}>
                      <DishCover coverUrl={r.coverUrl} slotType={r.slotType} size={56} />
                      <div className="grow">
                        <div style={{ fontWeight: 700, fontSize: 14 }}>{r.name}</div>
                        <div className="tiny muted">⏱ {r.cookMinutes} 分钟</div>
                        <div className="row" style={{ gap: 2, marginTop: 2 }}>
                          {r.expiringIngredients.slice(0, 3).map((i) => <IngredientBadge key={i.ingredientId} iconKey={i.iconKey} imageUrl={i.imageUrl} size={20} />)}
                        </div>
                      </div>
                    </div>
                    <div className="tiny" style={{ color: 'var(--warn)' }}>
                      {r.expiringIngredients[0] && <>{r.expiringIngredients[0].name} {fmtHoursLeft(r.minHoursLeft)}</>}
                    </div>
                    <div className="row-between">
                      <div>
                        <div className="price-old">{paymentEmoji(r.originalPaymentType)}{r.originalPrice}</div>
                        <div className="price-now">{paymentEmoji(r.rescuePaymentType)}{r.rescuePrice} {PAYMENT_LABEL[r.rescuePaymentType]}</div>
                      </div>
                      <button type="button" className="btn sm" onClick={() => quickAdd(fromRescue(r))}>加购</button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="menu-layout">
            <aside className="menu-cats">
              {categories.map((c) => <button key={c.id} type="button" className={c.id === activeCat?.id ? 'on' : ''} onClick={() => setCatId(c.id)}>{c.name}</button>)}
            </aside>
            <div className="menu-list">
              {dishes.length === 0 && <div className="empty">这个分类还没有菜</div>}
              {dishes.map((d) => {
                const rescue = data.kitchen.rescueDiscountMode !== 'OFF' ? rescueByDish.get(d.id) : undefined;
                const { type, price } = priceOf(fromDish(d, rescue, activeCat?.slotType));
                return (
                  <div key={d.id} className="dish">
                    <DishCover coverUrl={d.coverUrl} slotType={activeCat?.slotType} size={84} />
                    <button type="button" className="dish-main" style={{ textAlign: 'left' }} onClick={() => openPick(fromDish(d, rescue, activeCat?.slotType))}>
                      <span className="dish-name">{d.name} {rescue && <span className="badge warn">🔥特惠</span>}</span>
                      <span className="dish-meta"><span>⏱ {d.cookMinutes} 分钟</span><span>🥬 {d.ingredientCount} 料</span><span>📋 {d.stepCount} 步</span></span>
                      {d.tasteOptions.length > 0 && (
                        <span className="row" style={{ gap: 4, flexWrap: 'wrap' }}>{d.tasteOptions.slice(0, 3).map((t) => <span key={t} className="chip" style={{ minHeight: 22, fontSize: 11, padding: '0 8px' }}>{t}</span>)}</span>
                      )}
                      <span style={{ fontWeight: 700, color: rescue ? 'var(--brand)' : 'var(--text)', fontSize: 14 }}>
                        {paymentEmoji(type)}{rescue && <s style={{ color: 'var(--text-3)' }}>{rescue.originalPrice} </s>}{price} {PAYMENT_LABEL[type]}
                      </span>
                    </button>
                    <button type="button" className="add-btn" aria-label={`加购 ${d.name}`} onClick={() => (d.tasteOptions.length > 0 ? openPick(fromDish(d, rescue, activeCat?.slotType)) : quickAdd(fromDish(d, rescue, activeCat?.slotType)))}>＋</button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <BottomSheet open={!!pick} title={pick?.name} onClose={() => setPick(null)}
        foot={pick && (
          <>
            <div className="grow"><Stepper value={form.qty} min={1} max={20} onChange={(qty) => setForm((f) => ({ ...f, qty }))} /></div>
            <button type="button" className="btn" onClick={confirmPick}>加入购物车 · {paymentEmoji(priceOf(pick).type)}{priceOf(pick).price * form.qty}</button>
          </>
        )}>
        {pick && <PickBody pick={pick} form={form} setForm={setForm} />}
      </BottomSheet>

      {cart.length > 0 && !checkoutOpen && (
        <button type="button" className="cart-bar" onClick={() => setCheckoutOpen(true)}>
          <span className="badge">{cartCount}</span>
          <span className="grow" style={{ textAlign: 'left', fontWeight: 600 }}>去结算</span>
          <span className="small" style={{ opacity: 0.95 }}>{sumByType(cart)}</span>
          <span className="btn sm" style={{ background: 'rgba(255,255,255,.22)' }}>结算 ›</span>
        </button>
      )}

      <CheckoutSheet open={checkoutOpen} onClose={() => setCheckoutOpen(false)} allowed={allowed}
        onDone={() => { clearCart(); setCheckoutOpen(false); void menu.reload(); void coin.reload(); navigate('/orders'); }} />
    </>
  );
}

function PickBody({ pick, form, setForm }: { pick: Pick; form: PickForm; setForm: (fn: (f: PickForm) => PickForm) => void }) {
  const d = pick;
  const r = pick.rescue;
  const { type, price } = priceOf(pick);
  return (
    <div className="stack">
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <DishCover coverUrl={d.coverUrl} slotType={d.slotType} size={96} />
        <div className="stack" style={{ gap: 4 }}>
          <div className="tiny muted">⏱ {d.cookMinutes} 分钟 · 🥬 {d.ingredientCount} 料 · 📋 {d.stepCount} 步</div>
          <div className="tiny" style={{ color: r ? 'var(--warn)' : undefined }}>
            {r ? <>🔥 用到临期食材 {r.expiringIngredients.map((i) => i.name).join('、')}，特惠价 {paymentEmoji(type)}{price}（原价 {r.originalPrice}）</> : <>{paymentEmoji(type)}{price} {PAYMENT_LABEL[type]} / 份</>}
          </div>
          {r && <div className="tiny muted">下单瞬间后端会再核一次临期批次，过期自动按原价</div>}
        </div>
      </div>
      {d.tasteOptions.length > 0 && (
        <div>
          <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>口味（可多选）</div>
          <div className="chip-row">
            {d.tasteOptions.map((t) => {
              const on = form.tags.includes(t);
              return <button key={t} type="button" className={`chip ${on ? 'on' : ''}`} onClick={() => setForm((f) => ({ ...f, tags: on ? f.tags.filter((x) => x !== t) : [...f.tags, t] }))}>{t}</button>;
            })}
          </div>
        </div>
      )}
      <div className="field">
        <label htmlFor="item-note">单菜备注</label>
        <input id="item-note" className="input" maxLength={100} placeholder="比如：少油、不要香菜（可不填）" value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
      </div>
    </div>
  );
}

function CheckoutSheet({ open, onClose, allowed, onDone }: { open: boolean; onClose: () => void; allowed: string[]; onDone: () => void }) {
  const { cart, setCartQty, removeFromCart } = useApp();
  const [mealType, setMealType] = useState('DINNER');
  const [note, setNote] = useState('');
  const [paymentType, setPaymentType] = useState('');
  const [fallback, setFallback] = useState<string[]>([]);
  const [idemKey, setIdemKey] = useState('');
  const [busy, run] = useLock();
  const chosenType = paymentType || (allowed.includes(cart[0]?.paymentType ?? '') ? cart[0]!.paymentType : allowed[0] ?? '');
  const canPay = allowed.length > 0 && cart.length > 0;

  const submit = () => run(async () => {
    const key = idemKey || newIdempotencyKey();
    setIdemKey(key); // 同一次提交失败重试复用同一个键；成功或 409 才清
    try {
      const r = await api.createOrder(
        cart.map((l) => ({ dishId: l.dishId, quantity: l.quantity, tasteTags: l.tasteTags, itemNote: l.itemNote || undefined, isRescueSpecial: l.rescue ? true : undefined })),
        { mealType, note: note.trim() || undefined, ...(chosenType ? { paymentType: chosenType as never } : {}) }, key,
      );
      if (r.rescueFallbackDishIds.length > 0) { setFallback(r.rescueFallbackDishIds); setIdemKey(''); toast('有临期食材刚过期，已按原价重算，请确认', 'err'); return; }
      toast(r.replayed ? '这单刚才已经下过啦' : '下单成功，等大厨接单', 'ok');
      setIdemKey('');
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setIdemKey('');
      toastError(e);
    }
  });

  return (
    <BottomSheet open={open} title="结算" onClose={onClose}
      foot={
        <>
          <div className="grow"><div className="tiny muted">合计</div><div style={{ fontWeight: 800, fontSize: 17 }}>{sumByType(cart) || '—'}</div></div>
          <button type="button" className="btn" disabled={busy || !canPay} onClick={submit}>{busy ? '提交中…' : `下单（${cart.reduce((n, l) => n + l.quantity, 0)} 份）`}</button>
        </>
      }>
      <div className="stack">
        {fallback.length > 0 && <div className="error-box">有 {fallback.length} 道特惠菜的临期食材刚过期，已按原价重新计算；确认后请再点一次下单。</div>}
        {cart.map((l) => (
          <div key={l.key} className="cart-item">
            <DishCover coverUrl={l.coverUrl} slotType={l.slotType} size={48} />
            <div className="grow">
              <div style={{ fontWeight: 600, fontSize: 14 }}>{l.name} {l.rescue && <span className="badge warn">🔥</span>}</div>
              <div className="tiny muted">{[...l.tasteTags, l.itemNote].filter(Boolean).join(' · ') || '无备注'}</div>
              <div className="tiny">{paymentEmoji(l.paymentType)}{l.unitPrice} {PAYMENT_LABEL[l.paymentType]}</div>
            </div>
            <Stepper value={l.quantity} min={0} max={20} onChange={(q) => setCartQty(l.key, q)} />
            <button type="button" className="link" onClick={() => removeFromCart(l.key)}>移除</button>
          </div>
        ))}
        <div className="field">
          <label>餐次</label>
          <div className="seg">
            {Object.entries(MEAL_LABEL).map(([k, v]) => <button key={k} type="button" className={mealType === k ? 'on' : ''} onClick={() => setMealType(k)}>{v}</button>)}
          </div>
        </div>
        <div className="field">
          <label>支付方式{allowed.length === 0 && <span className="muted">（大厨还没给你开通）</span>}</label>
          <div className="chip-row">
            {(['COIN', 'HUG', 'KISS', 'SLEEP'] as const).map((t) => {
              const on = allowed.includes(t);
              return <button key={t} type="button" disabled={!on} className={`chip ${chosenType === t ? 'on' : ''} ${!on ? 'chip-off' : ''}`} onClick={() => setPaymentType(t)}>{paymentEmoji(t)} {PAYMENT_LABEL[t]}</button>;
            })}
          </div>
          <p className="tiny muted">{INTIMATE_HINT}，亲密货币按 3:1 自动折算、总数守恒。</p>
        </div>
        <div className="field">
          <label htmlFor="order-note">整单备注</label>
          <textarea id="order-note" className="textarea" maxLength={200} placeholder="比如：两份一起上、饭后想吃点水果" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <p className="tiny" style={{ color: 'var(--text-3)' }}>网络不好重复点也没事：同一笔提交只会生成一单。</p>
      </div>
    </BottomSheet>
  );
}
