import {
  normalizeExcludedPaths,
  normalizeWorkspaceRoots,
  pathBasename,
  type WorkspaceRoot,
} from "./workspaceRoots";

export const PROJECT_FILE_VERSION = 1;
export const PROJECT_FILE_EXTENSION = "physpy-proj";

export interface PhysPyProjectFile {
  version: number;
  name?: string;
  roots: WorkspaceRoot[];
  excludedPaths?: string[];
  pythonPath?: string | null;
  constants?: Record<string, number>;
  tabs: string[];
  activeTabPath?: string | null;
}

export function isProjectFilePath(path: string): boolean {
  return path.trim().toLowerCase().endsWith(`.${PROJECT_FILE_EXTENSION}`);
}

export function ensureProjectFileExtension(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return trimmed;
  return isProjectFilePath(trimmed) ? trimmed : `${trimmed}.${PROJECT_FILE_EXTENSION}`;
}

export function getProjectDisplayName(projectPath: string, project?: PhysPyProjectFile | null): string {
  const custom = project?.name?.trim();
  if (custom) return custom;
  const base = pathBasename(projectPath);
  return base.replace(new RegExp(`\\.${PROJECT_FILE_EXTENSION}$`, "i"), "") || base;
}

export function serializeProjectFile(data: {
  name?: string;
  roots: WorkspaceRoot[];
  excludedPaths?: string[];
  pythonPath?: string | null;
  constants?: Record<string, number>;
  tabs: string[];
  activeTabPath?: string | null;
}): string {
  const cleanTabs = Array.from(
    new Set(data.tabs.map((t) => t.trim()).filter((t) => t.length > 0)),
  );
  const cleanConstants: Record<string, number> = {};
  if (data.constants) {
    for (const [k, v] of Object.entries(data.constants)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        cleanConstants[k] = v;
      }
    }
  }
  const cleanExcluded = normalizeExcludedPaths(data.excludedPaths ?? []);
  const cleanRoots = normalizeWorkspaceRoots(data.roots);
  const payload: PhysPyProjectFile = {
    version: PROJECT_FILE_VERSION,
    ...(data.name?.trim() ? { name: data.name.trim() } : {}),
    roots: cleanRoots,
    ...(cleanExcluded.length > 0 ? { excludedPaths: cleanExcluded } : {}),
    ...(data.pythonPath?.trim() ? { pythonPath: data.pythonPath.trim() } : {}),
    ...(Object.keys(cleanConstants).length > 0 ? { constants: cleanConstants } : {}),
    tabs: cleanTabs,
    ...(data.activeTabPath?.trim() ? { activeTabPath: data.activeTabPath.trim() } : {}),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function parseProjectFile(raw: string): PhysPyProjectFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid .physpy-proj JSON: ${String(err)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid .physpy-proj file: expected a JSON object");
  }
  const obj = parsed as Record<string, unknown>;

  const rawRoots = Array.isArray(obj.roots) ? (obj.roots as WorkspaceRoot[]) : [];
  const roots = normalizeWorkspaceRoots(rawRoots);

  const excludedPaths = normalizeExcludedPaths(obj.excludedPaths);

  const rawTabs = Array.isArray(obj.tabs) ? obj.tabs : [];
  const tabs = Array.from(
    new Set(
      rawTabs
        .filter((t): t is string => typeof t === "string")
        .map((t) => t.trim())
        .filter((t) => t.length > 0),
    ),
  );

  const constants: Record<string, number> = {};
  if (obj.constants && typeof obj.constants === "object" && !Array.isArray(obj.constants)) {
    for (const [k, v] of Object.entries(obj.constants as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        constants[k] = v;
      }
    }
  }

  const pythonPath =
    typeof obj.pythonPath === "string" && obj.pythonPath.trim()
      ? obj.pythonPath.trim()
      : null;

  const activeTabPath =
    typeof obj.activeTabPath === "string" && obj.activeTabPath.trim()
      ? obj.activeTabPath.trim()
      : null;

  const name =
    typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : undefined;

  return {
    version: typeof obj.version === "number" ? obj.version : PROJECT_FILE_VERSION,
    ...(name ? { name } : {}),
    roots,
    ...(excludedPaths.length > 0 ? { excludedPaths } : {}),
    ...(pythonPath ? { pythonPath } : {}),
    ...(Object.keys(constants).length > 0 ? { constants } : {}),
    tabs,
    ...(activeTabPath ? { activeTabPath } : {}),
  };
}
