import { useState } from 'react';
import { api, SLOT_LABEL, PAYMENT_LABEL, paymentEmoji, type DrawResult } from '../services/api';
import { useApp } from '../lib/app-context';
import { useAsync, useLock } from '../lib/hooks';
import { navigate } from '../lib/router';
import { BottomSheet } from '../components/BottomSheet';
import { DishCover } from '../components/DishCover';
import { toast, toastError } from '../components/Toast';
import { PageHead } from './Menu';

type Slot = 'MEAT' | 'VEGGIE' | 'SOUP' | 'STAPLE' | 'DRINK' | 'OTHER';
const TEMPLATES: Array<{ name: string; slots: Slot[] }> = [
  { name: '1 荤 1 素 1 汤', slots: ['MEAT', 'VEGGIE', 'SOUP'] },
  { name: '2 荤 1 素', slots: ['MEAT', 'MEAT', 'VEGGIE'] },
  { name: '1 荤 1 素 1 主食', slots: ['MEAT', 'VEGGIE', 'STAPLE'] },
];
const ALL_SLOTS: Slot[] = ['MEAT', 'VEGGIE', 'SOUP', 'STAPLE', 'DRINK', 'OTHER'];

export function BlindboxPage() {
  const { addToCart } = useApp();
  const menu = useAsync(() => api.menu(), []);
  const [mode, setMode] = useState<'RANDOM' | 'CLEAR_FRIDGE'>('RANDOM');
  const [slots, setSlots] = useState<Slot[]>(TEMPLATES[0]!.slots);
  const [customOpen, setCustomOpen] = useState(false);
  const [avoidDays, setAvoidDays] = useState(3);
  const [locked, setLocked] = useState<string[]>([]);
  const [result, setResult] = useState<DrawResult | null>(null);
  const [busy, run] = useLock();
  const [added, setAdded] = useState<Set<string>>(new Set());

  const draw = (overrides: Partial<{ lockedDishIds: string[]; avoidRecentDays: number }> = {}) => run(async () => {
    try {
      const r = await api.drawBlindbox({ mode, slots, avoidRecentDays: overrides.avoidRecentDays ?? avoidDays, lockedDishIds: overrides.lockedDishIds ?? locked });
      setResult(r);
      setAdded(new Set());
    } catch (e) { toastError(e); }
  });
  const redrawOne = (dishId: string) => draw({ lockedDishIds: [...new Set([...locked, ...result!.dishes.filter((d) => d.dishId !== dishId).map((d) => d.dishId)])] });
  const lockOne = (dishId: string) => {
    const next = locked.includes(dishId) ? locked.filter((x) => x !== dishId) : [...locked, dishId];
    setLocked(next);
    void draw({ lockedDishIds: next });
  };
  const addAll = () => {
    if (!result) return;
    let n = 0;
    for (const d of result.dishes) {
      if (added.has(d.dishId)) continue;
      const rescue = (menu.data?.rescueDishes ?? []).find((r) => r.dishId === d.dishId);
      addToCart({ dishId: d.dishId, name: d.name, coverUrl: d.coverUrl, slotType: d.slot, paymentType: rescue ? rescue.rescuePaymentType : d.defaultPaymentType, unitPrice: rescue ? rescue.rescuePrice : d.defaultPrice, quantity: 1, tasteTags: [], itemNote: '', rescue: !!rescue });
      n++;
    }
    toast(`已把 ${n} 道菜加入购物车`, 'ok');
    setAdded(new Set(result.dishes.map((d) => d.dishId)));
  };

  return (
    <>
      <PageHead title="🎲 盲盒" sub="不知道吃什么？让小馆替你摇" back="/" />
      <div className="stack">
        <div className="card stack">
          <div className="seg">
            <button type="button" className={mode === 'RANDOM' ? 'on' : ''} onClick={() => setMode('RANDOM')}>普通随机</button>
            <button type="button" className={mode === 'CLEAR_FRIDGE' ? 'on' : ''} onClick={() => setMode('CLEAR_FRIDGE')}>🧊 清冰箱优先</button>
          </div>
          <div>
            <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>快捷模板</div>
            <div className="chip-row">
              {TEMPLATES.map((t) => <button key={t.name} type="button" className={`chip ${slots.join() === t.slots.join() ? 'on' : ''}`} onClick={() => setSlots(t.slots)}>{t.name}</button>)}
              <button type="button" className={`chip ${!TEMPLATES.some((t) => t.slots.join() === slots.join()) ? 'on' : ''}`} onClick={() => setCustomOpen(true)}>⚙️ 自定义</button>
            </div>
          </div>
          <div className="field">
            <label>避开最近几天点过的菜</label>
            <div className="chip-row">
              {[0, 1, 3, 7].map((n) => <button key={n} type="button" className={`chip ${avoidDays === n ? 'on' : ''}`} onClick={() => { setAvoidDays(n); void draw({ avoidRecentDays: n }); }}>{n === 0 ? '不避开' : `${n} 天`}</button>)}
            </div>
          </div>
          <button type="button" className="btn lg" disabled={busy} onClick={() => draw()}>{busy ? '摇摇摇…' : result ? '再摇一次' : '🎲 摇一摇'}</button>
        </div>

        {result && (
          <div className="card stack">
            <div className="row-between">
              <span className="small" style={{ fontWeight: 700 }}>{mode === 'CLEAR_FRIDGE' ? '🧊' : '🎲'} {result.dishes.length} 道菜</span>
              {mode === 'CLEAR_FRIDGE' && <span className="tiny muted">命中临期 {result.fridgeMatchSummary.expiringDishCount} 道</span>}
            </div>
            {result.dishes.map((d) => {
              const isLocked = locked.includes(d.dishId);
              return (
                <div key={d.dishId} className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
                  <DishCover coverUrl={d.coverUrl} slotType={d.slot} size={60} />
                  <div className="grow">
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{d.name} {d.expiringHits > 0 && <span className="badge warn">🔥</span>}</div>
                    <div className="tiny muted">{SLOT_LABEL[d.slot] ?? d.slot} · ⏱ {d.cookMinutes} 分钟 · {paymentEmoji(d.defaultPaymentType)}{d.defaultPrice} {PAYMENT_LABEL[d.defaultPaymentType]}</div>
                  </div>
                  <button type="button" className={`btn sm ${isLocked ? '' : 'ghost'}`} aria-pressed={isLocked} onClick={() => lockOne(d.dishId)}>{isLocked ? '已锁' : '锁定'}</button>
                  <button type="button" className="btn sm secondary" disabled={busy} onClick={() => redrawOne(d.dishId)}>重抽</button>
                </div>
              );
            })}
            <div className="row">
              <button type="button" className="btn grow" onClick={addAll} disabled={added.size === result.dishes.length}>{added.size === result.dishes.length ? '已全部加购' : '🛒 全部加入购物车'}</button>
              <button type="button" className="btn secondary" onClick={() => navigate('/')}>回点菜页</button>
            </div>
          </div>
        )}
        {!result && !menu.loading && <div className="empty">选好模式点「摇一摇」</div>}
      </div>

      <BottomSheet open={customOpen} title="自定义槽位" onClose={() => setCustomOpen(false)}
        foot={<>
          <button type="button" className="btn secondary" onClick={() => setSlots([])}>清空</button>
          <button type="button" className="btn grow" onClick={() => setCustomOpen(false)}>好了（{slots.length} 槽）</button>
        </>}>
        <div className="stack">
          <p className="tiny muted">点一下加一个该类槽位；最多 8 个。</p>
          <div className="chip-row" style={{ flexWrap: 'wrap' }}>
            {ALL_SLOTS.map((s) => <button key={s} type="button" className="chip" disabled={slots.length >= 8} onClick={() => setSlots((x) => [...x, s])}>＋ {SLOT_LABEL[s]}</button>)}
          </div>
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {slots.length === 0 && <span className="tiny muted">还没有槽位</span>}
            {slots.map((s, i) => <button key={`${s}-${i}`} type="button" className="chip on" onClick={() => setSlots((x) => x.filter((_, j) => j !== i))}>{SLOT_LABEL[s]} ✕</button>)}
          </div>
        </div>
      </BottomSheet>
    </>
  );
}