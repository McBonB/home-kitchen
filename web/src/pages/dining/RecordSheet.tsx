import { useMemo, useRef, useState } from 'react';
import { api, parseYuanInput, shanghaiTodayKey, type DiningRecord, type KitchenMemberView, type RecordInput, type Restaurant, type RestaurantList } from '../../services/api';
import { useAsync, useLock } from '../../lib/hooks';
import { useApp } from '../../lib/app-context';
import { BottomSheet } from '../../components/BottomSheet';
import { toast, toastError } from '../../components/Toast';
import { PhotoPicker } from './common';

interface Props {
  /** 预选的餐厅（从店卡 / 随机结果进来）；补录时可不传 */
  restaurant?: Restaurant;
  record?: DiningRecord | null;
  onClose: () => void;
  onDone: () => void;
}

/** 拆「番茄、鸡蛋,牛肉」这类手填串 */
export function splitExtraNames(raw: string): string[] {
  return raw.split(/[,，、;；\n]+/).map((s) => s.trim()).filter(Boolean);
}

/** 记一笔吃了 / 补录 / 编辑：自然日、点过的招牌菜、选填金额、买单人、点评、实拍图 */
export function RecordSheet({ restaurant, record, onClose, onDone }: Props) {
  const [rid, setRid] = useState(record?.restaurantId ?? restaurant?.id ?? '');
  const [visitDate, setVisitDate] = useState(record?.visitDate ?? shanghaiTodayKey());
  const [picked, setPicked] = useState<string[]>(record?.orderedDishes ?? []);
  const [extra, setExtra] = useState('');
  const [cost, setCost] = useState(record?.costCents === null || record?.costCents === undefined ? '' : String(record.costCents / 100));
  const [payer, setPayer] = useState(record?.payerUserId ?? '');
  const [note, setNote] = useState(record?.note ?? '');
  const [photo, setPhoto] = useState(record?.photoUrl ?? '');
  const [busy, run] = useLock();
  const fileRef = useRef<HTMLInputElement>(null);
  const all = useAsync<RestaurantList>(() => api.dining.listRestaurants(), []);
  // 成员列表 /kitchen/members 只有大厨能拉（后端 requireRole CHEF）；食客不请求，买单人一栏收起
  const { me } = useApp();
  const chef = me.currentRole === 'CHEF';
  const members = useAsync<{ items: KitchenMemberView[] }>(() => (chef ? api.kitchenMembers() : Promise.resolve({ items: [] })), [chef]);
  const current = useMemo(() => all.data?.restaurants.find((r) => r.id === rid) ?? null, [all.data, rid]);

  const todayKey = shanghaiTodayKey();
  /** 原生 max 只让 validity 为 false，手填明天照样能提交，这里显式拦 */
  const isFutureDate = Boolean(visitDate && visitDate > todayKey);
  const costYuan = parseYuanInput(cost);
  const names = [...picked, ...splitExtraNames(extra)];
  const bad = !rid || !visitDate || isFutureDate || costYuan === undefined || names.length > 50;
  const toggle = (n: string) => setPicked((ps) => (ps.includes(n) ? ps.filter((x) => x !== n) : [...ps, n]));

  const submit = () => run(async () => {
    if (visitDate > todayKey) { toast('不能记录未来的外出日期', 'err'); return; }
    const body: RecordInput = { restaurantId: rid, visitDate, orderedDishes: names, costYuan, payerUserId: payer || null, note: note.trim() || null, photoUrl: photo || null };
    try {
      if (record) await api.dining.updateRecord(record.id, body);
      else await api.dining.createRecord(body);
      toast(record ? '记录改好了' : '记下这一顿啦', 'ok');
      onDone();
    } catch (e) { toastError(e); }
  });

  return (
    <BottomSheet open title={record ? '编辑这顿' : '🍽️ 记一笔吃了'} onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || bad} onClick={submit}>{busy ? '保存中…' : '记下'}</button>
      </>}>
      <div className="stack">
        <div className="field"><label htmlFor="v-rest">哪家店 *</label>
          <select id="v-rest" className="select" value={rid} onChange={(e) => { setRid(e.target.value); setPicked([]); }}>
            <option value="">选一家</option>
            {all.data?.restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}{r.area ? ` · ${r.area}` : ''}</option>)}
          </select>
          {all.data && all.data.restaurants.length === 0 && <div className="tiny muted">还没记过餐厅，先去「＋ 记餐厅」。</div>}
        </div>
        <div className="field"><label htmlFor="v-date">哪天吃的（按自然日）</label><input id="v-date" className="input" type="date" max={todayKey} value={visitDate} onChange={(e) => setVisitDate(e.target.value)} />
          {isFutureDate && <div className="tiny debt">不能选择未来日期，最多选到今天</div>}</div>
        {current && current.dishes.length > 0 && (
          <div className="field"><label>点了哪些招牌菜</label>
            <div className="chip-wrap">{current.dishes.map((d) => (
              <button key={d.id} type="button" className={`chip ${picked.includes(d.name) ? 'on' : ''}`} onClick={() => toggle(d.name)}>{d.isMustOrder ? '★ ' : ''}{d.name}{d.priceYuan !== null ? ` ¥${d.priceYuan}` : ''}</button>
            ))}</div>
          </div>
        )}
        <div className="field"><label htmlFor="v-extra">别的菜（选填，多个用「、」隔开）</label><input id="v-extra" className="input" maxLength={200} value={extra} onChange={(e) => setExtra(e.target.value)} /></div>
        <div className="row" style={{ gap: 10 }}>
          <div className="field grow"><label htmlFor="v-cost">花了多少（元，选填）</label><input id="v-cost" className="input" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="不填也行" /></div>
          {chef && <div className="field" style={{ width: 130 }}><label htmlFor="v-payer">谁买单</label>
            <select id="v-payer" className="select" value={payer} onChange={(e) => setPayer(e.target.value)}>
              <option value="">不记</option>
              {members.data?.items.map((m) => <option key={m.userId} value={m.userId}>{m.nickname ?? '小馆成员'}</option>)}
            </select>
          </div>}
        </div>
        {costYuan === undefined && <div className="tiny debt">金额写非负数字就好，最多两位小数，不超过 {10_000_000} 元。</div>}
        <div className="field"><label htmlFor="v-note">一句点评</label><textarea id="v-note" className="textarea" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="好吃 / 排队久 / 下次还来…" /></div>
        <div className="row" style={{ gap: 10 }}>
          {photo && <div className="cover" style={{ width: 56, height: 56 }}><img src={photo} alt="" /></div>}
          <PhotoPicker onFile={fileRef} onUrl={setPhoto} label={photo ? '换一张' : '实拍图'} />
        </div>
      </div>
    </BottomSheet>
  );
}
