import {
  emptyObservabilitySnapshot,
  type KiroDeskEventPayload,
  type ObservabilitySnapshot,
} from '@kiro-desk/shared';

/** Folds the event stream into the live snapshot. Pure and deterministic. */
export class TurnState {
  private snapshot: ObservabilitySnapshot = emptyObservabilitySnapshot();

  get(): ObservabilitySnapshot {
    return this.snapshot;
  }

  apply(payload: KiroDeskEventPayload): ObservabilitySnapshot {
    const s = this.snapshot;
    switch (payload.kind) {
      case 'turn_started':
        this.snapshot = { ...s, turnStatus: 'running' };
        break;
      case 'turn_ended':
      case 'turn_error':
        this.snapshot = { ...s, turnStatus: 'idle', waitingChoice: undefined, waitingPermission: undefined };
        break;
      case 'process_exited':
        // Nothing a dead process was doing is still in flight, compaction included: only a
        // completed/failed notification clears that, and while set it disables the composer.
        this.snapshot = { ...s, turnStatus: 'idle', compacting: false, waitingChoice: undefined, waitingPermission: undefined };
        break;
      case 'choice_waiting':
        this.snapshot = { ...s, waitingChoice: payload.toolCallId };
        break;
      case 'choice_settled':
        if (s.waitingChoice === payload.toolCallId) this.snapshot = { ...s, waitingChoice: undefined };
        break;
      case 'permission_waiting':
        this.snapshot = { ...s, waitingPermission: payload.permission };
        break;
      case 'permission_settled':
        if (s.waitingPermission?.requestId === payload.requestId) {
          this.snapshot = { ...s, waitingPermission: undefined };
        }
        break;
      case 'metadata':
        this.snapshot = {
          ...s,
          contextUsagePercentage:
            payload.params.contextUsagePercentage ?? s.contextUsagePercentage,
          contextBreakdown: payload.params.contextBreakdown ?? s.contextBreakdown,
          sessionCredits: payload.params.sessionCredits ?? s.sessionCredits,
        };
        break;
      case 'compaction':
        this.snapshot = { ...s, compacting: payload.params.status.type === 'started' };
        break;
      default:
        break;
    }
    return this.snapshot;
  }

  /** Seed context usage from kiro's persisted metadata on resume. */
  seed(contextUsagePercentage: number): void {
    this.snapshot = { ...this.snapshot, contextUsagePercentage };
  }
}
