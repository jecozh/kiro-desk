import { MenuIcon } from '../common/icons.js';

interface Props {
  navOpen: boolean;
  onToggleNav: () => void;
}

/** The shared office across every live session. The scene and socket land in the office pages task. */
export function SharedOfficePage({ navOpen, onToggleNav }: Props) {
  return (
    <main className="chatpane office-page" data-office="shared" aria-label="Agent office">
      <header className="chats-head">
        <div className="chats-head-row">
          <button
            className="navbtn"
            onClick={onToggleNav}
            aria-label={navOpen ? 'Hide sessions' : 'Show sessions'}
            aria-expanded={navOpen}
          >
            <MenuIcon size={20} />
          </button>
          <h1 className="chats-heading">Office</h1>
        </div>
      </header>
      <div className="office-body">
        <p className="chats-empty">Loading office…</p>
      </div>
    </main>
  );
}
