import { api, setRole, setToken, goRoleHome } from '../../../services/api';

// 大厨 Tab 占位页：内嵌自定义底部导航；「切回食客」走 PATCH /auth/role
Page({
  data: {},
  onShow() {
    const tabbar = this.selectComponent('#tabbar') as unknown as { init: () => void } | null;
    tabbar?.init();
  },
  async onBackDiner() {
    const res = await api.switchRole('DINER');
    setToken(res.token);
    setRole(res.currentRole);
    goRoleHome(res.currentRole);
  },
});
