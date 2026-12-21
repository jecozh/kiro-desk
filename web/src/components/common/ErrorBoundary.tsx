import { Component, type ErrorInfo, type ReactNode } from 'react';

const PREF_PREFIX = 'kiro-desk.';

/** Removes only Kiro Desk's local UI preferences from storage. */
export function clearUiPreferences(
  storage: Pick<Storage, 'length' | 'key' | 'removeItem'> | undefined = safeStorage(),
): void {
  if (!storage) return;
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && key.startsWith(PREF_PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    try {
      storage.removeItem(key);
    } catch {
      // storage is unavailable; reload still runs
    }
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function resetUiPreferencesAndReload(): void {
  clearUiPreferences();
  if (typeof window !== 'undefined') window.location.reload();
}

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** Catches render crashes and offers a one-click local UI reset. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Kiro Desk UI error:', error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="error-boundary" role="alert">
        <div className="error-boundary-card">
          <h1 className="error-boundary-title">Something went wrong</h1>
          <p className="error-boundary-message">
            {this.state.error.message || 'Kiro Desk hit an unexpected UI error.'}
          </p>
          <div className="error-boundary-actions">
            <button
              type="button"
              className="btn-primary"
              onClick={() => resetUiPreferencesAndReload()}
            >
              Reset UI Preferences &amp; Reload
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => this.setState({ error: null })}
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }
}
