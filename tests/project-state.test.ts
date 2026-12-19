// Pure client state for projects: ordering, upsert/remove, the route helpers, and the store.

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { matchPath, matchRoutes } from 'react-router';
import type { ChatSummary, ProjectSummary } from '@kiro-desk/shared';
import { removeProject, sortProjects, upsertProject } from '../web/src/state/projects.js';
import { clearProject } from '../web/src/state/chats.js';
import { useStore } from '../web/src/state/store.js';
import {
  CHAT_ROUTE,
  DRAFT_PATH,
  PROJECT_DRAFT_ROUTE,
  pathForChat,
  pathForProjectDraft,
} from '../web/src/util/route.js';

const project = (id: string, lastUsedAt: string, over: Partial<ProjectSummary> = {}): ProjectSummary => ({
  projectId: id,
  name: `name-${id}`,
  cwd: `/work/${id}`,
  createdAt: '2025-01-01T00:00:00.000Z',
  lastUsedAt,
  ...over,
});

const chat = (id: string, projectId?: string): ChatSummary =>
  ({ chatId: id, projectId, title: id, updatedAt: '' }) as unknown as ChatSummary;

describe('project ordering', () => {
  it('puts the most recently used first, without touching the input', () => {
    const input = [project('a', '2025-01-02'), project('b', '2025-03-01'), project('c', '2025-02-01')];
    assert.deepEqual(sortProjects(input).map((p) => p.projectId), ['b', 'c', 'a']);
    assert.deepEqual(input.map((p) => p.projectId), ['a', 'b', 'c']);
  });

  it('breaks a tie by creation, newest first, then by id', () => {
    const rows = [
      project('b', 't', { createdAt: '2025-01-01' }),
      project('a', 't', { createdAt: '2025-01-01' }),
      project('c', 't', { createdAt: '2025-02-01' }),
    ];
    assert.deepEqual(sortProjects(rows).map((p) => p.projectId), ['c', 'a', 'b']);
  });

  it('upsert replaces the row with the same id and re-sorts', () => {
    const rows = [project('a', '2025-03-01'), project('b', '2025-02-01')];
    const next = upsertProject(rows, project('b', '2025-04-01', { name: 'renamed' }));
    assert.deepEqual(next.map((p) => p.projectId), ['b', 'a']);
    assert.equal(next[0]?.name, 'renamed');
    assert.equal(next.length, 2);
  });

  it('upsert adds a new project in order', () => {
    const next = upsertProject([project('a', '2025-03-01')], project('n', '2025-05-01'));
    assert.deepEqual(next.map((p) => p.projectId), ['n', 'a']);
  });

  it('remove drops only that project', () => {
    const rows = [project('a', '1'), project('b', '2')];
    assert.deepEqual(removeProject(rows, 'a').map((p) => p.projectId), ['b']);
    assert.deepEqual(removeProject(rows, 'zzz'), rows);
  });
});

describe('clearProject', () => {
  it('clears the id on that project\'s chats and leaves the rest', () => {
    const chats = [chat('1', 'p'), chat('2', 'q'), chat('3')];
    const next = clearProject(chats, 'p');
    assert.equal('projectId' in next[0]!, false);
    assert.equal(next[1]?.projectId, 'q');
    assert.equal(next[2]?.projectId, undefined);
  });

  it('returns the same list when nothing belongs to the project', () => {
    const chats = [chat('1', 'q')];
    assert.equal(clearProject(chats, 'p'), chats);
  });
});

describe('project draft route', () => {
  // matchRoutes is what the router runs: it decodes the param, which matchPath does not.
  it('round-trips an id through the path, including special characters', () => {
    for (const id of ['c959cc04-2a80-494b-bef8-9e7315ff4abd', 'a b', 'a/b', 'ü?#&=+']) {
      const path = pathForProjectDraft(id);
      const match = matchRoutes([{ path: PROJECT_DRAFT_ROUTE }], path);
      assert.equal(match?.[0]?.params.projectId, id, path);
    }
  });

  it('encodes the id into one path segment', () => {
    assert.equal(pathForProjectDraft('a/b c'), '/p/a%2Fb%20c');
  });

  it('keeps the project, chat and draft routes apart', () => {
    assert.equal(PROJECT_DRAFT_ROUTE, '/p/:projectId');
    assert.equal(matchPath(PROJECT_DRAFT_ROUTE, DRAFT_PATH), null);
    assert.equal(matchPath(PROJECT_DRAFT_ROUTE, pathForChat('x')), null);
    assert.equal(matchPath(CHAT_ROUTE, pathForProjectDraft('x')), null);
    assert.equal(matchPath(PROJECT_DRAFT_ROUTE, '/p'), null);
  });
});

describe('store projects', () => {
  beforeEach(() =>
    useStore.setState({ projects: [], projectsLoaded: false, draftProjectId: null, chats: [] }),
  );

  it('setProjects sorts and marks the list loaded', () => {
    assert.equal(useStore.getState().projectsLoaded, false);
    useStore.getState().setProjects([project('a', '1'), project('b', '2')]);
    assert.deepEqual(useStore.getState().projects.map((p) => p.projectId), ['b', 'a']);
    assert.equal(useStore.getState().projectsLoaded, true);
  });

  it('upsertProject keeps the list ordered', () => {
    useStore.getState().setProjects([project('a', '5'), project('b', '2')]);
    useStore.getState().upsertProject(project('b', '9'));
    assert.deepEqual(useStore.getState().projects.map((p) => p.projectId), ['b', 'a']);
  });

  it('removeProject moves its chats to Scratch and resets a draft pointing at it', () => {
    useStore.setState({
      projects: [project('p', '1'), project('q', '2')],
      chats: [chat('1', 'p'), chat('2', 'q')],
      draftProjectId: 'p',
    });
    useStore.getState().removeProject('p');

    const s = useStore.getState();
    assert.deepEqual(s.projects.map((p) => p.projectId), ['q']);
    assert.equal(s.chats[0]?.projectId, undefined);
    assert.equal(s.chats[1]?.projectId, 'q');
    assert.equal(s.draftProjectId, null);
  });

  it('removeProject leaves a draft in another project alone', () => {
    useStore.setState({ projects: [project('p', '1'), project('q', '2')], draftProjectId: 'q' });
    useStore.getState().removeProject('p');
    assert.equal(useStore.getState().draftProjectId, 'q');
  });

  it('setDraftProject sets and clears', () => {
    useStore.getState().setDraftProject('p');
    assert.equal(useStore.getState().draftProjectId, 'p');
    useStore.getState().setDraftProject(null);
    assert.equal(useStore.getState().draftProjectId, null);
  });
});
