import type { ReactNode } from 'react';

export type VignetteKind =
  | 'draft'
  | 'transcript'
  | 'files'
  | 'changes'
  | 'artifacts'
  | 'workflow'
  | 'config'
  | 'chats';

function vignettePaths(kind: VignetteKind): ReactNode {
  switch (kind) {
    case 'draft':
      return (
        <>
          <rect x="16" y="12" width="88" height="40" rx="6" />
          <path d="M16 21h88" />
          <path d="M30 32l5 4-5 4" />
          <path d="M40 41h20" />
          <path d="M90 41h4" />
          <circle cx="24" cy="16.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="29" cy="16.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="34" cy="16.5" r="1" fill="currentColor" stroke="none" />
        </>
      );
    case 'transcript':
      return (
        <>
          <rect x="18" y="13" width="84" height="38" rx="6" />
          <path d="M28 24h28" />
          <path d="M28 32h46" />
          <path d="M28 40h22" />
          <path d="M84 24h8" />
        </>
      );
    case 'files':
      return (
        <>
          <path d="M18 18h28l6 7h50a4 4 0 0 1 4 4v18a4 4 0 0 1-4 4H22a4 4 0 0 1-4-4V18z" />
          <path d="M30 33h18" />
          <path d="M30 43h34" />
          <path d="M58 33h30" />
        </>
      );
    case 'changes':
      return (
        <>
          <circle cx="32" cy="18" r="4" />
          <circle cx="32" cy="46" r="4" />
          <circle cx="74" cy="26" r="4" />
          <path d="M32 22v20" />
          <path d="M74 30c0 9-12 8-12 16" />
          <path d="M58 16v8M54 20h8" />
          <path d="M86 42h8" />
        </>
      );
    case 'artifacts':
      return (
        <>
          <rect x="22" y="15" width="60" height="36" rx="5" />
          <path d="M82 24h12a4 4 0 0 1 4 4v20a4 4 0 0 1-4 4H40" />
          <path d="M46 29l-5 4 5 4" />
          <path d="M60 29l5 4-5 4" />
        </>
      );
    case 'workflow':
      return (
        <>
          <rect x="18" y="13" width="24" height="14" rx="3" />
          <rect x="78" y="13" width="24" height="14" rx="3" />
          <rect x="48" y="36" width="24" height="14" rx="3" />
          <path d="M42 20h36" />
          <path d="M30 27v8c0 5 4 7 18 7" />
          <path d="M90 27v8c0 5-4 7-18 7" />
        </>
      );
    case 'config':
      return (
        <>
          <path d="M20 22h80M20 32h80M20 42h80" />
          <circle cx="44" cy="22" r="2.5" fill="currentColor" stroke="none" />
          <circle cx="78" cy="32" r="2.5" fill="currentColor" stroke="none" />
          <circle cx="56" cy="42" r="2.5" fill="currentColor" stroke="none" />
        </>
      );
    case 'chats':
      return (
        <>
          <rect x="20" y="12" width="80" height="40" rx="6" />
          <path d="M20 24h80" />
          <circle cx="28" cy="18" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="33" cy="18" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="38" cy="18" r="1.2" fill="currentColor" stroke="none" />
          <path d="M30 32h44" />
          <path d="M30 41h28" />
          <path d="M86 32h6" />
        </>
      );
  }
}

export function EmptyVignette({ kind, className }: { kind: VignetteKind; className?: string }) {
  return (
    <svg
      className={`empty-vignette${className ? ` ${className}` : ''}`}
      width="120"
      height="64"
      viewBox="0 0 120 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {vignettePaths(kind)}
    </svg>
  );
}

/** A quiet inline-SVG vignette with a sans caption and optional hint. */
export function EmptyState({
  kind,
  title,
  hint,
  className,
  compact = false,
}: {
  kind: VignetteKind;
  title: string;
  hint?: string;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={`empty-state${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}
    >
      <EmptyVignette kind={kind} />
      <p className="empty-state-title">{title}</p>
      {hint && <p className="empty-state-hint">{hint}</p>}
    </div>
  );
}
