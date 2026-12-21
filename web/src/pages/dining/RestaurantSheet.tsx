import { useRef, useState } from 'react';
import { api, type Restaurant, type RestaurantDish, type RestaurantDishInput, type RestaurantInput } from '../../services/api';
import { useLock } from '../../lib/hooks';
import { BottomSheet } from '../../components/BottomSheet';
import { toast, toastError } from '../../components/Toast';
import { PhotoPicker } from './common';

export const CUISINE_PRESETS = ['川菜', '湘菜', '粤菜', '江浙菜', '火锅', '烧烤', '日料', '韩餐', '西餐', '面馆', '小吃', '咖啡', '其他'];
export const YUAN_MAX = 10_000_000;

/** 弹层里可编辑的一道招牌菜（没 id = 新加的） */
type DraftDish = { id?: string; name: string; isMustOrder: boolean; price: string; note: string; gone: boolean };
const toDraft = (d: RestaurantDish): DraftDish => ({ id: d.id, name: d.name, isMustOrder: d.isMustOrder, price: d.priceYuan === null ? '' : String(d.priceYuan), note: d.note ?? '', gone: false });
const blank = (): DraftDish => ({ name: '', isMustOrder: true, price: '', note: '', gone: false });
const dishInput = (d: DraftDish): RestaurantDishInput => ({ name: d.name.trim(), isMustOrder: d.isMustOrder, priceYuan: d.price.trim() ? Number(d.price) : null, note: d.note.trim() || null });

function same(a: DraftDish, b: RestaurantDish): boolean {
  return a.name.trim() === b.name && a.isMustOrder === b.isMustOrder && (a.price.trim() ? Number(a.price) : null) === b.priceYuan && (a.note.trim() || null) === (b.note ?? null);
}

/** 记餐厅 / 编辑餐厅：同一弹层里增删改招牌菜。新建一次性带 dishes[]；已有店逐道调增改删接口。 */
export function RestaurantSheet({ restaurant, onClose, onDone }: { restaurant: Restaurant | null; onClose: () => void; onDone: () => void }) {
  const editing = restaurant !== null;
  const [name, setName] = useState(restaurant?.name ?? '');
  const [cuisine, setCuisine] = useState(restaurant?.cuisine ?? '');
  const [area, setArea] = useState(restaurant?.area ?? '');
  const [avg, setAvg] = useState(restaurant?.avgPriceYuan === null || restaurant?.avgPriceYuan === undefined ? '' : String(restaurant.avgPriceYuan));
  const [rating, setRating] = useState(restaurant?.rating ?? 5);
  const [fav, setFav] = useState(restaurant?.isFavorite ?? false);
  const [note, setNote] = useState(restaurant?.note ?? '');
  const [cover, setCover] = useState(restaurant?.coverUrl ?? '');
  const [dishes, setDishes] = useState<DraftDish[]>(() => restaurant?.dishes.map(toDraft) ?? []);
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, run] = useLock();
  const fileRef = useRef<HTMLInputElement>(null);

  const patch = (i: number, p: Partial<DraftDish>) => setDishes((ds) => ds.map((d, k) => (k === i ? { ...d, ...p } : d)));
  const validDishes = dishes.filter((d) => d.name.trim() && !d.gone);
  const dupDish = new Set(validDishes.map((d) => d.name.trim().toLowerCase())).size !== validDishes.length;
  const avgN = avg.trim() ? Number(avg) : null;
  const bad = !name.trim() || !cuisine.trim() || (avgN !== null && (!Number.isInteger(avgN) || avgN < 0 || avgN > YUAN_MAX)) || dupDish;

  const save = () => run(async () => {
    const base: RestaurantInput = { name: name.trim(), cuisine: cuisine.trim(), area: area.trim() || null, avgPriceYuan: avgN, rating, isFavorite: fav, note: note.trim() || null, coverUrl: cover || null };
    try {
      if (!restaurant) {
        await api.dining.createRestaurant({ ...base, dishes: validDishes.map(dishInput) });
      } else {
        await api.dining.updateRestaurant(restaurant.id, base);
        const orig = new Map(restaurant.dishes.map((d) => [d.id, d] as const));
        for (const d of validDishes) {
          const o = d.id ? orig.get(d.id) : undefined;
          if (o && same(d, o)) continue;
          if (o) await api.dining.updateDish(o.id, dishInput(d));
          else await api.dining.createDish(restaurant.id, dishInput(d));
        }
        for (const o of restaurant.dishes) if (!validDishes.some((d) => d.id === o.id)) await api.dining.deleteDish(o.id);
      }
      toast(editing ? '餐厅改好了' : '餐厅记好了', 'ok');
      onDone();
    } catch (e) { toastError(e); }
  });

  const remove = () => run(async () => {
    if (!restaurant) return;
    try { await api.dining.deleteRestaurant(restaurant.id); toast('餐厅已删除', 'ok'); onDone(); }
    catch (e) { toastError(e); }
  });

  return (
    <>
    <BottomSheet open title={editing ? '编辑餐厅' : '＋ 记餐厅'} onClose={onClose}
      foot={<>
        {editing && <button type="button" className="btn danger" disabled={busy} onClick={() => setConfirmDel(true)}>删除</button>}
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || bad} onClick={save}>{busy ? '保存中…' : '保存'}</button>
      </>}>
      <div className="stack">
        <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
          <div className="cover" style={{ width: 72, height: 72 }}>
            {cover ? <img src={cover} alt="" /> : <span style={{ display: 'flex', width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center', fontSize: 28 }}>🏪</span>}
          </div>
          <div className="grow stack" style={{ gap: 8 }}>
            <div className="field"><label htmlFor="r-name">店名 *</label><input id="r-name" className="input" maxLength={50} value={name} onChange={(e) => setName(e.target.value)} placeholder="平时最爱去的那家" /></div>
            <PhotoPicker onFile={fileRef} onUrl={setCover} label={cover ? '换封面' : '传封面'} />
          </div>
        </div>
        <div className="field"><label htmlFor="r-cuisine">菜系 *</label>
          <input id="r-cuisine" className="input" maxLength={50} value={cuisine} onChange={(e) => setCuisine(e.target.value)} list="cuisine-presets" placeholder="点下面的标签或自己填" />
          <datalist id="cuisine-presets">{CUISINE_PRESETS.map((c) => <option key={c} value={c} />)}</datalist>
          <div className="chip-row">{CUISINE_PRESETS.map((c) => <button key={c} type="button" className={`chip ${cuisine === c ? 'on' : ''}`} onClick={() => setCuisine(c)}>{c}</button>)}</div>
        </div>
        <div className="row" style={{ gap: 10 }}>
          <div className="field grow"><label htmlFor="r-area">商圈</label><input id="r-area" className="input" maxLength={50} value={area} onChange={(e) => setArea(e.target.value)} placeholder="选填" /></div>
          <div className="field" style={{ width: 120 }}><label htmlFor="r-avg">人均（元）</label><input id="r-avg" className="input" inputMode="numeric" value={avg} onChange={(e) => setAvg(e.target.value)} placeholder="选填" /></div>
        </div>
        <div className="row-between">
          <span className="small" style={{ fontWeight: 600 }}>星级</span>
          <span className="row" style={{ gap: 2 }}>{[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" className={`star ${n <= rating ? 'on' : ''}`} style={{ fontSize: 24 }} aria-label={`${n} 星`} onClick={() => setRating(n)}>★</button>)}</span>
        </div>
        <label className="switch"><span>⭐ 最爱</span><input type="checkbox" checked={fav} onChange={(e) => setFav(e.target.checked)} /></label>
        <div className="field"><label htmlFor="r-note">备注</label><textarea id="r-note" className="textarea" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="排队情况、停车、必点原因…（选填）" /></div>

        <div className="section-title"><span>招牌菜</span><button type="button" className="btn sm secondary" onClick={() => setDishes((ds) => [...ds, blank()])}>＋ 加一道</button></div>
        {dishes.length === 0 && <div className="tiny muted">还没记招牌菜。记下招牌菜，以后点菜名就能反筛出这家。</div>}
        {dishes.map((d, i) => d.gone ? null : (
          <div key={d.id ?? `new-${i}`} className="dish-edit">
            <div className="row" style={{ gap: 6 }}>
              <input className="input grow" maxLength={50} value={d.name} onChange={(e) => patch(i, { name: e.target.value })} placeholder="菜名" aria-label="招牌菜名" />
              <input className="input" style={{ width: 88 }} inputMode="numeric" value={d.price} onChange={(e) => patch(i, { price: e.target.value })} placeholder="参考价" aria-label="参考价" />
              <button type="button" className="sheet-close" aria-label="删掉这道菜" onClick={() => setDishes((ds) => ds.map((x, k) => (k === i ? { ...x, gone: true } : x)))}>✕</button>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className={`chip ${d.isMustOrder ? 'on' : ''}`} onClick={() => patch(i, { isMustOrder: !d.isMustOrder })}>{d.isMustOrder ? '★ 必点' : '可点'}</button>
              <input className="input grow" maxLength={200} value={d.note} onChange={(e) => patch(i, { note: e.target.value })} placeholder="一句话点评（选填）" aria-label="招牌菜点评" />
            </div>
          </div>
        ))}
        {dupDish && <div className="tiny debt">有两道招牌菜名字一样，留一道就好。</div>}
      </div>
    </BottomSheet>
      <BottomSheet open={confirmDel} title="删除这家餐厅？" onClose={() => setConfirmDel(false)}
        foot={<>
          <button type="button" className="btn secondary grow" onClick={() => setConfirmDel(false)}>再想想</button>
          <button type="button" className="btn danger grow" disabled={busy} onClick={remove}>{busy ? '删除中…' : '确认删除'}</button>
        </>}>
        <p className="small">「{restaurant?.name}」的招牌菜和外出记录会一起删掉，找不回来。</p>
      </BottomSheet>
    </>
  );
}
