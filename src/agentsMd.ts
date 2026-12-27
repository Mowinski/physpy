import { toRelativePath } from "./pathUtils";
import {
  isPathExcluded,
  isPathInsideDir,
  pathDirname,
  type WorkspaceRoot,
} from "./workspaceRoots";

export const AGENTS_MD_FILENAME = "AGENTS.md";
export const MAX_AGENTS_MD_CHARS = 24_000;

export interface AgentsMdDiscoveryOptions {
  workspaceRoots?: WorkspaceRoot[];
  rootDir?: string | null;
  activeFilePath?: string | null;
  excludedPaths?: string[];
}

export interface LoadAgentsMdOptions extends AgentsMdDiscoveryOptions {
  readFile: (path: string) => Promise<string>;
  readOpenTabContent?: (path: string) => string | null | undefined;
  maxChars?: number;
}

export interface LoadedAgentsMdResult {
  text: string;
  files: string[];
}

function normalizePathKey(p: string): string {
  const slashed = p.replace(/\\/g, "/");
  if (slashed.length > 1 && !/^[A-Za-z]:\/$/.test(slashed)) {
    return slashed.replace(/\/+$/, "");
  }
  return slashed;
}

function joinAgentsMdPath(dir: string): string {
  const trimmed = dir.trim();
  if (!trimmed) return AGENTS_MD_FILENAME;
  if (trimmed.endsWith("/") || trimmed.endsWith("\\")) {
    return `${trimmed}${AGENTS_MD_FILENAME}`;
  }
  const sep = trimmed.includes("\\") && !trimmed.includes("/") ? "\\" : "/";
  return `${trimmed}${sep}${AGENTS_MD_FILENAME}`;
}

function getFolderRoots(workspaceRoots?: WorkspaceRoot[], rootDir?: string | null): string[] {
  const fromWorkspace = (workspaceRoots ?? [])
    .filter((r) => r.kind === "folder" && r.path.trim().length > 0)
    .map((r) => r.path.trim());
  if (fromWorkspace.length > 0) {
    return fromWorkspace;
  }
  if (rootDir && rootDir.trim()) {
    return [rootDir.trim()];
  }
  return [];
}

/**
 * Collects candidate `AGENTS.md` file paths in root-to-leaf order:
 * 1. Each workspace folder root's `AGENTS.md`.
 * 2. Any intermediate `AGENTS.md` files from the containing folder root down to
 *    the active file's directory (or the active file's directory itself if outside roots).
 */
export function collectAgentsMdCandidatePaths(options: AgentsMdDiscoveryOptions): string[] {
  const folderRoots = getFolderRoots(options.workspaceRoots, options.rootDir);
  const excluded = options.excludedPaths ?? [];
  const seen = new Set<string>();
  const result: string[] = [];

  const pushCandidate = (candidate: string) => {
    if (!candidate) return;
    if (excluded.length > 0 && isPathExcluded(excluded, candidate)) return;
    const key = normalizePathKey(candidate);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(candidate);
  };

  for (const root of folderRoots) {
    pushCandidate(joinAgentsMdPath(root));
  }

  const activePath = options.activeFilePath?.trim();
  if (activePath) {
    const activeDir = pathDirname(activePath);
    if (activeDir) {
      let containingRoot: string | null = null;
      for (const root of folderRoots) {
        if (isPathInsideDir(root, activeDir)) {
          if (
            !containingRoot ||
            normalizePathKey(root).length > normalizePathKey(containingRoot).length
          ) {
            containingRoot = root;
          }
        }
      }

      if (containingRoot) {
        const chain: string[] = [];
        let cur: string | null = activeDir;
        const normRoot = normalizePathKey(containingRoot);
        while (cur && isPathInsideDir(containingRoot, cur)) {
          chain.push(cur);
          if (normalizePathKey(cur) === normRoot) break;
          const parent = pathDirname(cur);
          if (!parent || normalizePathKey(parent) === normalizePathKey(cur)) break;
          cur = parent;
        }
        chain.reverse();
        for (const dir of chain) {
          pushCandidate(joinAgentsMdPath(dir));
        }
      } else {
        pushCandidate(joinAgentsMdPath(activeDir));
      }
    }
  }

  return result;
}

function formatAgentsMdDisplayPath(
  filePath: string,
  folderRoots: string[],
): string {
  let bestRoot: string | null = null;
  for (const root of folderRoots) {
    if (isPathInsideDir(root, filePath)) {
      if (!bestRoot || normalizePathKey(root).length > normalizePathKey(bestRoot).length) {
        bestRoot = root;
      }
    }
  }
  if (bestRoot) {
    return toRelativePath(bestRoot, filePath);
  }
  return filePath;
}

/**
 * Discovers and reads all relevant `AGENTS.md` files for the current project/workspace.
 * Open editor tabs (including unsaved edits) take precedence over disk contents.
 */
export async function loadAgentsMdInstructions(
  options: LoadAgentsMdOptions,
): Promise<LoadedAgentsMdResult> {
  const candidates = collectAgentsMdCandidatePaths(options);
  if (candidates.length === 0) {
    return { text: "", files: [] };
  }

  const folderRoots = getFolderRoots(options.workspaceRoots, options.rootDir);
  const maxChars = options.maxChars ?? MAX_AGENTS_MD_CHARS;
  const sections: string[] = [];
  const files: string[] = [];

  for (const candidate of candidates) {
    let raw: string | null | undefined = options.readOpenTabContent?.(candidate);
    if (raw === null || raw === undefined) {
      try {
        raw = await options.readFile(candidate);
      } catch {
        continue;
      }
    }
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const displayPath = formatAgentsMdDisplayPath(candidate, folderRoots);
    sections.push(`### ${displayPath}\n${trimmed}`);
    files.push(candidate);
  }

  if (sections.length === 0) {
    return { text: "", files: [] };
  }

  let combined = sections.join("\n\n");
  if (combined.length > maxChars) {
    const suffix = "\n...[truncated]";
    const sliceLen = Math.max(0, maxChars - suffix.length);
    combined = `${combined.slice(0, sliceLen)}${suffix}`;
  }

  return { text: combined, files };
}

/**
 * Combines project `AGENTS.md` instructions with the user's configured `ai_system_prompt`.
 */
export function combineSystemPrompts(agentsMdText: string, userSystemPrompt: string): string {
  const agents = agentsMdText.trim();
  const user = userSystemPrompt.trim();
  if (agents && user) {
    return `[Project Instructions (AGENTS.md)]\n${agents}\n\n[User System Prompt]\n${user}`;
  }
  if (agents) {
    return `[Project Instructions (AGENTS.md)]\n${agents}`;
  }
  return user;
}
