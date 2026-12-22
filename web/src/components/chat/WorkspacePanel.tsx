import { useStore, type WorkspaceTab } from '../../state/store.js';
import { CloseIcon } from '../common/icons.js';
import { FileTree } from './FileTree.js';
import { GitChangesPanel } from './GitChangesPanel.js';
import { ArtifactsPanel } from './ArtifactsPanel.js';
import { WorkflowPanel } from './WorkflowPanel.js';
import { KiroConfigPanel } from './KiroConfigPanel.js';

const TABS: { id: WorkspaceTab; label: string }[] = [
  { id: 'files', label: 'Files' },
  { id: 'changes', label: 'Changes' },
  { id: 'artifacts', label: 'Artifacts' },
  { id: 'workflow', label: 'Workflow' },
  { id: 'config', label: 'Config' },
];

export function WorkspacePanel({ chatId }: { chatId: string }) {
  const tab = useStore((s) => s.workspacePanelTab);
  const setTab = useStore((s) => s.setWorkspacePanelTab);
  const setOpen = useStore((s) => s.setWorkspacePanelOpen);

  return (
    <div className="wsp" data-chat-id={chatId}>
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
        {tab === 'workflow' && <WorkflowPanel chatId={chatId} />}
        {tab === 'config' && <KiroConfigPanel chatId={chatId} />}
      </div>
    </div>
  );
}
