import { useState } from 'react';
import { api, fmtYuanFromCents, shanghaiTodayKey, shiftMonthKey, type DiningRecord, type DiningRecords } from '../../services/api';
import { useAsync } from '../../lib/hooks';
import { BottomSheet } from '../../components/BottomSheet';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox } from '../Menu';
import { fmtDay } from './RestaurantsView';

interface Props {
  onEdit: (rec: DiningRecord) => void;
  /** 外层记一笔 / 改删记录 / 改删餐厅后 +1，重新拉当月统计与时间轴 */
  refreshKey?: number;
}

const monthLabel = (m: string) => `${m.slice(0, 4)}年${Number(m.slice(5))}月`;

/** 自然日记录视图：自然月切换 + 汇总卡 + 按东八区自然日倒序分组 */
export function RecordsView({ onEdit, refreshKey = 0 }: Props) {
  const [month, setMonth] = useState(shanghaiTodayKey().slice(0, 7));
  const [all, setAll] = useState(false);
  const [del, setDel] = useState<DiningRecord | null>(null);
  const list = useAsync<DiningRecords>(() => api.dining.listRecords({ month: all ? 'ALL' : month }), [month, all, refreshKey]);
  const data = list.data;
  const s = data?.summary;
  const today = data?.todayDateKey ?? shanghaiTodayKey();
  const shift = (n: number) => setMonth(shiftMonthKey(month, n));

  const remove = () => {
    if (!del) return;
    void api.dining.deleteRecord(del.id).then(() => { toast('这顿已删掉', 'ok'); setDel(null); void list.reload(); }).catch(toastError);
  };

  return (
    <div className="stack">
      <div className="row-between" style={{ gap: 6 }}>
        <button type="button" className="btn sm ghost" disabled={all} onClick={() => shift(-1)}>‹</button>
        <span className="small" style={{ fontWeight: 700, minWidth: 96, textAlign: 'center' }}>{all ? '全部' : monthLabel(month)}</span>
        <button type="button" className="btn sm ghost" disabled={all} onClick={() => shift(1)}>›</button>
        <button type="button" className={`btn sm ${all ? '' : 'secondary'}`} onClick={() => setAll(!all)}>{all ? '看本月' : '全部'}</button>
      </div>

      {s && (
        <div className="card row-between" style={{ gap: 8 }}>
          <span className="small">📅 外出 <b className="lead">{s.visitCount}</b> 次 · <b className="lead">{s.restaurantCount}</b> 家店</span>
          {s.recordedCostCount > 0 && <span className="small">已记金额 <b className="lead">¥{fmtYuanFromCents(s.totalCostCents)}</b>（{s.recordedCostCount} 笔）</span>}
        </div>
      )}

      {list.error && <ErrorBox msg={list.error} onRetry={list.reload} />}
      {data && data.days.length === 0 && <div className="empty">{all ? '还没记过外出' : '这个月还没出去吃，去「宝藏餐厅」记一笔'}</div>}
      {data?.days.map((d) => (
        <section key={d.dateKey} className="stack" style={{ gap: 8 }}>
          <h3 className="small" style={{ fontWeight: 700, color: 'var(--brand-deep)' }}>{fmtDay(d.dateKey, today)}</h3>
          {d.records.map((r) => (
            <div key={r.id} className="card stack" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 10 }}>
                {r.photoUrl && <div className="cover" style={{ width: 52, height: 52 }}><img src={r.photoUrl} alt="" loading="lazy" /></div>}
                <div className="grow">
                  <div style={{ fontWeight: 700 }}>{r.restaurantName} <span className="tiny muted">{r.cuisine}{r.area ? ` · ${r.area}` : ''}</span></div>
                  <div className="tiny muted">
                    {r.costCents !== null && <>花了 <b className="lead">¥{fmtYuanFromCents(r.costCents)}</b> · </>}
                    {r.payerName ? `${r.payerName} 买单` : '没记谁买单'}
                  </div>
                </div>
              </div>
              {r.orderedDishes.length > 0 && <div className="chip-wrap">{r.orderedDishes.map((n) => <span key={n} className="chip">{n}</span>)}</div>}
              {r.note && <p className="small">{r.note}</p>}
              <div className="row-between">
                <button type="button" className="btn sm secondary" onClick={() => onEdit(r)}>编辑</button>
                <button type="button" className="btn sm ghost" onClick={() => setDel(r)}>删除</button>
              </div>
            </div>
          ))}
        </section>
      ))}
      <BottomSheet open={!!del} title="删掉这顿记录？" onClose={() => setDel(null)}
        foot={<>
          <button type="button" className="btn secondary grow" onClick={() => setDel(null)}>再想想</button>
          <button type="button" className="btn danger grow" onClick={remove}>确认删除</button>
        </>}>
        {del && <p className="small">{del.visitDate} · {del.restaurantName}</p>}
      </BottomSheet>
    </div>
  );
}
