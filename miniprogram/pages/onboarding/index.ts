import { Role } from '../../shared/constants';
import { request, silentRelogin, api, getBaseUrl, getRole, getToken, goRoleHome, isRole, joinWithPreToken, setBaseUrl, setRole, setToken, type Me } from '../../services/api';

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

const CHEF_STATUS_TEXT: Record<string, string> = { OPEN: '火力全开', TIRED_QUICK_ONLY: '有点累·优先快手菜', STRIKE_SWAP: '今日罢工' };

Page({
  data: { passcode: '', role: 'DINER' as Role, loading: false, checking: true, error: '', baseUrl: getBaseUrl() },
  /** 冷启动 / 重进：已入驻的老用户不停留在入驻页，直接落到当前角色主页 */
  async onLoad() {
    try {
      await enterIfJoined();
    } finally {
      this.setData({ checking: false });
    }
  },
  onPasscode(e: WechatMiniprogram.Input) {
    this.setData({ passcode: e.detail.value, error: '' });
  },
  onPickRole(e: WechatMiniprogram.TouchEvent<{ role: Role }>) {
    this.setData({ role: e.currentTarget.dataset.role });
  },
  onBaseUrl(e: WechatMiniprogram.Input) {
    this.setData({ baseUrl: e.detail.value });
  },
  onSaveBaseUrl() {
    setBaseUrl(this.data.baseUrl.trim() || 'https://xiaofan.store/api/v1');
    wx.showToast({ title: '已保存', icon: 'success' });
  },
  async onJoin() {
    if (!this.data.passcode) {
      this.setData({ error: '请输入家庭口令' });
      return;
    }
    this.setData({ loading: true, error: '' });
    try {
      // 1) 微信静默登录拿「预登录态」 2) 口令入驻 3) 落到对应视角首页
      const { code } = await new Promise<WechatMiniprogram.LoginSuccessCallbackResult>((resolve, reject) => wx.login({ success: resolve, fail: reject }));
      const login = await api.wxLogin(code);
      const preToken = login.token ?? login.preToken ?? '';
      const joined = await joinWithPreToken(preToken, this.data.passcode, this.data.role);
      setToken(joined.token);
      setRole(joined.currentRole);
      goRoleHome(joined.currentRole);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '入驻失败';
      this.setData({ error: msg });
    } finally {
      this.setData({ loading: false });
    }
  },
  _CHEF_STATUS_TEXT: CHEF_STATUS_TEXT,
});
