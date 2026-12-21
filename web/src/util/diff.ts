// Minimal line-level diff for rendering file edits. LCS-based so unchanged
// surrounding context stays as context and only the changed lines are marked
// +/-. Pure and unit-tested.

export type DiffLine = { type: 'ctx' | 'add' | 'del'; text: string };

/** A diff row with source-line numbers, as the DiffViewer renders it. */
export interface DiffRow {
  type: DiffLine['type'] | 'hunk';
  text: string;
  /** 1-based line number in the old file, when the row exists there. */
  oldNo?: number;
  /** 1-based line number in the new file, when the row exists there. */
  newNo?: number;
}

/** One row of a side-by-side diff: old and new lines paired by index. */
export interface SideBySideRow {
  left: DiffRow | null;
  right: DiffRow | null;
  hunk?: DiffRow;
}

// Above this many cells the O(m*n) LCS table gets expensive; such a large
// replacement is better shown as a plain remove-all/add-all block anyway.
const MAX_CELLS = 400_000;

/** Line diff from oldStr to newStr. */
export function lineDiff(oldStr: string, newStr: string): DiffLine[] {
  const a = oldStr.split('\n');
  const b = newStr.split('\n');
  const m = a.length;
  const n = b.length;

  if (m * n > MAX_CELLS) {
    return [
      ...a.map((t): DiffLine => ({ type: 'del', text: t })),
      ...b.map((t): DiffLine => ({ type: 'add', text: t })),
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ type: 'ctx', text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ type: 'del', text: a[i]! });
      i++;
    } else {
      out.push({ type: 'add', text: b[j]! });
      j++;
    }
  }
  while (i < m) out.push({ type: 'del', text: a[i++]! });
  while (j < n) out.push({ type: 'add', text: b[j++]! });
  return out;
}

/** Attach old/new line numbers to a `lineDiff` result. */
export function numberDiffLines(
  lines: DiffLine[],
  startOld = 1,
  startNew = 1,
): DiffRow[] {
  let oldNo = startOld;
  let newNo = startNew;
  return lines.map((line): DiffRow => {
    if (line.type === 'add') {
      const row: DiffRow = { type: 'add', text: line.text, newNo: newNo++ };
      return row;
    }
    if (line.type === 'del') {
      const row: DiffRow = { type: 'del', text: line.text, oldNo: oldNo++ };
      return row;
    }
    const row: DiffRow = { type: 'ctx', text: line.text, oldNo: oldNo++, newNo: newNo++ };
    return row;
  });
}

/**
 * Parse git's unified diff (the response of `GET /api/chats/:id/git/diff`) into
 * numbered rows. File headers are dropped; hunk headers stay as `hunk` rows.
 */
export function parseUnifiedDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      inHunk = false;
      continue;
    }
    if (raw.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[2]);
        inHunk = true;
        rows.push({ type: 'hunk', text: raw });
      }
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith('\\')) continue;
    if (raw.startsWith('+')) {
      rows.push({ type: 'add', text: raw.slice(1), newNo: newNo++ });
    } else if (raw.startsWith('-')) {
      rows.push({ type: 'del', text: raw.slice(1), oldNo: oldNo++ });
    } else if (raw.startsWith(' ')) {
      rows.push({ type: 'ctx', text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return rows;
}

/** Pair deleted and added lines by index for side-by-side rendering. */
export function sideBySideRows(rows: DiffRow[]): SideBySideRow[] {
  const out: SideBySideRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i]!;
    if (row.type === 'hunk') {
      out.push({ left: null, right: null, hunk: row });
      i++;
      continue;
    }
    if (row.type === 'ctx') {
      out.push({ left: row, right: row });
      i++;
      continue;
    }
    const dels: DiffRow[] = [];
    const adds: DiffRow[] = [];
    while (i < rows.length) {
      const r = rows[i]!;
      if (r.type === 'hunk' || r.type === 'ctx') break;
      if (r.type === 'del') dels.push(r);
      else adds.push(r);
      i++;
    }
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      out.push({ left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return out;
}

/** Count added and removed lines in a diff. */
export function diffStats(rows: DiffRow[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const row of rows) {
    if (row.type === 'add') additions++;
    else if (row.type === 'del') deletions++;
  }
  return { additions, deletions };
}
