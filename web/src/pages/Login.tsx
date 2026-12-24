import { useState, type FormEvent } from 'react';
import { api, setToken, setUnauthorizedHandler, type Role } from '../services/api';
import { toast, toastError } from '../components/Toast';
import { useLock } from '../lib/hooks';

const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

export function LoginPage({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [passcode, setPasscode] = useState('');
  const [nickname, setNickname] = useState('');
  const [mode, setMode] = useState<'passcode' | 'invite'>('passcode');
  const [inviteCode, setInviteCode] = useState('');
  // 默认进大厨管理后台（网页版主要是大厨在电脑上管菜单）；食客视角仍可点切
  const [role, setRole] = useState<Role>('CHEF');
  const [showPass, setShowPass] = useState(false);
  const [error, setError] = useState('');
  const [busy, run] = useLock();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const nick = nickname.trim();
    const code = inviteCode.trim();
    if (mode === 'passcode' && !passcode) return setError('先输入家庭口令');
    if (mode === 'invite' && !code) return setError('先输入家庭邀请码');
    if (!nick) return setError('给自己起个昵称吧');
    if (Array.from(nick).length > 24) return setError('昵称最多 24 个字');
    await run(async () => {
      try {
        const r = mode === 'passcode'
          ? await api.webLogin({ passcode, nickname: nick, role })
          : await api.webLoginByInvite({ inviteCode: code, nickname: nick, role });
        setToken(r.token);
        toast(`欢迎回来，${nick}`, 'ok');
        sessionStorage.removeItem('hk_admin_preview');
        onLoggedIn();
      } catch (err) {
        setError(err instanceof Error ? err.message : '登录失败');
        toastError(err);
      }
    });
  };

  return (
    <div className="login-page safe-top">
      <div className="stack" style={{ alignItems: 'center', textAlign: 'center' }}>
        <img className="login-logo" src="/kitchen/icon.svg" alt="" />
        <div>
          <h1 className="page-title" style={{ fontSize: 28 }}>私家小馆</h1>
          <p className="muted small" style={{ marginTop: 4 }}>口令进门，今天吃什么由你点</p>
        </div>
      </div>
      <div className="seg" role="tablist" aria-label="登录方式">
        <button type="button" role="tab" aria-selected={mode === 'passcode'} className={mode === 'passcode' ? 'on' : ''} onClick={() => { setMode('passcode'); setError(''); }}>家庭口令</button>
        <button type="button" role="tab" aria-selected={mode === 'invite'} className={mode === 'invite' ? 'on' : ''} onClick={() => { setMode('invite'); setError(''); }}>家庭邀请码</button>
      </div>
      <form className="stack" onSubmit={submit}>
        {mode === 'passcode' ? (
          <div className="field">
            <label htmlFor="passcode">家庭口令</label>
            <div className="row" style={{ gap: 8 }}>
              <input id="passcode" className="input grow" type={showPass ? 'text' : 'password'} autoComplete="current-password" autoCapitalize="off" spellCheck={false}
                placeholder="问大厨要的小馆口令" value={passcode} onChange={(e) => setPasscode(e.target.value)} />
              <button type="button" className="btn sm secondary" aria-label={showPass ? '隐藏口令' : '显示口令'} aria-pressed={showPass} onClick={() => setShowPass((v) => !v)}>{showPass ? '隐藏' : '显示'}</button>
            </div>
          </div>
        ) : (
          <div className="field">
            <label htmlFor="inviteCode">家庭邀请码</label>
            <input id="inviteCode" className="input" type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={64}
              placeholder="在小程序「小馆设置」或「我的」获取 7 天邀请码" value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} />
          </div>
        )}
        <div className="field">
          <label htmlFor="nickname">昵称</label>
          <input id="nickname" className="input" type="text" autoComplete="nickname" maxLength={24}
            placeholder="第一次用就给自己起一个" value={nickname} onChange={(e) => setNickname(e.target.value)} />
        </div>
        <div className="field">
          <label>初始身份</label>
          <div className="seg" role="radiogroup" aria-label="初始身份">
            <button type="button" className={role === 'CHEF' ? 'on' : ''} onClick={() => setRole('CHEF')}>👨‍🍳 大厨管理后台</button>
            <button type="button" className={role === 'DINER' ? 'on' : ''} onClick={() => setRole('DINER')}>🍽 食客视角</button>
          </div>
          <p className="tiny muted">之后随时在「我的」里切换视角</p>
        </div>
        <p className="tiny muted" style={{ textAlign: 'center' }}>同一昵称在不同手机浏览器登录会自动认出同一成员，账单与金币自动接上。</p>
        {error && <div className="error-box" role="alert">{error}</div>}
        <button className="btn lg" type="submit" disabled={busy}>{busy ? '进门ing…' : role === 'CHEF' ? '进入管理后台' : '进门吃饭'}</button>
      </form>
      {isIos() && !isStandalone() && (
        <div className="ios-tip">
          <span style={{ fontSize: 20 }}>📱</span>
          <span>想像 App 一样全屏用？Safari 底部「分享」→「添加到主屏幕」，桌面点图标直接进小馆。</span>
        </div>
      )}
      <p className="tiny" style={{ textAlign: 'center', color: 'var(--text-3)' }}>登录态会保存在本机，7 天内免输口令</p>
    </div>
  );
}

export function installUnauthorizedHandler(goLogin: () => void) {
  setUnauthorizedHandler(() => { toast('登录已过期，请重新登录', 'err'); goLogin(); });
}
