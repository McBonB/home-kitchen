import { useState } from 'react';
import { api, SLOT_LABEL, paymentEmoji, PAYMENT_LABEL, type MenuV2, type MenuCategory, type MenuDish} from '../../services/api';
import { useAsync, useLock } from '../../lib/hooks';
import { navigate } from '../../lib/router';
import { BottomSheet } from '../../components/BottomSheet';
import { DishCover } from '../../components/DishCover';
import { useSwitchToDiner } from './common';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead } from '../Menu';

/** cat：undefined = 关着；null = 新增；对象 = 改名 */
function CategorySheet({ cat, categories, onClose, onDone }: { cat: MenuCategory | null | undefined; categories: MenuCategory[]; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(cat?.name ?? '');
  const [slot, setSlot] = useState(cat?.slotType ?? 'OTHER');
  const [busy, run] = useLock();
  // 每次打开（换分类 / 取消后再开 / 新增）父级都换 key 让本组件重新挂载，useState 按当前分类重新初始化，新增与改名互不串值
  const submit = () => run(async () => {
    try {
      if (cat) await api.updateCategory(cat.id, { name: name.trim(), slotType: slot });
      else await api.createCategory({ name: name.trim(), slotType: slot, sortOrder: (categories[categories.length - 1]?.sortOrder ?? 0) + 1 });
      toast(cat ? '分类改好了' : '分类加好了', 'ok'); onDone();
    } catch (e) { toastError(e); }
  });
  return (
    <BottomSheet open={cat !== undefined} title={cat ? '分类改名' : '新增分类'} onClose={onClose}
      foot={<>
        <button type="button" className="btn secondary grow" onClick={onClose}>取消</button>
        <button type="button" className="btn grow" disabled={busy || !name.trim()} onClick={submit}>{busy ? '保存中…' : '保存'}</button>
      </>}>
      <div className="stack">
        <div className="field"><label htmlFor="cat-name">分类名</label><input id="cat-name" className="input" maxLength={20} value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field"><label>槽位</label>
          <select className="select" value={slot} onChange={(e) => setSlot(e.target.value)}>
            {Object.entries(SLOT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
      </div>
    </BottomSheet>
  );
}

export function ChefKitchenPage() {
  const menu = useAsync<MenuV2>(() => api.menuWithInactive(), []);
  const [sale, setSale] = useState<'on' | 'off'>('on');
  const [catEdit, setCatEdit] = useState<{ open: boolean; cat: MenuCategory | null }>({ open: false, cat: null });
  const [delCat, setDelCat] = useState<MenuCategory | null>(null);
  const [busy, run] = useLock();
  const [switchBusy, toDiner] = useSwitchToDiner();
  const data = menu.data;
  const dishes = (data?.dishes ?? []).filter((d) => (sale === 'on' ? d.isActive : !d.isActive));
  const countBy = new Map((data?.categories ?? []).map((c) => [c.id, (data?.dishes ?? []).filter((d) => d.categoryId === c.id).length] as const));
  const reload = () => void menu.reload();
  const toggle = (d: MenuDish) => run(async () => {
    try { await api.updateDish(d.id, { isActive: !d.isActive }); toast(d.isActive ? `「${d.name}」已下架` : `「${d.name}」上架啦`, 'ok'); reload(); }
    catch (e) { toastError(e); }
  });
  return (
    <>
      <PageHead title="厨房" sub={data?.kitchen.name} />
      <div className="stack">
        <div className="quick-grid">
          <button type="button" className="quick" onClick={() => navigate('/chef/dish-edit')}><span>＋</span>新增菜品</button>
          <button type="button" className="quick" onClick={() => navigate('/chef/ingredients')}><span>🥬</span>原材料字典</button>
          <button type="button" className="quick" onClick={() => navigate('/chef/rewards')}><span>🎁</span>奖励商店</button>
          <button type="button" className="quick" onClick={() => navigate('/chef/settings')}><span>⚙️</span>小馆设置</button>
          <button type="button" className="quick" onClick={() => navigate('/dining')}><span>🍜</span>出去吃</button>
          <button type="button" className="quick" disabled={switchBusy} onClick={toDiner}><span>😋</span>切回食客视角</button>
        </div>

        <section className="card stack" style={{ gap: 8 }}>
          <div className="row-between"><span style={{ fontWeight: 700 }}>分类</span><button type="button" className="btn sm secondary" onClick={() => setCatEdit({ open: true, cat: null })}>＋ 新增分类</button></div>
          {data && data.categories.length === 0 && <div className="tiny muted">还没有分类</div>}
          {data?.categories.map((c) => {
            const n = countBy.get(c.id) ?? 0;
            return (
              <div key={c.id} className="row-between list-row" style={{ padding: '6px 0' }}>
                <span className="small"><b>{c.name}</b> <span className="tiny muted">{SLOT_LABEL[c.slotType] ?? c.slotType} · {n} 道菜</span></span>
                <span className="row" style={{ gap: 4 }}>
                  <button type="button" className="btn sm ghost" onClick={() => setCatEdit({ open: true, cat: c })}>改名</button>
                  <button type="button" className="btn sm danger" disabled={busy || n > 0} title={n > 0 ? '先移走这个分类下的菜' : ''} onClick={() => setDelCat(c)}>删除</button>
                </span>
              </div>
            );
          })}
        </section>

        <div className="seg">
          <button type="button" className={sale === 'on' ? 'on' : ''} onClick={() => setSale('on')}>在售</button>
          <button type="button" className={sale === 'off' ? 'on' : ''} onClick={() => setSale('off')}>已下架</button>
        </div>
        {menu.error && <ErrorBox msg={menu.error} onRetry={menu.reload} />}
        {data && dishes.length === 0 && <div className="empty">{sale === 'on' ? '还没有在售的菜，点「新增菜品」' : '没有下架的菜'}</div>}
        {dishes.map((d) => (
          <div key={d.id} className="card row" style={{ gap: 12 }} role="button" tabIndex={0} onClick={() => navigate(`/chef/dish-edit?id=${d.id}`)} onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/chef/dish-edit?id=${d.id}`); }}>
            <DishCover coverUrl={d.coverUrl} slotType={data?.categories.find((c) => c.id === d.categoryId)?.slotType} size={64} />
            <div className="grow">
              <div style={{ fontWeight: 700 }}>{d.name}</div>
              <div className="tiny muted">⏱ {d.cookMinutes} 分钟 · {paymentEmoji(d.defaultPaymentType)}{d.defaultPrice} {PAYMENT_LABEL[d.defaultPaymentType]} · 🥬 {d.ingredientCount} · 📝 {d.stepCount} 步</div>
            </div>
            <button type="button" className={`btn sm ${d.isActive ? 'ghost' : ''}`} disabled={busy} onClick={(e) => { e.stopPropagation(); toggle(d); }}>{d.isActive ? '下架' : '上架'}</button>
          </div>
        ))}
      </div>

      <CategorySheet key={catEdit.open ? catEdit.cat?.id ?? 'new' : 'closed'} cat={catEdit.open ? catEdit.cat : undefined} categories={data?.categories ?? []} onClose={() => setCatEdit({ open: false, cat: null })} onDone={() => { setCatEdit({ open: false, cat: null }); reload(); }} />
      <BottomSheet open={!!delCat} title="删除空分类？" onClose={() => setDelCat(null)}
        foot={<>
          <button type="button" className="btn secondary grow" onClick={() => setDelCat(null)}>再想想</button>
          <button type="button" className="btn danger grow" disabled={busy} onClick={() => delCat && run(async () => {
            try { await api.deleteCategory(delCat.id); toast('分类已删除', 'ok'); setDelCat(null); reload(); }
            catch (e) { toastError(e); }
          })}>{busy ? '删除中…' : '确认删除'}</button>
        </>}>
        {delCat && <p className="small">「{delCat.name}」下没有菜才能删。</p>}
      </BottomSheet>
    </>
  );
}
