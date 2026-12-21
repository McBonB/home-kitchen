import { useState } from 'react';
import type { DiningRecord, Restaurant } from '../services/api';
import { useApp } from '../lib/app-context';
import { FridgeAlertBanner } from '../components/FridgeAlertBanner';
import { PageHead } from './Menu';
import { RecordSheet } from './dining/RecordSheet';
import { RecordsView } from './dining/RecordsView';
import { RestaurantSheet } from './dining/RestaurantSheet';
import { RestaurantsView } from './dining/RestaurantsView';

type View = 'restaurants' | 'records';

/**
 * 「出去吃」：宝藏餐厅 + 自然日记录，食客与大厨共享同一页。
 * 大厨进这页不带底部 TabBar，顶部返回键回 /chef/kitchen（身份不变）。
 */
export function DiningOutPage() {
  const { me } = useApp();
  const chef = me.currentRole === 'CHEF';
  const [view, setView] = useState<View>('restaurants');
  /** 记一笔 / 改店后让店卡列表重拉（去过次数、招牌菜） */
  const [refreshKey, setRefreshKey] = useState(0);
  /** 自然日记录视图的月统计 / 时间轴重拉信号：记一笔、改删记录、改删餐厅后 +1 */
  const [recordsVersion, setRecordsVersion] = useState(0);
  const done = () => {
    setRestSheet({ open: false, restaurant: null }); setRecSheet({ open: false, record: null });
    setRefreshKey((k) => k + 1); setRecordsVersion((v) => v + 1);
  };
  const [restSheet, setRestSheet] = useState<{ open: boolean; restaurant: Restaurant | null }>({ open: false, restaurant: null });
  const [recSheet, setRecSheet] = useState<{ open: boolean; restaurant?: Restaurant; record: DiningRecord | null }>({ open: false, record: null });

  return (
    <>
      <PageHead title="🍜 出去吃" sub={view === 'restaurants' ? '记下最爱的店和招牌菜，按菜找店' : '按自然日记，哪天吃了啥'}
        back={chef ? '/chef/kitchen' : undefined}
        right={<button type="button" className="btn sm" onClick={() => (view === 'restaurants' ? setRestSheet({ open: true, restaurant: null }) : setRecSheet({ open: true, record: null }))}>{view === 'restaurants' ? '＋ 记餐厅' : '＋ 补录一笔'}</button>} />
      <div className="stack">
        <FridgeAlertBanner mode="full" />
        <div className="seg">
          <button type="button" className={view === 'restaurants' ? 'on' : ''} onClick={() => setView('restaurants')}>🏪 宝藏餐厅</button>
          <button type="button" className={view === 'records' ? 'on' : ''} onClick={() => setView('records')}>📅 自然日记录</button>
        </div>
        {view === 'restaurants'
          ? <RestaurantsView refreshKey={refreshKey} onEdit={(r) => setRestSheet({ open: true, restaurant: r })} onRecord={(r) => setRecSheet({ open: true, restaurant: r, record: null })} />
          : <RecordsView refreshKey={recordsVersion} onEdit={(rec) => setRecSheet({ open: true, record: rec })} />}
      </div>

      {restSheet.open && (
        <RestaurantSheet key={restSheet.restaurant?.id ?? 'new'} restaurant={restSheet.restaurant}
          onClose={() => setRestSheet({ open: false, restaurant: null })}
          onDone={done} />
      )}
      {recSheet.open && (
        <RecordSheet key={recSheet.record?.id ?? recSheet.restaurant?.id ?? 'new'} restaurant={recSheet.restaurant} record={recSheet.record}
          onClose={() => setRecSheet({ open: false, record: null })}
          onDone={done} />
      )}
    </>
  );
}
