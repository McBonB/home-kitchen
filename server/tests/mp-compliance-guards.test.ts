/**
 * mp-21 小程序「2.1 纯工具」合规后的页面守卫：
 *  1. 真跑 scripts/check-mp-compliance.mjs，10 项门禁必须退出 0（CI 里删页面 / 漏闭合 / 残留 Emoji 都会被这里拦）。
 *  2. mp-23 回归：仓库页用 <ingredient-badge> 画图标、订单详情 onShow 自动拉详情不卡「加载中」、fmtBillRemark 英文枚举转中文。
 *  3. 保留页面的关键行为没被合规改造误伤：厨房一键上架 / 下架、我的页切大厨按钮只有 1 个且没有改昵称弹窗、登录页没有接口地址框。
 *  4. v6：分享白名单只在两页（沙箱负向）；入驻页「创建 / 邀请」双路径；大厨设置与食客我的的邀请卡片与重置防连点。
 * 页面用变量路径动态 import（TS 不跟进类型，避免把 miniprogram/ 拉进 server 的 tsc 范围）。
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = {
  menuWithInactive: vi.fn(), deactivateDish: vi.fn(), updateDish: vi.fn(), switchRole: vi.fn(), switchToChef: vi.fn(), chefViewV2: vi.fn(),
  // v6
  request: vi.fn(), silentRelogin: vi.fn(), getToken: vi.fn(), wxLogin: vi.fn(), invitePreview: vi.fn(), joinByInviteWithToken: vi.fn(), createKitchenWithToken: vi.fn(),
  joinWithPreToken: vi.fn(), kitchenInvite: vi.fn(), rotateKitchenInvite: vi.fn(), kitchenMembers: vi.fn(), dailyCoinStatus: vi.fn(), coinLedger: vi.fn(), bills: vi.fn(),
};
const spies = { setRole: vi.fn(), setToken: vi.fn(), goRoleHome: vi.fn() };
vi.mock('../../miniprogram/services/api', () => ({
  ApiError: class ApiError extends Error { status = 0; code = 'UNKNOWN'; },
  api: {
    menuWithInactive: calls.menuWithInactive, deactivateDish: calls.deactivateDish, updateDish: calls.updateDish, switchRole: calls.switchRole,
    wxLogin: calls.wxLogin, me: calls.request, kitchenInvite: calls.kitchenInvite, rotateKitchenInvite: calls.rotateKitchenInvite,
  },
  v104: { switchToChef: calls.switchToChef, kitchenMembers: calls.kitchenMembers, dailyCoinStatus: calls.dailyCoinStatus, coinLedger: calls.coinLedger, bills: calls.bills },
  v2: { chefViewV2: calls.chefViewV2, kitchenStatusV2: async () => ({ rescueDiscountMode: 'OFF', expiryDigestHour: 9 }) },
  request: calls.request, silentRelogin: calls.silentRelogin, getToken: calls.getToken, getRole: () => 'DINER',
  invitePreview: calls.invitePreview, joinByInviteWithToken: calls.joinByInviteWithToken, createKitchenWithToken: calls.createKitchenWithToken, joinWithPreToken: calls.joinWithPreToken,
  resolveMediaUrl: (u: string | null) => (u ? `https://xiaofan.store/api/v1/media/${u}` : ''),
  ORDER_STATUS_LABEL: { PENDING: '待接单', COOKING: '烹饪中', SERVED: '已开饭', CANCELLED: '已取消' },
  PAYMENT_LABEL: { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '哄睡' },
  RESCUE_MODE_LABEL: { DOWNGRADE_ONE: '降一档', FREE: '免单', OFF: '关闭' },
  isRole: (v: string) => v === 'CHEF' || v === 'DINER',
  ...spies,
}));

const MP = (p: string) => resolve(__dirname, '../../miniprogram', p);
let pageOptions: any;
let showToast: ReturnType<typeof vi.fn>;
let showModal: ReturnType<typeof vi.fn>;
let wxLogin: ReturnType<typeof vi.fn>;

function installWx() {
  showToast = vi.fn();
  showModal = vi.fn();
  wxLogin = vi.fn((o: any) => o.success({ code: 'wx-code' }));
  (globalThis as any).wx = { showToast, navigateTo: vi.fn(), getStorageSync: () => undefined, setNavigationBarTitle: vi.fn(), showModal, login: wxLogin, switchTab: vi.fn(), reLaunch: vi.fn() };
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

beforeEach(() => {
  vi.resetModules(); installWx(); vi.clearAllMocks();
  // v6 页面的缺省环境：没登录态、没加入过任何家庭
  calls.getToken.mockReturnValue('');
  calls.silentRelogin.mockResolvedValue(false);
});
const meOf = (kitchenId: string, kitchenName: string, currentRole = 'DINER') => ({ user: { id: 'u1', nickname: null, avatarUrl: null }, kitchen: { id: kitchenId, name: kitchenName, chefStatus: 'OPEN', chefStatusNote: null }, currentRole, coinBalance: 0, allowedPaymentTypes: [] });
const joined = (token: string, kitchenId: string, currentRole: string, alreadyMember = false) => ({ token, kitchenId, currentRole, alreadyMember, user: { id: 'u1' } });
/** 让 async 页面方法跑完（等状态，不等时间） */
async function settle(fn: () => unknown) { let done = false; void Promise.resolve(fn()).finally(() => { done = true; }); for (let i = 0; i < 50 && !done; i++) await Promise.resolve(); }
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
    share: '✗ 0 处图片分享 / 转发',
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

  it('F2-share：非白名单页写 onShareAppMessage / open-type="share"，或白名单页写 showShareImageMenu / onShareTimeline / saveImageToPhotosAlbum，都被第 2 项拦住', () => {
    const cases: Array<[string, string]> = [
      ['miniprogram/pages/chef/bills/index.ts', '\nPage({ onShareAppMessage() { return {}; } });\n'],
      ['miniprogram/pages/chef/kitchen/index.wxml', '\n<button class="btn" open-type="share">分享</button>\n'],
      ['miniprogram/pages/onboarding/index.wxml', '\n<button class="btn" open-type=\'share\'>分享</button>\n'],
      ['miniprogram/pages/chef/settings/index.ts', '\nwx.showShareImageMenu({ path: "a.png" });\n'],
      ['miniprogram/pages/chef/settings/index.ts', '\nwx.saveImageToPhotosAlbum({ filePath: "a.png" });\n'],
      ['miniprogram/pages/diner/mine/index.ts', '\nPage({ onShareTimeline() { return {}; } });\n'],
      ['miniprogram/services/api.ts', '\nexport const onShareAppMessage = () => ({});\n'],
    ];
    for (const [rel, inject] of cases) {
      const f = resolve(box, rel);
      const original = readFileSync(f, 'utf8');
      writeFileSync(f, `${original}${inject}`);
      const { status, out } = runGate();
      writeFileSync(f, original); // 立刻还原，下一条反例不叠加
      expect(status, `${rel}${inject}\n${out}`).toBe(1);
      expectOnly(out, ITEM.share, rel);
    }
    // 全部撤掉后沙箱回到 10/10
    const { status, out } = runGate();
    expect(out).toContain('10/10 项全部通过');
    expect(status).toBe(0);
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

  it('chef/kitchen：分类胶囊默认落首分类降渲染量，可切分类 / 全部 / 已下架', async () => {
    calls.menuWithInactive.mockResolvedValue({
      categories: [
        { id: 'c1', name: '荤菜', slotType: 'MEAT' },
        { id: 'c2', name: '素菜', slotType: 'VEGGIE' },
      ],
      dishes: [
        { id: 'd1', categoryId: 'c1', name: '红烧肉', isActive: true, defaultPrice: 1, defaultPaymentType: 'SLEEP' },
        { id: 'd2', categoryId: 'c2', name: '番茄炒蛋', isActive: true, defaultPrice: 1, defaultPaymentType: 'HUG' },
        { id: 'd3', categoryId: 'c2', name: '酸辣土豆丝', isActive: false, defaultPrice: 1, defaultPaymentType: 'HUG' },
      ],
    });
    const page = await loadPage('pages/chef/kitchen/index');
    await page.refresh();
    // 首次进入默认落在第一个有在售菜的分类（荤菜），不一次渲染全量菜品
    expect(page.data.selectedCat).toBe('c1');
    expect(page.data.visible.map((d: { id: string }) => d.id)).toEqual(['d1']);
    expect(page.data.tabTotal).toBe(2);
    // 切素菜
    page.onCatFilter({ currentTarget: { dataset: { id: 'c2' } } } as never);
    expect(page.data.visible.map((d: { id: string }) => d.id)).toEqual(['d2']);
    // 切全部
    page.onCatFilter({ currentTarget: { dataset: { id: '' } } } as never);
    expect(page.data.visible.map((d: { id: string }) => d.id)).toEqual(['d1', 'd2']);
    // 切已下架：自动展全部分类下架菜
    page.onFilter({ currentTarget: { dataset: { filter: 'inactive' } } } as never);
    expect(page.data.selectedCat).toBe('');
    expect(page.data.visible.map((d: { id: string }) => d.id)).toEqual(['d3']);
    // 大厨端手动「切回食客」入口收敛至小馆设置：厨房/账单/仓库均无切回按钮
    expect(readFileSync(MP('pages/chef/kitchen/index.wxml'), 'utf8')).not.toContain('onBackDiner');
    expect(readFileSync(MP('pages/chef/bills/index.wxml'), 'utf8')).not.toContain('onBackDiner');
    expect(readFileSync(MP('pages/chef/warehouse/index.wxml'), 'utf8')).not.toContain('onBackDiner');
    expect(readFileSync(MP('pages/chef/settings/index.wxml'), 'utf8')).toContain('onBackDiner');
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

describe('v6 入驻页：一键创建 / 邀请卡片双路径（mp-compliance-guards.test.ts）', () => {
  it('冷启动新用户：看「创建 / 加入」两张卡、默认大厨；一键创建走 wx-login 预登录态 → create-kitchen → 进馆，防连点', async () => {
    calls.wxLogin.mockResolvedValue({ joined: false, preToken: 'pre1', user: { id: 'u1', nickname: null } });
    let release!: (v: unknown) => void;
    calls.createKitchenWithToken.mockImplementation(() => new Promise((r) => { release = r; }));
    const page = await loadPage('pages/onboarding/index');
    expect(page.data.checking).toBe(true);
    await page.onLoad({});
    expect(page.data).toMatchObject({ checking: false, mode: 'choose', role: 'CHEF', passcodeOpen: false });
    expect(calls.silentRelogin).toHaveBeenCalledTimes(1);
    expect(spies.goRoleHome).not.toHaveBeenCalled();
    const p = page.onCreateKitchen();
    const again = page.onCreateKitchen();
    for (let i = 0; i < 20; i++) await Promise.resolve(); // 等到「预登录 → 创建请求在途」
    expect(page.data.submitting).toBe(true);
    expect(calls.createKitchenWithToken).toHaveBeenCalledTimes(1); // 第二下被防连点吃掉
    expect(calls.createKitchenWithToken).toHaveBeenCalledWith('pre1', 'CHEF'); // 不传自定义名，后端默认「私家小馆」
    expect(spies.goRoleHome).not.toHaveBeenCalled(); // 回包前不跳页
    release(joined('tk-new', 'k-new', 'CHEF'));
    await Promise.all([p, again]);
    expect(spies.setToken).toHaveBeenCalledWith('tk-new');
    expect(spies.setRole).toHaveBeenCalledWith('CHEF');
    expect(spies.goRoleHome).toHaveBeenCalledWith('CHEF');
    expect(page.data.submitting).toBe(false);
    expect(page.data.error).toBe('');
    // 选食客再创建：以食客身份建家
    page.onPickRole({ currentTarget: { dataset: { role: 'DINER' } } } as never);
    expect(page.data.role).toBe('DINER');
  });

  it('冷启动老用户：有 token 且 /auth/me 有效 → 不停在入驻页，直接按当前角色进主页', async () => {
    calls.getToken.mockReturnValue('tok-old');
    calls.request.mockResolvedValue(meOf('k-old', '老窝', 'CHEF'));
    const page = await loadPage('pages/onboarding/index');
    await page.onLoad({});
    expect(page.data.checking).toBe(false);
    expect(spies.goRoleHome).toHaveBeenCalledWith('CHEF');
    expect(spies.setRole).toHaveBeenCalledWith('CHEF');
    expect(calls.invitePreview).not.toHaveBeenCalled();
  });

  it('带邀请码进入（新用户）：识别身份与预览并发；默认食客；接受邀请 → join-by-invite → setToken / setRole / 进馆', async () => {
    calls.wxLogin.mockResolvedValue({ joined: false, preToken: 'pre2', user: { id: 'u1', nickname: null } });
    calls.invitePreview.mockResolvedValue({ valid: true, kitchenId: 'k-inv', kitchenName: '爸妈的家', expiresAt: '2026-12-30T00:00:00.000Z' });
    calls.joinByInviteWithToken.mockResolvedValue(joined('tk-inv', 'k-inv', 'DINER'));
    const page = await loadPage('pages/onboarding/index');
    await page.onLoad({ invite: 'AbC_-123' });
    expect(calls.invitePreview).toHaveBeenCalledWith('AbC_-123');
    expect(page.data).toMatchObject({ checking: false, mode: 'invite', inviteCode: 'AbC_-123', inviteKitchenName: '爸妈的家', role: 'DINER', currentKitchenId: '', currentKitchenName: '' });
    expect(spies.goRoleHome).not.toHaveBeenCalled(); // 不静默跳过
    await page.onAcceptInvite();
    expect(wxLogin).toHaveBeenCalledTimes(1);
    expect(calls.wxLogin).toHaveBeenCalledWith('wx-code');
    expect(calls.joinByInviteWithToken).toHaveBeenCalledWith('pre2', 'AbC_-123', 'DINER');
    expect(spies.setToken).toHaveBeenCalledWith('tk-inv');
    expect(spies.setRole).toHaveBeenCalledWith('DINER');
    expect(spies.goRoleHome).toHaveBeenCalledWith('DINER');
    expect(page.data.submitting).toBe(false);
  });

  it('带邀请码进入（已在别的家）：绝不被静默踢走，停在邀请卡并提示将切换；「留在现在的家」回原家；「切换并加入」用现有 token', async () => {
    calls.getToken.mockReturnValue('tok-old');
    calls.request.mockResolvedValue(meOf('k-old', '老窝', 'CHEF'));
    calls.invitePreview.mockResolvedValue({ valid: true, kitchenId: 'k-inv', kitchenName: '爸妈的家', expiresAt: '' });
    calls.joinByInviteWithToken.mockResolvedValue(joined('tk-inv', 'k-inv', 'DINER'));
    const page = await loadPage('pages/onboarding/index');
    await page.onLoad({ invite: 'CODE2' });
    expect(page.data).toMatchObject({ mode: 'invite', currentKitchenId: 'k-old', currentKitchenName: '老窝', inviteKitchenName: '爸妈的家' });
    expect(spies.goRoleHome).not.toHaveBeenCalled();
    expect(wxLogin).not.toHaveBeenCalled(); // 已有登录态，不再 wx.login
    page.onStayCurrent();
    expect(spies.goRoleHome).toHaveBeenCalledWith('CHEF');
    page.onPickRole({ currentTarget: { dataset: { role: 'CHEF' } } } as never);
    const p = page.onAcceptInvite();
    const again = page.onAcceptInvite();
    await Promise.all([p, again]);
    expect(calls.joinByInviteWithToken).toHaveBeenCalledTimes(1); // 防连点
    expect(calls.joinByInviteWithToken).toHaveBeenCalledWith('tok-old', 'CODE2', 'CHEF');
    expect(spies.goRoleHome).toHaveBeenLastCalledWith('DINER'); // join-by-invite 回什么角色就进什么视角
  });

  it('邀请的就是当前这个家：Toast「你已经在这个家里啦」并直接进馆，不出现邀请卡', async () => {
    calls.getToken.mockReturnValue('tok-old');
    calls.request.mockResolvedValue(meOf('k-same', '老窝', 'CHEF'));
    calls.invitePreview.mockResolvedValue({ valid: true, kitchenId: 'k-same', kitchenName: '老窝', expiresAt: '' });
    const page = await loadPage('pages/onboarding/index');
    await page.onLoad({ invite: 'SAME' });
    expect(showToast).toHaveBeenCalledWith({ title: '你已经在这个家里啦', icon: 'none' });
    expect(spies.goRoleHome).toHaveBeenCalledWith('CHEF');
    expect(page.data.mode).toBe('choose');
    expect(calls.joinByInviteWithToken).not.toHaveBeenCalled();
  });

  it('邀请失效 / 预览接口打不通：温和失效卡；「返回重新选择」清掉邀请态；已有家庭时「回到当前小馆」可回', async () => {
    calls.getToken.mockReturnValue('tok-old');
    calls.request.mockResolvedValue(meOf('k-old', '老窝', 'CHEF'));
    calls.invitePreview.mockResolvedValueOnce({ valid: false, reason: 'EXPIRED_OR_INVALID' }).mockRejectedValueOnce(new Error('net'));
    let round = 0;
    for (const invite of ['OLD', 'BAD%']) {
      const before = spies.goRoleHome.mock.calls.length;
      const page = await loadPage('pages/onboarding/index');
      await page.onLoad({ invite });
      expect(page.data).toMatchObject({ checking: false, mode: 'inviteInvalid', currentKitchenId: 'k-old', currentRole: 'CHEF', inviteCode: invite });
      expect(spies.goRoleHome.mock.calls.length).toBe(before); // 停在失效卡，不跳页
      page.onStayCurrent();
      expect(spies.goRoleHome.mock.calls.length).toBe(before + 1);
      expect(spies.goRoleHome).toHaveBeenLastCalledWith('CHEF'); // 按刚识别到的身份回，不读本机旧缓存
      round++;
    }
    expect(round).toBe(2);
    expect(calls.invitePreview).toHaveBeenCalledTimes(2); // 两轮各预览 1 次（失效 / 打不通）
    const wxml = readFileSync(MP('pages/onboarding/index.wxml'), 'utf8');
    expect(wxml).toContain('这个邀请已失效或已重置');
    expect(wxml).toContain('请让家人重新发一张邀请卡片给你');
    expect(wxml).toContain('返回重新选择');
    calls.getToken.mockReturnValue('');
    calls.request.mockReset();
    const fresh = await loadPage('pages/onboarding/index');
    calls.invitePreview.mockResolvedValue({ valid: false, reason: 'EXPIRED_OR_INVALID' });
    await fresh.onLoad({ invite: 'OLD' });
    expect(fresh.data.mode).toBe('inviteInvalid');
    expect(calls.request).not.toHaveBeenCalled(); // 无 token 且静默重登没换到登录态：不发 /auth/me
    expect(calls.invitePreview).toHaveBeenCalledTimes(3);
    fresh.onBackToChoose();
    expect(fresh.data).toMatchObject({ mode: 'choose', inviteCode: '', inviteKitchenName: '', role: 'CHEF' });
  });

  it('坏转义的邀请码不抛不丢：decodeURIComponent 失败按原样交后端判；空 / 非字符串 invite 走冷启动', async () => {
    const onboarding = '../../miniprogram/pages/onboarding/index'; // 变量路径：server 的 tsc 不跟进小程序类型
    const { decodeInvite } = await import(onboarding);
    expect(decodeInvite('%E0%A4%A')).toBe('%E0%A4%A');
    expect(decodeInvite('ABC%20')).toBe('ABC');
    expect(decodeInvite('  ABC  ')).toBe('ABC');
    expect(decodeInvite('')).toBe('');
    expect(decodeInvite(undefined)).toBe('');
    expect(decodeInvite(null)).toBe('');
    calls.invitePreview.mockResolvedValue({ valid: false, reason: 'EXPIRED_OR_INVALID' });
    const page = await loadPage('pages/onboarding/index');
    await page.onLoad({ invite: '%E0%A4%A' });
    expect(calls.invitePreview).toHaveBeenCalledWith('%E0%A4%A');
    calls.invitePreview.mockClear();
    await page.onLoad({ invite: '   ' });
    expect(calls.invitePreview).not.toHaveBeenCalled();
    expect(page.data.mode).toBe('choose');
  });

  it('点「接受邀请」时码已被重置：再问一次预览，确实失效才换失效卡；网络不通 / 满 3 个家庭则照实报错、不换卡', async () => {
    calls.invitePreview.mockResolvedValueOnce({ valid: true, kitchenId: 'k-inv', kitchenName: '爸妈的家', expiresAt: '' });
    calls.joinByInviteWithToken.mockRejectedValue(new Error('邀请链接已失效或已重置，请让家人重新发一个'));
    calls.invitePreview.mockResolvedValueOnce({ valid: false, reason: 'EXPIRED_OR_INVALID' });
    const page = await loadPage('pages/onboarding/index');
    await page.onLoad({ invite: 'GONE' });
    await page.onAcceptInvite();
    expect(page.data).toMatchObject({ mode: 'inviteInvalid', inviteKitchenName: '', submitting: false, error: '' });
    // 网络不通：预览也打不通 → 不冒充「已失效」
    calls.invitePreview.mockResolvedValueOnce({ valid: true, kitchenId: 'k-inv', kitchenName: '爸妈的家', expiresAt: '' });
    calls.invitePreview.mockRejectedValueOnce(new Error('net'));
    const netPage = await loadPage('pages/onboarding/index');
    await netPage.onLoad({ invite: 'NET' });
    calls.joinByInviteWithToken.mockRejectedValueOnce(new Error('网络不给力，稍后再试'));
    await netPage.onAcceptInvite();
    expect(netPage.data).toMatchObject({ mode: 'invite', error: '网络不给力，稍后再试', submitting: false });
    // 预览仍有效（如满 3 个家庭）：后端原话照实显示
    calls.invitePreview.mockResolvedValue({ valid: true, kitchenId: 'k-inv', kitchenName: '爸妈的家', expiresAt: '' });
    const capPage = await loadPage('pages/onboarding/index');
    await capPage.onLoad({ invite: 'CAP' });
    calls.joinByInviteWithToken.mockRejectedValueOnce(new Error('最多只能创建或加入 3 个家庭'));
    await capPage.onAcceptInvite();
    expect(capPage.data).toMatchObject({ mode: 'invite', error: '最多只能创建或加入 3 个家庭' });
    // 创建失败也照实报错并解锁
    calls.wxLogin.mockResolvedValue({ joined: false, preToken: 'p', user: { id: 'u1', nickname: null } });
    calls.createKitchenWithToken.mockRejectedValueOnce(new Error('网络不给力，稍后再试'));
    capPage.onBackToChoose();
    await capPage.onCreateKitchen();
    expect(capPage.data).toMatchObject({ submitting: false, error: '网络不给力，稍后再试' });
    expect(spies.setToken).not.toHaveBeenCalled();
  });

  it('口令兜底：默认折叠，展开后口令框仍是独立 password；空口令不发请求；有口令走 joinWithPreToken 进馆', async () => {
    calls.wxLogin.mockResolvedValue({ joined: false, preToken: 'pre9', user: { id: 'u1', nickname: null } });
    calls.joinWithPreToken.mockResolvedValue(joined('tk', 'k', 'DINER'));
    const page = await loadPage('pages/onboarding/index');
    await page.onLoad({});
    const wxml = readFileSync(MP('pages/onboarding/index.wxml'), 'utf8');
    expect(wxml).toContain('已有家庭口令？用口令进馆');
    expect(page.data.passcodeOpen).toBe(false);
    page.onTogglePasscode();
    expect(page.data.passcodeOpen).toBe(true);
    page.onTogglePasscode();
    expect(page.data.passcodeOpen).toBe(false);
    page.onJoin();
    await settle(() => {});
    expect(page.data.error).toBe('请输入家庭口令');
    expect(calls.joinWithPreToken).not.toHaveBeenCalled();
    page.onPasscode({ detail: { value: '8888' } } as never);
    expect(page.data).toMatchObject({ passcode: '8888', error: '' });
    await page.onJoin();
    expect(calls.joinWithPreToken).toHaveBeenCalledWith('pre9', '8888', 'CHEF'); // 折叠区沿用当前身份（冷启动默认大厨）
    expect(spies.goRoleHome).toHaveBeenCalledWith('DINER');
    expect(page.data.loading).toBe(false);
  });

  it('入驻页 0 自由文本输入、0 分享：全页唯一 <input> 带 password，没有 open-type / onShareAppMessage（门禁第 2 / 5 项兜底）', () => {
    const wxml = readFileSync(MP('pages/onboarding/index.wxml'), 'utf8');
    const ts = readFileSync(MP('pages/onboarding/index.ts'), 'utf8');
    expect(wxml.match(/<input\b[^>]*>/g)).toHaveLength(1);
    expect(wxml).not.toMatch(/open-type/);
    expect(ts).not.toMatch(/onShareAppMessage|showShareImageMenu|onShareTimeline/);
    expect(wxml).toContain('一键创建并进馆');
    expect(wxml).toContain('创建我的家庭');
    expect(wxml).toContain('加入家人的家庭');
  });
});

describe('v6 双视角微信邀请卡片（大厨小馆设置 / 食客我的）', () => {
  const invite = (code: string) => ({ kitchenId: 'k-old', kitchenName: '老窝', memberCount: 3, inviteCode: code, expiresAt: '2026-12-30T00:00:00.000Z' });
  const TITLE = '邀请你加入「老窝」，今天吃什么由你点';

  it('chef/settings：refresh 静默预热邀请码与成员数；onShareAppMessage 返回固定文案 + 带码路径', async () => {
    calls.kitchenMembers.mockResolvedValue({ items: [{ userId: 'u1', nickname: '小饭', currentRole: 'CHEF', coinBalance: 0, allowedPaymentTypes: ['COIN'] }] });
    calls.dailyCoinStatus.mockResolvedValue({ allowCoinDebt: false });
    calls.kitchenInvite.mockResolvedValue(invite('C1'));
    const page = await loadPage('pages/chef/settings/index');
    page.onShow();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(page.data.loading).toBe(false);
    expect(page.data).toMatchObject({ inviteCode: 'C1', inviteKitchenName: '老窝', inviteMemberCount: 3 });
    expect(page.onShareAppMessage()).toEqual({ title: TITLE, path: '/pages/onboarding/index?invite=C1' });
    // 邀请接口失败：本页其他设置照常，邀请按钮禁用、分享退化为普通入驻页
    calls.kitchenInvite.mockRejectedValueOnce(new Error('boom'));
    const bare = await loadPage('pages/chef/settings/index');
    bare.onShow();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(bare.data).toMatchObject({ loading: false, inviteCode: '', inviteKitchenName: '', inviteMemberCount: 0 });
    expect(bare.data.members).toHaveLength(1);
    expect(bare.onShareAppMessage()).toEqual({ title: '邀请你加入「私家小馆」，今天吃什么由你点', path: '/pages/onboarding/index' });
    const wxml = readFileSync(MP('pages/chef/settings/index.wxml'), 'utf8');
    expect(wxml.match(/open-type="share"/g)).toHaveLength(1);
    expect(wxml).toContain('微信邀请家人加入');
    expect(wxml).toContain('重置邀请链接');
  });

  it('chef/settings：onRotateInvite 先二次确认、从第一下起防连点；确认后换新码并 Toast；取消不动旧码', async () => {
    calls.kitchenMembers.mockResolvedValue({ items: [] });
    calls.dailyCoinStatus.mockResolvedValue({ allowCoinDebt: false });
    calls.kitchenInvite.mockResolvedValue(invite('C1'));
    let release!: (v: unknown) => void;
    calls.rotateKitchenInvite.mockImplementation(() => new Promise((r) => { release = r; }));
    const page = await loadPage('pages/chef/settings/index');
    page.onShow();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    page.onRotateInvite();
    page.onRotateInvite(); // 弹窗还开着 / 重置在途：第二下不算
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(showModal.mock.calls[0][0].title).toBe('重置邀请链接');
    expect(page.data.rotatingInvite).toBe(true);
    expect(calls.rotateKitchenInvite).not.toHaveBeenCalled(); // 没点「重置」之前不发请求
    const onConfirm = showModal.mock.calls[0][0].success as (r: { confirm: boolean }) => void;
    onConfirm({ confirm: true });
    expect(calls.rotateKitchenInvite).toHaveBeenCalledTimes(1);
    expect(page.data.rotatingInvite).toBe(true); // 在途仍锁着
    page.onRotateInvite();
    expect(showModal).toHaveBeenCalledTimes(1);
    release(invite('C2'));
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(page.data).toMatchObject({ inviteCode: 'C2', inviteKitchenName: '老窝', rotatingInvite: false });
    expect(showToast).toHaveBeenLastCalledWith({ title: '旧邀请已作废，已生成新邀请', icon: 'none' });
    expect(page.onShareAppMessage().path).toBe('/pages/onboarding/index?invite=C2');
    // 取消：不发请求、旧码保留、解锁
    page.onRotateInvite();
    (showModal.mock.calls[1][0].success as (r: { confirm: boolean }) => void)({ confirm: false });
    expect(calls.rotateKitchenInvite).toHaveBeenCalledTimes(1);
    expect(page.data).toMatchObject({ inviteCode: 'C2', rotatingInvite: false });
    // 弹窗自己失败（fail 回调）：同样解锁
    page.onRotateInvite();
    (showModal.mock.calls[2][0].fail as () => void)();
    expect(page.data.rotatingInvite).toBe(false);
    // 重置接口报错：Toast 由 api 层负责，页面解锁
    calls.rotateKitchenInvite.mockRejectedValueOnce(new Error('boom'));
    page.onRotateInvite();
    (showModal.mock.calls[3][0].success as (r: { confirm: boolean }) => void)({ confirm: true });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(page.data.rotatingInvite).toBe(false);
    expect(page.data.inviteCode).toBe('C2');
  });

  it('diner/mine：refresh 静默预热邀请码；「邀请家人加入」卡在「今日我来掌勺」上方；onShareAppMessage 与大厨侧同文案同路径', async () => {
    calls.request.mockResolvedValue({ user: { nickname: '小饭' }, kitchen: { name: '老窝' }, currentRole: 'DINER', coinBalance: 1, allowedPaymentTypes: [] });
    calls.dailyCoinStatus.mockResolvedValue({ claimDate: '', claimedToday: false, coinBalance: 1, allowCoinDebt: false });
    calls.coinLedger.mockResolvedValue({ items: [] });
    calls.bills.mockResolvedValue({ view: 'payable', pendingSummary: {}, summary: {}, items: [], convertibleByDiner: null, receiptSummary: null });
    calls.kitchenInvite.mockResolvedValue(invite('D1'));
    const page = await loadPage('pages/diner/mine/index');
    await page.refresh();
    expect(page.data).toMatchObject({ loading: false, inviteCode: 'D1', inviteKitchenName: '老窝' });
    expect(page.onShareAppMessage()).toEqual({ title: TITLE, path: '/pages/onboarding/index?invite=D1' });
    calls.kitchenInvite.mockRejectedValueOnce(new Error('boom'));
    const bare = await loadPage('pages/diner/mine/index');
    await bare.refresh();
    expect(bare.data).toMatchObject({ loading: false, inviteCode: '' });
    expect(bare.onShareAppMessage()).toEqual({ title: '邀请你加入「私家小馆」，今天吃什么由你点', path: '/pages/onboarding/index' });
    const wxml = readFileSync(MP('pages/diner/mine/index.wxml'), 'utf8');
    expect(wxml.match(/open-type="share"/g)).toHaveLength(1);
    expect(wxml.indexOf('邀请家人加入')).toBeLessThan(wxml.indexOf('onSwitchChef'));
    expect(wxml.indexOf('邀请家人加入')).toBeGreaterThan(wxml.indexOf('金币流水'));
    // 两页分享路径写法一致：都 encodeURIComponent 邀请码
    for (const f of ['pages/chef/settings/index.ts', 'pages/diner/mine/index.ts']) {
      const ts = readFileSync(MP(f), 'utf8');
      expect(ts).toContain("'/pages/onboarding/index?invite=' + encodeURIComponent(");
      expect(ts).toContain("'邀请你加入「' + (this.data.inviteKitchenName || '私家小馆') + '」，今天吃什么由你点'");
    }
  });

  it('chef/settings：首次拿到旧码后，再次 refresh 邀请接口失败 → 清空旧码与旧家庭名、分享路径不再带旧码', async () => {
    calls.kitchenMembers.mockResolvedValue({ items: [] });
    calls.dailyCoinStatus.mockResolvedValue({ allowCoinDebt: false });
    calls.kitchenInvite.mockResolvedValueOnce(invite('C1'));
    const page = await loadPage('pages/chef/settings/index');
    page.onShow();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(page.data).toMatchObject({ inviteCode: 'C1', inviteKitchenName: '老窝', inviteMemberCount: 3 });
    calls.kitchenInvite.mockRejectedValueOnce(new Error('boom'));
    page.onShow();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(page.data).toMatchObject({ loading: false, inviteCode: '', inviteKitchenName: '', inviteMemberCount: 0 });
    expect(page.data.members).toHaveLength(0);
    const share = page.onShareAppMessage();
    expect(share.path).not.toContain('C1');
    expect(share).toEqual({ title: '邀请你加入「私家小馆」，今天吃什么由你点', path: '/pages/onboarding/index' });
  });

  it('diner/mine：首次拿到旧码后，再次 refresh 邀请接口失败 → 清空旧码与旧家庭名、分享路径不再带旧码', async () => {
    calls.request.mockResolvedValue({ user: { nickname: '小饭' }, kitchen: { name: '老窝' }, currentRole: 'DINER', coinBalance: 1, allowedPaymentTypes: [] });
    calls.dailyCoinStatus.mockResolvedValue({ claimDate: '', claimedToday: false, coinBalance: 1, allowCoinDebt: false });
    calls.coinLedger.mockResolvedValue({ items: [] });
    calls.bills.mockResolvedValue({ view: 'payable', pendingSummary: {}, summary: {}, items: [], convertibleByDiner: null, receiptSummary: null });
    calls.kitchenInvite.mockResolvedValueOnce(invite('D1'));
    const page = await loadPage('pages/diner/mine/index');
    await page.refresh();
    expect(page.data).toMatchObject({ inviteCode: 'D1', inviteKitchenName: '老窝' });
    calls.kitchenInvite.mockRejectedValueOnce(new Error('boom'));
    await page.refresh();
    expect(page.data).toMatchObject({ inviteCode: '', inviteKitchenName: '', roleText: '食客视角' });
    const share = page.onShareAppMessage();
    expect(share.path).not.toContain('D1');
    expect(share).toEqual({ title: '邀请你加入「私家小馆」，今天吃什么由你点', path: '/pages/onboarding/index' });
  });
});
