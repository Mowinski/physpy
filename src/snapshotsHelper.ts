import { pathBasename, type WorkspaceRoot } from "./workspaceRoots";

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "workspace";
}

/**
 * Derive a stable, collision-free snapshot repository ID for the active project or workspace.
 */
export function deriveSnapshotProjectId(
  activeProjectPath: string | null | undefined,
  workspaceRoots: WorkspaceRoot[],
): string {
  const proj = activeProjectPath?.trim();
  if (proj) {
    const base = pathBasename(proj).replace(/\.physpy-proj$/i, "");
    return `${sanitizeSlug(base)}-${fnv1aHex(proj.replace(/\\/g, "/"))}`;
  }

  const normalizedRoots = workspaceRoots
    .map((r) => r.path.trim().replace(/\\/g, "/"))
    .filter(Boolean)
    .sort();

  if (normalizedRoots.length === 0) {
    return "default-workspace";
  }

  const firstBase = pathBasename(normalizedRoots[0]);
  return `${sanitizeSlug(firstBase)}-${fnv1aHex(normalizedRoots.join("|"))}`;
}

export function getSnapshotProjectDisplayName(
  activeProjectPath: string | null | undefined,
  workspaceRoots: WorkspaceRoot[],
): string {
  const proj = activeProjectPath?.trim();
  if (proj) {
    return pathBasename(proj).replace(/\.physpy-proj$/i, "");
  }
  if (workspaceRoots.length === 1) {
    return workspaceRoots[0].name?.trim() || pathBasename(workspaceRoots[0].path);
  }
  if (workspaceRoots.length > 1) {
    const first = workspaceRoots[0].name?.trim() || pathBasename(workspaceRoots[0].path);
    return `${first} (+${workspaceRoots.length - 1})`;
  }
  return "No Workspace";
}

/**
 * Collect all unique workspace root paths (folders & files), active .physpy-proj,
 * and open file paths that are not already covered by a workspace folder.
 */
export function collectSnapshotPaths(
  workspaceRoots: WorkspaceRoot[],
  activeProjectPath: string | null | undefined,
  openTabPaths: string[] = [],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const addPath = (raw: string | null | undefined) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    const norm = trimmed.replace(/\\/g, "/");
    if (seen.has(norm)) return;
    seen.add(norm);
    result.push(trimmed);
  };

  for (const r of workspaceRoots) {
    addPath(r.path);
  }
  addPath(activeProjectPath);

  const folderPrefixes = workspaceRoots
    .filter((r) => r.kind === "folder")
    .map((r) => {
      const norm = r.path.trim().replace(/\\/g, "/").replace(/\/+$/, "");
      return norm.endsWith("/") ? norm : `${norm}/`;
    });

  for (const tabPath of openTabPaths) {
    const norm = tabPath.trim().replace(/\\/g, "/");
    if (!norm) continue;
    const coveredByFolder = folderPrefixes.some((prefix) => norm.startsWith(prefix));
    if (!coveredByFolder) {
      addPath(tabPath);
    }
  }

  return result;
}

export function formatSnapshotBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "";
  }
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function formatSnapshotTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
