import { useMemo, useRef, useState } from 'react';
import { api, uploadMedia, fmtTime, fmtDate, type PendingReviewOrder, type ReviewView, type DiningStats, type CalendarDay } from '../services/api';
import { useAsync, useLock } from '../lib/hooks';
import { BottomSheet } from '../components/BottomSheet';
import { DishCover } from '../components/DishCover';
import { toast, toastError } from '../components/Toast';
import { ErrorBox, PageHead } from './Menu';

const PRAISE_TAGS = ['色香味俱全', '光盘行动', '火候绝了', '比外卖好吃', '下次还点', '摆盘精致', '分量十足', '暖心暖胃'];
type Seg = 'checkin' | 'calendar' | 'badges';
type Rank = 'mostOrdered' | 'topRated' | 'longTimeNoCook';

function ym(d: Date): string { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }

export function ReviewPage() {
  const [seg, setSeg] = useState<Seg>('checkin');
  return (
    <>
      <PageHead title="打卡" sub="吃完打个卡，大厨的徽章就亮了" />
      <div className="seg" style={{ marginBottom: 12 }}>
        <button type="button" className={seg === 'checkin' ? 'on' : ''} onClick={() => setSeg('checkin')}>📸 饭后打卡</button>
        <button type="button" className={seg === 'calendar' ? 'on' : ''} onClick={() => setSeg('calendar')}>📅 日历与榜单</button>
        <button type="button" className={seg === 'badges' ? 'on' : ''} onClick={() => setSeg('badges')}>🏅 厨神徽章</button>
      </div>
      {seg === 'checkin' && <Checkin />}
      {seg === 'calendar' && <CalendarRankings />}
      {seg === 'badges' && <Badges />}
    </>
  );
}

// ---------------- 📸 饭后打卡 ----------------
function Checkin() {
  const pending = useAsync(() => api.pendingReviewOrders(), []);
  const feed = useAsync(() => api.reviews({ limit: 30 }), []);
  const [target, setTarget] = useState<{ order: PendingReviewOrder; dish: PendingReviewOrder['dishes'][number] } | null>(null);
  const [viewer, setViewer] = useState<string | null>(null);

  return (
    <div className="stack">
      <section>
        <div className="section-title"><span>待打卡</span><span className="tiny muted">已开饭的订单</span></div>
        {pending.error && <ErrorBox msg={pending.error} onRetry={pending.reload} />}
        {pending.data && pending.data.items.length === 0 && <div className="empty">没有待打卡的订单，吃完再来</div>}
        {pending.data?.items.map((o) => (
          <div key={o.id} className="card stack" style={{ gap: 6 }}>
            <div className="row-between"><span className="small" style={{ fontWeight: 700 }}>👨‍🍳 {o.chefNickname || '大厨'} 做的</span><span className="tiny muted">{fmtTime(o.servedAt ?? o.createdAt)}</span></div>
            {o.dishes.map((d) => (
              <button key={d.dishId} type="button" className="row" style={{ gap: 10, textAlign: 'left', width: '100%' }} disabled={d.reviewed} onClick={() => setTarget({ order: o, dish: d })}>
                <DishCover coverUrl={d.coverUrl} slotType={d.slotType} size={52} />
                <div className="grow">
                  <div className="small" style={{ fontWeight: 600 }}>{d.dishName}{d.quantity > 1 ? ` ×${d.quantity}` : ''}</div>
                  <div className="tiny muted">{d.reviewed ? '已打卡' : '点击打卡'}</div>
                </div>
                {!d.reviewed && <span className="btn sm">📸</span>}
              </button>
            ))}
          </div>
        ))}
      </section>
      <section>
        <div className="section-title"><span>近期打卡</span></div>
        {feed.error && <ErrorBox msg={feed.error} onRetry={feed.reload} />}
        {feed.data && feed.data.items.length === 0 && <div className="empty">还没有打卡记录</div>}
        {feed.data?.items.map((r) => <ReviewCard key={r.id} r={r} onPreview={setViewer} />)}
      </section>
      <CheckinSheet target={target} onClose={() => setTarget(null)} onDone={() => { setTarget(null); void pending.reload(); void feed.reload(); }} />
      {viewer && <div className="viewer" role="dialog" aria-label="成品照预览" onClick={() => setViewer(null)}><img src={viewer} alt="" /></div>}
    </div>
  );
}

function ReviewCard({ r, onPreview }: { r: ReviewView; onPreview: (u: string) => void }) {
  return (
    <div className="card row" style={{ alignItems: 'flex-start', gap: 10 }}>
      {r.photoUrl ? (
        <button type="button" className="cover" style={{ width: 64, height: 64, padding: 0 }} aria-label="点击看大图" onClick={() => onPreview(r.photoUrl!)}><img src={r.photoUrl} alt="" /></button>
      ) : <DishCover coverUrl={r.dishCoverUrl} size={64} />}
      <div className="grow">
        <div className="row-between">
          <span className="small" style={{ fontWeight: 700 }}>{r.dishName}</span>
          <span className="tiny" style={{ color: '#f59e0b' }}>{'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)}</span>
        </div>
        <div className="tiny muted">{r.dinerNickname} 评 {r.chefNickname} 的菜 · {fmtDate(r.dateKey)}</div>
        {r.praiseTags.length > 0 && <div className="row" style={{ gap: 4, marginTop: 4, flexWrap: 'wrap' }}>{r.praiseTags.map((t) => <span key={t} className="badge">{t}</span>)}</div>}
        {r.comment && <div className="small" style={{ marginTop: 4 }}>“{r.comment}”</div>}
        {r.syncedToCover && <div className="tiny" style={{ color: 'var(--ok)' }}>已同步为菜单封面</div>}
      </div>
    </div>
  );
}

function CheckinSheet({ target, onClose, onDone }: { target: { order: PendingReviewOrder; dish: PendingReviewOrder['dishes'][number] } | null; onClose: () => void; onDone: () => void }) {
  const [rating, setRating] = useState(0);
  const [tags, setTags] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);
  const [sync, setSync] = useState(false);
  const [busy, run] = useLock();
  const fileRef = useRef<HTMLInputElement>(null);
  const reset = () => { setRating(0); setTags([]); setComment(''); setPhoto(null); setSync(false); };

  const submit = () => run(async () => {
    if (!target) return;
    if (rating < 1) { toast('先点个星星', 'err'); return; }
    try {
      const r = await api.createOrderReview(target.order.id, { dishId: target.dish.dishId, rating, praiseTags: tags, comment: comment.trim() || null, photoUrl: photo, syncToCover: sync && !!photo });
      toast(r.coverSynced ? '打卡成功，成品照已设为菜单封面' : `打卡成功，这道菜现在 ${r.dishAvgRating.toFixed(1)} 星`, 'ok');
      reset();
      onDone();
    } catch (e) { toastError(e); }
  });

  return (
    <BottomSheet open={!!target} title={target?.dish.dishName} onClose={onClose}
      foot={<button type="button" className="btn grow" disabled={busy || !!target?.dish.reviewed} onClick={submit}>{busy ? '提交中…' : '完成打卡'}</button>}>
      <div className="stack">
        <div>
          <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>好吃吗？</div>
          <div className="row" role="radiogroup" aria-label="评分">
            {[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} 星`} className={`star ${n <= rating ? 'on' : ''}`} onClick={() => setRating(n)}>★</button>)}
          </div>
        </div>
        <div>
          <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>夸夸（可多选）</div>
          <div className="chip-row" style={{ flexWrap: 'wrap' }}>
            {PRAISE_TAGS.map((t) => { const on = tags.includes(t); return <button key={t} type="button" className={`chip ${on ? 'on' : ''}`} onClick={() => setTags(on ? tags.filter((x) => x !== t) : [...tags, t])}>{t}</button>; })}
          </div>
        </div>
        <div className="field">
          <label htmlFor="review-comment">评语</label>
          <textarea id="review-comment" className="textarea" maxLength={300} placeholder="想说点啥" value={comment} onChange={(e) => setComment(e.target.value)} />
        </div>
        <div className="field">
          <label>成品照</label>
          <div className="row">
            {photo ? (
              <><div className="cover" style={{ width: 72, height: 72 }}><img src={photo} alt="" /></div><button type="button" className="link" onClick={() => setPhoto(null)}>换一张</button></>
            ) : <button type="button" className="btn secondary sm" onClick={() => fileRef.current?.click()}>📷 拍照 / 选图</button>}
            <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; try { setPhoto((await uploadMedia(f)).url); toast('照片上传好了', 'ok'); } catch (err) { toastError(err); } }} />
          </div>
        </div>
        <label className="switch">
          <span>同步为菜品菜单封面<small className="tiny muted" style={{ display: 'block' }}>之后点菜页就显示这张</small></span>
          <input type="checkbox" checked={sync} disabled={!photo} onChange={(e) => setSync(e.target.checked)} />
        </label>
      </div>
    </BottomSheet>
  );
}

// ---------------- 📅 日历与榜单 ----------------
function CalendarRankings() {
  const [month, setMonth] = useState(() => ym(new Date()));
  const stats = useAsync<DiningStats>(() => api.diningStats(month), [month]);
  const [rank, setRank] = useState<Rank>('mostOrdered');
  const [selDay, setSelDay] = useState<string | null>(null);
  const days = stats.data?.calendar.days ?? [];
  const dayMap = useMemo(() => new Map(days.map((d) => [d.date, d] as const)), [days]);
  const shift = (n: number) => { const [y, m] = month.split('-').map(Number); const d = new Date(y!, m! - 1 + n, 1); setMonth(ym(d)); setSelDay(null); };
  const grid = buildGrid(month);
  const sel = selDay ? dayMap.get(selDay) : null;

  return (
    <div className="stack">
      <div className="card">
        <div className="row-between" style={{ marginBottom: 8 }}>
          <button type="button" className="sheet-close" aria-label="上个月" onClick={() => shift(-1)}>‹</button>
          <span style={{ fontWeight: 700 }}>{month}</span>
          <button type="button" className="sheet-close" aria-label="下个月" onClick={() => shift(1)}>›</button>
        </div>
        {stats.error && <ErrorBox msg={stats.error} onRetry={stats.reload} />}
        <div className="calendar">
          {['一', '二', '三', '四', '五', '六', '日'].map((d) => <div key={d} className="dow">{d}</div>)}
          {grid.map((d, i) => {
            const info = d ? dayMap.get(d.key) : undefined;
            const has = !!info && (info.mealCount > 0 || info.reviewCount > 0);
            return d ? (
              <button key={i} type="button" className={`day ${selDay === d.key ? 'on' : ''}`} onClick={() => setSelDay(d.key)} aria-label={d.key}>
                {d.n}{has && <span className="pt" />}
              </button>
            ) : <div key={i} className="day blank" />;
          })}
        </div>
        <div className="row tiny muted" style={{ marginTop: 8, gap: 12 }}>
          <span>本月 {stats.data?.calendar.totalMeals ?? 0} 顿</span>
          <span>{stats.data?.calendar.totalReviews ?? 0} 次打卡</span>
          <span>均分 {(stats.data?.calendar.avgRating ?? 0).toFixed(1)}</span>
        </div>
        {selDay && (sel ? <DayDetail day={sel} /> : <p className="tiny muted" style={{ marginTop: 8 }}>这天没吃饭记录</p>)}
      </div>
      <div className="card">
        <div className="seg" style={{ marginBottom: 8 }}>
          <button type="button" className={rank === 'mostOrdered' ? 'on' : ''} onClick={() => setRank('mostOrdered')}>最常点</button>
          <button type="button" className={rank === 'topRated' ? 'on' : ''} onClick={() => setRank('topRated')}>好评榜</button>
          <button type="button" className={rank === 'longTimeNoCook' ? 'on' : ''} onClick={() => setRank('longTimeNoCook')}>久未做</button>
        </div>
        <RankList stats={stats.data} rank={rank} />
      </div>
    </div>
  );
}

function DayDetail({ day }: { day: CalendarDay }) {
  return (
    <div className="stack" style={{ marginTop: 8, gap: 6 }}>
      <div className="small" style={{ fontWeight: 600 }}>{fmtDate(day.date)} 吃了</div>
      <div className="tiny muted">{day.dishes.length ? day.dishes.join('、') : '（无菜品记录）'}</div>
      {day.photos.length > 0 && (
        <div className="photo-grid">{day.photos.map((p) => <DishCover key={p} coverUrl={p} size="100%" style={{ aspectRatio: '1' }} />)}</div>
      )}
    </div>
  );
}

function RankList({ stats, rank }: { stats: DiningStats | null; rank: Rank }) {
  if (!stats) return <div className="skeleton" style={{ height: 60 }} />;
  const list = stats.rankings[rank];
  if (list.length === 0) return <div className="empty">还没有数据</div>;
  return (
    <>
      {list.slice(0, 10).map((d, i) => (
        <div key={d.dishId} className="rank-row">
          <span className={`rank-no ${i < 3 ? 'top' : ''}`}>{i + 1}</span>
          <DishCover coverUrl={d.coverUrl} slotType={d.slotType} size={40} />
          <span className="grow small" style={{ fontWeight: 600 }}>{d.name}</span>
          <span className="tiny muted">
            {'totalQuantity' in d ? `${d.totalQuantity} 份 / ${d.orderTimes} 次` : 'avgRating' in d ? `★ ${d.avgRating.toFixed(1)} · ${d.reviewCount} 评` : d.daysSince === null ? '还没做过' : `${d.daysSince} 天没做`}
          </span>
        </div>
      ))}
    </>
  );
}

function buildGrid(month: string): Array<{ key: string; n: number } | null> {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y!, m! - 1, 1);
  const offset = (first.getDay() + 6) % 7;
  const total = new Date(y!, m!, 0).getDate();
  const out: Array<{ key: string; n: number } | null> = [];
  for (let i = 0; i < offset; i++) out.push(null);
  for (let d = 1; d <= total; d++) out.push({ key: `${month}-${String(d).padStart(2, '0')}`, n: d });
  return out;
}

// ---------------- 🏅 厨神徽章 ----------------
function Badges() {
  const stats = useAsync<DiningStats>(() => api.diningStats(), []);
  const badges = stats.data?.chefBadges ?? [];
  return (
    <div className="stack">
      {stats.error && <ErrorBox msg={stats.error} onRetry={stats.reload} />}
      {stats.data && badges.length === 0 && <div className="empty">还没有大厨掌勺过</div>}
      {badges.map((b) => (
        <div key={b.userId} className="card stack" style={{ gap: 8 }}>
          <div className="row">
            <span style={{ fontSize: 28 }}>🏅</span>
            <div className="grow">
              <div style={{ fontWeight: 700 }}>{b.nickname || '大厨'}<span className="tiny muted"> · {b.currentRole === 'CHEF' ? '当前大厨' : '当前食客'}</span></div>
              <div className="small" style={{ color: 'var(--brand)' }}>{b.title} · Lv.{b.level}</div>
            </div>
          </div>
          <div className="row-between tiny">
            <span>做过 <b>{b.servedOrderCount}</b> 顿</span>
            <span>五星 <b>{b.fiveStarCount}</b> 次</span>
            <span>最长连胜 <b>{b.maxFiveStarStreak}</b></span>
          </div>
          <div className="tiny muted">下一段位：{b.nextMilestoneText || '已是顶点'}</div>
          <div>
            <div className="tiny" style={{ fontWeight: 600, marginBottom: 6 }}>拿手菜</div>
            {b.dishMasteries.length === 0 && b.upcoming.length === 0 && <div className="tiny muted">还没有拿手菜</div>}
            {[...b.dishMasteries.map((d) => ({ name: d.dishName, count: d.count, tier: d.tierLabel, threshold: d.threshold, done: true })), ...b.upcoming.map((d) => ({ name: d.dishName, count: d.count, tier: '', threshold: d.nextThreshold, done: false }))].map((d) => (
              <div key={d.name} className="row" style={{ gap: 8, padding: '4px 0' }}>
                <span className="small ellipsis" style={{ width: 80, fontWeight: 600 }}>{d.name}</span>
                <div className="mastery-bar grow"><div style={{ width: `${Math.min(100, (d.count / d.threshold) * 100)}%` }} /></div>
                <span className="tiny muted" style={{ width: 86, textAlign: 'right' }}>{d.count}/{d.threshold}{d.tier ? ` ${d.tier}` : ''}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
