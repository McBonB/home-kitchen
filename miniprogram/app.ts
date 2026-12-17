import { Role, ROLES } from './shared/constants';
import { getToken, getRole } from './services/api';

interface IGlobalData {
  role: Role;
  hasToken: boolean;
  /** 🎲 盲盒「全部加购」交给点菜页的暂存（点菜页 onShow 取走并清空） */
  pendingBlindbox: Array<{ dishId: string; quantity: number }>;
}

App<{
  globalData: IGlobalData;
}>({
  onLaunch() {
    const stored = getRole();
    this.globalData.role = (ROLES as readonly string[]).includes(stored) ? (stored as Role) : 'DINER';
    this.globalData.hasToken = !!getToken();
  },
  globalData: {
    role: 'DINER',
    hasToken: false,
    pendingBlindbox: [],
  },
});
