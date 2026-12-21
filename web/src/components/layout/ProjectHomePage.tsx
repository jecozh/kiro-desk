import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { ProjectDocInfo, UsageAnalyticsProject } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { sessionController } from '../../state/sessionController.js';
import { useStore } from '../../state/store.js';
import { formatCredits } from '../../util/credits.js';
import { lastActive } from '../../util/relTime.js';
import { CHATS_PAGE, pathForChat } from '../../util/route.js';
import { useFadingScrollbar } from '../common/useFadingScrollbar.js';
import { FileTextIcon, FolderIcon, MenuIcon, PlusIcon } from '../common/icons.js';
import { WidthToggleButton, WindowMaximizeButton } from '../controls/AppearanceControls.js';

interface Props {
  projectId: string;
  navOpen: boolean;
  onToggleNav: () => void;
}

const STEERING_PREFIX = '.kiro/steering/';
const SAFE_STEERING_NAME = /^[A-Za-z0-9._-]+\.md$/;

function shortDocLabel(name: string): string {
  return name.startsWith(STEERING_PREFIX) ? name.slice(STEERING_PREFIX.length) : name;
}

/** Project overview page: chats, 30-day usage summary, and AGENTS.md / steering editor. */
export function ProjectHomePage({ projectId, navOpen, onToggleNav }: Props) {
  const projects = useStore((s) => s.projects);
  const projectsLoaded = useStore((s) => s.projectsLoaded);
  const chats = useStore((s) => s.chats);
  const project = useMemo(
    () => projects.find((p) => p.projectId === projectId),
    [projects, projectId],
  );
  const projectChats = useMemo(
    () =>
      chats
        .filter((c) => !c.ephemeral && c.projectId === projectId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [chats, projectId],
  );

  const [usage, setUsage] = useState<UsageAnalyticsProject | null>(null);
  const [usageLoaded, setUsageLoaded] = useState(false);

  const [docs, setDocs] = useState<ProjectDocInfo[]>([]);
  const [docsLoading, setDocsLoading] = useState(true);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string>('AGENTS.md');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const [addingDoc, setAddingDoc] = useState(false);
  const [newDocName, setNewDocName] = useState('');
  const [newDocError, setNewDocError] = useState<string | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);

  const { scrolled, onScroll } = useFadingScrollbar();

  // Load 30-day usage summary for this project.
  useEffect(() => {
    let cancelled = false;
    setUsageLoaded(false);
    api
      .usageAnalytics(30)
      .then((res) => {
        if (cancelled) return;
        const match =
          res.byProject.find((p) => p.projectId === projectId) ??
          (project ? res.byProject.find((p) => p.name === project.name) : undefined) ??
          null;
        setUsage(match);
        setUsageLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setUsage(null);
        setUsageLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, project?.name]);

  // Load AGENTS.md and .kiro/steering/*.md docs for this project.
  useEffect(() => {
    let cancelled = false;
    setDocsLoading(true);
    setDocsError(null);
    setSaveStatus(null);
    setAddingDoc(false);
    setNewDocName('');
    setNewDocError(null);
    api
      .projectDocs(projectId)
      .then((res) => {
        if (cancelled) return;
        const list = res.docs.length > 0 ? res.docs : [{ name: 'AGENTS.md', exists: false, content: '' }];
        setDocs(list);
        const initialDrafts: Record<string, string> = {};
        for (const d of list) initialDrafts[d.name] = d.content ?? '';
        setDrafts(initialDrafts);
        setSelectedPath(list[0]!.name);
        setDocsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setDocs([]);
        setDocsError(err instanceof Error ? err.message : 'Failed to load steering files.');
        setDocsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const currentDoc = docs.find((d) => d.name === selectedPath);
  const currentContent = drafts[selectedPath] ?? currentDoc?.content ?? '';
  const isDirty = currentDoc ? currentContent !== (currentDoc.content ?? '') : false;

  const handleCreateSteeringDoc = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = newDocName.trim();
    if (!raw) {
      setNewDocError('Enter a filename, e.g. conventions.md');
      return;
    }
    const stripped = raw.startsWith(STEERING_PREFIX) ? raw.slice(STEERING_PREFIX.length) : raw;
    const withExt = stripped.endsWith('.md') ? stripped : `${stripped}.md`;
    if (withExt.includes('/') || withExt.includes('..') || !SAFE_STEERING_NAME.test(withExt)) {
      setNewDocError('Use letters, numbers, dots, dashes, or underscores ending in .md.');
      return;
    }
    const fullPath = `${STEERING_PREFIX}${withExt}`;
    if (!docs.some((d) => d.name === fullPath)) {
      setDocs((prev) => [...prev, { name: fullPath, exists: false, content: '' }]);
      setDrafts((prev) => ({ ...prev, [fullPath]: '' }));
    }
    setSelectedPath(fullPath);
    setAddingDoc(false);
    setNewDocName('');
    setNewDocError(null);
    setSaveStatus(null);
    requestAnimationFrame(() => editorRef.current?.focus());
  };

  const handleSave = async () => {
    if (saving || !selectedPath) return;
    setSaving(true);
    setSaveStatus(null);
    try {
      const saved = await api.saveProjectDoc(projectId, selectedPath, currentContent);
      setDocs((prev) => {
        const exists = prev.some((d) => d.name === saved.name);
        return exists ? prev.map((d) => (d.name === saved.name ? saved : d)) : [...prev, saved];
      });
      setDrafts((prev) => ({ ...prev, [saved.name]: saved.content ?? currentContent }));
      setSaveStatus({ tone: 'ok', text: 'Saved' });
    } catch (err: unknown) {
      setSaveStatus({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to save file.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="chatpane chats-page proj-home-page">
      <div className="chats-scroll fade-scroll" onScroll={onScroll}>
        <header className={`chats-head${scrolled ? ' is-scrolled' : ''}`}>
          <div className="chats-head-row">
            <button
              className="navbtn"
              onClick={onToggleNav}
              aria-label={navOpen ? 'Hide sessions' : 'Show sessions'}
              aria-expanded={navOpen}
            >
              <MenuIcon size={20} />
            </button>
            <h1 className="chats-heading proj-home-title">
              {project ? project.name : projectsLoaded ? 'Project not found' : 'Project'}
            </h1>
            {project && (
              <button
                type="button"
                className="btn-primary proj-home-new"
                onClick={() => sessionController.startDraft(projectId)}
              >
                New chat
              </button>
            )}
            <WidthToggleButton />
            <WindowMaximizeButton />
          </div>
        </header>

        <div className="chats-body proj-home-body">
          {!project ? (
            projectsLoaded ? (
              <div className="proj-home-missing">
                <p className="chats-empty">This project is no longer registered.</p>
                <Link className="btn-secondary" to={CHATS_PAGE}>
                  View all chats
                </Link>
              </div>
            ) : (
              <p className="chats-empty">Loading project…</p>
            )
          ) : (
            <>
              <div className="proj-home-meta">
                <FolderIcon size={15} className="proj-home-cwd-icon" />
                <span className="proj-home-cwd" title={project.cwd}>
                  {project.cwd}
                </span>
              </div>

              <section className="proj-home-kpis" aria-label="Project summary">
                <div className="analytics-kpi">
                  <span className="analytics-kpi-label">Chats</span>
                  <span className="analytics-kpi-value">{projectChats.length.toLocaleString()}</span>
                </div>
                <div className="analytics-kpi">
                  <span className="analytics-kpi-label">30d Credits</span>
                  <span className="analytics-kpi-value">
                    {usageLoaded ? formatCredits(usage?.credits ?? 0) : '—'}
                  </span>
                </div>
                <div className="analytics-kpi">
                  <span className="analytics-kpi-label">30d Turns</span>
                  <span className="analytics-kpi-value">
                    {usageLoaded ? (usage?.turns ?? 0).toLocaleString() : '—'}
                  </span>
                </div>
              </section>

              <section className="analytics-card proj-docs" aria-label="Steering and instructions">
                <header className="proj-docs-head">
                  <div className="proj-docs-head-text">
                    <h2 className="analytics-card-title">Steering &amp; Instructions</h2>
                    <span className="proj-docs-sub">AGENTS.md and .kiro/steering/*.md</span>
                  </div>
                  <button
                    type="button"
                    className="btn-sm btn-secondary proj-docs-add"
                    onClick={() => {
                      setAddingDoc((v) => !v);
                      setNewDocError(null);
                    }}
                  >
                    <PlusIcon size={14} />
                    New steering file
                  </button>
                </header>

                {addingDoc && (
                  <form className="proj-docs-new" onSubmit={handleCreateSteeringDoc}>
                    <div className="proj-docs-new-row">
                      <span className="proj-docs-new-prefix">{STEERING_PREFIX}</span>
                      <input
                        type="text"
                        className="proj-docs-new-input"
                        value={newDocName}
                        onChange={(e) => {
                          setNewDocName(e.target.value);
                          setNewDocError(null);
                        }}
                        placeholder="conventions.md"
                        aria-label="New steering file name"
                        autoFocus
                      />
                      <button type="submit" className="btn-sm btn-primary">
                        Create
                      </button>
                      <button
                        type="button"
                        className="btn-sm btn-ghost"
                        onClick={() => {
                          setAddingDoc(false);
                          setNewDocName('');
                          setNewDocError(null);
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                    {newDocError && (
                      <p className="proj-docs-new-error" role="alert">
                        {newDocError}
                      </p>
                    )}
                  </form>
                )}

                {docsError ? (
                  <p className="chats-error" role="alert">
                    {docsError}
                  </p>
                ) : docsLoading ? (
                  <p className="analytics-empty">Loading steering files…</p>
                ) : (
                  <>
                    <div className="proj-docs-tabs" role="tablist" aria-label="Steering documents">
                      {docs.map((doc) => {
                        const active = doc.name === selectedPath;
                        return (
                          <button
                            key={doc.name}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            title={doc.name}
                            className={`proj-docs-tab${active ? ' is-active' : ''}`}
                            onClick={() => {
                              setSelectedPath(doc.name);
                              setSaveStatus(null);
                            }}
                          >
                            <FileTextIcon size={13} className="proj-docs-tab-icon" />
                            <span>{shortDocLabel(doc.name)}</span>
                            {!doc.exists && <span className="proj-docs-tab-badge">new</span>}
                          </button>
                        );
                      })}
                    </div>

                    <div className="proj-docs-path" title={selectedPath}>
                      {selectedPath}
                    </div>

                    <textarea
                      ref={editorRef}
                      className="proj-docs-editor"
                      aria-label={`Edit ${selectedPath}`}
                      value={currentContent}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDrafts((prev) => ({ ...prev, [selectedPath]: val }));
                        if (saveStatus) setSaveStatus(null);
                      }}
                      placeholder={`Write instructions for ${selectedPath}…`}
                      rows={10}
                    />

                    <div className="proj-docs-foot">
                      <span
                        className={`proj-docs-status${
                          saveStatus?.tone === 'error'
                            ? ' is-error'
                            : saveStatus?.tone === 'ok'
                              ? ' is-ok'
                              : ''
                        }`}
                        role={saveStatus?.tone === 'error' ? 'alert' : 'status'}
                      >
                        {saveStatus ? saveStatus.text : isDirty ? 'Unsaved changes' : ''}
                      </span>
                      <button
                        type="button"
                        className="btn-primary proj-docs-save"
                        disabled={saving || docsLoading}
                        onClick={() => void handleSave()}
                      >
                        {saving ? 'Saving…' : 'Save'}
                      </button>
                    </div>
                  </>
                )}
              </section>

              <section className="proj-chats" aria-label="Project chats">
                <header className="activity-section-head">
                  <h2 className="activity-section-title">Chats</h2>
                  <span className="activity-section-count">{projectChats.length}</span>
                </header>
                {projectChats.length === 0 ? (
                  <p className="analytics-empty">No chats in this project yet.</p>
                ) : (
                  <ul className="chats-list">
                    {projectChats.map((c) => (
                      <li key={c.chatId}>
                        <Link
                          className="chats-row"
                          to={pathForChat(c.chatId)}
                          onClick={(e) => {
                            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                            e.preventDefault();
                            sessionController.markLoading(c.chatId);
                            sessionController.goToChat(c.chatId);
                          }}
                        >
                          <span className="chats-title">{c.title}</span>
                          <span className="chats-time">{lastActive(c.updatedAt)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
