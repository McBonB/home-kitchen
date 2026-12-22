/**
 * mp-21 小程序「2.1 纯工具」合规后的页面守卫：
 *  1. 真跑 scripts/check-mp-compliance.mjs，10 项门禁必须退出 0（CI 里删页面 / 漏闭合 / 残留 Emoji 都会被这里拦）。
 *  2. mp-23 回归：仓库页用 <ingredient-badge> 画图标、订单详情 onShow 自动拉详情不卡「加载中」、fmtBillRemark 英文枚举转中文。
 *  3. 保留页面的关键行为没被合规改造误伤：厨房一键上架 / 下架、我的页切大厨按钮只有 1 个且没有改昵称弹窗、登录页没有接口地址框。
 * 页面用变量路径动态 import（TS 不跟进类型，避免把 miniprogram/ 拉进 server 的 tsc 范围）。
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = { menuWithInactive: vi.fn(), deactivateDish: vi.fn(), updateDish: vi.fn(), switchRole: vi.fn(), switchToChef: vi.fn(), chefViewV2: vi.fn() };
vi.mock('../../miniprogram/services/api', () => ({
  ApiError: class ApiError extends Error {},
  api: { menuWithInactive: calls.menuWithInactive, deactivateDish: calls.deactivateDish, updateDish: calls.updateDish, switchRole: calls.switchRole },
  v104: { switchToChef: calls.switchToChef },
  v2: { chefViewV2: calls.chefViewV2 },
  resolveMediaUrl: (u: string | null) => (u ? `https://xiaofan.store/api/v1/media/${u}` : ''),
  ORDER_STATUS_LABEL: { PENDING: '待接单', COOKING: '烹饪中', SERVED: '已开饭', CANCELLED: '已取消' },
  PAYMENT_LABEL: { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '哄睡' },
  setRole: vi.fn(),
  setToken: vi.fn(),
  goRoleHome: vi.fn(),
}));

const MP = (p: string) => resolve(__dirname, '../../miniprogram', p);
let pageOptions: any;
let showToast: ReturnType<typeof vi.fn>;

function installWx() {
  showToast = vi.fn();
  (globalThis as any).wx = { showToast, navigateTo: vi.fn(), getStorageSync: () => undefined, setNavigationBarTitle: vi.fn() };
  (globalThis as any).Page = (opts: any) => { pageOptions = opts; };
}
async function loadPage(rel: string) {
  vi.resetModules(); // 同一条用例里多次加载同一页面：每次都重新执行 Page()
  installWx();
  pageOptions = undefined;
  const path = `../../miniprogram/${rel}`;
  await import(path);
  if (!pageOptions) throw new Error(`页面没注册 Page：${rel}`);
  const page: any = { ...pageOptions, data: JSON.parse(JSON.stringify(pageOptions.data ?? {})) };
  page.setData = function (this: any, p: Record<string, unknown>) { Object.assign(this.data, p); };
  // 页面方法按微信语义用页面实例当 this 调用
  for (const [k, v] of Object.entries(page)) if (typeof v === 'function') page[k] = (v as Function).bind(page);
  return page;
}

beforeEach(() => { vi.resetModules(); installWx(); vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); });

describe('mp-21 合规门禁', () => {
  it('node scripts/check-mp-compliance.mjs 真跑：10 项全过、退出 0', () => {
    const r = spawnSync(process.execPath, [resolve(__dirname, '../../scripts/check-mp-compliance.mjs')], { encoding: 'utf8', cwd: resolve(__dirname, '../..') });
    const out = `${r.stdout}${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).toContain('10/10 项全部通过');
    expect(out.match(/^✓ /gm)?.length).toBe(10);
    expect(out).not.toMatch(/^✗ /m);
  });
});

/**
 * 负向守卫：在 os.tmpdir() 的隔离沙箱里复制门禁脚本与 miniprogram/（不碰工作树），
 * 注入反例后真跑门禁，必须退出 1 且只有对应那 1 项打 ✗（证明是这一项拦的，不是别处误伤）。
 */
describe('mp-21 合规门禁负向守卫（隔离沙箱）', () => {
  let box: string;
  const ITEM = {
    media: '✗ 0 处媒体采集 / 上传 API',
    input: '✗ <input> 只允许独立 password 属性',
    route: '✗ 路由完整：app.json pages / tabBar.list / usingComponents',
  };
  function runGate() {
    const r = spawnSync(process.execPath, [resolve(box, 'scripts/check-mp-compliance.mjs')], { encoding: 'utf8', cwd: box });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  }
  function expectOnly(out: string, item: string, hit: string) {
    const failed = out.split('\n').filter((l) => l.startsWith('✗'));
    expect(failed, out).toEqual([expect.stringContaining(item)]);
    expect(out, out).toContain(hit);
    expect(out).toContain('[check-mp-compliance] 1/10 项不通过');
  }
  beforeEach(() => {
    const repo = resolve(__dirname, '../..');
    box = mkdtempSync(join(tmpdir(), 'mp-gate-'));
    cpSync(resolve(repo, 'scripts/check-mp-compliance.mjs'), resolve(box, 'scripts/check-mp-compliance.mjs'), { recursive: true });
    cpSync(resolve(repo, 'miniprogram'), resolve(box, 'miniprogram'), { recursive: true, filter: (src) => !/(^|[\\/])node_modules([\\/]|$)/.test(src) });
  });
  afterEach(() => { rmSync(box, { recursive: true, force: true }); });

  it('沙箱原样真跑：10/10 退出 0（反例失败不是因为副本本身坏了）', () => {
    const { status, out } = runGate();
    expect(out).toContain('10/10 项全部通过');
    expect(status).toBe(0);
  });

  it('F1：<input type="text" placeholder="password" /> / name="password" / password="false" 都被第 5 项拦住', () => {
    const f = resolve(box, 'miniprogram/pages/diner/mine/index.wxml');
    for (const tag of ['<input type="text" placeholder="password" />', '<input type="text" name="password" />', '<input type="text" password="false" />', '<input type="text" password="{{false}}" />']) {
      const original = readFileSync(f, 'utf8');
      writeFileSync(f, `${original}\n${tag}\n`);
      const { status, out } = runGate();
      expect(status, `${tag}\n${out}`).toBe(1);
      expectOnly(out, ITEM.input, tag.slice(0, 20));
    }
  });

  it('F2：新增 miniprogram/utils/leak.js 写 wx.uploadFile 被第 1 项拦住（.js 也要扫）', () => {
    const dir = resolve(box, 'miniprogram/utils');
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, 'leak.js'), "wx.uploadFile({ url: '', filePath: '', name: 'f' });\n");
    const { status, out } = runGate();
    expect(status, out).toBe(1);
    expectOnly(out, ITEM.media, 'utils/leak.js:1');
  });

  it('F3：usingComponents 指向不存在的相对路径 / ../ 越界，被第 9 项拦住', () => {
    const f = resolve(box, 'miniprogram/pages/chef/kitchen/index.json');
    const original = JSON.parse(readFileSync(f, 'utf8'));
    for (const ghost of ['../../components/nonexistent/index', '../../../../../etc/passwd']) {
      writeFileSync(f, JSON.stringify({ ...original, usingComponents: { ...original.usingComponents, ghost } }, null, 2));
      const { status, out } = runGate();
      expect(status, `${ghost}\n${out}`).toBe(1);
      expectOnly(out, ITEM.route, `组件 ghost → ${ghost}`);
    }
  });
});

describe('mp-23 仓库图标 / 订单详情加载 / 备注中文化', () => {
  it('chef/warehouse：注册 ingredient-badge 并渲染 2 处（食材卡 88 + 日志 64），不再有首字占位 thumb-ph', () => {
    const json = JSON.parse(readFileSync(MP('pages/chef/warehouse/index.json'), 'utf8'));
    expect(json.usingComponents['ingredient-badge']).toBe('/components/ingredient-badge/index');
    const wxml = readFileSync(MP('pages/chef/warehouse/index.wxml'), 'utf8');
    expect(wxml.match(/<ingredient-badge\b/g)?.length).toBe(2);
    expect(wxml).toContain('icon-key="{{it.iconKey || \'\'}}" storage-zone="{{it.storageZone || \'PANTRY\'}}" size="88"');
    expect(wxml).toContain('icon-key="{{item.ingredient.iconKey || \'\'}}" storage-zone="{{item.ingredient.storageZone || \'PANTRY\'}}" size="64"');
    expect(wxml).not.toMatch(/thumb-ph/);
    expect(readFileSync(MP('pages/chef/warehouse/index.ts'), 'utf8')).not.toMatch(/initial:/);
  });

  it('chef/order-detail：onLoad 收 id → onShow 自动调 v2.chefViewV2 并结束 loading；缺 id 立刻收起「加载中」，不发请求', async () => {
    const view = {
      order: { id: 'o1', status: 'COOKING', statusLabel: 'x', dinerNickname: '小饭', note: null, mealType: 'DINNER', createdAt: '2026-12-18T04:00:00.000Z', inventoryDeducted: false },
      items: [{ id: 'i1', dishId: 'd1', dishNameSnapshot: '番茄炒蛋', quantity: 1, tasteTags: null, itemNote: null, coverUrl: null, slotType: 'MEAT', steps: null, ingredients: null }],
      ingredientSummary: { availableIngredients: [], missingIngredients: [] },
      bills: [{ id: 'b1', paymentType: 'KISS', amount: 3, status: 'PENDING', remark: '下单折算：1 SLEEP × 1 → 3 KISS', creditorChefNickname: '我' }],
      plannedConsumptions: [],
    };
    let release!: (v: unknown) => void;
    calls.chefViewV2.mockImplementation(() => new Promise((r) => { release = r; }));
    const page = await loadPage('pages/chef/order-detail/index');
    page.onLoad({ id: 'o1' });
    expect(page.data.loading).toBe(true); // 只 onLoad 不 onShow 时不自己发请求
    expect(calls.chefViewV2).not.toHaveBeenCalled();
    page.onShow();
    expect(calls.chefViewV2).toHaveBeenCalledWith('o1');
    expect(page.data.loading).toBe(true); // 回包前仍在加载
    release(view);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(page.data.loading).toBe(false);
    expect(page.data.order).toMatchObject({ id: 'o1', dinerNickname: '小饭' });
    expect(page.data.items[0]).toMatchObject({ tasteText: '', ingredientLines: [] }); // tasteTags / ingredients 缺失有 ?? [] 兜底
    expect(page.data.items[0].steps).toEqual([]);
    expect(page.data.bills[0].remark).toBe('下单折算：1 哄睡 × 1 → 3 亲吻');
    // 缺 id：不卡死、不发请求
    const bare = await loadPage('pages/chef/order-detail/index');
    bare.onLoad({});
    bare.onShow();
    expect(bare.data.loading).toBe(false);
    await bare.refresh();
    expect(bare.data.loading).toBe(false);
    expect(calls.chefViewV2).toHaveBeenCalledTimes(1);
    // onLoad 带 URL 编码的 id 会解码
    const enc = await loadPage('pages/chef/order-detail/index');
    enc.onLoad({ id: 'o%202' });
    expect(enc.data.id).toBe('o 2');
  });

  it('fmtBillRemark：英文货币枚举词转中文，空值返回空串，不改其他英文', async () => {
    const fmt = await import('../../miniprogram/services/fmt');
    expect(fmt.fmtBillRemark('下单折算：1 SLEEP × 1 → 3 KISS')).toBe('下单折算：1 哄睡 × 1 → 3 亲吻');
    expect(fmt.fmtBillRemark('3 HUG → 1 KISS；COIN 2')).toBe('3 拥抱 → 1 亲吻；金币 2');
    expect(fmt.fmtBillRemark('SLEEPY hugger')).toBe('SLEEPY hugger'); // 只换整词
    expect(fmt.fmtBillRemark(null)).toBe('');
    expect(fmt.fmtBillRemark(undefined)).toBe('');
    expect(fmt.fmtBillRemark('')).toBe('');
    expect(fmt.BILL_STATUS_LABEL).toEqual({ PENDING: '待收下', COMPLETED: '已收下', CONVERTED: '已换算', VOIDED: '已取消' });
  });
});

describe('mp-23 返工：后端动态文案暖化 / 错误 Toast / 订单详情防闪屏防重发', () => {
  it('fmtBillRemark / fmtWarmCopy：冷词与英文枚举一起暖化，空值安全，长词优先', async () => {
    const fmt = await import('../../miniprogram/services/fmt');
    expect(fmt.fmtWarmCopy('原单 3 亲吻，部分核销 1')).toBe('原单 3 亲吻，收下一部分 1');
    expect(fmt.fmtBillRemark('原单 3 亲吻，部分核销 1')).toBe('原单 3 亲吻，收下一部分 1');
    expect(fmt.fmtWarmCopy('该特权券已核销过啦')).toBe('该特权券已兑现过啦');
    expect(fmt.fmtWarmCopy('下单折算：1 SLEEP × 1 → 3 KISS')).toBe('下单折算：1 哄睡 × 1 → 3 亲吻');
    expect(fmt.fmtWarmCopy('订单进入烹饪中或已开饭后才可合成/拆分/部分核销账单')).toBe('订单进入烹饪中或已开饭后才可合成/拆分/收下一部分心意');
    expect(fmt.fmtWarmCopy('已核销')).toBe('已收下'); // 短词兜底
    expect(fmt.fmtWarmCopy('允许金币赊账 / 待收欠账')).toBe('允许金币预支 / 待收待收心意');
    expect(fmt.fmtWarmCopy('SLEEPY hugger')).toBe('SLEEPY hugger'); // 只换整词
    expect(fmt.fmtWarmCopy(null)).toBe('');
    expect(fmt.fmtWarmCopy(undefined)).toBe('');
    expect(fmt.fmtWarmCopy('')).toBe('');
  });

  it('fmtWarmCopy：账单 service 的 6 条 403/400 真实报错 + 「不欠啦」全部暖化，0 处残留冷词', async () => {
    const fmt = await import('../../miniprogram/services/fmt');
    // 与 server/src/modules/bill/service.ts、conversion.ts 里的原文逐字一致
    const msgs = [
      '不能给自己销账：这笔是你欠的，只能由收账大厨勾选',
      '该账单还没有收账大厨（订单未接单），不能核销',
      '只有接单的收账大厨能核销这笔账单',
      '不能给自己换账单：这笔是你欠的，只能由收账大厨来合成/拆分/核销',
      '只能合成你自己收账的账单',
      '这些账单的收账大厨不是你，不能替别人合成',
      '不欠啦',
    ];
    const COLD = /收账|销账|核销|欠账|赊账|你欠|不欠|欠/;
    for (const m of msgs) {
      const out = fmt.fmtWarmCopy(m);
      expect(out.trim().length, m).toBeGreaterThan(0);
      expect(out, m).not.toMatch(COLD);
    }
    expect(fmt.fmtWarmCopy(msgs[0])).toBe('不能自己收下这份心意：这份是你送出的心意，只能由接单大厨勾选');
    expect(fmt.fmtWarmCopy(msgs[1])).toBe('该账单还没有接单大厨（订单未接单），不能收下');
    expect(fmt.fmtWarmCopy(msgs[3])).toBe('不能给自己换账单：这份是你送出的心意，只能由接单大厨来合成/拆分/收下');
    expect(fmt.fmtWarmCopy(msgs[4])).toBe('只能合成你接单收下的账单');
    expect(fmt.fmtWarmCopy(msgs[2])).toBe('只有接单大厨能收下这笔账单'); // mp-22 W10：不再出现「接单的接单大厨」
    expect(fmt.fmtWarmCopy(msgs[6])).toBe('心意都收完啦');
  });

  it('api.request：409「该特权券已核销过啦」Toast 暖化；空消息 400 / 非 JSON 回包 Toast 兜底非空', async () => {
    const real = (await vi.importActual('../../miniprogram/services/api')) as any;
    const request = vi.fn((_o: unknown) => undefined);
    (globalThis as any).wx = { ...((globalThis as any).wx as object), request };
    const reply = (statusCode: number, data: unknown) => request.mockImplementation((o: any) => o.success({ statusCode, data }));
    // 409：后端报错文案暖化后弹出
    reply(409, { ok: false, error: { code: 'ALREADY_USED', message: '该特权券已核销过啦' } });
    await expect(real.request('/rewards/r1/redeem', { method: 'POST' })).rejects.toMatchObject({ status: 409, code: 'ALREADY_USED' });
    expect(showToast).toHaveBeenLastCalledWith({ title: '该特权券已兑现过啦', icon: 'none' });
    // 400 空消息：兜底「请求失败（400）」，不弹空标题
    reply(400, { ok: false, error: { code: 'BAD_REQUEST', message: '' } });
    await expect(real.request('/orders/x/chef-view')).rejects.toMatchObject({ status: 400 });
    expect(showToast).toHaveBeenLastCalledWith({ title: '请求失败（400）', icon: 'none' });
    // 400 只有空白消息
    reply(400, { ok: false, error: { code: 'BAD_REQUEST', message: '   ' } });
    await expect(real.request('/orders/x/chef-view')).rejects.toMatchObject({ status: 400 });
    expect(showToast).toHaveBeenLastCalledWith({ title: '请求失败（400）', icon: 'none' });
    // 非 JSON 回包：同样兜底
    reply(502, '<html>bad gateway</html>');
    await expect(real.request('/orders/x/chef-view')).rejects.toMatchObject({ status: 502, code: 'HTTP_ERROR' });
    expect(showToast).toHaveBeenLastCalledWith({ title: '请求失败（502）', icon: 'none' });
    // silent：不弹
    const n = showToast.mock.calls.length;
    reply(409, { ok: false, error: { code: 'ALREADY_USED', message: '该特权券已核销过啦' } });
    await expect(real.request('/rewards/r1/redeem', { method: 'POST', silent: true })).rejects.toMatchObject({ status: 409 });
    expect(showToast.mock.calls.length).toBe(n);
    for (const [o] of showToast.mock.calls) expect(String(o.title).trim().length).toBeGreaterThan(0);
  });

  it('order-detail：非法转义 id 不发请求并 Toast；onShow 在途去重；已加载后再显示不闪 loading', async () => {
    const view = {
      order: { id: 'o1', status: 'COOKING', statusLabel: 'x', dinerNickname: '小饭', note: null, mealType: 'DINNER', createdAt: '2026-12-18T04:00:00.000Z', inventoryDeducted: false },
      items: [], ingredientSummary: { availableIngredients: [], missingIngredients: [] }, bills: [], plannedConsumptions: [],
    };
    // 坏深链：不发请求、收起加载中、提示
    const bad = await loadPage('pages/chef/order-detail/index');
    bad.onLoad({ id: '%E0%A4%A' });
    expect(bad.data).toMatchObject({ id: '', loading: false });
    expect(showToast).toHaveBeenCalledWith({ title: '订单链接无效', icon: 'none' });
    bad.onShow();
    await bad.refresh();
    expect(calls.chefViewV2).not.toHaveBeenCalled();
    expect(bad.data.loading).toBe(false);
    expect(showToast).toHaveBeenCalledTimes(1); // onShow 不重复提示
    // 在途去重 + 静默刷新
    let release!: (v: unknown) => void;
    calls.chefViewV2.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const page = await loadPage('pages/chef/order-detail/index');
    page.onLoad({ id: 'o1' });
    page.onShow();
    page.onShow(); // 首次请求还在途：不再发第二个 GET
    await page.refresh(); // 下拉 / 操作后刷新重叠：同样被锁
    expect(calls.chefViewV2).toHaveBeenCalledTimes(1);
    expect(page.data.loading).toBe(true);
    release(view);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(page.data.loading).toBe(false);
    expect(page.data.order.id).toBe('o1');
    calls.chefViewV2.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    page.onShow(); // 已加载过：静默刷新
    expect(calls.chefViewV2).toHaveBeenCalledTimes(2);
    expect(page.data.loading).toBe(false); // 不闪整页「加载中…」
    expect(page.data.order.id).toBe('o1'); // 旧数据仍在
    page.onShow(); // 在途再去重
    expect(calls.chefViewV2).toHaveBeenCalledTimes(2);
    release(view);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(page.data.loading).toBe(false);
    expect(page._refreshing).toBe(false);
    // 请求抛错也释放锁，下次还能刷
    calls.chefViewV2.mockRejectedValueOnce(new Error('boom'));
    await page.refresh();
    expect(page._refreshing).toBe(false);
    calls.chefViewV2.mockResolvedValueOnce(view);
    await page.refresh();
    expect(calls.chefViewV2).toHaveBeenCalledTimes(4);
  });
});

describe('mp-21 保留页面关键行为', () => {
  it('chef/kitchen：一键下架走 DELETE 封装、一键上架只发 { isActive: true }，之后刷新菜单', async () => {
    calls.menuWithInactive.mockResolvedValue({ categories: [{ id: 'c1', name: '荤菜', slotType: 'MEAT' }], dishes: [{ id: 'd1', categoryId: 'c1', name: '番茄炒蛋', isActive: true, defaultPrice: 1, defaultPaymentType: 'COIN' }] });
    calls.deactivateDish.mockResolvedValue({ id: 'd1', isActive: false });
    calls.updateDish.mockResolvedValue({ id: 'd1', isActive: true });
    const page = await loadPage('pages/chef/kitchen/index');
    await page.onToggleDish({ currentTarget: { dataset: { id: 'd1', active: true } } } as never);
    expect(calls.deactivateDish).toHaveBeenCalledTimes(1);
    expect(calls.deactivateDish).toHaveBeenCalledWith('d1');
    expect(calls.updateDish).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith({ title: '已下架', icon: 'none' });
    await page.onToggleDish({ currentTarget: { dataset: { id: 'd1', active: false } } } as never);
    expect(calls.updateDish).toHaveBeenCalledTimes(1);
    expect(calls.updateDish).toHaveBeenCalledWith('d1', { isActive: true }); // 只切 isActive，不带标题 / 菜谱等自由文本
    expect(showToast).toHaveBeenLastCalledWith({ title: '已上架', icon: 'success' });
    expect(calls.menuWithInactive).toHaveBeenCalledTimes(2); // 两次切换后各刷新 1 次
    // 分类是只读汇总：页面没有加分类 / 改名 / 删除的方法
    for (const k of Object.keys(page)) expect(/^on/.test(k) && /categor/i.test(k)).toBe(false);
  });

  it('diner/mine：WXML 只有 1 个切大厨按钮、标签闭合；页面挂 onSwitchChef、没有改昵称弹窗', async () => {
    const wxml = readFileSync(MP('pages/diner/mine/index.wxml'), 'utf8');
    expect(wxml.match(/bindtap="onSwitchChef"/g)?.length).toBe(1);
    expect(wxml).not.toMatch(/onOpenNick|nickOpen|nick-input/);
    const page = await loadPage('pages/diner/mine/index');
    expect(typeof page.onSwitchChef).toBe('function');
    expect(page.onOpenNick).toBeUndefined();
    expect(page.onSaveNick).toBeUndefined();
  });

  it('onboarding：没有接口地址卡片与 setBaseUrl，页面唯一 <input> 是 password 口令框', async () => {
    const wxml = readFileSync(MP('pages/onboarding/index.wxml'), 'utf8');
    const ts = readFileSync(MP('pages/onboarding/index.ts'), 'utf8');
    const api = readFileSync(MP('services/api.ts'), 'utf8');
    expect(wxml).not.toMatch(/接口地址|baseUrl|联调/);
    expect(ts).not.toMatch(/baseUrl|BaseUrl/i);
    expect(api).not.toMatch(/setBaseUrl/);
    const inputs = wxml.match(/<input\b[^>]*>/g) ?? [];
    expect(inputs.length).toBeGreaterThan(0);
    for (const tag of inputs) expect(tag).toMatch(/\bpassword\b/);
  });
});
