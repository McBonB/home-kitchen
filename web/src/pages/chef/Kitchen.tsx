import { useState } from 'react';
import { api, SLOT_LABEL, paymentEmoji, PAYMENT_LABEL, type MenuV2, type MenuCategory, type MenuDish } from '../../services/api';
import { useAsync, useLock } from '../../lib/hooks';
import { navigate } from '../../lib/router';
import { BottomSheet } from '../../components/BottomSheet';
import { DishCover } from '../../components/DishCover';
import { useEnterPreview } from '../../components/AdminLayout';
import { ConfirmSheet } from './common';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead } from '../Menu';

type Sale = 'all' | 'on' | 'off';
const ALL = 'all';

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
  const [sale, setSale] = useState<Sale>('all');
  const [catId, setCatId] = useState<string>(ALL);
  const [q, setQ] = useState('');
  const [catEdit, setCatEdit] = useState<{ open: boolean; cat: MenuCategory | null }>({ open: false, cat: null });
  const [delCat, setDelCat] = useState<MenuCategory | null>(null);
  const [delDish, setDelDish] = useState<MenuDish | null>(null);
  const [busy, run] = useLock();
  const [switchBusy, toDiner] = useEnterPreview();
  const data = menu.data;
  const all = data?.dishes ?? [];
  const categories = data?.categories ?? [];
  const countBy = new Map(categories.map((c) => [c.id, all.filter((d) => d.categoryId === c.id).length] as const));
  const catSlot = new Map(categories.map((c) => [c.id, c.slotType] as const));
  // 选中的分类被删掉后自动回到「全部」，别让右栏一直空着
  const curCat = catId !== ALL && categories.some((c) => c.id === catId) ? catId : ALL;
  const kw = q.trim().toLowerCase();
  const dishes = all.filter((d) => (sale === 'all' || (sale === 'on') === d.isActive) && (curCat === ALL || d.categoryId === curCat) && (!kw || d.name.toLowerCase().includes(kw)));
  const reload = () => void menu.reload();
  const toggle = (d: MenuDish) => run(async () => {
    try { await api.updateDish(d.id, { isActive: !d.isActive }); toast(d.isActive ? `「${d.name}」已下架` : `「${d.name}」上架啦`, 'ok'); reload(); }
    catch (e) { toastError(e); }
  });
  const hardDelete = () => run(async () => {
    if (!delDish) return;
    const target = delDish;
    try { await api.hardDeleteDish(target.id); toast(`「${target.name}」已彻底删除`, 'ok'); setDelDish(null); reload(); }
    catch (e) { toastError(e); }
  });
  const edit = (d: MenuDish) => navigate(`/chef/dish-edit?id=${d.id}`);
  const closeCat = () => setCatEdit({ open: false, cat: null });
  const active = all.filter((d) => d.isActive).length;

  return (
    <>
      <PageHead title="菜单与菜谱" sub={data?.kitchen.name} right={<button type="button" className="btn sm admin-only-desktop" onClick={() => navigate('/chef/dish-edit')}>＋ 新增菜品</button>} />
      <div className="admin-content stack">
        <div className="admin-stats" aria-label="菜品统计">
          <div className="admin-stat"><b>{data ? all.length : '…'}</b><span>总菜品</span></div>
          <div className="admin-stat"><b>{data ? active : '…'}</b><span>在售</span></div>
          <div className="admin-stat"><b>{data ? all.length - active : '…'}</b><span>已下架</span></div>
          <div className="admin-stat"><b>{data ? categories.length : '…'}</b><span>分类数</span></div>
        </div>

        {/* 手机端：侧边栏没有，快捷入口留在这里（桌面走左侧栏） */}
        <div className="quick-grid admin-only-mobile">
          <button type="button" className="quick" onClick={() => navigate('/chef/dish-edit')}><span>＋</span>新增菜品</button>
          <button type="button" className="quick" onClick={() => navigate('/chef/ingredients')}><span>🥬</span>原材料字典</button>
          <button type="button" className="quick" onClick={() => navigate('/chef/rewards')}><span>🎁</span>奖励商店</button>
          <button type="button" className="quick" onClick={() => navigate('/chef/settings')}><span>⚙️</span>小馆设置</button>
          <button type="button" className="quick" onClick={() => navigate('/dining')}><span>🍜</span>出去吃</button>
          <button type="button" className="quick" disabled={switchBusy} onClick={toDiner}><span>👁</span>预览食客端</button>
        </div>

        <div className="admin-menu-grid">
          {/* 左栏：分类筛选 + 管理 */}
          <section className="card stack admin-menu-cats" style={{ gap: 4 }} aria-label="分类">
            <div className="row-between"><span style={{ fontWeight: 700 }}>分类</span><button type="button" className="btn sm secondary" onClick={() => setCatEdit({ open: true, cat: null })}>＋ 新增分类</button></div>
            <button type="button" className={`admin-cat-row ${curCat === ALL ? 'on' : ''}`} aria-pressed={curCat === ALL} onClick={() => setCatId(ALL)}>
              <span className="grow">全部菜品 <span className="cnt">{all.length}</span></span>
            </button>
            {data && categories.length === 0 && <div className="tiny muted">还没有分类</div>}
            {categories.map((c) => {
              const n = countBy.get(c.id) ?? 0;
              return (
                <div key={c.id} className={`admin-cat-row ${curCat === c.id ? 'on' : ''}`}>
                  <button type="button" className="grow row" style={{ gap: 0, textAlign: 'left', minHeight: 34 }} aria-pressed={curCat === c.id} onClick={() => setCatId(c.id)}>
                    <span className="ellipsis">{c.name}<span className="cnt">{n}</span></span>
                  </button>
                  <span className="ops">
                    <button type="button" className="btn sm ghost" onClick={() => setCatEdit({ open: true, cat: c })}>改名</button>
                    <button type="button" className="btn sm danger" disabled={busy || n > 0} title={n > 0 ? '先移走这个分类下的菜' : ''} onClick={() => setDelCat(c)}>删除</button>
                  </span>
                </div>
              );
            })}
          </section>

          {/* 右栏：搜索 + 在售状态 + 菜品列表 */}
          <div className="admin-menu-list">
            <div className="admin-menu-tools">
              <input className="input" type="search" placeholder="搜菜名" aria-label="搜菜名" value={q} onChange={(e) => setQ(e.target.value)} />
              <div className="seg" role="group" aria-label="售卖状态">
                <button type="button" className={sale === 'all' ? 'on' : ''} onClick={() => setSale('all')}>全部</button>
                <button type="button" className={sale === 'on' ? 'on' : ''} onClick={() => setSale('on')}>在售</button>
                <button type="button" className={sale === 'off' ? 'on' : ''} onClick={() => setSale('off')}>已下架</button>
              </div>
            </div>
            {menu.error && <ErrorBox msg={menu.error} onRetry={menu.reload} />}
            {data && dishes.length === 0 && (
              <div className="empty">
                {kw || curCat !== ALL ? '没有符合条件的菜' : sale === 'on' ? '还没有在售的菜，点「新增菜品」' : sale === 'off' ? '没有下架的菜' : '还没有菜，点「新增菜品」'}
              </div>
            )}
            {dishes.map((d) => (
              <div key={d.id} className="card admin-dish list-row" role="button" tabIndex={0} aria-label={`编辑 ${d.name}`} onClick={() => edit(d)} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter') edit(d); }}>
                <DishCover coverUrl={d.coverUrl} slotType={catSlot.get(d.categoryId)} size={64} />
                <div className="grow">
                  <div className="row" style={{ gap: 6 }}>
                    <span className="ellipsis" style={{ fontWeight: 700 }}>{d.name}</span>
                    <span className={`badge ${d.isActive ? 'ok' : 'gray'}`}>{d.isActive ? '在售' : '已下架'}</span>
                  </div>
                  <div className="meta tiny muted">
                    <span className="badge">{categories.find((c) => c.id === d.categoryId)?.name ?? '未分类'}</span>
                    <span>⏱ {d.cookMinutes} 分钟</span>
                    <span>{paymentEmoji(d.defaultPaymentType)}{d.defaultPrice} {PAYMENT_LABEL[d.defaultPaymentType]}</span>
                    <span>🥬 {d.ingredientCount}</span>
                    <span>📝 {d.stepCount} 步</span>
                  </div>
                </div>
                <div className="ops">
                  <button type="button" className="btn sm ghost" onClick={(e) => { e.stopPropagation(); edit(d); }}>编辑</button>
                  <button type="button" className={`btn sm ${d.isActive ? 'ghost' : ''}`} disabled={busy} onClick={(e) => { e.stopPropagation(); toggle(d); }}>{d.isActive ? '下架' : '上架'}</button>
                  <button type="button" className="btn sm danger" disabled={busy} onClick={(e) => { e.stopPropagation(); setDelDish(d); }}>彻底删除</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <CategorySheet key={catEdit.open ? catEdit.cat?.id ?? 'new' : 'closed'} cat={catEdit.open ? catEdit.cat : undefined} categories={categories} onClose={closeCat} onDone={() => { closeCat(); reload(); }} />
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
      <ConfirmSheet open={!!delDish} title="彻底删除这道菜？" danger confirmText="彻底删除" busy={busy} onClose={() => setDelDish(null)} onConfirm={hardDelete}>
        {delDish && <p className="small">将删除「{delDish.name}」及其配料与菜谱。<b>无历史订单的菜品将彻底删除，无法恢复；有订单请使用下架。</b></p>}
      </ConfirmSheet>
    </>
  );
}
