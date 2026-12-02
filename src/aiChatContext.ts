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

export function isAttachableTextPath(path: string): boolean {
  return TEXT_FILE_EXT_RE.test(path.trim());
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
