import { useState, type FormEvent } from 'react';
import { api, setToken, setUnauthorizedHandler, type Role } from '../services/api';
import { toast, toastError } from '../components/Toast';
import { useLock } from '../lib/hooks';

const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

export function LoginPage({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [passcode, setPasscode] = useState('');
  const [nickname, setNickname] = useState('');
  const [role, setRole] = useState<Role>('DINER');
  const [showPass, setShowPass] = useState(false);
  const [error, setError] = useState('');
  const [busy, run] = useLock();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const nick = nickname.trim();
    if (!passcode) return setError('先输入家庭口令');
    if (!nick) return setError('给自己起个昵称吧');
    if (Array.from(nick).length > 24) return setError('昵称最多 24 个字');
    await run(async () => {
      try {
        const r = await api.webLogin({ passcode, nickname: nick, role });
        setToken(r.token);
        toast(`欢迎回来，${nick}`, 'ok');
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
      <form className="stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor="passcode">家庭口令</label>
          <div className="row" style={{ gap: 8 }}>
            <input id="passcode" className="input grow" type={showPass ? 'text' : 'password'} autoComplete="current-password" autoCapitalize="off" spellCheck={false}
              placeholder="问大厨要的小馆口令" value={passcode} onChange={(e) => setPasscode(e.target.value)} />
            <button type="button" className="btn sm secondary" aria-label={showPass ? '隐藏口令' : '显示口令'} aria-pressed={showPass} onClick={() => setShowPass((v) => !v)}>{showPass ? '隐藏' : '显示'}</button>
          </div>
        </div>
        <div className="field">
          <label htmlFor="nickname">昵称</label>
          <input id="nickname" className="input" type="text" autoComplete="nickname" maxLength={24}
            placeholder="第一次用就给自己起一个" value={nickname} onChange={(e) => setNickname(e.target.value)} />
        </div>
        <div className="field">
          <label>初始身份</label>
          <div className="seg" role="radiogroup" aria-label="初始身份">
            <button type="button" className={role === 'DINER' ? 'on' : ''} onClick={() => setRole('DINER')}>🍽 食客</button>
            <button type="button" className={role === 'CHEF' ? 'on' : ''} onClick={() => setRole('CHEF')}>👨‍🍳 大厨</button>
          </div>
          <p className="tiny muted">之后随时在「我的」里切换视角</p>
        </div>
        <p className="tiny muted" style={{ textAlign: 'center' }}>同一昵称在不同手机浏览器登录会自动认出同一成员，账单与金币自动接上。</p>
        {error && <div className="error-box" role="alert">{error}</div>}
        <button className="btn lg" type="submit" disabled={busy}>{busy ? '进门ing…' : '进门吃饭'}</button>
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
