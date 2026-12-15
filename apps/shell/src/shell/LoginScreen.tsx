import { useState, type FormEvent } from 'react';
import qiyaoMark from '../assets/qiyao-mark.svg';
import whiteDwarf from '../portal/assets/white-dwarf-desktop.webp';
import { useSessionStore } from '../session/sessionStore';
import './login-screen.css';

export function LoginScreen() {
  const signIn = useSessionStore((state) => state.signIn);
  const error = useSessionStore((state) => state.error);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    setBusy(true);
    await signIn(email, password);
    setBusy(false);
  };

  return (
    <div className="login-screen">
      <div className="login-layout">
        <div className="login-intro">
          <img className="login-scene" src={whiteDwarf} alt="" width="1774" height="887" />
          <div className="login-brand">
            <a className="login-mark" href="/" aria-label="返回七曜首页">
              <img src={qiyaoMark} alt="" width="28" height="28" />
              <span>七曜</span>
            </a>
            <p className="login-product">数字员工工作台</p>
          </div>
        </div>
        <main className="login-panel">
          <header>
            <h1>登录工作台</h1>
            <p>请使用七曜账号的邮箱和密码登录。</p>
          </header>

          <form className="login-form" onSubmit={submit} aria-label="登录">
            {error ? (
              <p className="login-error" role="alert">
                {error}
              </p>
            ) : null}

            <label className="login-field">
              <span>邮箱</span>
              <input
                type="email"
                name="email"
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@company.com"
                required
              />
            </label>

            <label className="login-field">
              <span>密码</span>
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="请输入密码"
                required
              />
            </label>

            <button type="submit" className="login-submit" disabled={busy}>
              {busy ? '正在登录…' : '登录'}
            </button>
          </form>
        </main>
      </div>
    </div>
  );
}
