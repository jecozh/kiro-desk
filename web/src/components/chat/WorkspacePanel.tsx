import { useState } from 'react';
import { useStore } from '../../state/store.js';
import { CloseIcon } from '../common/icons.js';
import { FileTree } from './FileTree.js';
import { GitChangesPanel } from './GitChangesPanel.js';
import { ArtifactsPanel } from './ArtifactsPanel.js';

type Tab = 'files' | 'changes' | 'artifacts';
const TABS: { id: Tab; label: string }[] = [
  { id: 'files', label: 'Files' },
  { id: 'changes', label: 'Changes' },
  { id: 'artifacts', label: 'Artifacts' },
];

export function WorkspacePanel({ chatId }: { chatId: string }) {
  const [tab, setTab] = useState<Tab>('files');
  const setOpen = useStore((s) => s.setWorkspacePanelOpen);

  return (
    <div className="wsp">
      <div className="wsp-tabs" role="tablist" aria-label="Workspace">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`wsp-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="wsp-panel"
            className={`wsp-tab${tab === t.id ? ' is-active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
        <button
          type="button"
          className="ftree-close wsp-close"
          onClick={() => setOpen(false)}
          title="Close workspace panel"
          aria-label="Close workspace panel"
        >
          <CloseIcon size={15} />
        </button>
      </div>
      <div className="wsp-body" role="tabpanel" id="wsp-panel" aria-labelledby={`wsp-tab-${tab}`}>
        {tab === 'files' && <FileTree chatId={chatId} />}
        {tab === 'changes' && <GitChangesPanel chatId={chatId} />}
        {tab === 'artifacts' && <ArtifactsPanel />}
      </div>
    </div>
  );
}
