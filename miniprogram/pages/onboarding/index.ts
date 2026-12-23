import { Role } from '../../shared/constants';
import { request, silentRelogin, api, getRole, getToken, goRoleHome, isRole, invitePreview, joinWithPreToken, createKitchenWithToken, joinByInviteWithToken, setRole, setToken, type Me, type InvitePreview } from '../../services/api';

type Mode = 'choose' | 'invite' | 'inviteInvalid';
interface CurrentKitchen { id: string; name: string; role: Role }

/** 已有有效登录态 → 按当前角色直接进主页；返回 true 表示已跳转 */
export async function enterIfJoined(): Promise<boolean> {
  // 1) 本地有 token：用 /auth/me 校验仍有效（401 不跳回入驻页，由这里决定去留）
  if (getToken()) {
    try {
      const me = await request<Me>('/auth/me', { silent: true, noReenter: true });
      if (isRole(me.currentRole)) {
        setRole(me.currentRole);
        goRoleHome(me.currentRole);
        return true;
      }
    } catch {
      setToken(''); // token 失效，走下面的静默重登
    }
  }
  // 2) 没有本地 token（或已失效）：静默 wx.login，已入驻过就直接换到新 token 进主页
  if (await silentRelogin()) {
    const role = getRole();
    if (isRole(role)) {
      goRoleHome(role);
      return true;
    }
  }
  return false;
}

/** 分享卡片带来的邀请码：坏转义（孤立的 % 等）不抛、不丢，按原样交给后端判失效 */
export function decodeInvite(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  try {
    return decodeURIComponent(s).trim();
  } catch {
    return s;
  }
}

/** 静默识别当前所在家庭：没登录态就先静默重登一次；拿不到一律当「新用户」，绝不在这里跳页 */
async function detectCurrentKitchen(): Promise<CurrentKitchen | null> {
  if (!getToken()) await silentRelogin();
  if (!getToken()) return null;
  try {
    const me = await request<Me>('/auth/me', { silent: true, noReenter: true });
    return isRole(me.currentRole) ? { id: me.kitchen.id, name: me.kitchen.name, role: me.currentRole } : null;
  } catch {
    setToken('');
    return null;
  }
}

/** 没有本地 token 时：微信静默登录拿「预登录态」（已入驻则直接是正式 token） */
async function loginToken(): Promise<string> {
  const { code } = await new Promise<WechatMiniprogram.LoginSuccessCallbackResult>((resolve, reject) => wx.login({ success: resolve, fail: reject }));
  const login = await api.wxLogin(code);
  return login.token ?? login.preToken ?? '';
}

Page({
  data: {
    checking: true,
    mode: 'choose' as Mode,
    role: 'DINER' as Role,
    // 邀请卡片态
    inviteCode: '',
    inviteKitchenName: '',
    currentKitchenId: '',
    currentKitchenName: '',
    currentRole: 'DINER' as Role,
    submitting: false,
    loading: false,
    error: '',
    // 兜底口令框（默认折叠）
    passcodeOpen: false,
    passcode: '',
  },

  /** 冷启动：带 ?invite= 走邀请卡片；否则老用户秒进主页、新用户看「创建 / 加入」两张卡 */
  async onLoad(options: Record<string, string | undefined> = {}) {
    const code = decodeInvite(options.invite);
    try {
      if (code) await this.enterWithInvite(code);
      else await this.enterCold();
    } finally {
      this.setData({ checking: false });
    }
  },

  async enterCold() {
    if (await enterIfJoined()) return;
    this.setData({ mode: 'choose', role: 'CHEF' });
  },

  /** 场景 A：绝不静默跳过邀请——先看清「我在哪个家」和「邀请还有效吗」，再决定给哪张卡 */
  async enterWithInvite(code: string) {
    const [current, preview] = await Promise.all([detectCurrentKitchen().catch(() => null), invitePreviewSafe(code)]);
    const base = { inviteCode: code, currentKitchenId: current?.id ?? '', currentKitchenName: current?.name ?? '', currentRole: current?.role ?? ('DINER' as Role) };
    if (!preview.valid) {
      this.setData({ ...base, mode: 'inviteInvalid' });
      return;
    }
    if (current && current.id === preview.kitchenId) {
      wx.showToast({ title: '你已经在这个家里啦', icon: 'none' });
      goRoleHome(current.role);
      return;
    }
    this.setData({ ...base, mode: 'invite', inviteKitchenName: preview.kitchenName, role: 'DINER' });
  },

  onPickRole(e: WechatMiniprogram.TouchEvent<{ role: Role }>) {
    this.setData({ role: e.currentTarget.dataset.role });
  },

  // ---------- 场景 A：接受邀请 ----------
  async onAcceptInvite() {
    if (this.data.submitting || !this.data.inviteCode) return; // 防连点
    this.setData({ submitting: true, error: '' });
    try {
      const token = getToken() || (await loginToken());
      if (!token) throw new Error('微信登录没成功，请再试一次');
      const joined = await joinByInviteWithToken(token, this.data.inviteCode, this.data.role);
      setToken(joined.token);
      setRole(joined.currentRole);
      goRoleHome(joined.currentRole);
    } catch (e) {
      // 按真实结果说：再问一次预览，码确实失效 / 被重置才换失效卡；其余（满 3 个家庭、网络）照实报错
      const again = await invitePreviewSafe(this.data.inviteCode);
      if (!again.valid && again.reason !== 'UNREACHABLE') this.setData({ mode: 'inviteInvalid', inviteKitchenName: '' });
      else this.setData({ error: e instanceof Error && e.message ? e.message : '加入没成功，请稍后再试' });
    } finally {
      this.setData({ submitting: false });
    }
  },
  /** 已在别的家 / 邀请失效：不切换，按刚识别到的当前身份回现在的家 */
  onStayCurrent() {
    goRoleHome(this.data.currentRole);
  },
  /** 失效卡 / 邀请卡上的「回去」：清掉邀请态，回到「创建 / 加入」选择 */
  onBackToChoose() {
    this.setData({ mode: 'choose', inviteCode: '', inviteKitchenName: '', role: 'CHEF', error: '', passcodeOpen: false });
  },
  // ---------- 场景 B：一键创建我的家庭 ----------
  async onCreateKitchen() {
    if (this.data.submitting) return; // 防连点
    this.setData({ submitting: true, error: '' });
    try {
      const token = getToken() || (await loginToken());
      if (!token) throw new Error('微信登录没成功，请再试一次');
      const created = await createKitchenWithToken(token, this.data.role);
      setToken(created.token);
      setRole(created.currentRole);
      goRoleHome(created.currentRole);
    } catch (e) {
      this.setData({ error: e instanceof Error && e.message ? e.message : '创建没成功，请稍后再试' });
    } finally {
      this.setData({ submitting: false });
    }
  },

  // ---------- 兜底：家庭口令（老用户） ----------
  onTogglePasscode() {
    this.setData({ passcodeOpen: !this.data.passcodeOpen });
  },
  onPasscode(e: WechatMiniprogram.Input) {
    this.setData({ passcode: e.detail.value, error: '' });
  },
  async onJoin() {
    if (!this.data.passcode) {
      this.setData({ error: '请输入家庭口令' });
      return;
    }
    if (this.data.loading) return; // 防连点
    this.setData({ loading: true, error: '' });
    try {
      // 1) 微信静默登录拿「预登录态」 2) 口令入驻 3) 落到对应视角首页
      const preToken = await loginToken();
      const joined = await joinWithPreToken(preToken, this.data.passcode, this.data.role);
      setToken(joined.token);
      setRole(joined.currentRole);
      goRoleHome(joined.currentRole);
    } catch (e) {
      const msg = e instanceof Error && e.message ? e.message : '入驻失败';
      this.setData({ error: msg });
    } finally {
      this.setData({ loading: false });
    }
  },
});

/** 预览接口失败（网络断等）与「码无效」走同一张温和失效卡，不把技术报错甩给人 */
async function invitePreviewSafe(code: string): Promise<InvitePreview> {
  try {
    return await invitePreview(code);
  } catch {
    return { valid: false, reason: 'UNREACHABLE' };
  }
}
