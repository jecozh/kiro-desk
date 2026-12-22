import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  KiroConfigAgent,
  KiroConfigMcpServer,
  KiroConfigResponse,
  KiroConfigSkill,
  KiroConfigSteering,
} from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { sessionController } from '../../state/sessionController.js';
import { useStore } from '../../state/store.js';
import { ChevronIcon, RefreshIcon } from '../common/icons.js';
import { EmptyState } from '../common/EmptyState.js';
import { Collapse } from './Collapse.js';

type GroupId = 'agents' | 'skills' | 'steering' | 'mcp';

const GROUPS: { id: GroupId; title: string; empty: string }[] = [
  { id: 'agents', title: 'Agents', empty: 'No agents found in .kiro/agents or ~/.kiro/agents.' },
  { id: 'skills', title: 'Skills', empty: 'No skills found in .kiro/skills or ~/.kiro/skills.' },
  {
    id: 'steering',
    title: 'Steering Rules',
    empty: 'No steering rules found in .kiro/steering or ~/.kiro/steering.',
  },
  { id: 'mcp', title: 'MCP Servers', empty: 'No MCP servers configured.' },
];

function ScopeBadge({ scope }: { scope: 'project' | 'global' }) {
  return <span className={`cfg-badge cfg-scope cfg-scope-${scope}`}>{scope}</span>;
}

function GroupSection({
  id,
  title,
  count,
  empty,
  open,
  onToggle,
  children,
}: {
  id: GroupId;
  title: string;
  count: number;
  empty: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="cfg-section" aria-label={title}>
      <button
        type="button"
        className="cfg-group-head"
        id={`cfg-head-${id}`}
        aria-expanded={open}
        aria-controls={`cfg-group-${id}`}
        onClick={onToggle}
      >
        <span className={`cfg-chevron${open ? ' is-open' : ''}`} aria-hidden>
          <ChevronIcon size={12} />
        </span>
        <span className="cfg-group-title">{title}</span>
        <span className="cfg-group-count">{count}</span>
      </button>
      <Collapse open={open}>
        <div className="cfg-group-body" id={`cfg-group-${id}`} role="region" aria-labelledby={`cfg-head-${id}`}>
          {count === 0 ? (
            <EmptyState compact className="cfg-empty" kind="config" title={empty} />
          ) : (
            children
          )}
        </div>
      </Collapse>
    </section>
  );
}

function AgentRow({
  agent,
  switchable,
  previewing,
  onTogglePreview,
  onUse,
}: {
  agent: KiroConfigAgent;
  switchable: boolean;
  previewing: boolean;
  onTogglePreview: () => void;
  onUse: () => void;
}) {
  const hasJson = agent.config !== undefined;
  return (
    <li className="cfg-item cfg-agent">
      <div className="cfg-item-row">
        <button
          type="button"
          className="cfg-item-main"
          onClick={switchable ? onUse : hasJson ? onTogglePreview : undefined}
          disabled={!switchable && !hasJson}
          title={agent.path}
        >
          <span className="cfg-item-name">{agent.name}</span>
          {agent.description && <span className="cfg-item-desc">{agent.description}</span>}
        </button>
        <span className="cfg-item-badges">
          {switchable && <span className="cfg-badge cfg-badge-active">available</span>}
          <ScopeBadge scope={agent.scope} />
          {hasJson && (
            <button
              type="button"
              className="cfg-json-btn"
              aria-label={`Preview ${agent.name} JSON`}
              aria-expanded={previewing}
              onClick={onTogglePreview}
            >
              JSON
            </button>
          )}
        </span>
      </div>
      {previewing && hasJson && (
        <pre className="cfg-json" aria-label={`${agent.name} configuration`}>
          {JSON.stringify(agent.config, null, 2)}
        </pre>
      )}
    </li>
  );
}

function SkillRow({
  skill,
  onPreview,
}: {
  skill: KiroConfigSkill;
  onPreview: (path: string) => void;
}) {
  const content = (
    <>
      <span className="cfg-item-name">{skill.name}</span>
      {skill.description && <span className="cfg-item-desc">{skill.description}</span>}
    </>
  );
  return (
    <li className="cfg-item">
      <div className="cfg-item-row">
        {skill.relativePath ? (
          <button
            type="button"
            className="cfg-item-main"
            title={skill.path}
            onClick={() => onPreview(skill.relativePath!)}
          >
            {content}
          </button>
        ) : (
          <div className="cfg-item-main" title={skill.path}>
            {content}
          </div>
        )}
        <span className="cfg-item-badges">
          <ScopeBadge scope={skill.scope} />
        </span>
      </div>
    </li>
  );
}

function SteeringRow({
  rule,
  onPreview,
}: {
  rule: KiroConfigSteering;
  onPreview: (path: string) => void;
}) {
  const content = (
    <>
      <span className="cfg-item-name">{rule.name}</span>
      {rule.description && <span className="cfg-item-desc">{rule.description}</span>}
    </>
  );
  return (
    <li className="cfg-item">
      <div className="cfg-item-row">
        {rule.relativePath ? (
          <button
            type="button"
            className="cfg-item-main"
            title={rule.path}
            onClick={() => onPreview(rule.relativePath!)}
          >
            {content}
          </button>
        ) : (
          <div className="cfg-item-main" title={rule.path}>
            {content}
          </div>
        )}
        <span className="cfg-item-badges">
          {rule.inclusion && <span className="cfg-badge">{rule.inclusion}</span>}
          <ScopeBadge scope={rule.scope} />
        </span>
      </div>
    </li>
  );
}

function McpRow({ server }: { server: KiroConfigMcpServer }) {
  const target = server.command
    ? [server.command, ...server.args].join(' ')
    : (server.url ?? '');
  return (
    <li className="cfg-item cfg-mcp">
      <div className="cfg-item-row">
        <div className="cfg-item-main" title={server.path}>
          <span className="cfg-item-name">{server.name}</span>
          {target && <span className="cfg-item-target">{target}</span>}
          {server.envKeys.length > 0 && (
            <span className="cfg-env" title="Environment variable names (values are never shown)">
              env: {server.envKeys.join(', ')}
            </span>
          )}
        </div>
        <span className="cfg-item-badges">
          {server.disabled && <span className="cfg-badge cfg-badge-disabled">disabled</span>}
          <ScopeBadge scope={server.scope} />
        </span>
      </div>
    </li>
  );
}

/** Unified `.kiro/` inspector: agents grouped by stack/scope, skills, steering and MCP servers. */
export function KiroConfigPanel({ chatId }: { chatId: string }) {
  const [config, setConfig] = useState<KiroConfigResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [open, setOpen] = useState<Record<GroupId, boolean>>({
    agents: true,
    skills: true,
    steering: true,
    mcp: true,
  });
  const [previewAgent, setPreviewAgent] = useState<string | null>(null);
  const modes = useStore((s) => s.modes);
  const agents = useStore((s) => s.agents);
  const activeId = useStore((s) => s.activeId);
  const openFilePreview = useStore((s) => s.openFilePreview);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void api
      .kiroConfig(chatId)
      .then((res) => {
        if (cancelled) return;
        setConfig(res);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setConfig(null);
        setError(err instanceof Error ? err.message : 'Could not load kiro config');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [chatId, refreshKey]);

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  const availableAgentIds = useMemo(() => {
    const list = activeId && activeId === chatId ? modes : modes.length > 0 ? modes : agents;
    const pool = list.length > 0 ? list : agents;
    return new Set(pool.map((a) => a.id));
  }, [modes, agents, activeId, chatId]);

  const agentGroups = useMemo(() => {
    const out = new Map<string, KiroConfigAgent[]>();
    for (const agent of config?.agents ?? []) {
      const key = agent.group || agent.scope;
      const bucket = out.get(key);
      if (bucket) bucket.push(agent);
      else out.set(key, [agent]);
    }
    return [...out.entries()];
  }, [config?.agents]);

  const countOf = (id: GroupId): number => {
    if (!config) return 0;
    if (id === 'agents') return config.agents.length;
    if (id === 'skills') return config.skills.length;
    if (id === 'steering') return config.steering.length;
    return config.mcpServers.length;
  };

  return (
    <div className="ftree-panel cfg-panel">
      <div className="ftree-header">
        <span className="ftree-title">Kiro config</span>
        <button
          type="button"
          className="ftree-refresh"
          onClick={refresh}
          disabled={loading}
          title="Refresh kiro config"
          aria-label="Refresh kiro config"
        >
          <RefreshIcon size={14} />
        </button>
      </div>
      <div className="cfg-body">
        {loading && !config ? (
          <div className="ftree-loading">Loading Kiro config…</div>
        ) : error ? (
          <div className="ftree-error" role="alert">
            {error}
          </div>
        ) : (
          GROUPS.map((group) => (
            <GroupSection
              key={group.id}
              id={group.id}
              title={group.title}
              count={countOf(group.id)}
              empty={group.empty}
              open={open[group.id]}
              onToggle={() => setOpen((prev) => ({ ...prev, [group.id]: !prev[group.id] }))}
            >
              {group.id === 'agents' && (
                <div className="cfg-subgroups">
                  {agentGroups.map(([label, list]) => (
                    <div key={label} className="cfg-subgroup">
                      <div className="cfg-subhead">
                        <span className="cfg-subhead-dot" aria-hidden />
                        <span>{label}</span>
                        <span className="cfg-subcount">{list.length}</span>
                      </div>
                      <ul className="cfg-list">
                        {list.map((agent) => {
                          const switchable = availableAgentIds.has(agent.name);
                          return (
                            <AgentRow
                              key={`${agent.scope}:${agent.path}`}
                              agent={agent}
                              switchable={switchable}
                              previewing={previewAgent === agent.name}
                              onTogglePreview={() =>
                                setPreviewAgent((prev) => (prev === agent.name ? null : agent.name))
                              }
                              onUse={() => sessionController.changeAgent(agent.name)}
                            />
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
              {group.id === 'skills' && (
                <ul className="cfg-list">
                  {config?.skills.map((skill) => (
                    <SkillRow
                      key={`${skill.scope}:${skill.path}`}
                      skill={skill}
                      onPreview={(path) => openFilePreview(path)}
                    />
                  ))}
                </ul>
              )}
              {group.id === 'steering' && (
                <ul className="cfg-list">
                  {config?.steering.map((rule) => (
                    <SteeringRow
                      key={`${rule.scope}:${rule.path}`}
                      rule={rule}
                      onPreview={(path) => openFilePreview(path)}
                    />
                  ))}
                </ul>
              )}
              {group.id === 'mcp' && (
                <ul className="cfg-list">
                  {config?.mcpServers.map((server) => (
                    <McpRow key={`${server.scope}:${server.path}:${server.name}`} server={server} />
                  ))}
                </ul>
              )}
            </GroupSection>
          ))
        )}
      </div>
    </div>
  );
}
