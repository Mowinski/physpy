import { parseDocument } from "./notebook/parser";
import type { CellKind } from "./types";

export interface AiChatContextFile {
  path: string;
  content: string;
  editable?: boolean;
}

export interface AiChatFileEdit {
  id: string;
  path: string;
  content: string;
}

export interface AttachedFileDescriptor {
  /** Unique key: file path for disk files, or `tab:<id>` for unsaved tabs. */
  key: string;
  /** Disk path if backed by a file on disk, otherwise null. */
  path: string | null;
  /** Display path (relative to workspace when possible, or tab title). */
  displayPath: string;
}

export interface LineDiffSummary {
  added: number;
  removed: number;
  changed: boolean;
}

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".firebase",
  "build",
]);

const TEXT_FILE_EXT_RE =
  /\.(ppy|py|ipynb|tex|bib|sty|cls|csv|tsv|md|txt|json|toml|ya?ml|js|ts|css|html|xml|sh|sql|ini|cfg|log)$/i;

export interface PpyCellSummary {
  /** 0-based cell index within the parsed notebook. */
  index: number;
  /** 1-based cell number shown to the user. */
  number: number;
  kind: CellKind;
  title: string;
  source: string;
  preview: string;
}

export interface PpyContextResult {
  content: string;
  isPartial: boolean;
  selectedNumbers: number[];
  totalCount: number;
}

export function isAttachableTextPath(path: string): boolean {
  return TEXT_FILE_EXT_RE.test(path.trim());
}

export function isPpyPath(path: string | null | undefined): boolean {
  return /\.ppy$/i.test((path ?? "").trim());
}

export function parsePpyCellsForContext(source: string): PpyCellSummary[] {
  const parsed = parseDocument(source);
  return parsed.map((cell, index) => {
    const firstNonEmpty =
      cell.source
        .split("\n")
        .map((line) => line.replace(/\s+/g, " ").trim())
        .find((line) => line.length > 0) ?? "";
    const preview =
      firstNonEmpty.length > 48
        ? firstNonEmpty.slice(0, 47).trimEnd() + "…"
        : firstNonEmpty || "(empty)";
    return {
      index,
      number: index + 1,
      kind: cell.kind,
      title: cell.title.trim(),
      source: cell.source,
      preview,
    };
  });
}

/** Formats sorted 1-based cell numbers compactly, e.g. `[1, 2, 3, 5]` -> `"1-3, 5"`. */
export function formatCellNumberRanges(numbers: readonly number[]): string {
  const sorted = [...new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = cur;
      prev = cur;
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return ranges.join(", ");
}

export function formatAttachedFileLabel(
  displayPath: string,
  selectedIndices?: readonly number[] | null,
  totalCount?: number,
): string {
  if (!selectedIndices) return displayPath;
  const valid = [...new Set(selectedIndices.filter((i) => Number.isInteger(i) && i >= 0 && (totalCount === undefined || i < totalCount)))].sort(
    (a, b) => a - b,
  );
  if (totalCount !== undefined && valid.length === totalCount) {
    return displayPath;
  }
  if (valid.length === 0) {
    return `${displayPath} (0 cells)`;
  }
  const nums = valid.map((i) => i + 1);
  const label = nums.length === 1 ? `cell ${nums[0]}` : `cells ${formatCellNumberRanges(nums)}`;
  return `${displayPath} (${label})`;
}

/**
 * Builds the text content of an attached `.ppy` file for AI Chat context.
 * When `selectedCellIndices` is undefined/null (default) or selects all cells,
 * returns the entire raw `.ppy` source verbatim.
 * When a strict subset is selected, returns a clearly labeled partial excerpt.
 */
export function buildPpyContextContent(
  source: string,
  selectedCellIndices?: readonly number[] | null,
): PpyContextResult {
  const cells = parsePpyCellsForContext(source);
  const totalCount = cells.length;
  if (selectedCellIndices == null) {
    return {
      content: source,
      isPartial: false,
      selectedNumbers: cells.map((c) => c.number),
      totalCount,
    };
  }
  const validIndices = [
    ...new Set(selectedCellIndices.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < totalCount)),
  ].sort((a, b) => a - b);

  if (validIndices.length === totalCount) {
    return {
      content: source,
      isPartial: false,
      selectedNumbers: cells.map((c) => c.number),
      totalCount,
    };
  }
  if (validIndices.length === 0) {
    return {
      content: "",
      isPartial: true,
      selectedNumbers: [],
      totalCount,
    };
  }

  const chosen = validIndices.map((idx) => cells[idx]);
  const selectedNumbers = chosen.map((c) => c.number);
  const rangeLabel = formatCellNumberRanges(selectedNumbers);
  const headerNote = `# Partial notebook excerpt (${selectedNumbers.length === 1 ? `cell ${rangeLabel}` : `cells ${rangeLabel}`} of ${totalCount}; do NOT emit a physpy-edit block replacing the whole file)`;
  const blocks = chosen.map((c) => {
    const kindTag = c.kind === "code" ? "" : ` [${c.kind}]`;
    const titlePart = c.title ? ` ${c.title}` : "";
    return `# %% [Cell ${c.number}]${kindTag}${titlePart}\n${c.source.replace(/\n+$/, "")}`;
  });
  return {
    content: `${headerNote}\n\n${blocks.join("\n\n")}\n`,
    isPartial: true,
    selectedNumbers,
    totalCount,
  };
}

/**
 * Splits an AI markdown response into plain markdown segments and structured
 * `physpy-edit` file-modification blocks.
 */
export type AiChatSegment =
  | { kind: "markdown"; text: string }
  | { kind: "edit"; edit: AiChatFileEdit };

const EDIT_FENCE_RE =
  /```physpy-edit\s+(?:path|file)=["']?([^"'\r\n]+)["']?[ \t]*\r?\n([\s\S]*?)```/g;

export function splitAiChatSegments(markdown: string): AiChatSegment[] {
  const segments: AiChatSegment[] = [];
  let lastIndex = 0;
  let editIdx = 0;

  EDIT_FENCE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EDIT_FENCE_RE.exec(markdown)) !== null) {
    if (match.index > lastIndex) {
      const md = markdown.slice(lastIndex, match.index);
      if (md.trim()) {
        segments.push({ kind: "markdown", text: md });
      }
    }
    const rawPath = match[1].trim();
    const content = match[2].replace(/\r\n/g, "\n");
    segments.push({
      kind: "edit",
      edit: {
        id: `edit_${editIdx++}`,
        path: rawPath,
        content,
      },
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < markdown.length) {
    const tail = markdown.slice(lastIndex);
    if (tail.trim()) {
      segments.push({ kind: "markdown", text: tail });
    }
  }

  if (segments.length === 0 && markdown.trim()) {
    segments.push({ kind: "markdown", text: markdown });
  }

  return segments;
}

/**
 * Computes added/removed line counts between `before` and `after` using LCS
 * (with a fast fallback for very large files).
 */
export function computeLineDiffSummary(before: string, after: string): LineDiffSummary {
  if (before === after) {
    return { added: 0, removed: 0, changed: false };
  }
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");

  if (a.length * b.length > 250_000) {
    const aSet = new Set(a);
    const bSet = new Set(b);
    let added = 0;
    let removed = 0;
    for (const line of b) if (!aSet.has(line)) added++;
    for (const line of a) if (!bSet.has(line)) removed++;
    return { added, removed, changed: true };
  }

  const m = a.length;
  const n = b.length;
  let prev = new Uint32Array(n + 1);
  let curr = new Uint32Array(n + 1);

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        curr[j] = prev[j - 1] + 1;
      } else {
        curr[j] = prev[j] >= curr[j - 1] ? prev[j] : curr[j - 1];
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }

  const lcs = prev[n];
  return {
    added: n - lcs,
    removed: m - lcs,
    changed: true,
  };
}

function normalizePathSlashes(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function basenameOf(p: string): string {
  const norm = normalizePathSlashes(p);
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? norm : norm.slice(idx + 1);
}

/**
 * Resolves a path emitted by the AI against the list of files the user
 * explicitly attached to the chat context. Returns `null` if no attached file matches.
 */
export function resolveAttachedFileTarget(
  requestedPath: string,
  attached: AttachedFileDescriptor[],
): AttachedFileDescriptor | null {
  const reqNorm = normalizePathSlashes(requestedPath);
  if (!reqNorm) return null;

  // 1. Exact key, path, or displayPath match
  for (const item of attached) {
    if (
      normalizePathSlashes(item.key) === reqNorm ||
      (item.path && normalizePathSlashes(item.path) === reqNorm) ||
      normalizePathSlashes(item.displayPath) === reqNorm
    ) {
      return item;
    }
  }

  // 2. Suffix match (e.g. AI emits `sub/file.py` and attached path is `/abs/ws/sub/file.py`)
  const suffixMatches = attached.filter((item) => {
    const p = normalizePathSlashes(item.path ?? item.displayPath);
    return p.endsWith("/" + reqNorm);
  });
  if (suffixMatches.length === 1) {
    return suffixMatches[0];
  }

  // 3. Unique basename match
  const reqBase = basenameOf(reqNorm);
  const baseMatches = attached.filter(
    (item) => basenameOf(item.displayPath) === reqBase || (item.path && basenameOf(item.path) === reqBase),
  );
  if (baseMatches.length === 1) {
    return baseMatches[0];
  }

  return null;
}

export interface DirEntryLike {
  name: string;
  path: string;
  is_dir: boolean;
}

export async function collectWorkspaceTextFiles(
  rootDir: string,
  listDirFn: (dirPath: string) => Promise<DirEntryLike[]>,
  options: {
    maxFiles?: number;
    maxDepth?: number;
    shouldExclude?: (entryPath: string) => boolean;
    fileFilter?: (entryName: string) => boolean;
  } = {},
): Promise<DirEntryLike[]> {
  const maxFiles = options.maxFiles ?? 200;
  const maxDepth = options.maxDepth ?? 4;
  const results: DirEntryLike[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth || results.length >= maxFiles) return;
    if (options.shouldExclude?.(dir)) return;
    let entries: DirEntryLike[];
    try {
      entries = await listDirFn(dir);
    } catch {
      return;
    }
    const sorted = [...entries].sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const entry of sorted) {
      if (results.length >= maxFiles) break;
      if (options.shouldExclude?.(entry.path)) continue;
      if (entry.is_dir) {
        if (entry.name.startsWith(".") || IGNORED_DIRS.has(entry.name)) continue;
        await walk(entry.path, depth + 1);
      } else if (
        isAttachableTextPath(entry.name) &&
        (!options.fileFilter || options.fileFilter(entry.name))
      ) {
        results.push(entry);
      }
    }
  }

  await walk(rootDir, 0);
  return results;
}
