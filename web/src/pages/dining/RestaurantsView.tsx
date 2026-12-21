import { useEffect, useMemo, useState } from 'react';
import { api, shanghaiDayDiff, shanghaiTodayKey, type Restaurant, type RestaurantList, type RestaurantListQuery } from '../../services/api';
import { useAsync } from '../../lib/hooks';
import { ErrorBox } from '../Menu';
import { STARS } from './common';
import { CUISINE_ICONS } from './cuisine';

interface Props {
  onEdit: (r: Restaurant | null) => void;
  onRecord: (r: Restaurant) => void;
  /** 外层记一笔 / 改店后 +1，重新拉列表 */
  refreshKey?: number;
}

/** 输入防抖：停下 300ms 才算数 */
function useDebounced<T>(v: T, ms = 300): T {
  const [d, setD] = useState(v);
  useEffect(() => { const t = window.setTimeout(() => setD(v), ms); return () => window.clearTimeout(t); }, [v, ms]);
  return d;
}

/** 宝藏餐厅视图：搜索 / 热门招牌菜反筛 / 菜系 / 最爱 / 随机挑一家 / 店卡 */
export function RestaurantsView({ onEdit, onRecord, refreshKey = 0 }: Props) {
  const [q, setQ] = useState('');
  const [dish, setDish] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [favOnly, setFavOnly] = useState(false);
  const [lucky, setLucky] = useState<Restaurant | null>(null);
  const dq = useDebounced(q.trim());
  const query: RestaurantListQuery = useMemo(() => ({ ...(dq ? { q: dq } : {}), ...(dish ? { dish } : {}), ...(cuisine ? { cuisine } : {}), ...(favOnly ? { favoriteOnly: '1' as const } : {}) }), [dq, dish, cuisine, favOnly]);
  const list = useAsync<RestaurantList>(() => api.dining.listRestaurants(query), [dq, dish, cuisine, favOnly, refreshKey]);
  const data = list.data;
  const filtering = !!(dq || dish || cuisine || favOnly);
  const hitIds = useMemo(() => new Set(data?.restaurants.flatMap((r) => r.matchedDishes.map((d) => d.id)) ?? []), [data]);
  const pick = data && data.restaurants.length > 0 ? data.restaurants[Math.floor(Math.random() * data.restaurants.length)]! : null;

  return (
    <div className="stack">
      <div className="row" style={{ gap: 6 }}>
        <input className="input grow" maxLength={50} value={q} placeholder="搜招牌菜 / 店名 / 商圈" aria-label="搜索餐厅或招牌菜" onChange={(e) => { setQ(e.target.value); setDish(''); setLucky(null); }} />
        {(q || dish || cuisine || favOnly) && <button type="button" className="btn sm secondary" onClick={() => { setQ(''); setDish(''); setCuisine(''); setFavOnly(false); setLucky(null); }}>清空</button>}
      </div>

      {data && data.popularDishes.length > 0 && (
        <div className="hscroll chips-scroll">
          <button type="button" className={`chip ${dish === '' ? 'on' : ''}`} onClick={() => setDish('')}>全部</button>
          {data.popularDishes.map((p) => (
            <button key={p.name} type="button" className={`chip ${dish === p.name ? 'on' : ''}`} title={`${p.restaurantCount} 家店有这道`} onClick={() => { setDish(dish === p.name ? '' : p.name); setQ(''); setLucky(null); }}>
              {p.name}<span className="tiny" style={{ marginLeft: 3, opacity: 0.7 }}>{p.restaurantCount}</span>
            </button>
          ))}
        </div>
      )}

      <div className="row-between" style={{ gap: 8 }}>
        <div className="chip-row grow" style={{ padding: 0 }}>
          {data && data.cuisines.length > 0 && data.cuisines.map((c) => (
            <button key={c} type="button" className={`chip ${cuisine === c ? 'on' : ''}`} onClick={() => { setCuisine(cuisine === c ? '' : c); setLucky(null); }}>{CUISINE_ICONS[c] ?? '🍽️'} {c}</button>
          ))}
        </div>
        <button type="button" className={`chip ${favOnly ? 'on' : ''}`} onClick={() => { setFavOnly(!favOnly); setLucky(null); }}>⭐ 只看最爱</button>
        <button type="button" className="btn sm secondary" disabled={!pick} onClick={() => pick && setLucky(pick)}>🎲 随机挑一家</button>
      </div>

      {filtering && data && <div className="tiny muted">命中 {data.restaurants.length} 家{dish ? `有「${dish}」` : ''}</div>}

      {lucky && (
        <div className="card lucky-card stack" style={{ gap: 8 }}>
          <div className="row-between">
            <span className="tiny" style={{ fontWeight: 700, color: 'var(--brand-deep)' }}>🎲 就这家吧</span>
            <button type="button" className="sheet-close" aria-label="收起" onClick={() => setLucky(null)}>✕</button>
          </div>
          <div style={{ fontSize: 17, fontWeight: 800 }}>{lucky.name} <span className="muted small">{lucky.cuisine}</span></div>
          {lucky.dishes.length > 0 && <div className="tiny muted">必点：{lucky.dishes.filter((d) => d.isMustOrder).map((d) => d.name).join('、') || lucky.dishes.map((d) => d.name).join('、')}</div>}
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn grow" onClick={() => onRecord(lucky)}>🍽️ 记一笔吃了</button>
            <button type="button" className="btn secondary grow" disabled={!pick} onClick={() => pick && setLucky(pick)}>再摇一次</button>
          </div>
        </div>
      )}

      {list.error && <ErrorBox msg={list.error} onRetry={list.reload} />}
      {data && data.restaurants.length === 0 && (
        <div className="empty">{data.popularDishes.length === 0 ? '还没记餐厅，点右上角「＋ 记餐厅」开始' : '这个筛选下没有店，换个词试试'}</div>
      )}
      {data?.restaurants.map((r) => (
        <div key={r.id} className="card stack" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 10 }}>
            {r.coverUrl
              ? <div className="cover" style={{ width: 56, height: 56 }}><img src={r.coverUrl} alt="" loading="lazy" /></div>
              : <div className="cover" style={{ width: 56, height: 56, fontSize: 26, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{CUISINE_ICONS[r.cuisine] ?? '🏪'}</div>}
            <div className="grow">
              <div style={{ fontWeight: 700 }}>{r.isFavorite && <span style={{ color: '#f59e0b' }}>⭐ </span>}{r.name}</div>
              <div className="tiny muted"><span style={{ color: '#f59e0b' }}>{STARS(r.rating)}</span> · {r.cuisine}{r.area ? ` · ${r.area}` : ''}{r.avgPriceYuan !== null ? ` · 人均 ¥${r.avgPriceYuan}` : ''}</div>
            </div>
          </div>
          {r.dishes.length > 0 && (
            <div className="chip-wrap">
              {r.dishes.map((d) => (
                <span key={d.id} className={`chip ${hitIds.has(d.id) ? 'hit' : d.isMustOrder ? 'must' : ''}`}>{d.isMustOrder ? '★ ' : ''}{d.name}{d.priceYuan !== null ? ` ¥${d.priceYuan}` : ''}</span>
              ))}
            </div>
          )}
          <div className="row-between" style={{ gap: 8 }}>
            <span className="tiny muted">{r.visitCount > 0 ? `去过 ${r.visitCount} 次${r.lastVisitDate ? ` · 最近 ${fmtDay(r.lastVisitDate)}` : ''}` : '还没去过'}</span>
            <span className="row" style={{ gap: 6 }}>
              <button type="button" className="btn sm secondary" onClick={() => onEdit(r)}>编辑 / 管招牌菜</button>
              <button type="button" className="btn sm" onClick={() => onRecord(r)}>🍽️ 记一笔吃了</button>
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

/** 自然日在页面上的叫法：今天 / 昨天 / 明天，其余原样 */
export function fmtDay(key: string, today: string = shanghaiTodayKey()): string {
  const d = shanghaiDayDiff(today, key);
  const tag = d === 0 ? '今天' : d === -1 ? '昨天' : d === 1 ? '明天' : '';
  return tag ? `${key}（${tag}）` : key;
}
