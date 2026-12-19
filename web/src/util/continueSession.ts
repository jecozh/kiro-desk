import type { ExternalSessionSummary } from '@kiro-desk/shared';

/** The tooltip and accessible name of the mark on a chat that adopted a session from kiro. */
export const EXTERNAL_BADGE = 'Opened from an external session';

/** What the server's refusal of an adopt carries; `ApiError` has these fields. */
interface AdoptFailure {
  status?: number;
  message?: string;
  body?: { lease?: { clientName: string; pid: number }; chatId?: string };
}

const NO_FOLDER = /no longer exists/i;
const SUBAGENT = /subagent/i;

/** The server refused because the session is one a subagent made. */
export function isSubagentRefusal(err: unknown): boolean {
  const e = (err ?? {}) as AdoptFailure;
  return e.status === 400 && SUBAGENT.test(e.message ?? '');
}

/** The words a refused Continue gets in the dialog. The server's own sentence is used where it
 *  already says the right thing, which is the case for a request that failed some other way. */
export function adoptErrorMessage(err: unknown): string {
  const e = (err ?? {}) as AdoptFailure;
  const text = err instanceof Error && err.message ? err.message : 'Something went wrong.';
  if (e.status === 409 && e.body?.lease) {
    const who = e.body.lease.clientName || 'Another program';
    return `${who} has this session open (pid ${e.body.lease.pid}). Close it there, then try again.`;
  }
  if (e.status === 409 && NO_FOLDER.test(text)) return 'The folder this session worked in no longer exists.';
  if (e.status === 403) return 'This session works in a folder outside the file root, so Kiro Desk cannot open it.';
  if (e.status === 404) return 'This session no longer exists.';
  if (e.status === 400 && SUBAGENT.test(text)) return 'Subagent sessions cannot be continued on their own.';
  return text;
}

/** Why Continue is off for a session, or null when nothing known stands in the way. The server
 *  checks again when the button is pressed, so this only saves a doomed request. */
export function continueBlocker(
  summary: ExternalSessionSummary | null,
  opts: { subagent: boolean; live?: boolean },
): string | null {
  if (opts.subagent) return 'Subagent sessions cannot be continued on their own.';
  if (!summary) return null;
  if (summary.outsideRoot) return 'Its folder is outside the file root, so Kiro Desk cannot open it.';
  if (summary.lease && summary.lease.clientName.toLowerCase() !== 'kiro-desk') {
    return `${summary.lease.clientName || 'Another program'} has it open (pid ${summary.lease.pid}). Close it there first.`;
  }
  // A program opened it after the list was read, so the row does not say which.
  if (opts.live && !summary.lease) return 'Another program has it open. Close it there first.';
  return null;
}

export interface DeleteWording {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
}

/** The confirmation for deleting these chats when any of them adopted a session from kiro, or
 *  null when none did and the usual wording stands. Deleting such a chat only removes it from
 *  Kiro Desk: the session stays in kiro. */
export function externalDeleteWording(chats: readonly { source?: 'external' }[]): DeleteWording | null {
  const total = chats.length;
  const kept = chats.filter((c) => c.source === 'external').length;
  if (kept === 0) return null;
  if (kept === total) {
    return {
      title: total === 1 ? 'Remove this chat from Kiro Desk?' : `Remove ${total} chats from Kiro Desk?`,
      message: `${
        total === 1 ? 'The session itself stays' : 'The sessions themselves stay'
      } in kiro, so ${total === 1 ? 'it' : 'they'} will show up again under External sessions.`,
      confirmLabel: 'Remove',
      danger: false,
    };
  }
  return {
    title: `Delete ${total} chats?`,
    message: `${total - kept} of them and their history will be permanently deleted. This can't be undone. The other ${kept} ${
      kept === 1 ? 'is' : 'are'
    } only removed from Kiro Desk: ${kept === 1 ? 'its session stays' : 'their sessions stay'} in kiro and will show up again under External sessions.`,
    confirmLabel: 'Delete',
    danger: true,
  };
}
