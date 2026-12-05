export type KeybindingCategory =
  | "Execution"
  | "File & Tabs"
  | "Editor & Cells"
  | "Panels & Tools";

export type KeybindingScope = "global" | "editor" | "debug";

export type KeybindingActionId =
  | "run_cell"
  | "run_cell_and_advance"
  | "run_all_cells"
  | "debug_cell"
  | "debug_step_over"
  | "debug_step_into"
  | "debug_step_out"
  | "debug_continue"
  | "new_file"
  | "open_file"
  | "open_folder"
  | "save_file"
  | "close_tab"
  | "export_html"
  | "find"
  | "find_and_replace"
  | "format_notebook"
  | "cell_ai_assist"
  | "collapse_cell"
  | "expand_cell"
  | "signature_help"
  | "toggle_sidebar"
  | "toggle_variables"
  | "toggle_warnings"
  | "toggle_python_preview"
  | "toggle_ai_chat"
  | "open_matrix_builder"
  | "voice_ptt"
  | "open_settings";

export interface KeybindingActionDef {
  id: KeybindingActionId;
  label: string;
  description: string;
  category: KeybindingCategory;
  defaultKey: string;
  scope: KeybindingScope;
}

export const KEYBINDINGS_STORAGE_KEY = "physpy.keybindings.v1";
export const UNBOUND_KEY = "none";

export function isUnboundKey(raw: string | null | undefined): boolean {
  if (raw == null) return false;
  const t = raw.trim().toLowerCase();
  return t === "" || t === "none" || t === "unbound" || t === "disabled" || t === "off";
}

export const KEYBINDING_ACTIONS: readonly KeybindingActionDef[] = [
  // Execution
  {
    id: "run_cell",
    label: "Run Cell",
    description: "Execute or render the active notebook cell",
    category: "Execution",
    defaultKey: "Mod-Enter",
    scope: "editor",
  },
  {
    id: "run_cell_and_advance",
    label: "Run Cell & Advance",
    description: "Run the active cell and move focus to the next cell",
    category: "Execution",
    defaultKey: "Shift-Enter",
    scope: "editor",
  },
  {
    id: "run_all_cells",
    label: "Run All Cells",
    description: "Reset session and execute all cells from top to bottom",
    category: "Execution",
    defaultKey: "Mod-Shift-Enter",
    scope: "global",
  },
  {
    id: "debug_cell",
    label: "Debug Active Cell",
    description: "Start step-by-step debugger on the active code cell",
    category: "Execution",
    defaultKey: "Mod-Shift-d",
    scope: "global",
  },
  {
    id: "debug_step_over",
    label: "Debug: Step Over",
    description: "Step over the next statement while debugging",
    category: "Execution",
    defaultKey: "F10",
    scope: "debug",
  },
  {
    id: "debug_step_into",
    label: "Debug: Step Into",
    description: "Step into function call while debugging",
    category: "Execution",
    defaultKey: "F11",
    scope: "debug",
  },
  {
    id: "debug_step_out",
    label: "Debug: Step Out",
    description: "Step out of current function while debugging",
    category: "Execution",
    defaultKey: "Shift-F11",
    scope: "debug",
  },
  {
    id: "debug_continue",
    label: "Debug: Continue",
    description: "Continue execution until next breakpoint",
    category: "Execution",
    defaultKey: "F5",
    scope: "debug",
  },

  // File & Tabs
  {
    id: "new_file",
    label: "New File",
    description: "Create a new untitled notebook tab",
    category: "File & Tabs",
    defaultKey: "Mod-n",
    scope: "global",
  },
  {
    id: "open_file",
    label: "Open File",
    description: "Open a file from disk",
    category: "File & Tabs",
    defaultKey: "Mod-o",
    scope: "global",
  },
  {
    id: "open_folder",
    label: "Open Workspace Folder",
    description: "Open or switch the workspace root folder",
    category: "File & Tabs",
    defaultKey: "Mod-Shift-o",
    scope: "global",
  },
  {
    id: "save_file",
    label: "Save File / Settings",
    description: "Save the active notebook, file, or configuration",
    category: "File & Tabs",
    defaultKey: "Mod-s",
    scope: "global",
  },
  {
    id: "close_tab",
    label: "Close Tab",
    description: "Close the currently active editor tab",
    category: "File & Tabs",
    defaultKey: "Mod-w",
    scope: "global",
  },
  {
    id: "export_html",
    label: "Export as HTML",
    description: "Export the active notebook to an HTML report",
    category: "File & Tabs",
    defaultKey: "Mod-Shift-e",
    scope: "global",
  },

  // Editor & Cells
  {
    id: "find",
    label: "Find in Notebook",
    description: "Open the Find bar for the active document",
    category: "Editor & Cells",
    defaultKey: "Mod-f",
    scope: "global",
  },
  {
    id: "find_and_replace",
    label: "Find and Replace",
    description: "Open the Find & Replace bar",
    category: "Editor & Cells",
    defaultKey: "Mod-Shift-f",
    scope: "global",
  },
  {
    id: "format_notebook",
    label: "Format Notebook Cells",
    description: "Auto-format all code cells in the active notebook",
    category: "Editor & Cells",
    defaultKey: "Shift-Alt-f",
    scope: "global",
  },
  {
    id: "cell_ai_assist",
    label: "Cell AI Assistant",
    description: "Open inline AI prompt for the active code cell",
    category: "Editor & Cells",
    defaultKey: "Mod-k",
    scope: "editor",
  },
  {
    id: "collapse_cell",
    label: "Cycle Cell Collapse",
    description: "Cycle the active cell through collapse modes",
    category: "Editor & Cells",
    defaultKey: "Mod-Alt-[",
    scope: "editor",
  },
  {
    id: "expand_cell",
    label: "Expand Cell",
    description: "Expand the active cell fully",
    category: "Editor & Cells",
    defaultKey: "Mod-Alt-]",
    scope: "editor",
  },
  {
    id: "signature_help",
    label: "Signature Help",
    description: "Show function parameter signature tooltip at cursor",
    category: "Editor & Cells",
    defaultKey: "Mod-Shift-Space",
    scope: "editor",
  },

  // Panels & Tools
  {
    id: "toggle_sidebar",
    label: "Toggle Explorer Sidebar",
    description: "Show or hide the left workspace explorer sidebar",
    category: "Panels & Tools",
    defaultKey: "Mod-b",
    scope: "global",
  },
  {
    id: "toggle_variables",
    label: "Toggle Variables Drawer",
    description: "Show or hide the bottom Variables drawer",
    category: "Panels & Tools",
    defaultKey: "Mod-j",
    scope: "global",
  },
  {
    id: "toggle_warnings",
    label: "Toggle Warnings Drawer",
    description: "Show or hide the bottom Warnings drawer",
    category: "Panels & Tools",
    defaultKey: "Mod-Shift-j",
    scope: "global",
  },
  {
    id: "toggle_python_preview",
    label: "Toggle Code Preview",
    description: "Show or hide the generated Python preview pane",
    category: "Panels & Tools",
    defaultKey: "Mod-p",
    scope: "global",
  },
  {
    id: "toggle_ai_chat",
    label: "Toggle AI Chat Sidebar",
    description: "Open or close the AI Chat assistant sidebar",
    category: "Panels & Tools",
    defaultKey: "Mod-Shift-k",
    scope: "global",
  },
  {
    id: "open_matrix_builder",
    label: "Open Matrix Builder",
    description: "Open the visual Matrix Builder dialog",
    category: "Panels & Tools",
    defaultKey: "Mod-Shift-m",
    scope: "global",
  },
  {
    id: "voice_ptt",
    label: "Voice Push-to-Talk",
    description: "Hold to dictate into the active cell or AI prompt",
    category: "Panels & Tools",
    defaultKey: "Alt-Space",
    scope: "global",
  },
  {
    id: "open_settings",
    label: "Open Settings",
    description: "Open the PhysPy Configuration & Keybindings tab",
    category: "Panels & Tools",
    defaultKey: "Mod-,",
    scope: "global",
  },
] as const;

const ACTION_BY_ID = new Map<KeybindingActionId, KeybindingActionDef>(
  KEYBINDING_ACTIONS.map((a) => [a.id, a]),
);

const VALID_ACTION_IDS = new Set<string>(KEYBINDING_ACTIONS.map((a) => a.id));

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || "");
}

export function isValidActionId(id: string): id is KeybindingActionId {
  return VALID_ACTION_IDS.has(id);
}

export function getActionDef(id: KeybindingActionId): KeybindingActionDef | undefined {
  return ACTION_BY_ID.get(id);
}

function normalizeBaseKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (lower === "space" || trimmed === " ") return "Space";
  if (lower === "enter" || lower === "return") return "Enter";
  if (lower === "esc" || lower === "escape") return "Escape";
  if (lower === "tab") return "Tab";
  if (lower === "backspace") return "Backspace";
  if (lower === "delete" || lower === "del") return "Delete";
  if (lower === "arrowup" || lower === "up") return "ArrowUp";
  if (lower === "arrowdown" || lower === "down") return "ArrowDown";
  if (lower === "arrowleft" || lower === "left") return "ArrowLeft";
  if (lower === "arrowright" || lower === "right") return "ArrowRight";
  if (/^f\d{1,2}$/i.test(trimmed)) return trimmed.toUpperCase();
  if (trimmed.length === 1) return trimmed.toLowerCase();
  return trimmed[0].toUpperCase() + trimmed.slice(1);
}

/**
 * Normalizes a keybinding string (e.g. "cmd+shift+K", "Mod-Shift-k")
 * into canonical CodeMirror-compatible format: "Mod-Ctrl-Meta-Alt-Shift-<Key>".
 */
export function normalizeKeybinding(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned) return "";

  // Support both "-" and "+" separators, while preserving trailing "-" or "+" as base key
  let parts: string[];
  if (cleaned.includes("+") && !cleaned.includes("-")) {
    parts = cleaned.endsWith("+")
      ? [...cleaned.slice(0, -1).split("+"), "+"]
      : cleaned.split("+");
  } else {
    parts = cleaned.endsWith("-")
      ? [...cleaned.slice(0, -1).split("-"), "-"]
      : cleaned.split("-");
  }

  let hasMod = false;
  let hasCtrl = false;
  let hasMeta = false;
  let hasAlt = false;
  let hasShift = false;
  let baseKey = "";

  for (let i = 0; i < parts.length; i++) {
    const token = parts[i].trim();
    if (!token) continue;
    const isLast = i === parts.length - 1;
    const lower = token.toLowerCase();
    if (!isLast) {
      if (lower === "mod" || lower === "cmdorctrl" || lower === "ctrlorcmd" || lower === "cmd" || lower === "command") {
        hasMod = true;
        continue;
      }
      if (lower === "ctrl" || lower === "control") {
        hasCtrl = true;
        continue;
      }
      if (lower === "meta" || lower === "win" || lower === "super") {
        hasMeta = true;
        continue;
      }
      if (lower === "alt" || lower === "opt" || lower === "option") {
        hasAlt = true;
        continue;
      }
      if (lower === "shift") {
        hasShift = true;
        continue;
      }
    }
    baseKey = normalizeBaseKey(token);
  }

  if (!baseKey) return "";
  const mods: string[] = [];
  if (hasMod) mods.push("Mod");
  if (hasCtrl) mods.push("Ctrl");
  if (hasMeta) mods.push("Meta");
  if (hasAlt) mods.push("Alt");
  if (hasShift) mods.push("Shift");
  return [...mods, baseKey].join("-");
}

function extractBaseKeyFromEvent(e: KeyboardEvent): string | null {
  const ignored = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock", "OS", "Dead", "Process"]);
  if (ignored.has(e.key)) return null;

  const code = e.code || "";
  if (code === "Space" || e.key === " ") return "Space";
  if (code.startsWith("Key") && code.length === 4) return code.slice(3).toLowerCase();
  if (code.startsWith("Digit") && code.length === 6) return code.slice(5);
  if (code === "BracketLeft") return "[";
  if (code === "BracketRight") return "]";
  if (code === "Comma") return ",";
  if (code === "Period") return ".";
  if (code === "Slash") return "/";
  if (code === "Backslash") return "\\";
  if (code === "Minus") return "-";
  if (code === "Equal") return "=";
  if (code === "Semicolon") return ";";
  if (code === "Quote") return "'";
  if (code === "Backquote") return "`";
  if (code === "Enter" || code === "NumpadEnter" || e.key === "Enter") return "Enter";
  if (e.key === "Escape") return "Escape";
  if (e.key === "Tab") return "Tab";
  if (e.key === "Backspace") return "Backspace";
  if (e.key === "Delete") return "Delete";
  if (/^F\d{1,2}$/i.test(e.key)) return e.key.toUpperCase();
  if (e.key.startsWith("Arrow")) return e.key;
  if (e.key.length === 1) return e.key.toLowerCase();
  return normalizeBaseKey(e.key);
}

export function eventToKeybinding(e: KeyboardEvent, mac = isMacPlatform()): string | null {
  const baseKey = extractBaseKeyFromEvent(e);
  if (!baseKey) return null;

  const mods: string[] = [];
  if (mac) {
    if (e.metaKey) mods.push("Mod");
    if (e.ctrlKey) mods.push("Ctrl");
  } else {
    if (e.ctrlKey) mods.push("Mod");
    if (e.metaKey) mods.push("Meta");
  }
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");

  return [...mods, baseKey].join("-");
}

export function matchesKeybinding(
  e: KeyboardEvent,
  binding: string,
  mac = isMacPlatform(),
): boolean {
  const normalizedTarget = normalizeKeybinding(binding);
  if (!normalizedTarget) return false;
  const eventStr = eventToKeybinding(e, mac);
  if (eventStr === normalizedTarget) return true;
  // On non-Mac platforms, also accept metaKey for Mod-* bindings (e.g. synthetic Cmd events)
  if (!mac && e.metaKey && !e.ctrlKey && normalizedTarget.startsWith("Mod-")) {
    const asMod = eventToKeybinding(e, true);
    if (asMod === normalizedTarget) return true;
  }
  return false;
}

function splitCanonical(binding: string): { mods: string[]; key: string } {
  const norm = normalizeKeybinding(binding);
  if (!norm) return { mods: [], key: "" };
  const parts = norm.endsWith("-") ? [...norm.slice(0, -1).split("-"), "-"] : norm.split("-");
  if (parts.length === 1) return { mods: [], key: parts[0] };
  return { mods: parts.slice(0, -1), key: parts[parts.length - 1] };
}

function formatBaseKeySymbol(key: string, mac: boolean): string {
  if (key === "Enter") return mac ? "↵" : "Enter";
  if (key === "Space") return "Space";
  if (key === "Escape") return "Esc";
  if (key === "ArrowUp") return "↑";
  if (key === "ArrowDown") return "↓";
  if (key === "ArrowLeft") return "←";
  if (key === "ArrowRight") return "→";
  if (key === "Backspace") return mac ? "⌫" : "Backspace";
  if (key === "Delete") return mac ? "⌦" : "Del";
  if (key.length === 1) return key.toUpperCase();
  return key;
}

/** Compact badge display for <kbd> and context menus (e.g. "⇧⌘K" or "Shift+Ctrl+K"). */
export function formatKeybindingBadge(binding: string, mac = isMacPlatform()): string {
  const { mods, key } = splitCanonical(binding);
  if (!key) return "";
  if (mac) {
    const modMap: Record<string, string> = {
      Mod: "⌘",
      Ctrl: "⌃",
      Meta: "⌘",
      Alt: "⌥",
      Shift: "⇧",
    };
    const ordered = ["Ctrl", "Alt", "Shift", "Mod", "Meta"]
      .filter((m) => mods.includes(m))
      .map((m) => modMap[m]);
    return `${ordered.join("")}${formatBaseKeySymbol(key, true)}`;
  }
  const modMap: Record<string, string> = {
    Mod: "Ctrl",
    Ctrl: "Ctrl",
    Meta: "Super",
    Alt: "Alt",
    Shift: "Shift",
  };
  const ordered = ["Shift", "Ctrl", "Mod", "Meta", "Alt"]
    .filter((m) => mods.includes(m))
    .map((m) => modMap[m]);
  return [...ordered, formatBaseKeySymbol(key, false)].join("+");
}

/** Human-readable label for tooltips (e.g. "Shift+Cmd+K" or "Shift+Ctrl+K"). */
export function formatKeybindingLabel(binding: string, mac = isMacPlatform()): string {
  const { mods, key } = splitCanonical(binding);
  if (!key) return "";
  const modMap: Record<string, string> = mac
    ? { Mod: "Cmd", Ctrl: "Ctrl", Meta: "Cmd", Alt: "Alt", Shift: "Shift" }
    : { Mod: "Ctrl", Ctrl: "Ctrl", Meta: "Super", Alt: "Alt", Shift: "Shift" };
  const ordered = ["Shift", "Ctrl", "Mod", "Meta", "Alt"]
    .filter((m) => mods.includes(m))
    .map((m) => modMap[m]);
  const keyLabel = key.length === 1 ? key.toUpperCase() : key;
  return [...ordered, keyLabel].join("+");
}

// --- Live Registry State ---

let activeOverrides: Record<string, string> = {};
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // Ignore listener errors
    }
  }
}

export function subscribeKeybindings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getKeybindingOverrides(): Record<string, string> {
  return { ...activeOverrides };
}

export function getKeybinding(id: KeybindingActionId): string {
  const override = activeOverrides[id];
  if (override === UNBOUND_KEY) return "";
  if (override) return override;
  return ACTION_BY_ID.get(id)?.defaultKey ?? "";
}

export function isKeybindingDisabled(
  id: KeybindingActionId,
  overrides: Record<string, string> = activeOverrides,
): boolean {
  return overrides[id] === UNBOUND_KEY;
}

export function setKeybindingOverrides(overrides: Record<string, string>): void {
  const next: Record<string, string> = {};
  for (const [rawId, rawKey] of Object.entries(overrides ?? {})) {
    if (!isValidActionId(rawId)) continue;
    const rawStr = String(rawKey);
    if (isUnboundKey(rawStr)) {
      next[rawId] = UNBOUND_KEY;
      continue;
    }
    const norm = normalizeKeybinding(rawStr);
    if (!norm) continue;
    const def = ACTION_BY_ID.get(rawId);
    if (def && norm !== normalizeKeybinding(def.defaultKey)) {
      next[rawId] = norm;
    }
  }
  activeOverrides = next;
  notifyListeners();
}

export function setKeybindingOverride(id: KeybindingActionId, key: string | null): void {
  const next = { ...activeOverrides };
  if (key === null) {
    delete next[id];
  } else if (isUnboundKey(key)) {
    next[id] = UNBOUND_KEY;
  } else {
    const norm = normalizeKeybinding(key);
    const def = ACTION_BY_ID.get(id);
    if (!norm || (def && norm === normalizeKeybinding(def.defaultKey))) {
      delete next[id];
    } else {
      next[id] = norm;
    }
  }
  activeOverrides = next;
  notifyListeners();
}

export function resetAllKeybindings(): void {
  activeOverrides = {};
  notifyListeners();
}

function scopesCanConflict(a: KeybindingScope, b: KeybindingScope): boolean {
  if (a === "global" || b === "global") return true;
  return a === b;
}

export function findConflictsForKey(
  actionId: KeybindingActionId,
  candidateKey: string,
  overrides: Record<string, string> = activeOverrides,
): KeybindingActionDef[] {
  if (isUnboundKey(candidateKey)) return [];
  const normCandidate = normalizeKeybinding(candidateKey);
  if (!normCandidate) return [];
  const targetDef = ACTION_BY_ID.get(actionId);
  if (!targetDef) return [];

  const conflicts: KeybindingActionDef[] = [];
  for (const other of KEYBINDING_ACTIONS) {
    if (other.id === actionId) continue;
    if (!scopesCanConflict(targetDef.scope, other.scope)) continue;
    const rawOther = overrides[other.id] ?? other.defaultKey;
    if (isUnboundKey(rawOther)) continue;
    const otherKey = normalizeKeybinding(rawOther);
    if (otherKey === normCandidate) {
      conflicts.push(other);
    }
  }
  return conflicts;
}

export function findAllKeybindingConflicts(
  overrides: Record<string, string> = activeOverrides,
): Map<KeybindingActionId, KeybindingActionDef[]> {
  const result = new Map<KeybindingActionId, KeybindingActionDef[]>();
  for (const action of KEYBINDING_ACTIONS) {
    const rawKey = overrides[action.id] ?? action.defaultKey;
    if (isUnboundKey(rawKey)) continue;
    const currentKey = normalizeKeybinding(rawKey);
    const conflicts = findConflictsForKey(action.id, currentKey, overrides);
    if (conflicts.length > 0) {
      result.set(action.id, conflicts);
    }
  }
  return result;
}

export function loadKeybindingsFromStorage(): Record<string, string> {
  try {
    const raw = localStorage.getItem(KEYBINDINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && isValidActionId(k)) {
        if (isUnboundKey(v)) {
          out[k] = UNBOUND_KEY;
        } else {
          const norm = normalizeKeybinding(v);
          if (norm) out[k] = norm;
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveKeybindingsToStorage(overrides: Record<string, string>): void {
  try {
    if (Object.keys(overrides).length === 0) {
      localStorage.removeItem(KEYBINDINGS_STORAGE_KEY);
    } else {
      localStorage.setItem(KEYBINDINGS_STORAGE_KEY, JSON.stringify(overrides));
    }
  } catch {
    // Ignore storage errors
  }
}
