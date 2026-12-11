import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Eye,
  EyeOff,
  FileText,
  Image as ImageIcon,
  LockKeyhole,
  Server,
  ShieldCheck,
  Sparkles,
  Video,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { LogoMark } from '../components/Logo.jsx';
import { LogoReveal } from '../components/LogoReveal.jsx';

export function Login() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const from = location.state?.from || '/';

  useEffect(() => {
    if (user) navigate(from, { replace: true });
  }, [user, from, navigate]);

  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await login(username.trim(), password);
      toast.success('Welcome back to your cloud.');
      navigate(from, { replace: true });
    } catch (err) {
      setError(err.message);
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <section className="auth__brand">
        <div className="auth__brand-top">
          <span className="brand-mark brand-mark--lg brand-mark--logo">
            <LogoMark size={52} title="Personal Cloud" />
          </span>
          <div>
            <p className="auth__eyebrow">The Logic Forge</p>
            <h1 className="auth__title">
              Personal <span>Cloud</span>
            </h1>
          </div>
        </div>
        <p className="auth__lede">
          Your files, your hardware, your rules. A private cloud built for everyday storage — no subscriptions, no
          third-party servers, no compromises.
        </p>
        <ul className="auth__points">
          <li>
            <ShieldCheck size={18} />
            <span>
              <strong>Private by design.</strong> Files live on your own machine and are only reachable through your
              secured network.
            </span>
          </li>
          <li>
            <Server size={18} />
            <span>
              <strong>Self-hosted.</strong> Runs quietly on the same computer you already trust with everything else.
            </span>
          </li>
          <li>
            <Sparkles size={18} />
            <span>
              <strong>Fast previews.</strong> Images, PDFs, video, audio, text and CSV open right in the browser.
            </span>
          </li>
        </ul>
        <p className="auth__foot">
          Available anywhere through Tailscale Serve — nothing is exposed to the public internet.
        </p>

        <div className="auth__art" aria-hidden="true">
          <span className="auth__orbit" />
          <span className="auth__art-cloud">
            <LogoReveal size={108} />
          </span>
          <span className="auth-float auth-float--image">
            <ImageIcon size={17} />
          </span>
          <span className="auth-float auth-float--doc">
            <FileText size={17} />
          </span>
          <span className="auth-float auth-float--video">
            <Video size={17} />
          </span>
        </div>
      </section>

      <section className="auth__panel">
        <div className="auth-mobile-brand">
          <span className="brand-mark brand-mark--logo">
            <LogoMark size={30} title="Personal Cloud" />
          </span>
          <span>
            <strong>
              Personal <em>Cloud</em>
            </strong>
            <small>The Logic Forge</small>
          </span>
        </div>
        <form className="auth-card" onSubmit={submit} aria-busy={busy}>
          <div className="auth-card__head">
            <span className="auth-card__badge">
              <ShieldCheck size={13} /> Private access
            </span>
            <h2 className="auth-card__title">Welcome back</h2>
            <p className="auth-card__sub">Sign in with the account created when this cloud was set up.</p>
          </div>

          {error && (
            <div className="auth__error" role="alert">
              {error}
            </div>
          )}

          <label className="field">
            <span className="field__label">Username</span>
            <input
              className="input"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck="false"
              required
              autoFocus
              placeholder="your-username"
            />
          </label>

          <label className="field">
            <span className="field__label">Password</span>
            <span className="input-wrap">
              <input
                className="input"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                required
                placeholder="••••••••"
              />
              <button
                type="button"
                className="input-wrap__btn"
                onClick={() => setShowPassword((current) => !current)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                title={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </span>
          </label>

          <button type="submit" className="btn btn--primary btn--block btn--lg" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
            {!busy && <ArrowRight size={17} />}
          </button>

          <p className="auth__hint">
            <LockKeyhole size={14} />
            <span>Sessions are protected with HTTP-only cookies and expire automatically.</span>
          </p>
        </form>
      </section>
    </div>
  );
}
