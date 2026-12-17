import { Role } from '../../../shared/constants';
import { api, Me, setRole, setToken, goRoleHome } from '../../../services/api';

Page({
  data: { me: null as Me | null, daily: null as { claimed: boolean; amount: number } | null, roleText: '' },
  async onShow() {
    this.getTabBar()?.init?.();
    try {
      const [me, daily] = await Promise.all([api.me(), api.dailyCoinStatus()]);
      this.setData({ me, daily, roleText: me.currentRole === 'CHEF' ? '大厨视角' : '食客视角' });
    } catch {
      /* handled */
    }
  },
  onGoBills() {
    wx.showToast({ title: '账单页在第 5 件开放', icon: 'none' });
  },
  async onSwitchChef() {
    const role: Role = 'CHEF';
    const res = await api.switchRole(role);
    setToken(res.token);
    setRole(res.currentRole);
    goRoleHome(res.currentRole);
  },
});
