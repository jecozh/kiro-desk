import { BUILT_IN_COMMANDS } from './ComposerPopover.js';
import { useStore } from '../../state/store.js';
import { TerminalIcon } from '../common/icons.js';

/** Built-in composer commands as quiet mono rows on the new-chat splash. */
export function DraftCommands() {
  const prefillComposer = useStore((s) => s.prefillComposer);
  const draftProjectId = useStore((s) => s.draftProjectId);

  return (
    <>
      <div className="draft-commands" role="group" aria-label="Composer commands">
        {BUILT_IN_COMMANDS.map((cmd) => (
          <button
            key={cmd.name}
            type="button"
            className="draft-cmd"
            onClick={() => prefillComposer(`${cmd.label} `)}
            title={cmd.description}
          >
            <TerminalIcon size={13} className="draft-cmd-icon" />
            <span className="draft-cmd-label">{cmd.label}</span>
            <span className="draft-cmd-desc">{cmd.description}</span>
          </button>
        ))}
      </div>
      <p className="draft-hint">
        {draftProjectId ? 'Type @ to mention files or folders' : 'Choose a folder to mention files'}
      </p>
    </>
  );
}
