export interface AddedLine {
  /** 1-based line number in the new file. */
  line: number;
  text: string;
}
export interface RemovedLine {
  /** 1-based line number in the old file. */
  line: number;
  text: string;
}
export interface ParsedPatch {
  added: AddedLine[];
  removed: RemovedLine[];
}

/** Lines longer than this are truncated before any regex runs (minified bundles, adversarial input). */
export const MAX_LINE_CHARS = 2000;

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Parses the unified-diff hunks GitHub returns in `patch` (no file headers). */
export function parsePatch(patch: string | undefined): ParsedPatch {
  const out: ParsedPatch = { added: [], removed: [] };
  if (!patch) return out;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const raw of patch.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('@@')) {
      const m = HUNK_RE.exec(line);
      if (m) {
        oldLine = Number(m[1]);
        newLine = Number(m[2]);
        inHunk = true;
      }
      continue;
    }
    if (!inHunk) continue;
    const c = line[0];
    if (c === '+') {
      out.added.push({ line: newLine++, text: line.slice(1, MAX_LINE_CHARS + 1) });
    } else if (c === '-') {
      out.removed.push({ line: oldLine++, text: line.slice(1, MAX_LINE_CHARS + 1) });
    } else if (c === '\\') {
      // "\ No newline at end of file"
    } else {
      oldLine++;
      newLine++;
    }
  }
  return out;
}
