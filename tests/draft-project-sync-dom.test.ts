// useDraftProjectSync is the effect App's Shell runs to keep the store's draftProjectId in step
// with the URL and to leave a /p/<id> whose project is gone. Driven here through a real
// MemoryRouter, the real store and the real controller, with a small component standing in for
// Shell's route matching. This proves the effect's wiring, not any rendering.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let useEffect: Any;
let createRoot: Any;
let MemoryRouter: Any;
let useLocation: Any;
let useMatch: Any;
let useNavigate: Any;
let useNavigationType: Any;
let useDraftProjectSync: (isDraft: boolean, projectId: string | null) => void;
let useStore: Any;
let DRAFT_PATH: string;
let PROJECT_DRAFT_ROUTE: string;
let root: Any;
let host: HTMLElement;

/** One entry per location the router settled on, with how it got there. */
let visits: { path: string; type: string }[];
let go: (to: string) => void;

const proj = (projectId: string): ProjectSummary => ({
  projectId,
  name: projectId,
  cwd: `/work/${projectId}`,
  createdAt: '',
  lastUsedAt: '',
});

/** Stands in for Shell: the same route matching feeds the hook, and it records every location. */
function Probe({ draft = true }: { draft?: boolean }) {
  const projectId: string | null = useMatch(PROJECT_DRAFT_ROUTE)?.params.projectId ?? null;
  const onNew = useMatch(DRAFT_PATH) !== null;
  useDraftProjectSync(draft && (onNew || projectId !== null), projectId);
  const location = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  go = (to) => navigate(to);
  useEffect(() => {
    visits.push({ path: location.pathname, type });
  }, [location.key]);
  return null;
}

const mount = (entry: string, draft = true) =>
  act(() => {
    root.render(createElement(MemoryRouter, { initialEntries: [entry] }, createElement(Probe, { draft })));
  });
const state = () => useStore.getState();
const paths = () => visits.map((v) => v.path);
/** Lets effects and any redirect they cause run to completion. */
const settle = async () => {
  for (let i = 0; i < 3; i++) await act(async () => {});
};

before(async () => {
  ({ host, react: { createElement, act, useEffect } } = await installDomGlobals());
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter, useLocation, useMatch, useNavigate, useNavigationType } = await import('react-router'));
  ({ useDraftProjectSync } = await import('../web/src/state/useDraftProjectSync.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ DRAFT_PATH, PROJECT_DRAFT_ROUTE } = await import('../web/src/util/route.js'));
});

after(() => {
  act(() => root?.unmount());
});

beforeEach(() => {
  visits = [];
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
  useStore.setState({ projects: [], projectsLoaded: false, draftProjectId: null });
});

describe('useDraftProjectSync', () => {
  it('follows /p/<known project> into draftProjectId without navigating', async () => {
    useStore.setState({ projects: [proj('p1'), proj('p2')], projectsLoaded: true });
    mount('/p/p2');
    await settle();
    assert.equal(state().draftProjectId, 'p2');
    assert.deepEqual(paths(), ['/p/p2'], 'no redirect');
  });

  it('decodes the id the URL carries', async () => {
    useStore.setState({ projects: [proj('a b')], projectsLoaded: true });
    mount('/p/a%20b');
    await settle();
    assert.equal(state().draftProjectId, 'a b');
    assert.deepEqual(paths(), ['/p/a%20b']);
  });

  it('does not judge an unknown project before the list has loaded', async () => {
    mount('/p/stale');
    await settle();
    assert.deepEqual(paths(), ['/p/stale'], 'no redirect while projectsLoaded is false');
    assert.equal(state().projectsLoaded, false);
    assert.equal(state().draftProjectId, 'stale', 'the draft follows the URL meanwhile');
  });

  it('once the list has loaded without it, replaces /p/<unknown> with /new and clears the project', async () => {
    mount('/p/stale');
    await settle();
    act(() => state().setProjects([proj('p1')]));
    await settle();
    assert.deepEqual(visits, [
      { path: '/p/stale', type: 'POP' },
      { path: '/new', type: 'REPLACE' },
    ]);
    assert.equal(state().draftProjectId, null);
  });

  it('redirects at once when the list is already loaded', async () => {
    useStore.setState({ projects: [proj('p1')], projectsLoaded: true });
    mount('/p/stale');
    await settle();
    assert.deepEqual(visits, [
      { path: '/p/stale', type: 'POP' },
      { path: '/new', type: 'REPLACE' },
    ]);
    assert.equal(state().draftProjectId, null);
  });

  it('keeps a project that arrives with the first list', async () => {
    mount('/p/p1');
    await settle();
    act(() => state().setProjects([proj('p1')]));
    await settle();
    assert.deepEqual(paths(), ['/p/p1']);
    assert.equal(state().draftProjectId, 'p1');
  });

  it('deleting the project while on its draft redirects exactly once, with no loop', async () => {
    useStore.setState({ projects: [proj('p1'), proj('p2')], projectsLoaded: true });
    mount('/p/p1');
    await settle();
    assert.equal(state().draftProjectId, 'p1');

    act(() => state().removeProject('p1'));
    await settle();
    assert.deepEqual(visits, [
      { path: '/p/p1', type: 'POP' },
      { path: '/new', type: 'REPLACE' },
    ]);
    assert.equal(state().draftProjectId, null);

    // Give anything that was going to loop more time to do it.
    act(() => state().upsertProject(proj('p3')));
    await settle();
    assert.equal(visits.length, 2, 'still two locations: the start and the one redirect');
  });

  it('/new clears a project left over from an earlier draft', async () => {
    useStore.setState({ projects: [proj('p1')], projectsLoaded: true, draftProjectId: 'p1' });
    mount('/new');
    await settle();
    assert.equal(state().draftProjectId, null);
    assert.deepEqual(paths(), ['/new']);
  });

  it('follows the URL as the user moves between projects and Scratch', async () => {
    useStore.setState({ projects: [proj('p1'), proj('p2')], projectsLoaded: true });
    mount('/new');
    await settle();
    const seen: (string | null)[] = [];
    for (const to of ['/p/p1', '/p/p2', '/new']) {
      act(() => go(to));
      await settle();
      seen.push(state().draftProjectId);
    }
    assert.deepEqual(seen, ['p1', 'p2', null]);
    assert.deepEqual(paths(), ['/new', '/p/p1', '/p/p2', '/new'], 'no extra navigation of its own');
  });

  it('leaves everything alone when no draft is open', async () => {
    useStore.setState({ projects: [proj('p1')], projectsLoaded: true, draftProjectId: 'p1' });
    mount('/p/stale', false);
    await settle();
    assert.deepEqual(paths(), ['/p/stale']);
    assert.equal(state().draftProjectId, 'p1');
  });
});
