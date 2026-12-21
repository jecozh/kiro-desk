// Maps an agent's reported activity onto a place in the office (station) and a sprite pose.
// Pure and DOM-free: the scene model and the sprite renderer both read from here.

import type { ActivityKind, OfficeAgent, OfficeAgentStatus } from '@kiro-desk/shared';

/** A place in a room where an agent works or rests. */
export type OfficeStation =
  | 'desk'
  | 'library'
  | 'cabinet'
  | 'workbench'
  | 'terminal'
  | 'whiteboard'
  | 'planning'
  | 'lead'
  | 'door'
  | 'lounge'
  | 'archive'
  | 'failed';

/** A character sprite pose, plus `walk` while travelling. */
export type OfficePose =
  | 'idle'
  | 'typing'
  | 'thinking'
  | 'reading'
  | 'searching'
  | 'editing'
  | 'running'
  | 'fetching'
  | 'browsing'
  | 'planning'
  | 'delegating'
  | 'waiting'
  | 'compacting'
  | 'sleeping'
  | 'error'
  | 'walk';

export const STATIONS: readonly OfficeStation[] = [
  'desk',
  'library',
  'cabinet',
  'workbench',
  'terminal',
  'whiteboard',
  'planning',
  'lead',
  'door',
  'lounge',
  'archive',
  'failed',
];

export const POSES: readonly OfficePose[] = [
  'idle',
  'typing',
  'thinking',
  'reading',
  'searching',
  'editing',
  'running',
  'fetching',
  'browsing',
  'planning',
  'delegating',
  'waiting',
  'compacting',
  'sleeping',
  'error',
  'walk',
];

export const ACTIVITY_KINDS: readonly ActivityKind[] = [
  'thinking',
  'replying',
  'reading',
  'searching',
  'editing',
  'running',
  'fetching',
  'browsing',
  'planning',
  'delegating',
  'waitingPermission',
  'waitingChoice',
  'compacting',
  'idle',
  'done',
  'failed',
  'stopped',
];

/** Exhaustive over every ActivityKind; the Record type makes a missing kind a compile error. */
const STATION_BY_KIND: Record<ActivityKind, OfficeStation> = {
  thinking: 'desk',
  replying: 'desk',
  reading: 'library',
  searching: 'cabinet',
  editing: 'workbench',
  running: 'terminal',
  fetching: 'whiteboard',
  browsing: 'whiteboard',
  planning: 'planning',
  delegating: 'lead',
  waitingPermission: 'door',
  waitingChoice: 'door',
  compacting: 'archive',
  idle: 'lounge',
  done: 'lounge',
  failed: 'failed',
  stopped: 'lounge',
};

const POSE_BY_KIND: Record<ActivityKind, OfficePose> = {
  thinking: 'thinking',
  replying: 'typing',
  reading: 'reading',
  searching: 'searching',
  editing: 'editing',
  running: 'running',
  fetching: 'fetching',
  browsing: 'browsing',
  planning: 'planning',
  delegating: 'delegating',
  waitingPermission: 'waiting',
  waitingChoice: 'waiting',
  compacting: 'compacting',
  idle: 'idle',
  done: 'sleeping',
  failed: 'error',
  stopped: 'idle',
};

/** The station for an activity. Unknown runtime values fall back to the lounge. */
export function stationForActivity(kind: ActivityKind): OfficeStation {
  return STATION_BY_KIND[kind] ?? 'lounge';
}

/** The pose for an activity. Unknown runtime values fall back to idle. */
export function poseForActivity(kind: ActivityKind): OfficePose {
  return POSE_BY_KIND[kind] ?? 'idle';
}

/** Status fallback when an agent has no activity yet: never invent a tool kind. */
const KIND_BY_STATUS: Partial<Record<OfficeAgentStatus, ActivityKind>> = {
  failed: 'failed',
  stopped: 'stopped',
  completed: 'done',
  waiting: 'waitingPermission',
};

/** The kind to render for an agent: its reported activity, else what its status implies. */
export function activityKindOf(
  agent: Pick<OfficeAgent, 'activity' | 'status'>,
): ActivityKind {
  if (agent.activity) return agent.activity.kind;
  return KIND_BY_STATUS[agent.status] ?? 'idle';
}
