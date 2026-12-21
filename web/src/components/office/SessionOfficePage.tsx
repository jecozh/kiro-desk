import { Link } from 'react-router';
import { useStore } from '../../state/store.js';
import { pathForChat } from '../../util/route.js';
import { ArrowLeftIcon, MenuIcon } from '../common/icons.js';

interface Props {
  chatId: string;
  navOpen: boolean;
  onToggleNav: () => void;
}

/** The open chat's agent office. The scene and agent list land in the office pages task. */
export function SessionOfficePage({ chatId, navOpen, onToggleNav }: Props) {
  const agents = useStore((s) => s.officeAgents);
  const live = useStore((s) => s.officeLive);
  return (
    <main className="chatpane office-page" data-office="session" aria-label="Agent office">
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
          <h1 className="chats-heading">Agent office</h1>
          <Link className="office-back" to={pathForChat(chatId)}>
            <ArrowLeftIcon size={14} />
            Back to chat
          </Link>
          <span className="office-status">{live ? 'Live' : 'Offline'}</span>
        </div>
      </header>
      <div className="office-body">
        {agents.length === 0 ? (
          <p className="chats-empty">Loading office…</p>
        ) : (
          <ul className="office-agent-list">
            {agents.map((agent) => (
              <li key={agent.id} className="office-agent-row">
                <span className="office-agent-name">{agent.name}</span>
                <span className="office-agent-activity">{agent.activity?.label ?? agent.status}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
