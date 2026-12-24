import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, SLOT_LABEL, PAYMENT_LABEL, paymentEmoji, isPaymentType, type DishDetail, type Ingredient, type MenuCategory, type Wish, type PaymentType } from '../../services/api';
import { useApp } from '../../lib/app-context';
import { useAsync, useLock } from '../../lib/hooks';
import { navigate, useQuery } from '../../lib/router';
import { BottomSheet } from '../../components/BottomSheet';
import { DishCover } from '../../components/DishCover';
import { IngredientBadge } from '../../components/IngredientBadge';
import { ConfirmSheet, PhotoViewer, Uploader } from './common';
import { toast, toastError } from '../../components/Toast';
import { ErrorBox, PageHead, Stepper } from '../Menu';

type IngLine = { ingredientId: string; quantity: number; isOptional: boolean };
type StepLine = { instruction: string; imageUrl: string | null };
interface Form { name: string; categoryId: string; coverUrl: string | null; cookMinutes: number; defaultPaymentType: PaymentType; defaultPrice: number; tasteOptions: string[]; isActive: boolean; ingredients: IngLine[]; steps: StepLine[] }
const EMPTY: Form = { name: '', categoryId: '', coverUrl: null, cookMinutes: 20, defaultPaymentType: 'HUG', defaultPrice: 1, tasteOptions: [], isActive: true, ingredients: [], steps: [] };
const fromDish = (d: DishDetail): Form => ({
  name: d.name, categoryId: d.categoryId, coverUrl: d.coverUrl, cookMinutes: d.cookMinutes, defaultPaymentType: d.defaultPaymentType as PaymentType, defaultPrice: d.defaultPrice,
  tasteOptions: d.tasteOptions, isActive: d.isActive,
  ingredients: d.ingredients.map((i) => ({ ingredientId: i.ingredientId, quantity: i.quantity, isOptional: i.isOptional })),
  steps: d.steps.map((s) => ({ instruction: s.instruction, imageUrl: s.imageUrl })),
});

/** 配料选择器：搜索 + 数量 + 可选开关 */
function IngredientPicker({ open, all, chosen, onToggle, onClose, onQty, onOptional }: {
  open: boolean; all: Ingredient[]; chosen: IngLine[];
  onToggle: (ing: Ingredient) => void; onQty: (id: string, q: number) => void; onOptional: (id: string, v: boolean) => void; onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const list = all.filter((i) => !q || i.name.includes(q) || i.storageZone.toLowerCase().includes(q.toLowerCase()));
  return (
    <BottomSheet open={open} title="选配料" onClose={onClose} foot={<button type="button" className="btn grow" onClick={onClose}>好了（{chosen.length} 样）</button>}>
      <input className="input" placeholder="搜食材名" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 8 }} />
      {all.length === 0 && <div className="tiny muted">食材字典是空的，先去「原材料字典」加几样。</div>}
      {list.map((i) => {
        const line = chosen.find((c) => c.ingredientId === i.id);
        return (
          <div key={i.id} className="stack" style={{ gap: 6, padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
            <button type="button" className="row-between" style={{ width: '100%', textAlign: 'left' }} onClick={() => onToggle(i)}>
              <span className="row" style={{ gap: 8 }}>
                <IngredientBadge imageUrl={i.imageUrl} iconKey={i.iconKey} storageZone={i.storageZone} />
                <span className="small" style={{ fontWeight: 600 }}>{i.name}</span>
              </span>
              <input type="checkbox" aria-label={`选用 ${i.name}`} checked={!!line} readOnly />
            </button>
            {line && (
              <div className="row-between" style={{ paddingLeft: 4 }}>
                <Stepper value={line.quantity} min={0.5} max={9999} step={0.5} onChange={(n) => onQty(i.id, n)} />
                <label className="switch small" style={{ padding: 0 }}><span>可选</span><input type="checkbox" checked={line.isOptional} onChange={(e) => onOptional(i.id, e.target.checked)} /></label>
              </div>
            )}
          </div>
        );
      })}
    </BottomSheet>
  );
}

/** 许愿回写没成时把已建菜品 id 记到 localStorage：关掉标签页重开同一 ?wishId= 再点保存也复用这道菜，不重复新建；回写成功即清掉 */
const wishDishKey = (wishId: string) => `hk:wish-dish:${wishId}`;
const storageGet = (k: string): string => { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } };
const storageSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 隐私模式等存不进去：退回只靠内存记 */ } };
const storageDel = (k: string) => { try { localStorage.removeItem(k); } catch { /* 同上 */ } };
const readSavedWishDish = (wishId: string) => (wishId ? storageGet(wishDishKey(wishId)) : '');
const writeSavedWishDish = (wishId: string, dishId: string) => storageSet(wishDishKey(wishId), dishId);
const clearSavedWishDish = (wishId: string) => storageDel(wishDishKey(wishId));

export function ChefDishEditPage() {
  const q = useQuery();
  const id = q.id ?? '';
  const wishId = q.wishId ?? '';
  const { me } = useApp();
  const cats = useAsync(() => api.categories(), []);
  const ings = useAsync(() => api.ingredients(), []);
  const [savedDishId, setSavedDishId] = useState(() => readSavedWishDish(wishId));
  /** 编辑已有菜 / 恢复许愿已建菜：都要先把菜品读回来填表；读回之前不许保存（否则空表单会把菜谱覆盖掉） */
  const targetDishId = id || savedDishId;
  const dish = useAsync<DishDetail | null>(() => {
    if (!targetDishId) return Promise.resolve(null);
    return api.dish(targetDishId).catch((e: unknown) => {
      // 缓存的那道菜已被删：丢缓存，回到普通的新建许愿预填
      if (e instanceof ApiError && e.status === 404 && savedDishId) { clearSavedWishDish(wishId); setSavedDishId(''); return null; }
      throw e;
    });
  }, [targetDishId]);
  /** 表单是否被用户改过：回填 / 新建成功后为 false；只有 false 时「保存」才只重试回写 */
  const [dirty, setDirty] = useState(false);
  const wish = useAsync<Wish | null>(() => (wishId ? api.wishes.list('OPEN').then((w) => w.items.find((x) => x.id === wishId) ?? null) : Promise.resolve(null)), [wishId]);
  const [form, setForm] = useState<Form>(EMPTY);
  const [picker, setPicker] = useState(false);
  const [taste, setTaste] = useState('');
  const [viewer, setViewer] = useState<string | null>(null);
  const [wishFail, setWishFail] = useState('');
  const [delOpen, setDelOpen] = useState(false);
  const [busy, run] = useLock();
  const categories = (cats.data?.items ?? []) as MenuCategory[];
  const allIngs = ings.data?.items ?? [];

  useEffect(() => {
    if (dish.data) { setForm(fromDish(dish.data)); setDirty(false); }
  }, [dish.data]);
  useEffect(() => {
    const w = wish.data;
    if (!w || id || savedDishId) return;
    // 许愿预填：菜名 / 参考图 / 悬赏方式与数量；分类取第一个
    setForm((f) => ({ ...f, name: f.name || w.dishName, coverUrl: f.coverUrl ?? w.referenceImageUrl, defaultPaymentType: f.defaultPaymentType === 'HUG' && isPaymentType(w.bountyPaymentType) ? w.bountyPaymentType : f.defaultPaymentType, defaultPrice: f.defaultPrice === 1 ? w.bountyAmount : f.defaultPrice }));
  }, [wish.data, id, savedDishId]);
  useEffect(() => { if (categories.length && !form.categoryId) setForm((f) => ({ ...f, categoryId: categories[0]!.id })); }, [categories, form.categoryId]);
  const set = (patch: Partial<Form>) => { setDirty(true); setForm((f) => ({ ...f, ...patch })); };
  const dishReady = !targetDishId || dish.data?.id === targetDishId;
  const cannotSave = busy || !dishReady;
  const ingName = (iid: string) => allIngs.find((i) => i.id === iid)?.name ?? '食材';
  const ingOf = (iid: string) => allIngs.find((i) => i.id === iid);

  const toggleIng = (i: Ingredient) => set({ ingredients: form.ingredients.some((c) => c.ingredientId === i.id) ? form.ingredients.filter((c) => c.ingredientId !== i.id) : [...form.ingredients, { ingredientId: i.id, quantity: 1, isOptional: false }] });
  const save = () => run(async () => {
    try {
      if (!dishReady) { toast(dish.error ? '菜品没读出来，先重试' : '菜品还在读取，稍等一下', 'err'); return; }
      const payload = {
        name: form.name.trim(), categoryId: form.categoryId, coverUrl: form.coverUrl, cookMinutes: form.cookMinutes, defaultPaymentType: form.defaultPaymentType, defaultPrice: form.defaultPrice,
        tasteOptions: form.tasteOptions, isActive: form.isActive,
        ingredients: form.ingredients.map((c) => ({ ingredientId: c.ingredientId, quantity: c.quantity, isOptional: c.isOptional })),
        steps: form.steps.filter((s) => s.instruction.trim()).map((s) => ({ instruction: s.instruction.trim(), imageUrl: s.imageUrl })),
      };
      if (!payload.name) { toast('先给菜起个名', 'err'); return; }
      if (!payload.categoryId) { toast('先建一个分类', 'err'); return; }
      if (wishId && !id) {
        // 接招许愿：菜品建好（或上次已建好并读回）后回写许愿。回写失败保留提示并记下菜品 id，绝不覆盖成成功、也绝不重复建菜
        const reused = !!savedDishId;
        const saved = reused
          ? (dirty ? { id: savedDishId, name: (await api.updateDish(savedDishId, payload)).name } : { id: savedDishId, name: payload.name }) // 没改过：表单就是读回来的菜谱，只重试回写
          : await api.createDish(payload);
        setSavedDishId(saved.id);
        writeSavedWishDish(wishId, saved.id);
        setDirty(false);
        setWishFail('');
        try {
          await api.wishes.resolve(wishId, { action: 'ACCEPTED', convertedDishId: saved.id });
        } catch (e) {
          setWishFail(`菜品已保存，但许愿回写失败：${e instanceof Error ? e.message : String(e)}。再点一次「保存」会只重试回写，不会重复建菜。`);
          toast('菜品已保存，许愿回写失败', 'err', 3500);
          return;
        }
        clearSavedWishDish(wishId);
        setSavedDishId('');
        toast(`「${saved.name}」建好并接招成功`, 'ok');
        navigate('/chef/kitchen', true);
        return;
      }
      const saved = id ? await api.updateDish(id, payload) : await api.createDish(payload);
      toast(id ? '菜品已更新' : `「${saved.name}」建好了`, 'ok');
      if (!id) navigate(`/chef/dish-edit?id=${saved.id}`, true);
    } catch (e) { toastError(e); }
  });

  /** 彻底删除（仅编辑已有菜）：有历史订单 / 打卡后端 409，原因由 toast 原样带出 */
  const hardDelete = () => run(async () => {
    try { await api.hardDeleteDish(id); toast(`「${form.name}」已彻底删除`, 'ok'); navigate('/chef/kitchen', true); }
    catch (e) { toastError(e); }
  });

  const w = wish.data;
  return (
    <>
      <div className="admin-content stack">
      <PageHead title={id ? '编辑菜品' : '新增菜品'} sub={w ? `接招许愿：${w.dishName} · 悬赏 ${paymentEmoji(w.bountyPaymentType)}${w.bountyAmount}` : '菜谱写清楚，谁掌勺都不慌'} back="/chef/kitchen" right={<button type="button" className="btn sm" disabled={cannotSave} onClick={save}>{busy ? '保存中…' : '保存'}</button>} />
        {wishFail && <div className="error-box" role="alert">{wishFail}</div>}
        {wishId && !id && savedDishId && dishReady && <div className="card small" role="status" style={{ background: 'var(--brand-softer)' }}>↩️ 已恢复上次为该许愿建好的菜品，直接点保存可继续完成许愿回写，不会重复建菜或覆盖菜谱。</div>}
        {dish.error && <ErrorBox msg={dish.error} onRetry={dish.reload} />}
        {cats.error && <ErrorBox msg={cats.error} onRetry={cats.reload} />}
        {w?.note && <div className="card small" style={{ background: 'var(--brand-softer)' }}>📝 许愿备注：{w.note}</div>}
        {categories.length === 0 && cats.data && <div className="error-box">还没有分类，先去「厨房」新增一个分类。</div>}

        <div className="admin-edit-grid">
        <div className="admin-edit-col">
        <div className="card stack" style={{ gap: 12 }}>
          <Uploader onDone={(url) => set({ coverUrl: url })} capture="environment">
            {(pick, uploading) => (
              <button type="button" className="row" style={{ gap: 12, width: '100%', textAlign: 'left' }} onClick={pick}>
                <DishCover coverUrl={form.coverUrl} size={84} />
                <span className="small muted">{uploading ? '上传中…' : form.coverUrl ? '点我换封面' : '拍照 / 选图做封面'}</span>
              </button>
            )}
          </Uploader>
          <div className="field"><label htmlFor="d-name">菜名</label><input id="d-name" className="input" maxLength={40} value={form.name} onChange={(e) => set({ name: e.target.value })} /></div>
          <div className="field"><label htmlFor="d-cat">分类</label>
            <select id="d-cat" className="select" value={form.categoryId} onChange={(e) => set({ categoryId: e.target.value })}>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}（{SLOT_LABEL[c.slotType] ?? c.slotType}）</option>)}
            </select>
          </div>
          <div className="field"><label htmlFor="d-min">耗时（分钟）</label><input id="d-min" className="input" type="number" inputMode="numeric" min={1} max={600} value={form.cookMinutes} onChange={(e) => set({ cookMinutes: Math.max(1, Math.min(600, Math.floor(Number(e.target.value) || 1))) })} /></div>
          <div className="field"><label>默认支付</label>
            <div className="chip-row">
              {(me.allowedPaymentTypes.filter(isPaymentType) as PaymentType[]).map((t) => <button key={t} type="button" className={`chip ${form.defaultPaymentType === t ? 'on' : ''}`} onClick={() => set({ defaultPaymentType: t })}>{paymentEmoji(t)}{PAYMENT_LABEL[t]}</button>)}
            </div>
          </div>
          <div className="row-between"><span className="small" style={{ fontWeight: 600 }}>标价（{PAYMENT_LABEL[form.defaultPaymentType]}）</span><Stepper value={form.defaultPrice} min={0} max={999} onChange={(n) => set({ defaultPrice: n })} /></div>
          <div className="field"><label htmlFor="d-taste">口味标签（回车添加，最多 8 个）</label>
            <div className="chip-row" style={{ marginBottom: 6 }}>
              {form.tasteOptions.map((t) => <button key={t} type="button" className="chip on" onClick={() => set({ tasteOptions: form.tasteOptions.filter((x) => x !== t) })}>{t} ✕</button>)}
            </div>
            <input id="d-taste" className="input" maxLength={10} value={taste} placeholder="如：微辣 / 少盐" onChange={(e) => setTaste(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const t = taste.trim(); if (t && form.tasteOptions.length < 8 && !form.tasteOptions.includes(t)) set({ tasteOptions: [...form.tasteOptions, t] }); setTaste(''); } }} />
          </div>
          <label className="switch"><span>在售</span><input type="checkbox" checked={form.isActive} onChange={(e) => set({ isActive: e.target.checked })} /></label>
        </div>
        </div>

        <div className="admin-edit-col">
        <section className="card stack" style={{ gap: 8 }}>
          <div className="row-between"><span style={{ fontWeight: 700 }}>配料</span><button type="button" className="btn sm secondary" onClick={() => setPicker(true)}>＋ 选配料</button></div>
          {form.ingredients.length === 0 && <div className="tiny muted">还没选配料（不选也能保存）</div>}
          {form.ingredients.map((c) => (
            <div key={c.ingredientId} className="row" style={{ gap: 8 }}>
              <IngredientBadge imageUrl={ingOf(c.ingredientId)?.imageUrl} iconKey={ingOf(c.ingredientId)?.iconKey} storageZone={ingOf(c.ingredientId)?.storageZone} />
              <span className="small grow">{ingName(c.ingredientId)}{c.isOptional && <span className="tiny muted"> · 可选</span>}</span>
              <Stepper value={c.quantity} min={0.5} max={9999} step={0.5} onChange={(n) => set({ ingredients: form.ingredients.map((x) => x.ingredientId === c.ingredientId ? { ...x, quantity: n } : x) })} />
              <button type="button" className="btn sm ghost" onClick={() => toggleIng(ingOf(c.ingredientId)!)}>移除</button>
            </div>
          ))}
        </section>

        <section className="card stack" style={{ gap: 10 }}>
          <div className="row-between"><span style={{ fontWeight: 700 }}>分步菜谱</span><button type="button" className="btn sm secondary" onClick={() => set({ steps: [...form.steps, { instruction: '', imageUrl: null }] })}>＋ 加一步</button></div>
          {form.steps.length === 0 && <div className="tiny muted">还没有步骤</div>}
          {form.steps.map((s, i) => (
            <div key={i} className="stack" style={{ gap: 6, padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
              <div className="row-between">
                <span className="small" style={{ fontWeight: 700 }}>第 {i + 1} 步</span>
                <span className="row" style={{ gap: 2 }}>
                  <button type="button" className="btn sm ghost" aria-label="上移" disabled={i === 0} onClick={() => set({ steps: form.steps.flatMap((x, j) => j === i - 1 ? [form.steps[j + 1]!, x] : j === i ? [] : [x]) })}>↑</button>
                  <button type="button" className="btn sm ghost" aria-label="下移" disabled={i === form.steps.length - 1} onClick={() => set({ steps: form.steps.flatMap((x, j) => j === i ? [form.steps[j + 1]!, x] : j === i + 1 ? [] : [x]) })}>↓</button>
                  <button type="button" className="btn sm danger" onClick={() => set({ steps: form.steps.filter((_, j) => j !== i) })}>删</button>
                </span>
              </div>
              <textarea className="textarea" maxLength={1000} placeholder="这一步怎么做" value={s.instruction} onChange={(e) => set({ steps: form.steps.map((x, j) => j === i ? { ...x, instruction: e.target.value } : x) })} />
              <StepPhoto s={s} onImg={(url) => set({ steps: form.steps.map((x, j) => j === i ? { ...x, imageUrl: url || null } : x) })} onView={setViewer} />
            </div>
          ))}
        </section>
        </div>
        </div>

        <div className="admin-edit-foot">
          <button type="button" className="btn lg" disabled={cannotSave} onClick={save}>{busy ? '保存中…' : '保存菜品'}</button>
          {id && <button type="button" className="btn danger" disabled={busy || !dishReady} onClick={() => setDelOpen(true)}>彻底删除菜品</button>}
        </div>
        </div>

      <ConfirmSheet open={delOpen} title="彻底删除这道菜？" danger confirmText="彻底删除" busy={busy} onClose={() => setDelOpen(false)} onConfirm={hardDelete}>
        <p className="small">将删除「{form.name}」及其配料与菜谱。<b>无历史订单的菜品将彻底删除，无法恢复；有订单请使用下架。</b></p>
      </ConfirmSheet>

      <IngredientPicker open={picker} all={allIngs} chosen={form.ingredients} onClose={() => setPicker(false)}
        onToggle={toggleIng}
        onQty={(iid, n) => set({ ingredients: form.ingredients.map((x) => x.ingredientId === iid ? { ...x, quantity: n } : x) })}
        onOptional={(iid, v) => set({ ingredients: form.ingredients.map((x) => x.ingredientId === iid ? { ...x, isOptional: v } : x) })} />
      <PhotoViewer src={viewer} alt="步骤图" onClose={() => setViewer(null)} />
    </>
  );
}

function StepPhoto({ s, onImg, onView }: { s: StepLine; onImg: (url: string | null) => void; onView: (src: string) => void }): ReactNode {
  return (
    <Uploader onDone={onImg} capture="environment">
      {(pick, uploading) => (
        <div className="row" style={{ gap: 8 }}>
          {s.imageUrl
            ? <button type="button" onClick={() => onView(s.imageUrl!)} aria-label="看步骤图"><DishCover coverUrl={s.imageUrl} size={64} /></button>
            : <button type="button" className="cover" style={{ width: 64, height: 64, color: 'var(--text-3)', fontSize: 22 }} onClick={pick} aria-label="拍照">📷</button>}
          <div className="stack" style={{ gap: 4 }}>
            <button type="button" className="btn sm ghost" disabled={uploading} onClick={pick}>{uploading ? '上传中…' : s.imageUrl ? '换一张' : '拍照 / 选图'}</button>
            {s.imageUrl && <button type="button" className="btn sm danger" onClick={() => onImg(null)}>去掉</button>}
          </div>
        </div>
      )}
    </Uploader>
  );
}
