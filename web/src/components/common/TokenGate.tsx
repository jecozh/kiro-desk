import { useState } from 'react';
import { login } from '../../api/rest.js';

/** First-run token entry. Kiro Desk needs the shared secret to reach the server. */
export function TokenGate({ onReady }: { onReady: () => void }) {
  const [token, setTok] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const submit = async () => {
    setChecking(true);
    setError(null);
    try {
      // Exchange the shared secret for an httpOnly session cookie.
      await login(token.trim());
      onReady();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="gate">
      <svg
        className="gate-frame"
        viewBox="0 0 320 8"
        width="320"
        height="8"
        preserveAspectRatio="none"
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinecap="round"
        aria-hidden
      >
        <path d="M0 7.5h320" vectorEffect="non-scaling-stroke" />
        <path d="M1 1v6.5M319 1v6.5M80 4v3.5M240 4v3.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <img className="gate-logo" src="/logo.svg" alt="" />
      <h1 className="gate-title">Kiro Desk</h1>
      <p className="gate-sub">Enter your access token to continue.</p>
      <input
        className="gate-input"
        type="password"
        value={token}
        placeholder="access token"
        aria-label="Access token"
        autoComplete="off"
        onChange={(e) => setTok(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      <button className="btn-primary gate-btn" onClick={submit} disabled={checking}>
        {checking ? 'Checking…' : 'Continue'}
      </button>
      {error && (
        <p className="gate-error" role="alert">
          {error}
        </p>
      )}
      <p className="gate-hint">
        Don't have it? On the machine running Kiro Desk, run <code>kiro-desk token</code>.
      </p>
      <svg
        className="gate-frame gate-frame-bottom"
        viewBox="0 0 320 8"
        width="320"
        height="8"
        preserveAspectRatio="none"
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinecap="round"
        aria-hidden
      >
        <path d="M0 0.5h320" vectorEffect="non-scaling-stroke" />
        <path d="M1 7V0.5M319 7V0.5M80 4V0.5M240 4V0.5" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}
