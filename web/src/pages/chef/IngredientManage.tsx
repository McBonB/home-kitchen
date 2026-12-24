import { useEffect, useState } from 'react';
import { api, zoneLabel, type Ingredient } from '../../services/api';
import { matchIngredientIcon, INGREDIENT_ICONS } from '../../../../shared/ingredient-icons';
import { useAsync, useLock } from '../../lib/hooks';
import { assetUrl } from '../../lib/images';
import { BottomSheet } from '../../components/BottomSheet';
import { IngredientBadge } from '../../components/IngredientBadge';
import { ConfirmSheet, Uploader } from './common';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead, Stepper } from '../Menu';

const ZONES = ['FRIDGE', 'FREEZER', 'PANTRY', 'SEASONING'] as const;
interface Form { name: string; unit: string; iconKey: string | null; imageUrl: string | null; storageZone: string; trackingMode: string; defaultShelfLifeDays: number; expiryWarnDays: number }
const fromIng = (i: Ingredient): Form => ({ name: i.name, unit: i.unit, iconKey: i.iconKey, imageUrl: i.imageUrl, storageZone: i.storageZone, trackingMode: i.trackingMode, defaultShelfLifeDays: i.defaultShelfLifeDays, expiryWarnDays: i.expiryWarnDays });
const EMPTY: Form = { name: '', unit: '份', iconKey: null, imageUrl: null, storageZone: 'FRIDGE', trackingMode: 'BATCH', defaultShelfLifeDays: 7, expiryWarnDays: 2 };

function EditSheet({ ing, onClose, onDone }: { ing: Ingredient | null | 'new'; onClose: () => void; onDone: () => void }) {
  const isNew = ing === 'new';
  const [f, setF] = useState<Form>(EMPTY);
  const [touched, setTouched] = useState(false);
  const [grid, setGrid] = useState(false);
  const [busy, run] = useLock();
  useEffect(() => { setF(ing && ing !== 'new' ? fromIng(ing) : EMPTY); setTouched(false); setGrid(false); }, [ing]);
  const suggested = matchIngredientIcon(f.name);
  const effectiveIcon = f.iconKey ?? (!touched && suggested ? suggested.iconKey : null);
  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }));
  const submit = () => run(async () => {
    try {
      const data = { name: f.name.trim(), unit: f.unit.trim(), iconKey: effectiveIcon, imageUrl: f.imageUrl, storageZone: f.storageZone, trackingMode: f.trackingMode, defaultShelfLifeDays: f.defaultShelfLifeDays, expiryWarnDays: f.expiryWarnDays };
      if (isNew) await api.createIngredient(data); else await api.updateIngredient((ing as Ingredient).id, data);
      toast(isNew ? `「${data.name}」加进字典了` : '食材改好了', 'ok'); onDone();
    } catch (e) { toastError(e); }
  });
  return (
    <BottomSheet open={!!ing} title={isNew ? '新增原材料' : '编辑原材料'} onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || !f.name.trim()} onClick={submit}>{busy ? '保存中…' : '保存'}</button>
      </>}>
      <div className="stack">
        <div className="field"><label htmlFor="i-name">名称</label><input id="i-name" className="input" maxLength={40} value={f.name} onChange={(e) => set({ name: e.target.value })} /></div>
        <div className="row" style={{ gap: 10 }}>
          <IngredientBadge imageUrl={f.imageUrl} iconKey={effectiveIcon} storageZone={f.storageZone} size={48} />
          <div className="grow stack" style={{ gap: 6 }}>
            <button type="button" className="btn sm ghost" onClick={() => { if (!grid && !f.iconKey && suggested) { setTouched(true); set({ iconKey: suggested.iconKey }); } setGrid((g) => !g); }}>{grid ? '收起图标' : `图标：${f.iconKey ? '已选' : suggested ? '自动匹配' : '默认'} · 点我自选`}</button>
            <Uploader onDone={(url) => set({ imageUrl: url || null })}>
              {(pick, uploading) => <button type="button" className="btn sm ghost" disabled={uploading} onClick={pick}>{uploading ? '上传中…' : f.imageUrl ? '换实拍图' : '上传自定义实拍图'}</button>}
            </Uploader>
            {f.imageUrl && <button type="button" className="btn sm danger" onClick={() => set({ imageUrl: null })}>去掉实拍图</button>}
          </div>
        </div>
        {grid && (
          <div className="icon-grid">
            {INGREDIENT_ICONS.map((ic) => (
              <button key={ic.iconKey} type="button" className={`icon-cell ${effectiveIcon === ic.iconKey ? 'on' : ''}`} title={ic.name} onClick={() => { setTouched(true); set({ iconKey: ic.iconKey }); }}>
                <img src={assetUrl(`/assets/ingredients/${ic.iconKey}.svg`)} alt={ic.name} loading="lazy" />
              </button>
            ))}
          </div>
        )}
        <div className="row" style={{ gap: 10 }}>
          <div className="field grow"><label htmlFor="i-unit">单位</label><input id="i-unit" className="input" maxLength={10} value={f.unit} onChange={(e) => set({ unit: e.target.value })} /></div>
          <div className="field grow"><label htmlFor="i-mode">模式</label>
            <select id="i-mode" className="select" value={f.trackingMode} onChange={(e) => set({ trackingMode: e.target.value })}>
              <option value="BATCH">定量（按批次）</option><option value="STATUS">常备调料</option>
            </select>
          </div>
        </div>
        <div className="field"><label>分区</label>
          <div className="chip-row">{ZONES.map((z) => <button key={z} type="button" className={`chip ${f.storageZone === z ? 'on' : ''}`} onClick={() => set({ storageZone: z })}>{zoneLabel(z)}</button>)}</div>
        </div>
        {f.trackingMode === 'BATCH' && (
          <div className="row-between"><span className="small">默认保质期</span><span className="row small" style={{ gap: 6 }}><Stepper value={f.defaultShelfLifeDays} min={0} max={3650} onChange={(n) => set({ defaultShelfLifeDays: n })} /> 天</span></div>
        )}
        <div className="row-between"><span className="small">到期前几天预警</span><span className="row small" style={{ gap: 6 }}><Stepper value={f.expiryWarnDays} min={0} max={365} onChange={(n) => set({ expiryWarnDays: n })} /> 天</span></div>
      </div>
    </BottomSheet>
  );
}

export function ChefIngredientManagePage() {
  const list = useAsync(() => api.ingredients(), []);
  const [q, setQ] = useState('');
  const [zone, setZone] = useState('ALL');
  const [edit, setEdit] = useState<Ingredient | null | 'new'>(null);
  const [del, setDel] = useState<Ingredient | null>(null);
  const [busy, run] = useLock();
  const items = (list.data?.items ?? []).filter((i) => (zone === 'ALL' || i.storageZone === zone) && (!q || i.name.includes(q)));
  return (
    <>
      <PageHead title="🥬 原材料字典" sub="食材叫什么、放哪、能放多久" back="/chef/kitchen" right={<button type="button" className="btn sm" onClick={() => setEdit('new')}>＋ 新增</button>} />
      <div className="stack">
        <input className="input" type="search" aria-label="搜食材名" placeholder="搜食材名" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="chip-row">
          <button type="button" className={`chip ${zone === 'ALL' ? 'on' : ''}`} onClick={() => setZone('ALL')}>全部</button>
          {ZONES.map((z) => <button key={z} type="button" className={`chip ${zone === z ? 'on' : ''}`} onClick={() => setZone(z)}>{zoneLabel(z)}</button>)}
        </div>
        {list.error && <ErrorBox msg={list.error} onRetry={list.reload} />}
        {list.data && items.length === 0 && <div className="empty">没有这样的食材</div>}
        <div className="admin-ing-grid">
        {items.map((i) => (
          <div key={i.id} className="card row list-row admin-ing-card" role="button" tabIndex={0} aria-label={`编辑 ${i.name}`}
            style={{ gap: 10, width: '100%', textAlign: 'left', padding: 12, cursor: 'pointer' }}
            onClick={() => setEdit(i)} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEdit(i); } }}>
            <IngredientBadge imageUrl={i.imageUrl} iconKey={i.iconKey} storageZone={i.storageZone} size={40} />
            <div className="grow">
              <div className="small" style={{ fontWeight: 700 }}>{i.name}</div>
              <div className="tiny muted">{zoneLabel(i.storageZone)} · {i.trackingMode === 'BATCH' ? `定量 · 默认 ${i.defaultShelfLifeDays} 天` : '常备调料'} · {i.dishCount} 道菜在用</div>
            </div>
            <button type="button" className="btn sm danger" disabled={busy} onClick={(e) => { e.stopPropagation(); setDel(i); }}>删除</button>
          </div>
        ))}
        </div>
      </div>
      <EditSheet ing={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); void list.reload(); }} />
      <ConfirmSheet open={!!del} title="删除这样食材？" danger confirmText="删除" busy={busy} onClose={() => setDel(null)}
        onConfirm={() => run(async () => {
          if (!del) return;
          const target = del;
          try { await api.deleteIngredient(target.id); toast(`「${target.name}」已删除`, 'ok'); setDel(null); void list.reload(); }
          catch (e) { toastError(e); }
        })}>
        {del && <p className="small">将把「{del.name}」从食材字典删除。仍被菜谱、库存或买菜清单使用时不能删，后端会提示原因。</p>}
      </ConfirmSheet>
    </>
  );
}
