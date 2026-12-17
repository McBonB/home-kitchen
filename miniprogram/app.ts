import { Role, ROLES } from '../shared/constants';
import { getToken, getRole } from './services/api';

interface IGlobalData {
  role: Role;
  hasToken: boolean;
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
  },
});
