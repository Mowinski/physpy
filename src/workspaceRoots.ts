export type WorkspaceRootKind = "folder" | "file";

export interface WorkspaceRoot {
  path: string;
  kind: WorkspaceRootKind;
  name?: string;
}

function normalizeForCompare(p: string): string {
  const slashed = p.replace(/\\/g, "/");
  if (slashed.length > 1 && !/^[A-Za-z]:\/$/.test(slashed)) {
    return slashed.replace(/\/+$/, "");
  }
  return slashed;
}

export function pathBasename(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.pop() ?? p;
}

export function pathDirname(p: string): string | null {
  const norm = normalizeForCompare(p);
  const idx = norm.lastIndexOf("/");
  if (idx < 0) return null;
  if (idx === 0) return "/";
  const dir = norm.slice(0, idx);
  if (/^[A-Za-z]:$/.test(dir)) return `${dir}/`;
  return dir;
}

export function getWorkspaceRootDisplayName(root: WorkspaceRoot): string {
  const custom = root.name?.trim();
  return custom || pathBasename(root.path);
}

export function getPrimaryRootDir(roots: WorkspaceRoot[]): string | null {
  const folder = roots.find((r) => r.kind === "folder");
  return folder ? folder.path : null;
}

export function normalizeWorkspaceRoots(
  roots: WorkspaceRoot[],
  fallbackRootDir?: string | null,
): WorkspaceRoot[] {
  const seen = new Set<string>();
  const result: WorkspaceRoot[] = [];
  for (const r of roots) {
    if (!r || typeof r.path !== "string" || !r.path.trim()) continue;
    const kind: WorkspaceRootKind = r.kind === "file" ? "file" : "folder";
    const key = `${kind}:${normalizeForCompare(r.path.trim())}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const trimmedName = typeof r.name === "string" ? r.name.trim() : "";
    result.push({
      path: r.path.trim(),
      kind,
      ...(trimmedName ? { name: trimmedName } : {}),
    });
  }
  if (result.length === 0 && fallbackRootDir && fallbackRootDir.trim()) {
    result.push({ path: fallbackRootDir.trim(), kind: "folder" });
  }
  return result;
}

export function addWorkspaceRoot(
  roots: WorkspaceRoot[],
  newRoot: WorkspaceRoot,
): { roots: WorkspaceRoot[]; added: boolean } {
  const trimmedPath = newRoot.path.trim();
  if (!trimmedPath) return { roots, added: false };
  const normNew = normalizeForCompare(trimmedPath);
  const exists = roots.some(
    (r) => r.kind === newRoot.kind && normalizeForCompare(r.path) === normNew,
  );
  if (exists) return { roots, added: false };
  const trimmedName = newRoot.name?.trim();
  return {
    roots: [
      ...roots,
      {
        path: trimmedPath,
        kind: newRoot.kind,
        ...(trimmedName ? { name: trimmedName } : {}),
      },
    ],
    added: true,
  };
}

export function removeWorkspaceRoot(
  roots: WorkspaceRoot[],
  targetPath: string,
  kind?: WorkspaceRootKind,
): WorkspaceRoot[] {
  const normTarget = normalizeForCompare(targetPath);
  return roots.filter((r) => {
    if (kind && r.kind !== kind) return true;
    return normalizeForCompare(r.path) !== normTarget;
  });
}

export function renameWorkspaceRoot(
  roots: WorkspaceRoot[],
  targetPath: string,
  name: string | undefined,
  kind?: WorkspaceRootKind,
): WorkspaceRoot[] {
  const normTarget = normalizeForCompare(targetPath);
  const trimmed = name?.trim() ?? "";
  return roots.map((r) => {
    if (kind && r.kind !== kind) return r;
    if (normalizeForCompare(r.path) !== normTarget) return r;
    if (!trimmed) {
      return { path: r.path, kind: r.kind };
    }
    return { path: r.path, kind: r.kind, name: trimmed };
  });
}

export function isPathInsideDir(dirPath: string, targetPath: string): boolean {
  const normDir = normalizeForCompare(dirPath);
  const normTarget = normalizeForCompare(targetPath);
  if (normDir === normTarget) return true;
  const prefix = normDir.endsWith("/") ? normDir : `${normDir}/`;
  return normTarget.startsWith(prefix);
}

export function normalizeExcludedPaths(paths: unknown): string[] {
  if (!Array.isArray(paths)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const p of paths) {
    if (typeof p !== "string") continue;
    const trimmed = p.trim();
    if (!trimmed) continue;
    const norm = normalizeForCompare(trimmed);
    if (seen.has(norm)) continue;
    seen.add(norm);
    result.push(trimmed);
  }
  return result;
}

export function isPathExcluded(excluded: string[], targetPath: string): boolean {
  const normTarget = normalizeForCompare(targetPath);
  return excluded.some((p) => normalizeForCompare(p) === normTarget);
}

export function addExcludedPath(excluded: string[], targetPath: string): string[] {
  const trimmed = targetPath.trim();
  if (!trimmed || isPathExcluded(excluded, trimmed)) return excluded;
  return [...excluded, trimmed];
}

export function removeExcludedPath(excluded: string[], targetPath: string): string[] {
  const normTarget = normalizeForCompare(targetPath);
  return excluded.filter((p) => normalizeForCompare(p) !== normTarget);
}

/**
 * Determine the base directory for "Copy Path -> Relative":
 * 1. Active open document's directory (so \includegraphics and import work directly).
 * 2. Otherwise, the deepest folder root in `roots` that contains `targetPath`.
 * 3. Otherwise, the primary folder root, or `targetPath`'s parent directory.
 */
export function resolveRelativeCopyBase(
  activeDocPath: string | null | undefined,
  targetPath: string,
  roots: WorkspaceRoot[],
): string | null {
  if (activeDocPath && activeDocPath.trim()) {
    const activeDir = pathDirname(activeDocPath.trim());
    if (activeDir) return activeDir;
  }

  let bestMatch: string | null = null;
  for (const r of roots) {
    if (r.kind !== "folder") continue;
    if (isPathInsideDir(r.path, targetPath)) {
      if (!bestMatch || normalizeForCompare(r.path).length > normalizeForCompare(bestMatch).length) {
        bestMatch = r.path;
      }
    }
  }
  if (bestMatch) return bestMatch;

  return getPrimaryRootDir(roots) ?? pathDirname(targetPath);
}
