import { Role } from '../../../shared/constants';
import { api, getBaseUrl, goRoleHome, joinWithPreToken, setBaseUrl, setRole, setToken } from '../../services/api';

const CHEF_STATUS_TEXT: Record<string, string> = { OPEN: '火力全开', TIRED_QUICK_ONLY: '有点累·优先快手菜', STRIKE_SWAP: '今日罢工' };

Page({
  data: { passcode: '', role: 'DINER' as Role, loading: false, error: '', baseUrl: getBaseUrl() },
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
