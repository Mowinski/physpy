import { sanitizePhyspySubscripts } from "../aiCodeSanitizer";
import * as backend from "../backend";
import {
  createEditor,
  reconfigureEditorCodeMode,
  setDoc,
  type VariableHoverInfo,
} from "../editor/setup";
import { callCloudAiAssist } from "../firebaseCloud";
import {
  formatKeybindingBadge,
  formatKeybindingLabel,
  getKeybinding,
} from "../keybindingsRegistry";
import {
  formatProofreadTokenSuffix,
  renderProofreadDiffElement,
  requestCloudProofread,
} from "../proofreadDiff";
import { renderMarkdownWithLatex } from "../markdownLatex";
import { replaceSymbolsInIdent } from "../editor/symbols";
import { findVariableAtOffset, getExportedNamesInCell } from "../refactor";
import type {
  CellCollapseMode,
  CellKind,
  CellState,
  MenuAction,
  NotebookOutputsFile,
  ParsedCell,
  TabDoc,
} from "../types";
import {
  PushToTalkRecorder,
  type RecordedAudio,
  type VoiceDictateResult,
  type VoiceSttModeSummary,
} from "../voicePtt";
import {
  looksLikeCommentedMarkdownCell,
  parseDocument,
  uncommentMarkdownBlock,
} from "./parser";
import { applyCellOutputView, tablesToTsv } from "./tableRenderer";

export interface CellLifecycleDeps {
  getCells: () => CellState[];
  allocCellId: () => number;
  getCurrentPath: () => string | null;
  getRootDir: () => string | null;
  getCurrentConfig: () => backend.AppConfig | null;
  getActiveAiProvider: () => string;
  getActiveAiSystemPrompt: () => string | Promise<string>;
  getDirty: () => boolean;
  setDirty: (val: boolean) => void;
  getAutoSaveTimer: () => number | undefined;
  setAutoSaveTimer: (val: number | undefined) => void;
  getLastFocusedCell: () => CellState | null;
  setLastFocusedCell: (cell: CellState | null) => void;
  getExecCounter: () => number;
  setExecCounter: (val: number) => void;
  getSessionRuntimeExports: () => Record<string, string>;
  setSessionRuntimeExports: (val: Record<string, string>) => void;
  getActiveDebugSession: () => { targetCell: CellState } | null;
  getActiveTab: () => TabDoc | undefined;
  setStatus: (text: string) => void;
  requireTauri: () => boolean;
  updateTitle: () => void;
  renderTabsBar: () => void;
  saveSessionState: () => void;
  triggerAutoSave: (reason: string) => Promise<void>;
  handleEditorBlur: () => void;
  openContextMenu: (x: number, y: number, items: MenuAction[]) => void;
  openMatrixDialog: (targetView?: any) => void;
  openRefactorDialog: (cell: CellState, varName: string, isExported: boolean) => void;
  openVarDescriptionDialog: (varName: string, preferCell?: CellState) => void;
  getHoverInfoForVar: (varName: string, cell: CellState) => VariableHoverInfo | null;
  goToVariableDefinition: (varName: string, fromCell: CellState) => boolean;
  renderOutline: () => void;
  renderSessionExports: (allExports?: Record<string, string>) => void;
  markCellAndBelowStale: (editedCell: CellState) => void;
  openGlobalFindBar: (showReplace: boolean, fromCell?: CellState) => void;
  toggleAiChatPane: () => boolean;
  toggleVariablesDrawer: () => boolean;
  toggleWarningsDrawer: () => boolean;
  togglePython: () => boolean;
  toggleSidebar: () => boolean;
  openFile: () => Promise<boolean>;
  saveFile: () => Promise<boolean>;
  formatNotebookCells: () => Promise<boolean>;
  openSettingsTab: (initialScope?: "global" | "workspace") => boolean;
  changeRootFolder: () => Promise<boolean>;
  openPythonDialog: () => Promise<boolean>;
  runSingleCell: (cell: CellState, advanceFocus: boolean) => Promise<boolean>;
  runAllCells: () => Promise<boolean>;
  runAllAbove: (targetCell: CellState) => Promise<boolean>;
  runAllBelow: (targetCell: CellState) => Promise<boolean>;
  startCellDebugging: (cell: CellState) => Promise<void>;
  handleDebugAction: (action: backend.DebugAction) => Promise<void>;
  endDebugSession: () => void;
  runDepsCell: (cell: CellState) => Promise<boolean>;
  resetSession: (quiet?: boolean) => Promise<boolean>;
  refreshPython: () => Promise<void>;
  serializeDocument: () => string;
  restoreNotebookOutputs: (snapshot: NotebookOutputsFile, fromDisk?: boolean) => void;
  scheduleWriteOutputsSidecar: (immediate?: boolean) => void;
  loadOutputsSidecarForTab: (tabId: number, filePath: string) => Promise<void>;
  updateActiveInterpreterUI: (info: backend.PythonInterpreterInfo, fileBound?: boolean) => void;
  transcribePromptDictation: (
    audio: RecordedAudio,
    hasActiveCell: boolean,
    activeCellPreview?: string,
  ) => Promise<VoiceDictateResult>;
  getVoiceSttModeSummary: () => VoiceSttModeSummary;
  getActiveTabId: () => number;
  getActiveInterpreterPath: () => string | null;
  getActiveDrawerTab: () => "variables" | "warnings" | "constants";
  createNewTab: (opts?: { path?: string | null; content?: string; dirty?: boolean }) => TabDoc;
  closeTab: (tabId: number) => void;
  openExportHtmlDialog: () => void;
  scanVariableDescriptionsInCells: (preferCell?: CellState) => Map<string, string>;
  notebookEl: HTMLElement;
  variablesDrawerEl: HTMLElement;
}

export interface CellLifecycleController {
  renumberCells: () => void;
  markDirty: () => void;
  mimeForPath: (filePath: string) => string;
  toWorkspaceRelativeIfPossible: (absPath: string) => string;
  renderMediaCellViewer: (cell: CellState) => Promise<void>;
  persistCollapsedStateForActiveTab: () => void;
  updateCellCollapseUI: (cell: CellState) => void;
  updateCollapseToolbarButtons: () => void;
  setCellCollapseMode: (cell: CellState, mode: CellCollapseMode, persist?: boolean) => void;
  setAllCellsCollapseMode: (mode: "expanded" | "collapsed") => void;
  toggleReportView: () => void;
  applyCellKindUI: (cell: CellState) => void;
  createCellCard: (initial: ParsedCell, insertAt?: number) => CellState;
  insertMediaCellWithFile: (filePath: string) => void;
  moveCell: (cell: CellState, delta: -1 | 1) => void;
  deleteCell: (cell: CellState) => void;
  clearNotebookCells: () => void;
  loadDocumentIntoCells: (
    src: string,
    collapsedModes?: CellCollapseMode[],
    savedOutputs?: NotebookOutputsFile | null,
    tabId?: number,
  ) => void;
}

export function createCellLifecycleController(deps: CellLifecycleDeps): CellLifecycleController {
  const { notebookEl, variablesDrawerEl } = deps;
  let transpileTimer: number | undefined;


  function renumberCells() {
    deps.getCells().forEach((c, idx) => {
      if (c.kind === "markdown") {
        c.badgeEl.textContent = "M↓ [md]";
        c.badgeEl.classList.remove("is-stale");
        c.badgeEl.title = `Cell ${idx + 1} (${c.kind})`;
      } else if (c.kind === "media") {
        c.badgeEl.textContent = "📄 [doc]";
        c.badgeEl.classList.remove("is-stale");
        c.badgeEl.title = `Cell ${idx + 1} (${c.kind})`;
      } else if (c.outputStale) {
        const num = c.runCount !== null ? `${c.runCount}*` : "*";
        c.badgeEl.textContent = `In [${num}]`;
        c.badgeEl.classList.add("is-stale");
        c.badgeEl.title = `Cell ${idx + 1} (cached output from .ppyout — not executed in current Python session)`;
      } else {
        const num = c.runCount ?? " ";
        c.badgeEl.textContent = `In [${num}]`;
        c.badgeEl.classList.remove("is-stale");
        c.badgeEl.title = `Cell ${idx + 1} (${c.kind})`;
      }
    });
  }

  function markDirty() {
    deps.setDirty(true);
    deps.updateTitle();
    const curKind = deps.getActiveTab()?.kind;
    if (curKind === "latex") {
      deps.renderOutline();
    } else if (curKind !== "csv" && curKind !== "image" && curKind !== "pdf" && curKind !== "settings") {
      deps.renderSessionExports();
      deps.renderOutline();
      clearTimeout(transpileTimer);
      transpileTimer = window.setTimeout(() => void deps.refreshPython(), 400);
    }

    if (deps.getCurrentConfig()?.auto_save === "afterDelay") {
      clearTimeout(deps.getAutoSaveTimer());
      const delay = Math.max(100, deps.getCurrentConfig()?.auto_save_delay || 1000);
      deps.setAutoSaveTimer(window.setTimeout(() => {
        void deps.triggerAutoSave("afterDelay");
      }, delay));
    }
  }

  function mimeForPath(filePath: string): string {
    const lower = filePath.toLowerCase().split("?")[0];
    if (lower.endsWith(".pdf")) return "application/pdf";
    if (lower.endsWith(".png")) return "image/png";
    if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
    if (lower.endsWith(".webp")) return "image/webp";
    if (lower.endsWith(".gif")) return "image/gif";
    if (lower.endsWith(".svg")) return "image/svg+xml";
    return "application/octet-stream";
  }

  function toWorkspaceRelativeIfPossible(absPath: string): string {
    const baseDir = deps.getCurrentPath()
      ? deps.getCurrentPath()!.replace(/[\\/][^\\/]+$/, "")
      : (deps.getRootDir() ?? "");
    if (!baseDir) return absPath;
    const normBase = baseDir.replace(/\/+$/, "") + "/";
    if (absPath.startsWith(normBase)) {
      return absPath.slice(normBase.length);
    }
    return absPath;
  }

  async function renderMediaCellViewer(cell: CellState) {
    if (cell.mediaBlobUrl) {
      URL.revokeObjectURL(cell.mediaBlobUrl);
      cell.mediaBlobUrl = null;
    }
    cell.mediaViewer.innerHTML = "";
    const rawPath = cell.mediaPath.trim();
    if (!rawPath) {
      const empty = document.createElement("div");
      empty.className = "cell-media-empty";
      empty.textContent = "No PDF or image selected yet. Click “📂 Choose PDF / Image…” above to embed an instruction manual or figure.";
      cell.mediaViewer.append(empty);
      return;
    }

    const mime = mimeForPath(rawPath);
    const isPdf = mime === "application/pdf";

    if (/^(https?:|data:|blob:)/i.test(rawPath)) {
      if (isPdf) {
        const iframe = document.createElement("iframe");
        iframe.className = "cell-pdf-frame" + (cell.pdfTall ? " tall" : "");
        iframe.src = rawPath;
        cell.mediaViewer.append(iframe);
      } else {
        const img = document.createElement("img");
        img.className = "cell-media-img";
        img.src = rawPath;
        img.alt = cell.title || rawPath;
        cell.mediaViewer.append(img);
      }
      return;
    }

    if (!backend.inTauri) {
      const empty = document.createElement("div");
      empty.className = "cell-media-empty";
      empty.textContent = `Local file preview requires the desktop app: ${rawPath}`;
      cell.mediaViewer.append(empty);
      return;
    }

    try {
      const baseDir = deps.getCurrentPath()
        ? deps.getCurrentPath()!.replace(/[\\/][^\\/]+$/, "")
        : deps.getRootDir();
      const bytes = await backend.readBinaryFile(rawPath, baseDir);
      const blob = new Blob([new Uint8Array(bytes)], { type: mime });
      const url = URL.createObjectURL(blob);
      cell.mediaBlobUrl = url;

      if (isPdf) {
        const iframe = document.createElement("iframe");
        iframe.className = "cell-pdf-frame" + (cell.pdfTall ? " tall" : "");
        iframe.src = url;
        iframe.title = cell.title || rawPath;
        cell.mediaViewer.append(iframe);
      } else {
        const img = document.createElement("img");
        img.className = "cell-media-img";
        img.src = url;
        img.alt = cell.title || rawPath;
        cell.mediaViewer.append(img);
      }
    } catch (e) {
      const err = document.createElement("div");
      err.className = "cell-media-empty";
      err.style.color = "var(--danger)";
      err.textContent = `Could not load "${rawPath}": ${String(e)}`;
      cell.mediaViewer.append(err);
    }
  }

  const COLLAPSED_STORAGE_KEY = "physpy_collapsed_cells";

  function loadCollapsedModesForPath(filePath: string | null): Map<number, CellCollapseMode> | null {
    if (!filePath) return null;
    try {
      const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY);
      if (!raw) return null;
      const map = JSON.parse(raw) as Record<string, unknown>;
      const entry = map[filePath];
      const out = new Map<number, CellCollapseMode>();
      if (Array.isArray(entry)) {
        for (const n of entry) {
          if (typeof n === "number" && Number.isInteger(n) && n >= 0) {
            out.set(n, "collapsed");
          }
        }
        return out.size > 0 ? out : null;
      }
      if (entry && typeof entry === "object") {
        for (const [k, v] of Object.entries(entry as Record<string, unknown>)) {
          const idx = Number(k);
          if (
            Number.isInteger(idx) &&
            idx >= 0 &&
            (v === "output-only" || v === "collapsed")
          ) {
            out.set(idx, v);
          }
        }
        return out.size > 0 ? out : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  function persistCollapsedStateForActiveTab() {
    const cur = deps.getActiveTab();
    if (cur && cur.kind !== "settings" && cur.kind !== "csv" && cur.kind !== "latex" && cur.kind !== "text") {
      cur.collapsedCells = deps.getCells().map((c) => c.collapseMode);
    }
    if (!deps.getCurrentPath()) return;
    try {
      const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY);
      const map: Record<string, unknown> = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const nonExpanded: Record<number, "output-only" | "collapsed"> = {};
      let hasAny = false;
      deps.getCells().forEach((c, idx) => {
        if (c.collapseMode === "output-only" || c.collapseMode === "collapsed") {
          nonExpanded[idx] = c.collapseMode;
          hasAny = true;
        }
      });
      if (hasAny) {
        map[deps.getCurrentPath()!] = nonExpanded;
      } else {
        delete map[deps.getCurrentPath()!];
      }
      const keys = Object.keys(map);
      if (keys.length > 50) {
        for (const oldKey of keys.slice(0, keys.length - 50)) {
          delete map[oldKey];
        }
      }
      localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(map));
    } catch {
      // Ignore localStorage quota/parse errors
    }
  }

  function canShowOutputOnly(cell: CellState): boolean {
    return cell.kind === "code" && !cell.outputWrap.hidden;
  }

  function nextCellCollapseMode(cell: CellState, forceHeaderOnly = false): CellCollapseMode {
    if (forceHeaderOnly) {
      return cell.collapseMode === "collapsed" ? "expanded" : "collapsed";
    }
    if (cell.collapseMode === "expanded") {
      return canShowOutputOnly(cell) ? "output-only" : "collapsed";
    }
    if (cell.collapseMode === "output-only") {
      return "collapsed";
    }
    return "expanded";
  }

  function buildCellCollapseSummary(cell: CellState): { text: string; hasError: boolean } {
    const src = cell.view.state.doc.toString();
    const lines = src.split("\n");
    if (cell.collapseMode === "output-only") {
      const lineLabel = `${lines.length} line${lines.length === 1 ? "" : "s"}`;
      return { text: `⟨⟩ ${lineLabel} hidden`, hasError: false };
    }
    if (cell.kind === "media") {
      const name = cell.mediaPath.split(/[\\/]/).filter(Boolean).pop() || "No file selected";
      return { text: name, hasError: false };
    }
    const firstLine = lines.find((l) => l.trim().length > 0)?.trim() ?? "";
    const clipped = firstLine.length > 44 ? firstLine.slice(0, 41) + "…" : firstLine;

    if (cell.kind === "deps") {
      const pkgCount = lines.filter((l) => l.trim() && !l.trim().startsWith("#")).length;
      const venvTag = cell.venvPath || ".venv";
      return { text: `${pkgCount} pkg${pkgCount === 1 ? "" : "s"} · ${venvTag}`, hasError: false };
    }

    const lineLabel = `${lines.length} line${lines.length === 1 ? "" : "s"}`;
    if (cell.kind === "markdown") {
      const text = !cell.title.trim() && clipped ? `${clipped} · ${lineLabel}` : lineLabel;
      return { text, hasError: false };
    }

    const hasError = Boolean(cell.lastStderr.trim());
    const hasOut = !cell.outputWrap.hidden;
    const outTag = hasError ? " · err" : hasOut ? (cell.outputStale ? " · cached" : " · out") : "";
    const base = !cell.title.trim() && clipped ? `${clipped} · ${lineLabel}` : lineLabel;
    return { text: `${base}${outTag}`, hasError };
  }

  function updateCellCollapseUI(cell: CellState) {
    const mode = cell.collapseMode;
    cell.el.classList.toggle("collapsed", mode === "collapsed");
    cell.el.classList.toggle("output-only", mode === "output-only");

    if (mode === "expanded") {
      cell.btnCollapse.textContent = "▾";
      cell.btnCollapse.setAttribute("aria-expanded", "true");
      cell.btnCollapse.title = canShowOutputOnly(cell)
        ? "Hide code (output only), or Alt+Click to collapse whole cell"
        : "Collapse cell (Cmd+Opt+[ or double-click header)";
      cell.collapseSummaryEl.hidden = true;
      cell.collapseSummaryEl.classList.remove("has-error", "is-output-only");
      return;
    }

    if (mode === "output-only") {
      cell.btnCollapse.textContent = "◫";
      cell.btnCollapse.setAttribute("aria-expanded", "false");
      cell.btnCollapse.title = "Output only — click to collapse whole cell (or click chip to show code)";
      const summary = buildCellCollapseSummary(cell);
      cell.collapseSummaryEl.textContent = summary.text;
      cell.collapseSummaryEl.classList.remove("has-error");
      cell.collapseSummaryEl.classList.add("is-output-only");
      cell.collapseSummaryEl.title = "Click to show code";
      cell.collapseSummaryEl.hidden = false;
      return;
    }

    cell.btnCollapse.textContent = "▸";
    cell.btnCollapse.setAttribute("aria-expanded", "false");
    cell.btnCollapse.title = "Expand cell (Cmd+Opt+] or double-click header)";
    const summary = buildCellCollapseSummary(cell);
    cell.collapseSummaryEl.textContent = summary.text;
    cell.collapseSummaryEl.classList.remove("is-output-only");
    cell.collapseSummaryEl.classList.toggle("has-error", summary.hasError);
    cell.collapseSummaryEl.title = "Click to expand cell";
    cell.collapseSummaryEl.hidden = false;
  }

  function isReportViewActive(): boolean {
    if (deps.getCells().length === 0) return false;
    let hasHideableCode = false;
    for (const c of deps.getCells()) {
      if (c.kind === "code" || c.kind === "deps") {
        hasHideableCode = true;
        const expected: CellCollapseMode = canShowOutputOnly(c) ? "output-only" : "collapsed";
        if (c.collapseMode !== expected) return false;
      } else if (c.kind === "markdown" && c.mdEditing) {
        return false;
      }
    }
    return hasHideableCode;
  }

  function updateCollapseToolbarButtons() {
    const btn = document.getElementById("btn-toggle-collapse-all") as HTMLButtonElement | null;
    if (btn) {
      const allCollapsed = deps.getCells().length > 0 && deps.getCells().every((c) => c.collapseMode === "collapsed");
      btn.textContent = allCollapsed ? "⊞ Expand All" : "⊟ Collapse All";
      btn.title = allCollapsed ? "Expand all deps.getCells()" : "Collapse all deps.getCells()";
    }
    const btnReport = document.getElementById("btn-report-view") as HTMLButtonElement | null;
    if (btnReport) {
      const active = isReportViewActive();
      btnReport.classList.toggle("active-toggle", active);
      btnReport.title = active
        ? "Exit Report View (expand all deps.getCells())"
        : "Report View: hide code, keep outputs & rendered Markdown";
    }
  }

  function setCellCollapseMode(cell: CellState, mode: CellCollapseMode, persist = true) {
    const normalized: CellCollapseMode =
      mode === "output-only" && cell.kind !== "code" ? "collapsed" : mode;
    if (cell.collapseMode === normalized) {
      if (normalized !== "expanded") updateCellCollapseUI(cell);
      return;
    }
    cell.collapseMode = normalized;
    updateCellCollapseUI(cell);
    updateCollapseToolbarButtons();
    if (persist) {
      persistCollapsedStateForActiveTab();
    }
  }

  function setAllCellsCollapseMode(mode: "expanded" | "collapsed") {
    for (const cell of deps.getCells()) {
      cell.collapseMode = mode;
      updateCellCollapseUI(cell);
    }
    updateCollapseToolbarButtons();
    persistCollapsedStateForActiveTab();
  }

  function applyReportView() {
    for (const cell of deps.getCells()) {
      if (cell.kind === "code") {
        cell.collapseMode = canShowOutputOnly(cell) ? "output-only" : "collapsed";
      } else if (cell.kind === "deps") {
        cell.collapseMode = "collapsed";
      } else if (cell.kind === "markdown") {
        if (cell.mdEditing) {
          const curDoc = cell.view.state.doc.toString();
          if (looksLikeCommentedMarkdownCell(curDoc)) {
            setDoc(cell.view, uncommentMarkdownBlock(curDoc));
          }
          cell.mdEditing = false;
          applyCellKindUI(cell);
        }
        cell.collapseMode = "expanded";
      } else {
        cell.collapseMode = "expanded";
      }
      updateCellCollapseUI(cell);
    }
    updateCollapseToolbarButtons();
    persistCollapsedStateForActiveTab();
  }

  function toggleReportView() {
    if (isReportViewActive()) {
      setAllCellsCollapseMode("expanded");
    } else {
      applyReportView();
    }
  }

  function updateMarkdownPreview(cell: CellState) {
    cell.mdPreviewEl.innerHTML = renderMarkdownWithLatex(cell.view.state.doc.toString());
  }

  function applyCellKindUI(cell: CellState) {
    cell.el.classList.remove("kind-code", "kind-markdown", "kind-media", "kind-deps");
    cell.el.classList.add(`kind-${cell.kind}`);
    cell.kindSelect.value = cell.kind;
    reconfigureEditorCodeMode(cell.view, cell.kind === "code");

    if (cell.kind === "code") {
      cell.editorHost.hidden = false;
      cell.mdPreviewEl.hidden = true;
      cell.mediaWrap.hidden = true;
      cell.depsWrap.hidden = true;
      cell.btnAi.hidden = false;
      cell.btnProofread.hidden = true;
      cell.btnDebug.hidden = false;
      cell.aiWrap.hidden = !cell.aiOpen;
      cell.btnRun.innerHTML = `▶ Run <kbd data-kb="run_cell">${formatKeybindingBadge(getKeybinding("run_cell"))}</kbd>`;
      cell.btnRun.dataset.kbTitleAction = "run_cell";
      cell.btnRun.dataset.kbTitlePrefix = "Run this code cell";
      cell.btnRun.title = `Run this code cell (${formatKeybindingLabel(getKeybinding("run_cell"))} or ${formatKeybindingLabel(getKeybinding("run_cell_and_advance"))})`;
    } else if (cell.kind === "markdown") {
      cell.depsWrap.hidden = true;
      cell.mediaWrap.hidden = true;
      cell.outputWrap.hidden = true;
      cell.btnAi.hidden = true;
      cell.btnProofread.hidden = false;
      cell.btnDebug.hidden = true;
      cell.aiWrap.hidden = true;
      updateMarkdownPreview(cell);
      cell.editorHost.hidden = !cell.mdEditing;
      cell.mdPreviewEl.hidden = cell.mdEditing;
      if (cell.mdEditing) {
        cell.btnRun.innerHTML = `✓ Render <kbd data-kb="run_cell">${formatKeybindingBadge(getKeybinding("run_cell"))}</kbd>`;
        cell.btnRun.dataset.kbTitleAction = "run_cell";
        cell.btnRun.dataset.kbTitlePrefix = "Render Markdown + LaTeX";
        cell.btnRun.title = `Render Markdown + LaTeX (${formatKeybindingLabel(getKeybinding("run_cell"))} or ${formatKeybindingLabel(getKeybinding("run_cell_and_advance"))})`;
      } else {
        cell.btnRun.innerHTML = "✎ Edit";
        delete cell.btnRun.dataset.kbTitleAction;
        delete cell.btnRun.dataset.kbTitlePrefix;
        cell.btnRun.title = "Edit Markdown + LaTeX source (or double-click preview)";
      }
    } else if (cell.kind === "deps") {
      cell.editorHost.hidden = false;
      cell.mdPreviewEl.hidden = true;
      cell.mediaWrap.hidden = true;
      cell.outputWrap.hidden = true;
      cell.btnAi.hidden = true;
      cell.btnProofread.hidden = true;
      cell.btnDebug.hidden = true;
      cell.aiWrap.hidden = true;
      cell.depsWrap.hidden = false;
      cell.depsVenvBadge.textContent = cell.venvPath || ".venv";
      cell.btnRun.innerHTML = `⚡ Install <kbd data-kb="run_cell">${formatKeybindingBadge(getKeybinding("run_cell"))}</kbd>`;
      cell.btnRun.dataset.kbTitleAction = "run_cell";
      cell.btnRun.dataset.kbTitlePrefix = "Install packages into virtual environment";
      cell.btnRun.title = `Install packages into virtual environment (${formatKeybindingLabel(getKeybinding("run_cell"))})`;
      cell.badgeEl.textContent = "Pkg";
    } else {
      cell.depsWrap.hidden = true;
      cell.editorHost.hidden = true;
      cell.mdPreviewEl.hidden = true;
      cell.outputWrap.hidden = true;
      cell.btnAi.hidden = true;
      cell.btnProofread.hidden = true;
      cell.btnDebug.hidden = true;
      cell.aiWrap.hidden = true;
      cell.mediaWrap.hidden = false;
      cell.btnRun.innerHTML = "📂 Choose File…";
      cell.btnRun.title = "Choose a PDF or image file to embed in this cell";
      void renderMediaCellViewer(cell);
    }
    renumberCells();
    if (cell.kind !== "code" && cell.collapseMode === "output-only") {
      cell.collapseMode = "expanded";
    }
    updateCellCollapseUI(cell);
  }

  function createCellCard(initial: ParsedCell, insertAt?: number): CellState {
    const id = deps.allocCellId();
    const card = document.createElement("div");
    card.className = "cell-card";
    card.addEventListener("focusin", () => {
      deps.setLastFocusedCell(state);
    });

    const header = document.createElement("div");
    header.className = "cell-header";

    const btnCollapse = document.createElement("button");
    btnCollapse.type = "button";
    btnCollapse.className = "cell-collapse-btn";
    btnCollapse.textContent = "▾";
    btnCollapse.setAttribute("aria-expanded", "true");
    btnCollapse.title = "Collapse cell (Cmd+Opt+[ or double-click header)";

    const badgeEl = document.createElement("span");
    badgeEl.className = "cell-badge";
    badgeEl.textContent = "In [ ]";

    const kindSelect = document.createElement("select");
    kindSelect.className = "cell-kind-select";
    kindSelect.title = "Cell type (Code, Markdown + LaTeX, PDF / Image, or Packages)";
    kindSelect.innerHTML = `
      <option value="code">⚛ Code</option>
      <option value="markdown">M↓ Markdown + LaTeX</option>
      <option value="media">📄 PDF / Image</option>
      <option value="deps">📦 Packages</option>
    `;
    kindSelect.value = initial.kind;

    const titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.className = "cell-title";
    titleInput.placeholder = "Cell title (optional)…";
    titleInput.value = initial.title;
    titleInput.addEventListener("input", () => {
      state.title = titleInput.value;
      if (state.collapseMode !== "expanded") updateCellCollapseUI(state);
      if (!variablesDrawerEl.hidden && (deps.getActiveDrawerTab() === "variables" || deps.getActiveDrawerTab() === "warnings")) {
        deps.renderSessionExports();
      }
      markDirty();
    });

    const collapseSummaryEl = document.createElement("span");
    collapseSummaryEl.className = "cell-collapse-summary";
    collapseSummaryEl.hidden = true;
    collapseSummaryEl.title = "Click to expand cell";

    const actions = document.createElement("div");
    actions.className = "cell-actions";

    const btnAi = document.createElement("button");
    btnAi.type = "button";
    btnAi.className = "cell-btn ai";
    btnAi.innerHTML = `✨ AI <kbd data-kb="cell_ai_assist">${formatKeybindingBadge(getKeybinding("cell_ai_assist"))}</kbd>`;
    btnAi.dataset.kbTitleAction = "cell_ai_assist";
    btnAi.dataset.kbTitlePrefix = "Ask Gemini AI to edit or generate code for this cell";
    btnAi.title = `Ask Gemini AI to edit or generate code for this cell (${formatKeybindingLabel(getKeybinding("cell_ai_assist"))})`;

    const btnProofread = document.createElement("button");
    btnProofread.type = "button";
    btnProofread.className = "cell-btn proofread";
    btnProofread.textContent = "✨ Pisownia i styl";
    btnProofread.title = "Sprawdź pisownię i styl (AI) — plan Pro";
    btnProofread.hidden = true;

    const btnRun = document.createElement("button");
    btnRun.type = "button";
    btnRun.className = "cell-btn run";
    btnRun.innerHTML = `▶ Run <kbd data-kb="run_cell">${formatKeybindingBadge(getKeybinding("run_cell"))}</kbd>`;
    btnRun.dataset.kbTitleAction = "run_cell";
    btnRun.dataset.kbTitlePrefix = "Run this cell";
    btnRun.title = `Run this cell (${formatKeybindingLabel(getKeybinding("run_cell"))} or ${formatKeybindingLabel(getKeybinding("run_cell_and_advance"))})`;

    const btnDebug = document.createElement("button");
    btnDebug.type = "button";
    btnDebug.className = "cell-btn debug";
    btnDebug.innerHTML = "🐞 Debug";
    btnDebug.title = `Step-by-step debugger (${formatKeybindingLabel(getKeybinding("debug_step_over"))}/${formatKeybindingLabel(getKeybinding("debug_step_into"))})`;
    btnDebug.addEventListener("click", () => {
      void deps.startCellDebugging(state);
    });

    const btnAdd = document.createElement("button");
    btnAdd.type = "button";
    btnAdd.className = "cell-btn";
    btnAdd.textContent = "+";
    btnAdd.title = "Insert cell above or below";

    const btnUp = document.createElement("button");
    btnUp.type = "button";
    btnUp.className = "cell-btn";
    btnUp.textContent = "↑";
    btnUp.title = "Move cell up";

    const btnDown = document.createElement("button");
    btnDown.type = "button";
    btnDown.className = "cell-btn";
    btnDown.textContent = "↓";
    btnDown.title = "Move cell down";

    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "cell-btn danger";
    btnDel.textContent = "✕";
    btnDel.title = "Delete cell";

    actions.append(btnAi, btnProofread, btnDebug, btnRun, btnAdd, btnUp, btnDown, btnDel);
    header.append(btnCollapse, badgeEl, kindSelect, titleInput, collapseSummaryEl, actions);

    // Step Debugger Control Bar
    const debugBar = document.createElement("div");
    debugBar.className = "cell-debug-bar";
    debugBar.hidden = true;

    const debugBarLeft = document.createElement("div");
    debugBarLeft.className = "debug-bar-left";

    const debugStatusPill = document.createElement("span");
    debugStatusPill.className = "debug-status-pill";
    const debugStatusDot = document.createElement("span");
    debugStatusDot.className = "dot";
    const debugStatusText = document.createElement("span");
    debugStatusText.innerHTML = 'Paused at line <strong class="debug-line-num">1</strong>';
    debugStatusPill.append(debugStatusDot, debugStatusText);

    const debugLineNumEl = debugStatusText.querySelector<HTMLElement>(".debug-line-num")!;
    const debugFilenameEl = document.createElement("span");
    debugFilenameEl.className = "debug-filename-pill";
    debugBarLeft.append(debugStatusPill, debugFilenameEl);

    const debugBarActions = document.createElement("div");
    debugBarActions.className = "debug-bar-actions";

    const btnStepOver = document.createElement("button");
    btnStepOver.type = "button";
    btnStepOver.className = "debug-btn primary";
    btnStepOver.innerHTML = "↷ Step <kbd>F10</kbd>";
    btnStepOver.title = "Step Over: execute next line in this cell (F10)";
    btnStepOver.addEventListener("click", () => void deps.handleDebugAction("step_over"));

    const btnStepInto = document.createElement("button");
    btnStepInto.type = "button";
    btnStepInto.className = "debug-btn";
    btnStepInto.innerHTML = "⤓ Into <kbd>F11</kbd>";
    btnStepInto.title = "Step Into: step inside function (F11)";
    btnStepInto.addEventListener("click", () => void deps.handleDebugAction("step_into"));

    const btnStepOut = document.createElement("button");
    btnStepOut.type = "button";
    btnStepOut.className = "debug-btn";
    btnStepOut.innerHTML = "⤒ Out <kbd>⇧F11</kbd>";
    btnStepOut.title = "Step Out: return from current function (Shift+F11)";
    btnStepOut.addEventListener("click", () => void deps.handleDebugAction("step_out"));

    const btnContinue = document.createElement("button");
    btnContinue.type = "button";
    btnContinue.className = "debug-btn";
    btnContinue.innerHTML = "▶ Continue <kbd>F5</kbd>";
    btnContinue.title = "Continue execution to the end of cell (F5)";
    btnContinue.addEventListener("click", () => void deps.handleDebugAction("continue"));

    const btnStop = document.createElement("button");
    btnStop.type = "button";
    btnStop.className = "debug-btn danger";
    btnStop.innerHTML = "⏹ Stop <kbd>Esc</kbd>";
    btnStop.title = "Stop debugging session (Escape or Shift+F5)";
    btnStop.addEventListener("click", () => void deps.handleDebugAction("stop"));

    debugBarActions.append(btnStepOver, btnStepInto, btnStepOut, btnContinue, btnStop);

    const debugLocalsEl = document.createElement("div");
    debugLocalsEl.className = "debug-locals-preview";
    debugLocalsEl.hidden = true;

    debugBar.append(debugBarLeft, debugBarActions, debugLocalsEl);

    // AI Cell Assistant prompt & proposal drawer
    const aiWrap = document.createElement("div");
    aiWrap.className = "cell-ai-wrap";
    aiWrap.hidden = true;

    const aiPromptRow = document.createElement("div");
    aiPromptRow.className = "cell-ai-prompt-row";

    const aiBadge = document.createElement("span");
    aiBadge.className = "cell-ai-badge";
    aiBadge.textContent = "✨ Gemini";

    const aiPromptInput = document.createElement("textarea");
    aiPromptInput.className = "cell-ai-input";
    aiPromptInput.rows = 1;
    aiPromptInput.placeholder =
      "Opisz co zmienić lub dopisać w tej komórce… (Enter = wyślij, Shift+Enter = nowa linia, Esc = zamknij)";

    const aiContextLabel = document.createElement("label");
    aiContextLabel.className = "cell-ai-context-toggle";
    aiContextLabel.title = "Dołącz poprzednie komórki i aktywne zmienne export do kontekstu";
    const aiContextCheck = document.createElement("input");
    aiContextCheck.type = "checkbox";
    aiContextCheck.checked = true;
    const aiContextSpan = document.createElement("span");
    aiContextSpan.textContent = "Context";
    aiContextLabel.append(aiContextCheck, aiContextSpan);

    const aiTokenEstEl = document.createElement("span");
    aiTokenEstEl.className = "cell-ai-token-est";

    const btnAiVoice = document.createElement("button");
    btnAiVoice.type = "button";
    btnAiVoice.className = "cell-btn cell-ai-voice-btn";
    btnAiVoice.textContent = "🎙️";
    btnAiVoice.title = "Hold to Speak (Push-to-Talk into prompt)";

    const btnAiGenerate = document.createElement("button");
    btnAiGenerate.type = "button";
    btnAiGenerate.className = "cell-btn run cell-ai-generate";
    btnAiGenerate.textContent = "Generate";

    const btnAiClose = document.createElement("button");
    btnAiClose.type = "button";
    btnAiClose.className = "cell-btn";
    btnAiClose.textContent = "✕";
    btnAiClose.title = "Close AI prompt";

    aiPromptRow.append(
      aiBadge,
      aiPromptInput,
      aiContextLabel,
      aiTokenEstEl,
      btnAiVoice,
      btnAiGenerate,
      btnAiClose,
    );

    const aiStatusBar = document.createElement("div");
    aiStatusBar.className = "cell-ai-status";
    aiStatusBar.hidden = true;

    const aiProposal = document.createElement("div");
    aiProposal.className = "cell-ai-proposal";
    aiProposal.hidden = true;

    const aiProposalHeader = document.createElement("div");
    aiProposalHeader.className = "cell-ai-proposal-header";

    const aiExplanation = document.createElement("span");
    aiExplanation.className = "cell-ai-explanation";

    const aiProposalActions = document.createElement("div");
    aiProposalActions.className = "cell-ai-proposal-actions";

    const btnAiAccept = document.createElement("button");
    btnAiAccept.type = "button";
    btnAiAccept.className = "cell-btn run";
    btnAiAccept.textContent = "✓ Replace Cell";
    btnAiAccept.title = "Replace current cell code with this suggestion";

    const btnAiInsertBelow = document.createElement("button");
    btnAiInsertBelow.type = "button";
    btnAiInsertBelow.className = "cell-btn";
    btnAiInsertBelow.textContent = "+ Insert Below";
    btnAiInsertBelow.title = "Insert suggestion as a new cell below";

    const btnAiCopy = document.createElement("button");
    btnAiCopy.type = "button";
    btnAiCopy.className = "cell-btn";
    btnAiCopy.textContent = "Copy";

    const btnAiDiscard = document.createElement("button");
    btnAiDiscard.type = "button";
    btnAiDiscard.className = "cell-btn";
    btnAiDiscard.textContent = "Discard";

    aiProposalActions.append(btnAiAccept, btnAiInsertBelow, btnAiCopy, btnAiDiscard);
    aiProposalHeader.append(aiExplanation, aiProposalActions);

    const aiPreviewPre = document.createElement("pre");
    aiPreviewPre.className = "cell-ai-preview";

    aiProposal.append(aiProposalHeader, aiPreviewPre);
    aiWrap.append(aiPromptRow, aiStatusBar, aiProposal);

    // Proofread (Markdown AI style & grammar diff) drawer
    const proofreadWrap = document.createElement("div");
    proofreadWrap.className = "proofread-wrap";
    proofreadWrap.hidden = true;

    const proofreadStatusBar = document.createElement("div");
    proofreadStatusBar.className = "cell-ai-status";
    proofreadStatusBar.hidden = true;

    const proofreadProposal = document.createElement("div");
    proofreadProposal.className = "cell-ai-proposal";
    proofreadProposal.hidden = true;

    const proofreadHeader = document.createElement("div");
    proofreadHeader.className = "cell-ai-proposal-header";

    const proofreadExplanation = document.createElement("span");
    proofreadExplanation.className = "cell-ai-explanation";

    const proofreadActions = document.createElement("div");
    proofreadActions.className = "cell-ai-proposal-actions";

    const btnProofreadAccept = document.createElement("button");
    btnProofreadAccept.type = "button";
    btnProofreadAccept.className = "cell-btn run";
    btnProofreadAccept.textContent = "✓ Akceptuj";

    const btnProofreadReject = document.createElement("button");
    btnProofreadReject.type = "button";
    btnProofreadReject.className = "cell-btn";
    btnProofreadReject.textContent = "✕ Odrzuć";

    proofreadActions.append(btnProofreadAccept, btnProofreadReject);
    proofreadHeader.append(proofreadExplanation, proofreadActions);

    const proofreadDiffHost = document.createElement("div");
    proofreadDiffHost.className = "proofread-diff-host";

    proofreadProposal.append(proofreadHeader, proofreadDiffHost);
    proofreadWrap.append(proofreadStatusBar, proofreadProposal);

    // Packages / Dependencies toolbar & view
    const depsWrap = document.createElement("div");
    depsWrap.className = "cell-deps-wrap";
    depsWrap.hidden = true;

    const depsBar = document.createElement("div");
    depsBar.className = "cell-deps-bar";

    const venvLabel = document.createElement("span");
    venvLabel.className = "cell-deps-venv-label";
    venvLabel.innerHTML = "🐍 Venv:";

    const depsVenvBadge = document.createElement("span");
    depsVenvBadge.className = "cell-deps-venv-badge";
    depsVenvBadge.textContent = initial.venv || ".venv";

    const depsActions = document.createElement("div");
    depsActions.className = "cell-deps-actions";

    const btnSelectVenv = document.createElement("button");
    btnSelectVenv.type = "button";
    btnSelectVenv.className = "cell-btn";
    btnSelectVenv.textContent = "📂 Choose Venv…";
    btnSelectVenv.title = "Select an existing virtual environment or Python executable";

    const btnCreateVenv = document.createElement("button");
    btnCreateVenv.type = "button";
    btnCreateVenv.className = "cell-btn";
    btnCreateVenv.textContent = "+ Create .venv";
    btnCreateVenv.title = "Create a fresh .venv in this document folder (via uv / venv)";

    const btnSyncDeps = document.createElement("button");
    btnSyncDeps.type = "button";
    btnSyncDeps.className = "cell-btn run";
    btnSyncDeps.textContent = "⚡ Install / Sync";
    btnSyncDeps.title = "Install requirements to venv and sync requirements.txt";

    depsActions.append(btnSelectVenv, btnCreateVenv, btnSyncDeps);
    depsBar.append(venvLabel, depsVenvBadge, depsActions);

    const depsHint = document.createElement("div");
    depsHint.className = "cell-deps-hint";
    depsHint.innerHTML = "List dependencies line by line (e.g. <code>numpy</code>, <code>scipy&gt;=1.10</code>). Auto-syncs to <code>requirements.txt</code>.";

    const depsLogPre = document.createElement("pre");
    depsLogPre.className = "cell-deps-log";
    depsLogPre.hidden = true;

    depsWrap.append(depsBar, depsHint, depsLogPre);

    const editorHost = document.createElement("div");
    editorHost.className = "cell-editor";

    const mdPreviewEl = document.createElement("div");
    mdPreviewEl.className = "cell-md-preview";
    mdPreviewEl.hidden = true;
    mdPreviewEl.title = "Double-click to edit Markdown + LaTeX";

    const mediaWrap = document.createElement("div");
    mediaWrap.className = "cell-media-wrap";
    mediaWrap.hidden = true;

    const mediaBar = document.createElement("div");
    mediaBar.className = "cell-media-bar";

    const mediaInput = document.createElement("input");
    mediaInput.type = "text";
    mediaInput.className = "cell-media-input";
    mediaInput.placeholder = "Path to .pdf or image (.png, .jpg, .svg, .webp)…";
    mediaInput.value = initial.kind === "media" ? initial.source : "";

    const btnBrowseMedia = document.createElement("button");
    btnBrowseMedia.type = "button";
    btnBrowseMedia.className = "cell-btn";
    btnBrowseMedia.textContent = "📂 Choose PDF / Image…";

    const btnToggleTall = document.createElement("button");
    btnToggleTall.type = "button";
    btnToggleTall.className = "cell-btn";
    btnToggleTall.textContent = "↕ Expand Height";
    btnToggleTall.title = "Toggle taller PDF viewer height";

    mediaBar.append(mediaInput, btnBrowseMedia, btnToggleTall);

    const mediaViewer = document.createElement("div");
    mediaViewer.className = "cell-media-viewer";
    mediaWrap.append(mediaBar, mediaViewer);

  let lastCopyLatexAnnouncement = "";

  const COPY_ICON_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"></rect><path d="M10.5 5.5V3.5a1.5 1.5 0 0 0-1.5-1.5H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"></path></svg>`;
  const CHECK_ICON_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3.5 8.5 6.5 11.5 12.5 4.5"></polyline></svg>`;

    const outputWrap = document.createElement("div");
    outputWrap.className = "cell-output-wrap";
    outputWrap.hidden = true;

    const outputActions = document.createElement("div");
    outputActions.className = "cell-output-actions";

    const tableModeGroup = document.createElement("div");
    tableModeGroup.className = "cell-output-mode-toggle";
    tableModeGroup.hidden = true;

    const btnTableView = document.createElement("button");
    btnTableView.type = "button";
    btnTableView.className = "cell-output-mode-btn active";
    btnTableView.textContent = "Table";
    btnTableView.title = "View output as table";

    const btnTextView = document.createElement("button");
    btnTextView.type = "button";
    btnTextView.className = "cell-output-mode-btn";
    btnTextView.textContent = "Text";
    btnTextView.title = "View raw text output";

    tableModeGroup.append(btnTableView, btnTextView);

    const copyLatexWrap = document.createElement("span");
    copyLatexWrap.className = "cell-copy-latex-wrap";
    copyLatexWrap.hidden = true;

    const btnCopyLatex = document.createElement("button");
    btnCopyLatex.type = "button";
    btnCopyLatex.className = "cell-copy-latex-btn";
    btnCopyLatex.title = "Copy raw LaTeX to clipboard";
    const copyLatexIcon = document.createElement("span");
    copyLatexIcon.className = "cell-copy-latex-icon";
    copyLatexIcon.setAttribute("aria-hidden", "true");
    copyLatexIcon.innerHTML = COPY_ICON_SVG;
    const copyLatexLabel = document.createElement("span");
    copyLatexLabel.className = "cell-copy-latex-label";
    copyLatexLabel.textContent = "Copy LaTeX";
    btnCopyLatex.append(copyLatexIcon, copyLatexLabel);

    const copyLatexStatus = document.createElement("span");
    copyLatexStatus.className = "sr-only";
    copyLatexStatus.setAttribute("role", "status");
    copyLatexWrap.append(btnCopyLatex, copyLatexStatus);

    const btnCopyOutput = document.createElement("button");
    btnCopyOutput.type = "button";
    btnCopyOutput.className = "cell-copy-output-btn";
    btnCopyOutput.title = "Copy output";
    btnCopyOutput.setAttribute("aria-label", "Copy output");
    btnCopyOutput.innerHTML = COPY_ICON_SVG;
    btnCopyOutput.hidden = true;

    const staleBadgeEl = document.createElement("span");
    staleBadgeEl.className = "cell-output-stale-badge";
    staleBadgeEl.textContent = "cached · not run";
    staleBadgeEl.title = "Output restored from .ppyout — run cell to execute in current Python session";
    staleBadgeEl.hidden = true;

    outputActions.append(staleBadgeEl, tableModeGroup, copyLatexWrap, btnCopyOutput);

    const exportedBar = document.createElement("div");
    exportedBar.className = "cell-exported";
    exportedBar.hidden = true;

    const outputPre = document.createElement("pre");
    outputPre.className = "cell-output";

    const tablesWrap = document.createElement("div");
    tablesWrap.className = "cell-tables-wrap";
    tablesWrap.hidden = true;

    const plotsWrap = document.createElement("div");
    plotsWrap.className = "cell-plots";
    plotsWrap.hidden = true;

    const latexWrap = document.createElement("div");
    latexWrap.className = "cell-latex-output";
    latexWrap.hidden = true;

    outputWrap.append(outputActions, exportedBar, latexWrap, outputPre, tablesWrap, plotsWrap);
    card.append(header, debugBar, aiWrap, proofreadWrap, depsWrap, editorHost, mdPreviewEl, mediaWrap, outputWrap);

    const view = createEditor({
      parent: editorHost,
      doc: initial.kind === "media" ? "" : initial.source,
      keys: [
        { actionId: "run_cell", run: () => (void deps.runSingleCell(state, false), true) },
        { actionId: "run_cell_and_advance", run: () => (void deps.runSingleCell(state, true), true) },
        { actionId: "run_all_cells", run: () => (void deps.runAllCells(), true) },
        {
          actionId: "cell_ai_assist",
          run: () => {
            if (state.kind !== "code") return false;
            openAiPanel();
            return true;
          },
        },
        { actionId: "debug_step_over", run: () => (deps.getActiveDebugSession() ? (void deps.handleDebugAction("step_over"), true) : false) },
        { actionId: "debug_step_into", run: () => (deps.getActiveDebugSession() ? (void deps.handleDebugAction("step_into"), true) : false) },
        { actionId: "debug_step_out", run: () => (deps.getActiveDebugSession() ? (void deps.handleDebugAction("step_out"), true) : false) },
        { actionId: "debug_continue", run: () => (deps.getActiveDebugSession() ? (void deps.handleDebugAction("continue"), true) : false) },
        { actionId: "save_file", run: () => (void deps.saveFile(), true) },
        { actionId: "open_file", run: () => (void deps.openFile(), true) },
        { actionId: "open_folder", run: () => (void deps.changeRootFolder(), true) },
        { actionId: "new_file", run: () => (deps.createNewTab(), true) },
        { actionId: "close_tab", run: () => (deps.closeTab(deps.getActiveTabId()), true) },
        { actionId: "toggle_sidebar", run: () => deps.toggleSidebar() },
        { actionId: "toggle_variables", run: () => deps.toggleVariablesDrawer() },
        { actionId: "toggle_warnings", run: () => deps.toggleWarningsDrawer() },
        { actionId: "open_matrix_builder", run: () => (deps.openMatrixDialog(), true) },
        { actionId: "export_html", run: () => (deps.openExportHtmlDialog(), true) },
        { actionId: "debug_cell", run: () => (void deps.startCellDebugging(state), true) },
        { actionId: "toggle_ai_chat", run: () => deps.toggleAiChatPane() },
        { actionId: "toggle_python_preview", run: () => deps.togglePython() },
        { actionId: "find", run: () => (deps.openGlobalFindBar(false, state), true) },
        { actionId: "find_and_replace", run: () => (deps.openGlobalFindBar(true, state), true) },
        { key: "Mod-Alt-f", run: () => (deps.openGlobalFindBar(true, state), true) },
        { actionId: "collapse_cell", run: () => (setCellCollapseMode(state, nextCellCollapseMode(state)), true) },
        { actionId: "expand_cell", run: () => (setCellCollapseMode(state, "expanded"), true) },
      ],
      onChange: () => {
        deps.markCellAndBelowStale(state);
        markDirty();
      },
      onBlur: () => deps.handleEditorBlur(),
      pythonAssist: {
        isEnabled: () => state.kind === "code",
        getDocSource: () =>
          deps.getCells()
            .filter((c) => c !== state && c.kind === "code")
            .map((c) => c.view.state.doc.toString())
            .join("\n\n"),
        getVariableDescription: (varName) => {
          const map = deps.scanVariableDescriptionsInCells(state);
          return map.get(varName) ?? map.get(replaceSymbolsInIdent(varName));
        },
        complete: (req) =>
          backend.inTauri ? backend.completePython(req) : Promise.resolve([]),
        signature: (req) =>
          backend.inTauri ? backend.signaturePython(req) : Promise.resolve(null),
      },
      codeIntelligence: {
        getHoverInfo: (varName) => deps.getHoverInfoForVar(varName, state),
        onGoToDefinition: (varName) => deps.goToVariableDefinition(varName, state),
        onEditDescription: (varName) => deps.openVarDescriptionDialog(varName, state),
      },
    });

    const state: CellState = {
      id,
      kind: initial.kind,
      title: initial.title,
      collapseMode: "expanded",
      view,
      el: card,
      btnCollapse,
      collapseSummaryEl,
      badgeEl,
      kindSelect,
      titleInput,
      editorHost,
      mdPreviewEl,
      mdEditing: initial.kind === "markdown" ? !initial.source.trim() : true,
      mediaWrap,
      mediaInput,
      mediaViewer,
      mediaPath: initial.kind === "media" ? initial.source.trim() : "",
      mediaBlobUrl: null,
      pdfTall: false,
      depsWrap,
      depsVenvBadge,
      depsLogPre,
      venvPath: initial.venv || "",
      depsInstalling: false,
      btnRun,
      btnDebug,
      debugBar,
      debugLineNumEl,
      debugFilenameEl,
      debugLocalsEl,
      btnAi,
      btnProofread,
      aiWrap,
      aiPromptInput,
      aiOpen: false,
      outputWrap,
      staleBadgeEl,
      copyLatexWrap,
      btnCopyLatex,
      btnCopyOutput,
      tableModeGroup,
      btnTableView,
      btnTextView,
      outputPre,
      tablesWrap,
      plotsWrap,
      exportedBar,
      latexWrap,
      lastTables: [],
      lastFullStdout: "",
      lastNonTableStdout: "",
      lastStderr: "",
      lastExported: {},
      lastPlots: [],
      lastLatex: null,
      tableViewMode: "table",
      runCount: null,
      outputStale: false,
    };

    btnTableView.addEventListener("click", () => {
      state.tableViewMode = "table";
      applyCellOutputView(state);
      deps.scheduleWriteOutputsSidecar();
    });
    btnTextView.addEventListener("click", () => {
      state.tableViewMode = "text";
      applyCellOutputView(state);
      deps.scheduleWriteOutputsSidecar();
    });

    let copyLatexTimer: number | undefined;
    const reportCopyLatex = (ok: boolean) => {
      clearTimeout(copyLatexTimer);
      btnCopyLatex.removeAttribute("data-copied");
      btnCopyLatex.removeAttribute("data-failed");
      btnCopyLatex.classList.remove("copied", "failed");
      let statusMessage = ok ? "Copied LaTeX" : "Copy failed";
      if (statusMessage === lastCopyLatexAnnouncement) {
        statusMessage += "\u00A0";
      }
      lastCopyLatexAnnouncement = statusMessage;
      copyLatexStatus.textContent = "";
      void btnCopyLatex.offsetWidth;
      if (ok) {
        btnCopyLatex.setAttribute("data-copied", "");
        btnCopyLatex.classList.add("copied");
        copyLatexIcon.innerHTML = CHECK_ICON_SVG;
        copyLatexLabel.textContent = "Copied!";
      } else {
        btnCopyLatex.setAttribute("data-failed", "");
        btnCopyLatex.classList.add("failed");
        copyLatexIcon.innerHTML = COPY_ICON_SVG;
        copyLatexLabel.textContent = "Copy failed";
      }
      requestAnimationFrame(() => {
        copyLatexStatus.textContent = statusMessage;
      });
      copyLatexTimer = window.setTimeout(() => {
        btnCopyLatex.removeAttribute("data-copied");
        btnCopyLatex.removeAttribute("data-failed");
        btnCopyLatex.classList.remove("copied", "failed");
        copyLatexIcon.innerHTML = COPY_ICON_SVG;
        copyLatexLabel.textContent = "Copy LaTeX";
        copyLatexStatus.textContent = "";
      }, 1800);
    };

    btnCopyLatex.addEventListener("click", async () => {
      const latex = state.lastLatex ?? state.latexWrap.dataset.latex ?? "";
      if (!latex) return;
      try {
        await navigator.clipboard.writeText(latex);
        reportCopyLatex(true);
        deps.setStatus("Copied LaTeX to clipboard");
      } catch (err) {
        reportCopyLatex(false);
        deps.setStatus(`Failed to copy LaTeX: ${String(err)}`);
      }
    });

    let copyFeedbackTimer: number | undefined;
    btnCopyOutput.addEventListener("click", async () => {
      const textToCopy =
        state.lastTables.length > 0 && state.tableViewMode === "table"
          ? tablesToTsv(state.lastTables)
          : (!outputPre.hidden && (outputPre.dataset.rawOutput || outputPre.textContent)) ||
            (!latexWrap.hidden && latexWrap.dataset.latex) ||
            (!exportedBar.hidden &&
              (exportedBar.dataset.rawExported ||
                exportedBar.textContent?.replace(/^↳ exported:\s*/, ""))) ||
            (state.lastTables.length > 0
              ? state.lastTables.map((t) => t.raw_text).join("\n\n")
              : "") ||
            "";
      if (!textToCopy) return;
      try {
        await navigator.clipboard.writeText(textToCopy);
        btnCopyOutput.innerHTML = CHECK_ICON_SVG;
        btnCopyOutput.classList.add("copied");
        deps.setStatus(
          state.lastTables.length > 0 && state.tableViewMode === "table"
            ? "Copied table (TSV) to clipboard"
            : "Copied output to clipboard",
        );
        clearTimeout(copyFeedbackTimer);
        copyFeedbackTimer = window.setTimeout(() => {
          btnCopyOutput.innerHTML = COPY_ICON_SVG;
          btnCopyOutput.classList.remove("copied");
        }, 1500);
      } catch (err) {
        deps.setStatus(`Failed to copy output: ${String(err)}`);
      }
    });

    let proposedAiCode = "";

    const buildAiContext = () => {
      const idx = deps.getCells().indexOf(state);
      const contextBefore = aiContextCheck.checked
        ? deps.getCells()
            .slice(0, Math.max(0, idx))
            .filter((c) => c.kind === "code" && c.view.state.doc.toString().trim().length > 0)
            .map(
              (c, i) =>
                `# --- Cell ${i + 1}${c.title ? `: ${c.title}` : ""} ---\n${c.view.state.doc.toString()}`,
            )
            .join("\n\n")
        : "";
      const exportsCtx = aiContextCheck.checked ? { ...deps.getSessionRuntimeExports() } : {};
      return { contextBefore, exportsCtx };
    };

    const formatTokCount = (n: number): string =>
      n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

    const updateAiTokenEstimate = () => {
      const { contextBefore, exportsCtx } = buildAiContext();
      const baseChars =
        420 + // system prompt overhead
        aiPromptInput.value.length +
        state.view.state.doc.length;
      const ctxChars =
        contextBefore.length +
        Object.entries(exportsCtx).reduce((acc, [k, v]) => acc + k.length + v.length + 6, 0);
      const estTokens = Math.max(1, Math.round((baseChars + ctxChars) / 3.8));
      const estNoCtx = Math.max(1, Math.round(baseChars / 3.8));
      aiTokenEstEl.textContent = `~${formatTokCount(estTokens)} tok`;
      aiTokenEstEl.title = aiContextCheck.checked
        ? `Szacowana liczba wysyłanych tokenów: ~${estTokens} (bez Context: ~${estNoCtx})`
        : `Szacowana liczba wysyłanych tokenów: ~${estTokens} (Context wyłączony)`;
      aiTokenEstEl.classList.toggle("is-heavy", estTokens >= 4000);
    };

    const openAiPanel = (open?: boolean) => {
      if (state.kind !== "code") return;
      state.aiOpen = open !== undefined ? open : !state.aiOpen;
      if (state.aiOpen && state.collapseMode !== "expanded") {
        setCellCollapseMode(state, "expanded");
      }
      state.aiWrap.hidden = !state.aiOpen;
      if (state.aiOpen) {
        updateAiTokenEstimate();
        state.aiPromptInput.focus();
      } else {
        state.view.focus();
      }
    };

    const runAiRequest = async () => {
      if (!deps.requireTauri()) return;
      const promptText = aiPromptInput.value.trim();
      if (!promptText) {
        aiStatusBar.hidden = false;
        aiStatusBar.className = "cell-ai-status error";
        aiStatusBar.textContent = "Wpisz polecenie dla Gemini przed wysłaniem.";
        aiPromptInput.focus();
        return;
      }

      const { contextBefore, exportsCtx } = buildAiContext();
      updateAiTokenEstimate();

      btnAiGenerate.disabled = true;
      btnAiGenerate.textContent = "Thinking…";
      aiStatusBar.hidden = false;
      aiStatusBar.className = "cell-ai-status loading";
      aiStatusBar.textContent = `Asking Gemini (${aiTokenEstEl.textContent})…`;
      aiProposal.hidden = true;

      try {
        const activeProvider = deps.getActiveAiProvider();
        const extraSystemPrompt = await deps.getActiveAiSystemPrompt();
        const res =
          activeProvider === "physpy_cloud"
            ? await callCloudAiAssist({
                prompt: promptText,
                cellSource: state.view.state.doc.toString(),
                contextBefore,
                exports: exportsCtx,
                extraSystemPrompt,
              })
            : await backend.aiAssist({
                prompt: promptText,
                cellSource: state.view.state.doc.toString(),
                contextBefore,
                exports: exportsCtx,
                workspaceDir: deps.getRootDir(),
                extraSystemPrompt,
              });
        proposedAiCode = sanitizePhyspySubscripts(res.code);
        aiPromptInput.value = "";
        aiPromptInput.style.height = "auto";
        updateAiTokenEstimate();
        aiStatusBar.hidden = true;
        const tokParts: string[] = [];
        if (typeof res.input_tokens === "number") tokParts.push(`↑ ${res.input_tokens} tok`);
        if (typeof res.output_tokens === "number") tokParts.push(`↓ ${res.output_tokens} tok`);
        const tokSuffix = tokParts.length > 0 ? ` [${tokParts.join(" · ")}]` : "";
        aiExplanation.textContent =
          (res.explanation || `Suggested code${res.model ? ` (${res.model})` : ""}`) + tokSuffix;
        aiPreviewPre.textContent = proposedAiCode;
        aiProposal.hidden = false;
      } catch (err) {
        const msg = String(err);
        aiStatusBar.hidden = false;
        aiStatusBar.className = "cell-ai-status error";
        aiStatusBar.textContent = msg;
        if (/api key|GEMINI_API_KEY|ai_api_key/i.test(msg)) {
          const btnCfg = document.createElement("button");
          btnCfg.type = "button";
          btnCfg.className = "cell-ai-settings-link";
          btnCfg.textContent = "Open Settings →";
          btnCfg.addEventListener("click", () => deps.openSettingsTab("global"));
          aiStatusBar.append(" ", btnCfg);
        }
      } finally {
        btnAiGenerate.disabled = false;
        btnAiGenerate.textContent = "Generate";
      }
    };

    btnAi.addEventListener("click", () => openAiPanel());
    btnAiClose.addEventListener("click", () => openAiPanel(false));
    btnAiGenerate.addEventListener("click", () => void runAiRequest());

    let pendingProofread: { from: number; to: number; text: string } | null = null;

    const runMarkdownProofread = async () => {
      if (state.kind !== "markdown") return;
      const sel = state.view.state.selection.main;
      const hasSelection = state.mdEditing && sel.from !== sel.to;
      const from = hasSelection ? sel.from : 0;
      const to = hasSelection ? sel.to : state.view.state.doc.length;
      const originalText = state.view.state.doc.sliceString(from, to);

      proofreadWrap.hidden = false;
      proofreadProposal.hidden = true;
      proofreadStatusBar.hidden = false;
      proofreadStatusBar.className = "cell-ai-status loading";
      proofreadStatusBar.textContent = "Sprawdzanie pisowni i stylu (AI)…";
      btnProofread.disabled = true;

      try {
        const res = await requestCloudProofread({
          text: originalText,
          format: "markdown",
          extraSystemPrompt: await deps.getActiveAiSystemPrompt(),
        });
        pendingProofread = { from, to, text: res.code };
        proofreadStatusBar.hidden = true;
        proofreadExplanation.textContent =
          (res.explanation || "Propozycja korekty językowej i stylistycznej") +
          formatProofreadTokenSuffix(res);
        proofreadDiffHost.innerHTML = "";
        proofreadDiffHost.append(renderProofreadDiffElement(originalText, res.code));
        btnProofreadAccept.disabled = res.code === originalText;
        proofreadProposal.hidden = false;
      } catch (err) {
        proofreadStatusBar.hidden = false;
        proofreadStatusBar.className = "cell-ai-status error";
        proofreadStatusBar.textContent = err instanceof Error ? err.message : String(err);
      } finally {
        btnProofread.disabled = false;
      }
    };

    btnProofread.addEventListener("click", () => void runMarkdownProofread());
    btnProofreadAccept.addEventListener("click", () => {
      if (!pendingProofread) return;
      const { from, to, text } = pendingProofread;
      state.view.dispatch({
        changes: { from, to, insert: text },
      });
      pendingProofread = null;
      proofreadWrap.hidden = true;
      if (!state.mdEditing) {
        updateMarkdownPreview(state);
      }
      markDirty();
    });
    btnProofreadReject.addEventListener("click", () => {
      pendingProofread = null;
      proofreadWrap.hidden = true;
    });

    const cellVoiceRecorder = new PushToTalkRecorder();
    let cellVoiceBusy = false;

    const stopCellVoiceDictation = async () => {
      btnAiVoice.classList.remove("recording");
      if (!cellVoiceRecorder.isRecording) return;
      cellVoiceBusy = true;
      btnAiVoice.disabled = true;
      aiStatusBar.hidden = false;
      aiStatusBar.className = "cell-ai-status loading";
      aiStatusBar.textContent = "Transcribing voice…";
      try {
        const audio = await cellVoiceRecorder.stop();
        if (audio.blob.size < 128) {
          aiStatusBar.className = "cell-ai-status error";
          aiStatusBar.textContent = "Recording was too short. Hold 🎙️ while speaking.";
          return;
        }
        const res = await deps.transcribePromptDictation(
          audio,
          true,
          state.view.state.doc.toString().slice(0, 400),
        );
        const existing = aiPromptInput.value.trim();
        aiPromptInput.value = existing ? `${existing} ${res.transcript}` : res.transcript;
        aiPromptInput.style.height = "auto";
        aiPromptInput.style.height = `${Math.min(120, Math.max(30, aiPromptInput.scrollHeight))}px`;
        updateAiTokenEstimate();
        aiStatusBar.className = "cell-ai-status";
        aiStatusBar.textContent = `Dictated (${res.sttEngineUsed}) — review or press Enter to generate.`;
        aiPromptInput.focus();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== "RECORDING_CANCELLED") {
          aiStatusBar.hidden = false;
          aiStatusBar.className = "cell-ai-status error";
          aiStatusBar.textContent = msg;
        }
      } finally {
        cellVoiceBusy = false;
        btnAiVoice.disabled = false;
      }
    };

    btnAiVoice.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || cellVoiceBusy || cellVoiceRecorder.isRecording) return;
      e.preventDefault();
      btnAiVoice.classList.add("recording");
      aiStatusBar.hidden = false;
      aiStatusBar.className = "cell-ai-status loading";
      const sttSummary = deps.getVoiceSttModeSummary();
      aiStatusBar.textContent = `Listening… (${sttSummary.shortBadge})`;
      void cellVoiceRecorder
        .start(() => {
          void stopCellVoiceDictation();
        })
        .catch((err) => {
          btnAiVoice.classList.remove("recording");
          aiStatusBar.className = "cell-ai-status error";
          aiStatusBar.textContent = err instanceof Error ? err.message : String(err);
        });
    });

    const releaseCellVoice = () => {
      if (cellVoiceRecorder.isRecording) {
        void stopCellVoiceDictation();
      }
    };
    btnAiVoice.addEventListener("pointerup", releaseCellVoice);
    btnAiVoice.addEventListener("pointercancel", releaseCellVoice);
    aiContextCheck.addEventListener("change", () => updateAiTokenEstimate());
    aiPromptInput.addEventListener("input", () => {
      aiPromptInput.style.height = "auto";
      aiPromptInput.style.height = `${Math.min(120, Math.max(30, aiPromptInput.scrollHeight))}px`;
      updateAiTokenEstimate();
    });
    aiPromptInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void runAiRequest();
      } else if (e.key === "Escape") {
        e.preventDefault();
        openAiPanel(false);
      }
    });
    btnAiAccept.addEventListener("click", () => {
      if (!proposedAiCode) return;
      setDoc(state.view, proposedAiCode);
      markDirty();
      aiProposal.hidden = true;
      openAiPanel(false);
      deps.setStatus("Applied AI code suggestion (Cmd+Z to undo)");
    });
    btnAiInsertBelow.addEventListener("click", () => {
      if (!proposedAiCode) return;
      const idx = deps.getCells().indexOf(state);
      const created = createCellCard({ kind: "code", title: "", source: proposedAiCode }, idx + 1);
      markDirty();
      aiProposal.hidden = true;
      openAiPanel(false);
      created.view.focus();
      deps.setStatus("Inserted AI suggestion below");
    });
    btnAiCopy.addEventListener("click", async () => {
      if (!proposedAiCode) return;
      try {
        await navigator.clipboard.writeText(proposedAiCode);
        deps.setStatus("Copied AI suggestion to clipboard");
      } catch (err) {
        deps.setStatus(`Copy failed: ${String(err)}`);
      }
    });
    btnAiDiscard.addEventListener("click", () => {
      proposedAiCode = "";
      aiProposal.hidden = true;
      aiStatusBar.hidden = true;
    });

    btnSelectVenv.addEventListener("click", async () => {
      if (!deps.requireTauri()) return;
      const baseDir = deps.getCurrentPath()
        ? deps.getCurrentPath()!.replace(/[\\/][^\\/]+$/, "")
        : (deps.getRootDir() ?? "");
      const picked = await backend.pickFolder(baseDir);
      if (picked) {
        const rel = await backend.computeRelativePath(baseDir, picked);
        state.venvPath = rel;
        depsVenvBadge.textContent = rel;
        const info = await backend.resolveVenv(baseDir, rel);
        if (info) {
          await backend.setPythonInterpreter(info.path);
          deps.updateActiveInterpreterUI(info);
          depsLogPre.textContent = `✓ Active Python switched to: ${info.label}\n(${info.path})`;
          depsLogPre.className = "cell-deps-log success";
          depsLogPre.hidden = false;
        } else {
          depsLogPre.textContent = `Selected folder: ${rel}\n(Note: No Python executable detected inside yet)`;
          depsLogPre.className = "cell-deps-log";
          depsLogPre.hidden = false;
        }
        markDirty();
      }
    });

    btnCreateVenv.addEventListener("click", async () => {
      if (!deps.requireTauri()) return;
      const baseDir = deps.getCurrentPath()
        ? deps.getCurrentPath()!.replace(/[\\/][^\\/]+$/, "")
        : (deps.getRootDir() ?? "");
      deps.setStatus("Creating virtualenv .venv with base packages…");
      depsLogPre.textContent =
        "Creating virtual environment .venv and installing base packages (numpy, matplotlib, pint, sympy, lark, black)…";
      depsLogPre.className = "cell-deps-log";
      depsLogPre.hidden = false;
      try {
        const info = await backend.createVenv(baseDir, ".venv");
        state.venvPath = ".venv";
        depsVenvBadge.textContent = ".venv";
        deps.updateActiveInterpreterUI(info);
        depsLogPre.textContent = `✓ Created virtual environment .venv successfully!\nActive Python: ${info.label}`;
        depsLogPre.className = "cell-deps-log success";
        deps.setStatus("✓ Created .venv");
        markDirty();
      } catch (err) {
        depsLogPre.textContent = `✕ Failed to create venv: ${String(err)}`;
        depsLogPre.className = "cell-deps-log error";
        deps.setStatus("✕ Failed to create venv");
      }
    });

    btnSyncDeps.addEventListener("click", () => void deps.runDepsCell(state));

    kindSelect.addEventListener("change", () => {
      const newKind = kindSelect.value as CellKind;
      state.kind = newKind;
      if (newKind === "markdown") {
        const curDoc = state.view.state.doc.toString();
        const uncommented = uncommentMarkdownBlock(curDoc);
        if (uncommented !== curDoc) {
          setDoc(state.view, uncommented);
        }
        state.mdEditing = !uncommented.trim();
      }
      applyCellKindUI(state);
      markDirty();
    });

    mdPreviewEl.addEventListener("dblclick", () => {
      state.mdEditing = true;
      applyCellKindUI(state);
      state.view.focus();
    });

    const pickMediaForCell = async () => {
      if (!deps.requireTauri()) return;
      const picked = await backend.pickMediaFile();
      if (picked) {
        const rel = toWorkspaceRelativeIfPossible(picked);
        state.mediaPath = rel;
        state.mediaInput.value = rel;
        if (!state.title.trim()) {
          const baseName = picked.split(/[\\/]/).pop() ?? "";
          state.title = baseName;
          state.titleInput.value = baseName;
        }
        await renderMediaCellViewer(state);
        markDirty();
      }
    };

    btnBrowseMedia.addEventListener("click", () => void pickMediaForCell());
    mediaInput.addEventListener("change", () => {
      state.mediaPath = mediaInput.value.trim();
      void renderMediaCellViewer(state);
      markDirty();
    });
    mediaInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        state.mediaPath = mediaInput.value.trim();
        void renderMediaCellViewer(state);
        markDirty();
      }
    });
    btnToggleTall.addEventListener("click", () => {
      state.pdfTall = !state.pdfTall;
      btnToggleTall.textContent = state.pdfTall ? "↕ Compact Height" : "↕ Expand Height";
      const frame = state.mediaViewer.querySelector(".cell-pdf-frame");
      if (frame) {
        frame.classList.toggle("tall", state.pdfTall);
      }
    });

    btnRun.addEventListener("click", (e) => {
      if (state.kind === "markdown") {
        if (state.mdEditing) {
          const curDoc = state.view.state.doc.toString();
          if (looksLikeCommentedMarkdownCell(curDoc)) {
            setDoc(state.view, uncommentMarkdownBlock(curDoc));
          }
        }
        state.mdEditing = !state.mdEditing;
        if (state.mdEditing && state.collapseMode !== "expanded") {
          setCellCollapseMode(state, "expanded");
        }
        applyCellKindUI(state);
        if (state.mdEditing) state.view.focus();
        return;
      }
      if (state.kind === "media") {
        void pickMediaForCell();
        return;
      }
      if (e.altKey && state.kind === "code") {
        void deps.startCellDebugging(state);
        return;
      }
      void deps.runSingleCell(state, false);
    });

    btnCollapse.addEventListener("click", (e) => {
      e.stopPropagation();
      setCellCollapseMode(state, nextCellCollapseMode(state, e.altKey));
    });
    collapseSummaryEl.addEventListener("click", (e) => {
      e.stopPropagation();
      setCellCollapseMode(state, "expanded");
    });
    header.addEventListener("dblclick", (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest("input, select, button, .cell-actions")) return;
      setCellCollapseMode(state, nextCellCollapseMode(state, e.altKey));
    });

    btnAdd.addEventListener("click", (e) => {
      e.stopPropagation();
      const rect = btnAdd.getBoundingClientRect();
      const idx = deps.getCells().indexOf(state);
      deps.openContextMenu(rect.left, rect.bottom + 4, [
        {
          label: "↑ Insert Cell Above",
          run: () => {
            const created = createCellCard({ kind: "code", title: "", source: "" }, idx);
            markDirty();
            created.view.focus();
          },
        },
        {
          label: "↓ Insert Cell Below",
          run: () => {
            const created = createCellCard({ kind: "code", title: "", source: "" }, idx + 1);
            markDirty();
            created.view.focus();
          },
        },
      ]);
    });
    btnUp.addEventListener("click", () => moveCell(state, -1));
    btnDown.addEventListener("click", () => moveCell(state, 1));
    btnDel.addEventListener("click", () => deleteCell(state));

    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const idx = deps.getCells().indexOf(state);
      let clickedVar: string | null = null;
      if (state.kind === "code") {
        const src = state.view.state.doc.toString();
        const pos = state.view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos !== null) {
          clickedVar = findVariableAtOffset(src, pos);
        } else if (state.view.dom.contains(e.target as Node)) {
          clickedVar = findVariableAtOffset(src, state.view.state.selection.main.head);
        }
      }
      const isExportedVar = clickedVar
        ? deps.getCells().some((c) => c.kind === "code" && getExportedNamesInCell(c.view.state.doc.toString()).has(clickedVar!))
        : false;

      deps.openContextMenu(e.clientX, e.clientY, [
        {
          label:
            state.kind === "markdown"
              ? state.mdEditing
                ? "✓ Render Markdown"
                : "✎ Edit Markdown"
              : state.kind === "media"
                ? "📂 Choose PDF / Image…"
                : state.kind === "deps"
                  ? "⚡ Install Packages"
                  : "▶ Run Cell",
          shortcut: state.kind === "media" ? undefined : formatKeybindingBadge(getKeybinding("run_cell")),
          run: () => void deps.runSingleCell(state, false),
        },
        ...(state.kind === "markdown"
          ? [
              {
                label: "✨ Sprawdź pisownię i styl (AI)",
                run: () => void runMarkdownProofread(),
              },
            ]
          : []),
        {
          label: "🐞 Debug Cell",
          shortcut: formatKeybindingBadge(getKeybinding("debug_cell")),
          disabled: state.kind !== "code",
          run: () => void deps.startCellDebugging(state),
        },
        { label: "▶▶ Run All Cells", shortcut: formatKeybindingBadge(getKeybinding("run_all_cells")), run: () => void deps.runAllCells() },
        {
          label: "⬆ Run All Above",
          disabled: idx <= 0,
          run: () => void deps.runAllAbove(state),
        },
        {
          label: "⬇ Run All Below",
          run: () => void deps.runAllBelow(state),
        },
        { separator: true },
        {
          label: clickedVar
            ? `✏️ Refactor "${clickedVar}" (${isExportedVar ? "cały plik" : "komórka"})…`
            : "✏️ Refactor Variable…",
          disabled: !clickedVar,
          run: () => {
            if (clickedVar) deps.openRefactorDialog(state, clickedVar, isExportedVar);
          },
        },
        {
          label: clickedVar ? `🔎 Go to Definition "${clickedVar}"` : "🔎 Go to Definition",
          shortcut: "F12",
          disabled: !clickedVar,
          run: () => {
            if (clickedVar) deps.goToVariableDefinition(clickedVar, state);
          },
        },
        { separator: true },
        {
          label: "Insert Code Cell Below",
          run: () => {
            const created = createCellCard({ kind: "code", title: "", source: "" }, idx + 1);
            markDirty();
            created.view.focus();
          },
        },
        {
          label: "Insert Packages Cell Below",
          run: () => {
            const created = createCellCard(
              { kind: "deps", title: "Dependencies", source: "numpy\nscipy\nmatplotlib\nsympy\nlark" },
              idx + 1,
            );
            markDirty();
            created.view.focus();
          },
        },
        {
          label: "Insert Markdown + LaTeX Cell Below",
          run: () => {
            const created = createCellCard(
              {
                kind: "markdown",
                title: "Notes",
                source: "## Formula\n\n$$E = m c^2$$",
              },
              idx + 1,
            );
            created.mdEditing = true;
            applyCellKindUI(created);
            markDirty();
            created.view.focus();
          },
        },
        {
          label: "Insert PDF / Image Cell Below",
          run: () => {
            const created = createCellCard({ kind: "media", title: "", source: "" }, idx + 1);
            markDirty();
            void deps.runSingleCell(created, false);
          },
        },
        { separator: true },
        {
          label: "Duplicate Cell",
          run: () => {
            const created = createCellCard(
              {
                kind: state.kind,
                title: state.title,
                source:
                  state.kind === "media" ? state.mediaPath : state.view.state.doc.toString(),
              },
              idx + 1,
            );
            markDirty();
            created.view.focus();
          },
        },
        {
          label: "Move Cell Up",
          disabled: idx <= 0,
          run: () => moveCell(state, -1),
        },
        {
          label: "Move Cell Down",
          disabled: idx >= deps.getCells().length - 1,
          run: () => moveCell(state, 1),
        },
        { separator: true },
        {
          label: "Expand Cell",
          disabled: state.collapseMode === "expanded",
          run: () => setCellCollapseMode(state, "expanded"),
        },
        {
          label: "Hide Code (Output Only)",
          disabled: !canShowOutputOnly(state) || state.collapseMode === "output-only",
          run: () => setCellCollapseMode(state, "output-only"),
        },
        {
          label: "Collapse Cell",
          disabled: state.collapseMode === "collapsed",
          run: () => setCellCollapseMode(state, "collapsed"),
        },
        { separator: true },
        {
          label: "Report View (Hide Code, Keep Outputs)",
          run: () => applyReportView(),
        },
        {
          label: "Collapse All Cells",
          disabled: deps.getCells().every((c) => c.collapseMode === "collapsed"),
          run: () => setAllCellsCollapseMode("collapsed"),
        },
        {
          label: "Expand All Cells",
          disabled: deps.getCells().every((c) => c.collapseMode === "expanded"),
          run: () => setAllCellsCollapseMode("expanded"),
        },
        { separator: true },
        {
          label: "Clear Output",
          disabled: Boolean(state.outputWrap.hidden),
          run: () => {
            state.outputWrap.hidden = true;
            state.outputStale = false;
            state.outputWrap.classList.remove("is-stale");
            state.staleBadgeEl.hidden = true;
            state.runCount = null;
            state.lastTables = [];
            state.lastFullStdout = "";
            state.lastNonTableStdout = "";
            state.lastStderr = "";
            state.lastExported = {};
            state.lastPlots = [];
            state.lastLatex = null;
            state.copyLatexWrap.hidden = true;
            state.btnCopyOutput.hidden = true;
            state.tablesWrap.innerHTML = "";
            state.plotsWrap.innerHTML = "";
            state.latexWrap.hidden = true;
            delete state.latexWrap.dataset.latex;
            state.latexWrap.innerHTML = "";
            state.exportedBar.hidden = true;
            state.exportedBar.classList.remove("is-expanded");
            delete state.exportedBar.dataset.rawExported;
            renumberCells();
            if (state.collapseMode === "output-only") {
              setCellCollapseMode(state, "collapsed");
            } else if (state.collapseMode !== "expanded") {
              updateCellCollapseUI(state);
            }
            deps.scheduleWriteOutputsSidecar();
          },
        },
        {
          label: "Delete Cell",
          danger: true,
          run: () => deleteCell(state),
        },
      ]);
    });

    if (insertAt !== undefined && insertAt < deps.getCells().length) {
      notebookEl.insertBefore(card, deps.getCells()[insertAt].el);
      deps.getCells().splice(insertAt, 0, state);
    } else {
      notebookEl.append(card);
      deps.getCells().push(state);
    }
    applyCellKindUI(state);
    updateCellCollapseUI(state);
    updateCollapseToolbarButtons();
    return state;
  }

  function insertMediaCellWithFile(filePath: string) {
    const rel = toWorkspaceRelativeIfPossible(filePath);
    const fileName = filePath.split(/[\\/]/).pop() ?? "Media";
    const created = createCellCard({
      kind: "media",
      title: fileName,
      source: rel,
    });
    markDirty();
    created.el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    deps.setStatus(`Embedded ${fileName} in media cell`);
  }

  function moveCell(cell: CellState, delta: -1 | 1) {
    const idx = deps.getCells().indexOf(cell);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= deps.getCells().length) return;
    deps.getCells().splice(idx, 1);
    deps.getCells().splice(target, 0, cell);
    if (delta === -1) {
      notebookEl.insertBefore(cell.el, deps.getCells()[target + 1].el);
    } else {
      notebookEl.insertBefore(cell.el, deps.getCells()[target - 1].el.nextSibling);
    }
    renumberCells();
    persistCollapsedStateForActiveTab();
    deps.scheduleWriteOutputsSidecar();
    markDirty();
  }

  function deleteCell(cell: CellState) {
    if (deps.getActiveDebugSession()?.targetCell === cell) {
      void deps.handleDebugAction("stop");
      deps.endDebugSession();
    }
    if (cell.mediaBlobUrl) {
      URL.revokeObjectURL(cell.mediaBlobUrl);
      cell.mediaBlobUrl = null;
    }
    if (deps.getCells().length <= 1) {
      cell.kind = "code";
      setDoc(cell.view, "");
      cell.titleInput.value = "";
      cell.title = "";
      cell.mediaPath = "";
      cell.mediaInput.value = "";
      cell.outputWrap.hidden = true;
      cell.outputStale = false;
      cell.outputWrap.classList.remove("is-stale");
      cell.staleBadgeEl.hidden = true;
      cell.runCount = null;
      cell.lastTables = [];
      cell.lastFullStdout = "";
      cell.lastNonTableStdout = "";
      cell.lastStderr = "";
      cell.lastExported = {};
      cell.lastPlots = [];
      cell.lastLatex = null;
      cell.copyLatexWrap.hidden = true;
      cell.btnCopyOutput.hidden = true;
      cell.latexWrap.hidden = true;
      delete cell.latexWrap.dataset.latex;
      cell.latexWrap.innerHTML = "";
      setCellCollapseMode(cell, "expanded");
      applyCellKindUI(cell);
      deps.scheduleWriteOutputsSidecar();
      markDirty();
      return;
    }
    const idx = deps.getCells().indexOf(cell);
    if (idx < 0) return;
    cell.view.destroy();
    cell.el.remove();
    deps.getCells().splice(idx, 1);
    renumberCells();
    persistCollapsedStateForActiveTab();
    updateCollapseToolbarButtons();
    deps.scheduleWriteOutputsSidecar();
    markDirty();
  }


  function clearNotebookCells() {
    for (const c of deps.getCells()) {
      if (c.mediaBlobUrl) URL.revokeObjectURL(c.mediaBlobUrl);
      c.view.destroy();
      c.el.remove();
    }
    deps.getCells().length = 0;
  }

  function loadDocumentIntoCells(
    src: string,
    collapsedModes?: CellCollapseMode[],
    savedOutputs?: NotebookOutputsFile | null,
    tabId?: number,
  ) {
    clearNotebookCells();
    const parsedCells = parseDocument(src);
    const savedModes = collapsedModes ? null : loadCollapsedModesForPath(deps.getCurrentPath());
    parsedCells.forEach((parsed, idx) => {
      try {
        const card = createCellCard(parsed);
        const targetMode = collapsedModes ? collapsedModes[idx] : savedModes?.get(idx);
        if (targetMode && targetMode !== "expanded") {
          setCellCollapseMode(card, targetMode, false);
        }
      } catch (err) {
        console.error("Failed to render cell:", parsed.title, err);
      }
    });
    updateCollapseToolbarButtons();
    deps.renderSessionExports();
    deps.renderOutline();
    if (savedOutputs) {
      deps.restoreNotebookOutputs(savedOutputs, false);
    } else if (savedOutputs === undefined && deps.getCurrentPath() && backend.inTauri) {
      void deps.loadOutputsSidecarForTab(tabId ?? deps.getActiveTabId(), deps.getCurrentPath()!);
    }

    // If document defines dependencies with a venv, auto-resolve & activate that venv
    const depsCell = parsedCells.find((c) => c.kind === "deps");
    const cur = deps.getActiveTab();
    if (depsCell && depsCell.venv && backend.inTauri) {
      const baseDir = deps.getCurrentPath()
        ? deps.getCurrentPath()!.replace(/[\\/][^\\/]+$/, "")
        : (deps.getRootDir() ?? "");
      void backend.resolveVenv(baseDir, depsCell.venv).then((info) => {
        if (info) {
          if (cur) cur.interpreterInfo = info;
          if (info.path !== deps.getActiveInterpreterPath()) {
            void backend.setPythonInterpreter(info.path).then(() => {
              deps.updateActiveInterpreterUI(info);
            });
          }
        }
      });
    }
  }


  return {
    renumberCells,
    markDirty,
    mimeForPath,
    toWorkspaceRelativeIfPossible,
    renderMediaCellViewer,
    persistCollapsedStateForActiveTab,
    updateCellCollapseUI,
    updateCollapseToolbarButtons,
    setCellCollapseMode,
    setAllCellsCollapseMode,
    toggleReportView,
    applyCellKindUI,
    createCellCard,
    insertMediaCellWithFile,
    moveCell,
    deleteCell,
    clearNotebookCells,
    loadDocumentIntoCells,
  };
}
