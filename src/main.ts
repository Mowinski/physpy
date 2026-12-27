import katex from "katex";
import "katex/dist/katex.min.css";
(window as any).katex = katex;
import "./styles.css";
import demo from "../examples/demo.ppy?raw";
import * as backend from "./backend";
import { logger } from "./logger";
import {
  createViewer,
  reconfigureEditorIndent,
  reconfigureEditorKeybindings,
  setDoc,
  setGlobalIndentConfig,
} from "./editor/setup";
import {
  formatKeybindingBadge,
  formatKeybindingLabel,
  getKeybinding,
  loadKeybindingsFromStorage,
  matchesKeybinding,
  setKeybindingOverrides,
  subscribeKeybindings,
  type KeybindingActionId,
} from "./keybindingsRegistry";
import {
} from "./editor/symbols";
import { CsvEditorController } from "./csvEditor";
import { LatexEditorController } from "./latexEditor";
import { TextEditorController } from "./textEditor";
import { PdfViewerController } from "./pdfViewer";
import { toRelativePath } from "./pathUtils";
import { combineSystemPrompts, loadAgentsMdInstructions } from "./agentsMd";
import { createAgentsMdWizardController } from "./ui/agentsMdWizard";
import { createSecondaryPaneController } from "./ui/secondaryPane";
import {
  type WorkspaceRoot,
  getPrimaryRootDir,
  normalizeExcludedPaths,
  normalizeWorkspaceRoots,
  resolveRelativeCopyBase,
} from "./workspaceRoots";

import type {
  CellState,
  MenuAction,
  TabDoc,
  TabKind,
} from "./types";
export type { CellState, MenuAction } from "./types";
import {
  serializeCells,
} from "./notebook/parser";
import { createContextMenuController } from "./ui/contextMenu";
import { createIpynbImportModalController } from "./ui/ipynbImportModal";
import { createMatrixDialogController } from "./ui/matrixDialog";
import { createImagePreviewController } from "./ui/imagePreview";
import { createCloudModalController } from "./ui/cloudModal";
import { createPlotGalleryController } from "./ui/plotGallery";
import { createAiChatPanelController, type AiChatPanelController } from "./ui/aiChatPanel";
import { createVariablesDrawerController } from "./ui/variablesDrawer";
import { createGlobalFindBarController } from "./ui/globalFindBar";
import { createVoicePttController } from "./ui/voicePttController";
import { createSnapshotsModalController } from "./ui/snapshotsModal";
import { CONSTANTS_STORAGE_KEY, createSettingsTabController } from "./ui/settingsTab";
import { createFileExplorerController } from "./ui/fileExplorer";
import { createRefactorAndOutlineController } from "./ui/refactorAndOutline";
import { createOutputsManagerController } from "./notebook/outputsManager";
import { createTabsManagerController } from "./ui/tabsManager";
import { createExecutionEngineController } from "./notebook/executionEngine";
import { createCellLifecycleController } from "./notebook/cellLifecycle";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function isCsvPath(path: string | null | undefined): boolean {
  return !!path && /\.(csv|tsv)$/i.test(path.trim());
}

function isLatexPath(path: string | null | undefined): boolean {
  return !!path && /\.(tex|bib|sty|cls)$/i.test(path.trim());
}

function isTextPath(path: string | null | undefined): boolean {
  return !!path && /\.(md|txt|json|toml|ya?ml)$/i.test(path.trim());
}

function isImagePath(path: string | null | undefined): boolean {
  return !!path && /\.(png|jpe?g|webp|svg|gif|bmp|ico)$/i.test(path.trim());
}

function isPdfPath(path: string | null | undefined): boolean {
  return !!path && /\.pdf$/i.test(path.trim());
}

function isSupportedFilePath(path: string | null | undefined): boolean {
  if (!path) return false;
  const lower = path.trim().toLowerCase();
  return /\.(ppy|py|ipynb|tex|bib|sty|cls|csv|tsv|pdf|png|jpe?g|webp|svg|gif|bmp|ico|md|txt|json|toml|ya?ml|physpy-proj)$/.test(
    lower,
  );
}

function resolveTabKindForPath(path: string | null | undefined): TabKind {
  if (isCsvPath(path)) return "csv";
  if (isLatexPath(path)) return "latex";
  if (isTextPath(path)) return "text";
  if (isImagePath(path)) return "image";
  if (isPdfPath(path)) return "pdf";
  return "notebook";
}

let nextCellId = 1;
let nextTabId = 1;
let execCounter = 0;
let currentPath: string | null = null;
let rootDir: string | null = null;
let workspaceRoots: WorkspaceRoot[] = [];
let excludedWorkspacePaths: string[] = [];
let activeProjectPath: string | null = null;
let hasCustomWorkspaceState = false;
let dirty = false;
let sessionRuntimeExports: Record<string, string> = {};
const cells: CellState[] = [];
let lastFocusedCell: CellState | null = null;
const tabs: TabDoc[] = [];
let activeTabId = 0;
let aiChatPanelCtrlRef: AiChatPanelController | null = null;
function updateActiveTabId(id: number): void {
  const prevId = activeTabId;
  activeTabId = id;
  if (prevId !== 0 && prevId !== id) {
    aiChatPanelCtrlRef?.clearAttachedFiles();
  }
}

const notebookEl = $<HTMLDivElement>("notebook");
const emptyWorkspaceEl = $<HTMLDivElement>("empty-workspace");
const settingsViewEl = $<HTMLDivElement>("settings-view");
const csvViewEl = $<HTMLDivElement>("csv-view");
const latexViewEl = $<HTMLDivElement>("latex-view");
const textViewEl = $<HTMLDivElement>("text-view");
const imageViewEl = $<HTMLDivElement>("image-view");
const pdfViewEl = $<HTMLDivElement>("pdf-view");
let csvEditor: CsvEditorController | null = null;
let latexEditor: LatexEditorController | null = null;
let textEditor: TextEditorController | null = null;
let pdfViewer: PdfViewerController | null = null;

function getCsvEditor(): CsvEditorController {
  if (!csvEditor) {
    csvEditor = new CsvEditorController({
      container: csvViewEl,
      onChange: () => markDirty(),
      onSave: () => {
        void saveFile();
      },
      onBlur: () => handleEditorBlur(),
      onStateChange: (s) => {
        const cur = activeTab();
        if (cur && cur.kind === "csv") {
          cur.csvMode = s.mode;
          cur.csvDelimiter = s.delimiter;
          cur.csvHasHeader = s.hasHeader;
        }
      },
      openContextMenu: (x, y, items) => openContextMenu(x, y, items),
    });
  }
  return csvEditor;
}

async function openTexLocation(texFile: string, line: number): Promise<void> {
  await openFileByPath(texFile, { skipUnsupportedConfirm: true });
  const cur = activeTab();
  if (cur?.kind === "latex") {
    getLatexEditor().jumpToLineAndHighlight(line);
  }
}

function getLatexEditor(): LatexEditorController {
  if (!latexEditor) {
    latexEditor = new LatexEditorController({
      container: latexViewEl,
      getWorkspaceDir: () => rootDir,
      onChange: () => {
        markDirty();
        latexEditor?.markSaved(false);
      },
      onSave: async () => {
        await saveFile();
      },
      onBlur: () => handleEditorBlur(),
      setStatus: (msg) => setStatus(msg),
      onOpenTexLocation: (texFile, line) => openTexLocation(texFile, line),
      openContextMenu: (x, y, items) => openContextMenu(x, y, items),
      getExtraSystemPrompt: () => getActiveAiSystemPromptWithAgents(),
    });
  }
  return latexEditor;
}

function getTextEditor(): TextEditorController {
  if (!textEditor) {
    textEditor = new TextEditorController({
      container: textViewEl,
      onChange: () => {
        markDirty();
        textEditor?.markSaved(false);
      },
      onSave: async () => {
        await saveFile();
      },
      onBlur: () => handleEditorBlur(),
      onRegenerateAgentsMd: (filePath) => agentsMdWizardCtrl.openForPathOrFolder(filePath),
    });
  }
  return textEditor;
}

function getPdfViewer(): PdfViewerController {
  if (!pdfViewer) {
    pdfViewer = new PdfViewerController({
      container: pdfViewEl,
      readBinaryFile: (path) => backend.readBinaryFile(path, null),
      setStatus: (msg) => setStatus(msg),
      onOpenTexLocation: (texFile, line) => openTexLocation(texFile, line),
    });
  }
  return pdfViewer;
}

async function getActiveAiSystemPromptWithAgents(): Promise<string> {
  const userPrompt = currentConfig?.ai_system_prompt || cfgAiSystemPromptInput.value.trim();
  if (!backend.inTauri) {
    return userPrompt;
  }
  try {
    const active = activeTab();
    const agents = await loadAgentsMdInstructions({
      workspaceRoots,
      rootDir,
      activeFilePath: active?.path ?? null,
      excludedPaths: excludedWorkspacePaths,
      readFile: (path) => backend.readFileByPath(path),
      readOpenTabContent: (path) => {
        const norm = path.replace(/\\/g, "/");
        const tab = tabs.find((t) => t.path && t.path.replace(/\\/g, "/") === norm);
        if (!tab) return null;
        return tab.id === activeTabId ? getActiveTabSerializedContent() : tab.content;
      },
    });
    return combineSystemPrompts(agents.text, userPrompt);
  } catch (err) {
    logger.warn("ai", `Failed to load AGENTS.md: ${String(err)}`);
    return userPrompt;
  }
}

function getActiveTabSerializedContent(): string {
  const cur = activeTab();
  if (cur?.kind === "csv") {
    return csvEditor ? csvEditor.getText() : cur.content;
  }
  if (cur?.kind === "latex") {
    return latexEditor ? latexEditor.serialize() : cur.content;
  }
  if (cur?.kind === "text") {
    return textEditor ? textEditor.serialize() : cur.content;
  }
  if (cur?.kind === "image" || cur?.kind === "pdf") {
    return "";
  }
  return serializeDocument();
}
const cfgAiProviderSelect = $<HTMLSelectElement>("cfg-ai-provider");
const cfgAiSystemPromptInput = $<HTMLInputElement>("cfg-ai-system-prompt");

const tabsListEl = $<HTMLDivElement>("tabs-list");
const sidebarEl = $<HTMLElement>("sidebar");
const fileTreeEl = $<HTMLDivElement>("file-tree");
const sidebarRootNameEl = $<HTMLSpanElement>("sidebar-root-name");
const status = $<HTMLSpanElement>("status");
const pythonPane = $<HTMLDivElement>("python-pane");
const variablesDrawerEl = $<HTMLElement>("variables-drawer");
const interpreterLabelEl = $<HTMLSpanElement>("interpreter-label");
const ipynbDialog = $<HTMLDialogElement>("ipynb-dialog");
const ipynbStatusBanner = $<HTMLDivElement>("ipynb-status-banner");
const ipynbOptExport = $<HTMLInputElement>("ipynb-opt-export");
const ipynbOptPlt = $<HTMLInputElement>("ipynb-opt-plt");
const ipynbTargetInput = $<HTMLInputElement>("ipynb-target-input");
const ipynbPreviewEl = $<HTMLPreElement>("ipynb-preview");
const ipynbDialogError = $<HTMLParagraphElement>("ipynb-dialog-error");
const btnSaveIpynb = $<HTMLButtonElement>("btn-save-ipynb");
const matrixDialog = $<HTMLDialogElement>("matrix-dialog");
const matrixDialogForm = $<HTMLFormElement>("matrix-dialog-form");
const btnInsertMatrix = $<HTMLButtonElement>("btn-insert-matrix");
const btnCloseMatrixDialog = $<HTMLButtonElement>("btn-close-matrix-dialog");
const btnCancelMatrix = $<HTMLButtonElement>("btn-cancel-matrix");
const matrixRowsInput = $<HTMLInputElement>("matrix-rows-input");
const matrixColsInput = $<HTMLInputElement>("matrix-cols-input");
const matrixVarName = $<HTMLInputElement>("matrix-var-name");
const matrixInputsGrid = $<HTMLDivElement>("matrix-inputs-grid");
const matrixPreviewRender = $<HTMLDivElement>("matrix-preview-render");
const contextMenuEl = $<HTMLDivElement>("context-menu");
const contextMenuGroupEl = $<HTMLDivElement>("context-menu-group");
const viewer = createViewer($("python"));

let activeInterpreterPath: string | null = null;
let activeInterpreterInfo: backend.PythonInterpreterInfo | null = null;

function updateActiveInterpreterUI(info: backend.PythonInterpreterInfo, fileBound?: boolean) {
  activeInterpreterPath = info.path;
  activeInterpreterInfo = info;
  const cur = activeTab();
  if (cur && cur.kind !== "settings") {
    cur.interpreterInfo = info;
    if (fileBound !== undefined) {
      cur.fileBoundInterpreter = fileBound;
    }
  }
  const isBound = Boolean(cur?.fileBoundInterpreter && cur?.path);
  interpreterLabelEl.textContent = isBound ? `${info.label} 📌` : info.label;
  const btn = $("btn-interpreter");
  if (btn) {
    btn.title = isBound
      ? `Active Python (bound to ${cur?.path?.split(/[\\/]/).pop()} in ~/.physpy/file_interpreters.json): ${info.path}`
      : `Active Python: ${info.path}`;
  }
}

async function ensureActiveTabInterpreter(): Promise<void> {
  if (!backend.inTauri) return;
  const cur = activeTab();
  if (!cur || (cur.kind && cur.kind !== "notebook")) return;
  if (cur.path) {
    try {
      const bound = await backend.getFileInterpreter(cur.path, true);
      if (bound) {
        updateActiveInterpreterUI(bound, true);
        return;
      }
    } catch {
      // ignore lookup error
    }
  }
  if (cur.interpreterInfo && cur.interpreterInfo.path !== activeInterpreterPath) {
    try {
      const info = await backend.setPythonInterpreter(cur.interpreterInfo.path);
      updateActiveInterpreterUI(info, Boolean(cur.fileBoundInterpreter));
    } catch {
      // ignore invalid path
    }
  }
}

function setStatus(text: string) {
  status.textContent = text;
}

function activeTab(): TabDoc | undefined {
  return tabs.find((t) => t.id === activeTabId);
}

function tabDisplayName(t: TabDoc): string {
  if (t.kind === "settings") return "Settings";
  return t.path?.split(/[\\/]/).pop() ?? t.untitledName;
}

function updateTitle() {
  const tab = activeTab();
  if (tab && tab.kind !== "settings") {
    tab.path = currentPath;
    tab.dirty = dirty;
  }
  const name = tab ? tabDisplayName(tab) : currentPath?.split(/[\\/]/).pop();
  document.title = name ? `${tab?.dirty ? "● " : ""}${name} — PhysPy` : "PhysPy";
  renderTabsBar();
  highlightActiveFileInTree();
}

function requireTauri(): boolean {
  if (backend.inTauri) return true;
  setStatus("Running Python requires the desktop app (npm run tauri dev).");
  return false;
}

// --- Context Menu (Popover + focusgroup menu pattern) ----------------------

const contextMenuCtrl = createContextMenuController(contextMenuEl, contextMenuGroupEl);
const openContextMenu = contextMenuCtrl.open;

function syncRootDirFromWorkspace() {
  rootDir = getPrimaryRootDir(workspaceRoots);
}

function buildCopyPathAction(targetPath: string | null | undefined): MenuAction {
  const activeDocPath = activeTab()?.path ?? currentPath;
  const relBase = targetPath
    ? resolveRelativeCopyBase(activeDocPath, targetPath, workspaceRoots)
    : null;
  return {
    label: "Copy Path",
    disabled: !targetPath,
    children: [
      {
        label: "Absolute",
        disabled: !targetPath,
        run: () => {
          if (targetPath) void navigator.clipboard?.writeText(targetPath);
        },
      },
      {
        label: "Relative",
        disabled: !targetPath || !relBase,
        run: () => {
          if (targetPath && relBase) {
            void navigator.clipboard?.writeText(toRelativePath(relBase, targetPath));
          }
        },
      },
    ],
  };
}

// --- Tabs Management -------------------------------------------------------

const tabsManagerCtrl = createTabsManagerController({
  getTabs: () => tabs,
  getActiveTabId: () => activeTabId,
  setActiveTabId: (id) => { updateActiveTabId(id); },
  allocTabId: () => nextTabId++,
  getCurrentPath: () => currentPath,
  setCurrentPath: (p) => { currentPath = p; },
  getDirty: () => dirty,
  setDirty: (val) => { dirty = val; },
  getCells: () => cells,
  getLastFocusedCell: () => lastFocusedCell,
  setLastFocusedCell: (c) => { lastFocusedCell = c; },
  applyCellKindUI: (c) => applyCellKindUI(c),
  getRootDir: () => rootDir,
  getWorkspaceRoots: () => workspaceRoots,
  getExcludedWorkspacePaths: () => excludedWorkspacePaths,
  getActiveProjectPath: () => activeProjectPath,
  getHasCustomWorkspaceState: () => hasCustomWorkspaceState,
  getActiveTab: activeTab,
  tabDisplayName,
  updateTitle,
  setStatus,
  serializeDocument: () => serializeDocument(),
  snapshotNotebookOutputs: () => snapshotNotebookOutputs(),
  persistCollapsedStateForActiveTab: () => persistCollapsedStateForActiveTab(),
  loadDocumentIntoCells: (...args) => loadDocumentIntoCells(...args),
  clearNotebookCells: () => clearNotebookCells(),
  renderSessionExports: (e) => renderSessionExports(e),
  renderOutline: () => renderOutline(),
  highlightActiveFileInTree: () => highlightActiveFileInTree(),
  ensureActiveTabInterpreter,
  openContextMenu,
  buildCopyPathAction,
  getCsvEditor,
  getLatexEditor,
  getTextEditor,
  getPdfViewer,
  loadImagePreviewTab: (p) => loadImagePreviewTab(p),
  loadSettingsScope: (s) => loadSettingsScope(s),
  getSettingsTabCtrl: () => settingsTabCtrl,
  fileIcon: (n) => fileIcon(n),
  resolveTabKindForPath,
  refreshPython: () => refreshPython(),
  getCsvEditorInstance: () => csvEditor,
  getLatexEditorInstance: () => latexEditor,
  getTextEditorInstance: () => textEditor,
  getPdfViewerInstance: () => pdfViewer,
  tabsListEl,
  notebookEl,
  settingsViewEl,
  csvViewEl,
  latexViewEl,
  textViewEl,
  imageViewEl,
  pdfViewEl,
  emptyWorkspaceEl,
  getCurrentConfig: () => currentConfig,
  getActiveInterpreterPath: () => activeInterpreterPath,
  getActiveInterpreterInfo: () => activeInterpreterInfo,
  updateActiveInterpreterUI,
  getActiveTabSerializedContent,
  triggerAutoSave: (r) => triggerAutoSave(r),
  clearAutoSaveTimer: () => clearTimeout(autoSaveTimer),
  saveFile: () => saveFile(),
  updateCollapseToolbarButtons: () => updateCollapseToolbarButtons(),
  onOpenTabInSplit: (tab) => {
    const serialized = tab.id === activeTabId ? getActiveTabSerializedContent() : tab.content;
    void secondaryPaneCtrl.openTab(tab, serialized);
  },
});
const saveActiveTabSnapshot = tabsManagerCtrl.saveActiveTabSnapshot;
const saveSessionState = tabsManagerCtrl.saveSessionState;
const renderTabsBar = tabsManagerCtrl.renderTabsBar;
const createNewTab = tabsManagerCtrl.createNewTab;
const openSettingsTab = tabsManagerCtrl.openSettingsTab;
const switchToTab = tabsManagerCtrl.switchToTab;
const closeTab = tabsManagerCtrl.closeTab;
const closeTabsWhere = tabsManagerCtrl.closeTabsWhere;

// --- Python Interpreter Modal Dialog --------------------------------------

// Fallback for browsers without native `<dialog closedby="any">` support (e.g. WebKit)
function attachDialogLightDismiss(dialog: HTMLDialogElement) {
  if ("closedBy" in HTMLDialogElement.prototype) return;
  const outside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (e) => {
    pressedOutside = outside(e);
  });
  dialog.addEventListener("pointerup", (e) => {
    if (pressedOutside && outside(e) && dialog.dataset.busy !== "true") dialog.close();
  });
}

attachDialogLightDismiss(ipynbDialog);
attachDialogLightDismiss(matrixDialog);

let currentConfig: backend.AppConfig | null = null;
let autoSaveTimer: number | undefined;

async function triggerAutoSave(reason: string) {
  if (!dirty || !currentPath || !backend.inTauri) return;
  const cur = activeTab();
  if (!cur || cur.kind === "settings") return;

  const serialized = getActiveTabSerializedContent();
  try {
    await backend.writeFileByPath(currentPath, serialized);
    dirty = false;
    cur.content = serialized;
    cur.dirty = false;
    if (cur.kind === "csv") csvEditor?.markSaved();
    if (cur.kind === "latex") {
      latexEditor?.markSaved(true);
      if (latexEditor?.shouldBuildOnSave()) {
        void latexEditor.triggerBuild(currentPath);
      }
    }
    updateTitle();
    setStatus(`Auto-saved (${reason}) ${currentPath.split(/[\\/]/).pop()}`);
    void refreshFileTree();
  } catch (err) {
    console.error(`Auto-save failed (${reason}):`, err);
  }
}

function handleEditorBlur() {
  if (currentConfig?.auto_save === "onFocusChange" || currentConfig?.auto_save === "onWindowChange") {
    setTimeout(() => {
      const active = document.activeElement;
      const insideEditor =
        active &&
        (active.closest(".cm-editor") ||
          active.closest(".cell-card") ||
          active.closest("#csv-view") ||
          active.closest("#latex-view") ||
          active.closest("#text-view"));
      if (!insideEditor) {
        void triggerAutoSave("onFocusChange");
      }
    }, 60);
  }
}

window.addEventListener("blur", () => {
  if (currentConfig?.auto_save === "onWindowChange") {
    void triggerAutoSave("onWindowChange");
  }
});

async function applyHierarchicalConfig(
  workspaceDir: string | null,
  isInitialBoot = false,
): Promise<backend.AppConfig | null> {
  if (!backend.inTauri) return null;
  try {
    const prevHideUnsupported = Boolean(currentConfig?.hide_unsupported_files);
    const cfg = await backend.loadConfig(workspaceDir);
    currentConfig = cfg;
    if (cfg.font_family) {
      document.documentElement.style.setProperty("--editor-font-family", cfg.font_family);
    }
    if (cfg.font_size && cfg.font_size >= 8 && cfg.font_size <= 48) {
      document.documentElement.style.setProperty("--editor-font-size", `${cfg.font_size}px`);
    }
    const matrixScale =
      cfg.matrix_font_size && cfg.matrix_font_size >= 50 && cfg.matrix_font_size <= 300
        ? cfg.matrix_font_size
        : 135;
    document.documentElement.style.setProperty("--editor-matrix-font-size", `${matrixScale}%`);
    notebookEl.classList.toggle("hide-line-numbers", !cfg.line_numbers);

    const useTabs = cfg.indent_type === "tab";
    const tabSize = Math.max(1, Math.min(16, Number(cfg.tab_size) || 4));
    setGlobalIndentConfig(useTabs, tabSize);
    for (const c of cells) {
      reconfigureEditorIndent(c.view, useTabs, tabSize);
    }
    if (!isInitialBoot && prevHideUnsupported !== Boolean(cfg.hide_unsupported_files)) {
      void refreshFileTree();
    }

    if (isInitialBoot && !hasCustomWorkspaceState && !rootDir && cfg.resolved_startup_dir) {
      workspaceRoots = [{ path: cfg.resolved_startup_dir, kind: "folder" }];
      syncRootDirFromWorkspace();
    }
    if (isInitialBoot && cfg.python_path && !activeInterpreterPath) {
      try {
        const info = await backend.setPythonInterpreter(cfg.python_path);
        updateActiveInterpreterUI(info);
      } catch {
        // ignore invalid python_path
      }
    } else if (isInitialBoot && !cfg.python_path && !activeInterpreterPath && backend.inTauri) {
      try {
        const status = await backend.checkManagedPythonStatus();
        if (!status.ready && status.uv_available) {
          await runManagedPythonSetup(false);
        }
      } catch {
        // ignore managed python check failures at startup
      }
    }
    await refreshInterpreterBadge();
    applyConstantOverridesEverywhere(cfg.constants ?? {}, true);
    setKeybindingOverrides(cfg.keybindings ?? {});
    return cfg;
  } catch {
    return null;
  }
}

// --- Settings Tab & Python Interpreter Modal --------------------------------

const settingsTabCtrl = createSettingsTabController({
  getCells: () => cells,
  getTabs: () => tabs,
  getActiveTab: activeTab,
  getRootDir: () => rootDir,
  getCurrentPath: () => currentPath,
  getCurrentConfig: () => currentConfig,
  getActiveInterpreterPath: () => activeInterpreterPath,
  getActiveInterpreterInfo: () => activeInterpreterInfo,
  getSessionRuntimeExports: () => sessionRuntimeExports,
  getWorkspaceRoots: () => workspaceRoots,
  setWorkspaceRoots: (roots) => { workspaceRoots = roots; },
  syncRootDirFromWorkspace,
  resetSession: (quiet) => resetSession(quiet),
  setStatus,
  requireTauri,
  applyHierarchicalConfig,
  renderTabsBar,
  updateTitle,
  renderDrawerConstantsTable: () => renderDrawerConstantsTable(),
  setConstantsCountBadge: (count) => variablesDrawerCtrl.setConstantsCountBadge(count),
  updateAiProviderRowsVisibility: () => updateAiProviderRowsVisibility(),
  updateActiveInterpreterUI,
  renderSessionExports: (allExports) => renderSessionExports(allExports),
  refreshFileTree: () => refreshFileTree(),
  openFileByPath: (p) => openFileByPath(p),
  saveSessionState,
  attachDialogLightDismiss,
});
const parseFiniteConstantValue = settingsTabCtrl.parseFiniteConstantValue;
const applyConstantOverridesEverywhere = settingsTabCtrl.applyConstantOverridesEverywhere;
const loadSettingsScope = settingsTabCtrl.loadSettingsScope;
const saveSettingsScope = settingsTabCtrl.saveSettingsScope;
const refreshInterpreterBadge = settingsTabCtrl.refreshInterpreterBadge;
const autoSelectWorkspacePython = settingsTabCtrl.autoSelectWorkspacePython;
const openPythonDialog = settingsTabCtrl.openPythonDialog;
const runManagedPythonSetup = settingsTabCtrl.runManagedPythonSetup;

// --- Jupyter Notebook (.ipynb -> .ppy) Import Modal Dialog ----------------

const ipynbImportCtrl = createIpynbImportModalController({
  dialog: ipynbDialog,
  form: $<HTMLFormElement>("ipynb-dialog-form"),
  targetInput: ipynbTargetInput,
  optExport: ipynbOptExport,
  optPlt: ipynbOptPlt,
  statusBanner: ipynbStatusBanner,
  previewEl: ipynbPreviewEl,
  dialogError: ipynbDialogError,
  btnSave: btnSaveIpynb,
  btnBrowseTarget: $<HTMLButtonElement>("btn-browse-ipynb-target"),
  requireTauri,
  refreshFileTree: () => refreshFileTree(),
  openFileByPath: (p) => openFileByPath(p),
  setStatus,
});
const openIpynbImportDialog = ipynbImportCtrl.open;

// --- Matrix Dialog (Visual Grid Editor) -----------------------------------

const matrixDialogCtrl = createMatrixDialogController({
  dialog: matrixDialog,
  form: matrixDialogForm,
  rowsInput: matrixRowsInput,
  colsInput: matrixColsInput,
  varNameInput: matrixVarName,
  inputsGrid: matrixInputsGrid,
  previewRender: matrixPreviewRender,
  btnInsertMatrix,
  btnClose: btnCloseMatrixDialog,
  btnCancel: btnCancelMatrix,
  getCells: () => cells,
  markDirty: () => markDirty(),
});
const openMatrixDialog = matrixDialogCtrl.open;

// --- Static HTML Export & Cloud Publish (Firebase) --------------------------

const cloudModalCtrl = createCloudModalController({
  getActiveTab: activeTab,
  getCurrentPath: () => currentPath,
  getCells: () => cells,
  setStatus,
  attachDialogLightDismiss,
});
const openExportHtmlDialog = cloudModalCtrl.openExportHtmlDialog;
const updateAiProviderRowsVisibility = cloudModalCtrl.updateAiProviderRowsVisibility;

// --- Collapsible File Explorer Sidebar ------------------------------------

const fileExplorerCtrl = createFileExplorerController({
  getRootDir: () => rootDir,
  setRootDir: (dir) => { rootDir = dir; },
  getCurrentPath: () => currentPath,
  setCurrentPath: (p) => { currentPath = p; },
  getCurrentConfig: () => currentConfig,
  getActiveInterpreterPath: () => activeInterpreterPath,
  getWorkspaceRoots: () => workspaceRoots,
  setWorkspaceRoots: (roots) => { workspaceRoots = roots; },
  getExcludedWorkspacePaths: () => excludedWorkspacePaths,
  setExcludedWorkspacePaths: (paths) => { excludedWorkspacePaths = paths; },
  getActiveProjectPath: () => activeProjectPath,
  setActiveProjectPath: (p) => { activeProjectPath = p; },
  getHasCustomWorkspaceState: () => hasCustomWorkspaceState,
  setHasCustomWorkspaceState: (val) => { hasCustomWorkspaceState = val; },
  getTabs: () => tabs,
  getActiveTabId: () => activeTabId,
  setActiveTabId: (id) => { updateActiveTabId(id); },
  getActiveTab: activeTab,
  setStatus,
  requireTauri,
  openContextMenu,
  buildCopyPathAction,
  syncRootDirFromWorkspace,
  saveSessionState,
  saveActiveTabSnapshot,
  renderTabsBar,
  updateTitle,
  createNewTab,
  switchToTab,
  closeTab,
  closeTabsWhere,
  openSettingsTab,
  resetSession: (quiet) => resetSession(quiet),
  refreshPython: () => refreshPython(),
  applyHierarchicalConfig,
  applyConstantOverridesEverywhere,
  updateActiveInterpreterUI,
  autoSelectWorkspacePython,
  openIpynbImportDialog,
  insertMediaCellWithFile: (p) => insertMediaCellWithFile(p),
  isSupportedFilePath,
  isImagePath,
  isPdfPath,
  isCsvPath,
  isLatexPath,
  resolveTabKindForPath,
  loadOutputsSidecarForTab: (tabId, filePath) => loadOutputsSidecarForTab(tabId, filePath),
  sidebarEl,
  fileTreeEl,
  sidebarRootNameEl,
  attachDialogLightDismiss,
  onProjectOrFolderOpened: (info) => agentsMdWizardCtrl.maybePromptForFolderOrProject(info),
  onOpenAgentsMdWizard: (p, name) => agentsMdWizardCtrl.openForPathOrFolder(p, name),
  onOpenFileInSplit: (p) => secondaryPaneCtrl.openPath(p),
});
const toggleSidebar = fileExplorerCtrl.toggleSidebar;
const highlightActiveFileInTree = fileExplorerCtrl.highlightActiveFileInTree;
const fileIcon = fileExplorerCtrl.fileIcon;
const clearRecentFolders = fileExplorerCtrl.clearRecentFolders;
const clearRecentProjects = fileExplorerCtrl.clearRecentProjects;
const openWorkspaceFolder = fileExplorerCtrl.openWorkspaceFolder;
const addFoldersToWorkspace = fileExplorerCtrl.addFoldersToWorkspace;
const addFilesToWorkspace = fileExplorerCtrl.addFilesToWorkspace;
const buildRestoreExcludedMenuAction = fileExplorerCtrl.buildRestoreExcludedMenuAction;
const saveWorkspaceAsProject = fileExplorerCtrl.saveWorkspaceAsProject;
const createNewProject = fileExplorerCtrl.createNewProject;
const openProjectFile = fileExplorerCtrl.openProjectFile;
const openProjectDialog = fileExplorerCtrl.openProjectDialog;
const refreshFileTree = fileExplorerCtrl.refreshFileTree;
const changeRootFolder = fileExplorerCtrl.changeRootFolder;
const openFileByPath = fileExplorerCtrl.openFileByPath;

const secondaryPaneCtrl = createSecondaryPaneController({
  paneEl: $<HTMLElement>("secondary-pane"),
  resizerEl: $<HTMLElement>("split-resizer"),
  isImagePath,
  isPdfPath,
  fileIcon,
  mimeForPath: (p) => mimeForPath(p),
  onSaveFile: async (path, content) => {
    await backend.writeFileByPath(path, content);
    const matchingTab = tabs.find((t) => t.path === path);
    if (matchingTab) {
      matchingTab.content = content;
      matchingTab.dirty = false;
      if (matchingTab.id === activeTabId) {
        dirty = false;
        updateTitle();
      }
      renderTabsBar();
    }
  },
  onOpenInPrimary: (path) => openFileByPath(path, { skipUnsupportedConfirm: true }),
  onRegenerateAgentsMd: (path) => agentsMdWizardCtrl.openForPathOrFolder(path),
  setStatus,
});

const agentsMdWizardCtrl = createAgentsMdWizardController({
  dialog: document.getElementById("agents-md-wizard-dialog") as HTMLDialogElement,
  form: document.getElementById("agents-wizard-form") as HTMLFormElement,
  targetEl: document.getElementById("agents-wizard-target") as HTMLParagraphElement,
  goalInput: document.getElementById("agents-wizard-goal") as HTMLTextAreaElement,
  previewWrap: document.getElementById("agents-wizard-preview-wrap") as HTMLDivElement,
  previewInput: document.getElementById("agents-wizard-preview") as HTMLTextAreaElement,
  statusEl: document.getElementById("agents-wizard-status") as HTMLParagraphElement,
  btnSkip: document.getElementById("btn-agents-wizard-skip") as HTMLButtonElement,
  btnTemplate: document.getElementById("btn-agents-wizard-template") as HTMLButtonElement,
  btnGenerate: document.getElementById("btn-agents-wizard-generate") as HTMLButtonElement,
  btnSave: document.getElementById("btn-agents-wizard-save") as HTMLButtonElement,
  getActiveAiProvider: () => (currentConfig?.ai_provider || cfgAiProviderSelect.value || "gemini").toLowerCase(),
  requireTauri,
  refreshFileTree: () => refreshFileTree(),
  openFileByPath: (p) => openFileByPath(p),
  setStatus,
  attachDialogLightDismiss,
});

// --- Parsing & serializing `# %%` cells ------------------------------------

function serializeDocument(): string {
  return serializeCells(cells);
}

// --- Static + Runtime Exports Scanner & Variables Drawer -------------------

const variablesDrawerCtrl = createVariablesDrawerController({
  getCells: () => cells,
  getSessionRuntimeExports: () => sessionRuntimeExports,
  setSessionRuntimeExports: (next) => { sessionRuntimeExports = next; },
  getCurrentConfig: () => currentConfig,
  setStatus,
  parseFiniteConstantValue,
  applyConstantOverridesEverywhere,
  openVarDescriptionDialog: (v, p) => openVarDescriptionDialog(v, p),
  openRefactorDialog: (c, v, e) => openRefactorDialog(c, v, e),
  setCellCollapseMode: (c, m, p) => setCellCollapseMode(c, m, p),
  updateCellCollapseUI: (c) => updateCellCollapseUI(c),
  attachDialogLightDismiss,
});
const scanVariableDescriptionsInCells = variablesDrawerCtrl.scanVariableDescriptionsInCells;
const scanExportsInCells = variablesDrawerCtrl.scanExportsInCells;
const renderDrawerConstantsTable = variablesDrawerCtrl.renderDrawerConstantsTable;
const setDrawerTab = variablesDrawerCtrl.setDrawerTab;
const openDrawerTab = variablesDrawerCtrl.openDrawerTab;
const closeDrawer = variablesDrawerCtrl.closeDrawer;
const toggleVariablesDrawer = variablesDrawerCtrl.toggleVariablesDrawer;
const toggleWarningsDrawer = variablesDrawerCtrl.toggleWarningsDrawer;
const renderSessionExports = variablesDrawerCtrl.renderSessionExports;

// --- Cell lifecycle --------------------------------------------------------

const cellLifecycleCtrl = createCellLifecycleController({
  getCells: () => cells,
  allocCellId: () => nextCellId++,
  getCurrentPath: () => currentPath,
  getRootDir: () => rootDir,
  getCurrentConfig: () => currentConfig,
  getActiveAiProvider: () => (currentConfig?.ai_provider || cfgAiProviderSelect.value || "gemini").toLowerCase(),
  getActiveAiSystemPrompt: () => getActiveAiSystemPromptWithAgents(),
  getDirty: () => dirty,
  setDirty: (val) => { dirty = val; },
  getAutoSaveTimer: () => autoSaveTimer,
  setAutoSaveTimer: (val) => { autoSaveTimer = val; },
  getLastFocusedCell: () => lastFocusedCell,
  setLastFocusedCell: (cell) => { lastFocusedCell = cell; },
  getExecCounter: () => execCounter,
  setExecCounter: (val) => { execCounter = val; },
  getSessionRuntimeExports: () => sessionRuntimeExports,
  setSessionRuntimeExports: (val) => { sessionRuntimeExports = val; },
  getActiveDebugSession: () => executionEngineCtrl.getActiveDebugSession(),
  getActiveTab: activeTab,
  setStatus,
  requireTauri,
  updateTitle,
  renderTabsBar,
  saveSessionState,
  triggerAutoSave,
  handleEditorBlur,
  openContextMenu,
  openMatrixDialog,
  openRefactorDialog: (c, v, e) => openRefactorDialog(c, v, e),
  openVarDescriptionDialog: (v, p) => openVarDescriptionDialog(v, p),
  getHoverInfoForVar: (v, c) => getHoverInfoForVar(v, c),
  goToVariableDefinition: (v, c) => goToVariableDefinition(v, c),
  renderOutline: () => renderOutline(),
  renderSessionExports,
  markCellAndBelowStale: (c) => markCellAndBelowStale(c),
  openGlobalFindBar: (r, c) => openGlobalFindBar(r, c),
  toggleAiChatPane: () => toggleAiChatPane(),
  toggleVariablesDrawer,
  toggleWarningsDrawer,
  togglePython: () => togglePython(),
  toggleSidebar,
  openFile: () => openFile(),
  saveFile: () => saveFile(),
  formatNotebookCells: () => formatNotebookCells(),
  openSettingsTab,
  changeRootFolder,
  openPythonDialog,
  runSingleCell: (c, a) => runSingleCell(c, a),
  runAllCells: () => runAllCells(),
  runAllAbove: (c) => runAllAbove(c),
  runAllBelow: (c) => runAllBelow(c),
  startCellDebugging: (c) => startCellDebugging(c),
  handleDebugAction: (a) => handleDebugAction(a),
  endDebugSession: () => endDebugSession(),
  runDepsCell: (c) => runDepsCell(c),
  resetSession: (q) => resetSession(q),
  refreshPython: () => refreshPython(),
  serializeDocument,
  restoreNotebookOutputs: (s, f) => restoreNotebookOutputs(s, f),
  scheduleWriteOutputsSidecar: (i) => scheduleWriteOutputsSidecar(i),
  loadOutputsSidecarForTab: (id, p) => loadOutputsSidecarForTab(id, p),
  updateActiveInterpreterUI,
  transcribePromptDictation: (...args) => transcribePromptDictation(...args),
  getVoiceSttModeSummary: () => getVoiceSttModeSummary(),
  getActiveTabId: () => activeTabId,
  getActiveInterpreterPath: () => activeInterpreterPath,
  getActiveDrawerTab: () => variablesDrawerCtrl.getActiveDrawerTab(),
  createNewTab,
  closeTab,
  openExportHtmlDialog,
  scanVariableDescriptionsInCells,
  notebookEl,
  variablesDrawerEl,
});
const renumberCells = cellLifecycleCtrl.renumberCells;
const markDirty = cellLifecycleCtrl.markDirty;
const mimeForPath = cellLifecycleCtrl.mimeForPath;
const toWorkspaceRelativeIfPossible = cellLifecycleCtrl.toWorkspaceRelativeIfPossible;
const renderMediaCellViewer = cellLifecycleCtrl.renderMediaCellViewer;
const persistCollapsedStateForActiveTab = cellLifecycleCtrl.persistCollapsedStateForActiveTab;
const updateCellCollapseUI = cellLifecycleCtrl.updateCellCollapseUI;
const updateCollapseToolbarButtons = cellLifecycleCtrl.updateCollapseToolbarButtons;
const setCellCollapseMode = cellLifecycleCtrl.setCellCollapseMode;
const setAllCellsCollapseMode = cellLifecycleCtrl.setAllCellsCollapseMode;
const toggleReportView = cellLifecycleCtrl.toggleReportView;
const applyCellKindUI = cellLifecycleCtrl.applyCellKindUI;
const createCellCard = cellLifecycleCtrl.createCellCard;
const insertMediaCellWithFile = cellLifecycleCtrl.insertMediaCellWithFile;
const moveCell = cellLifecycleCtrl.moveCell;
const deleteCell = cellLifecycleCtrl.deleteCell;
const clearNotebookCells = cellLifecycleCtrl.clearNotebookCells;
const loadDocumentIntoCells = cellLifecycleCtrl.loadDocumentIntoCells;

const outputsManagerCtrl = createOutputsManagerController({
  getCells: () => cells,
  getCurrentPath: () => currentPath,
  getTabs: () => tabs,
  getActiveTabId: () => activeTabId,
  getExecCounter: () => execCounter,
  setExecCounter: (val) => { execCounter = val; },
  getSessionRuntimeExports: () => sessionRuntimeExports,
  setSessionRuntimeExports: (val) => { sessionRuntimeExports = val; },
  setStatus,
  requireTauri,
  openContextMenu,
  openPlotLightbox: (...args) => openPlotLightbox(...args),
  pinPlotItem: (...args) => pinPlotItem(...args),
  rememberPlotDir: (p) => rememberPlotDir(p),
  getPlotDefaultPath: (...args) => getPlotDefaultPath(...args),
  renderSessionExports,
  updateCellCollapseUI,
  updateCollapseToolbarButtons,
  renderOutline: () => renderOutline(),
  renumberCells,
  refreshFileTree,
  isCsvPath,
  isLatexPath,
});
const snapshotNotebookOutputs = outputsManagerCtrl.snapshotNotebookOutputs;
const applySavedCellOutput = outputsManagerCtrl.applySavedCellOutput;
const restoreNotebookOutputs = outputsManagerCtrl.restoreNotebookOutputs;
const writeOutputsSidecarNow = outputsManagerCtrl.writeOutputsSidecarNow;
const scheduleWriteOutputsSidecar = outputsManagerCtrl.scheduleWriteOutputsSidecar;
const loadOutputsSidecarForTab = outputsManagerCtrl.loadOutputsSidecarForTab;

// --- Execution & Cell Step Debugger -----------------------------------------

const executionEngineCtrl = createExecutionEngineController({
  getCells: () => cells,
  getCurrentPath: () => currentPath,
  getRootDir: () => rootDir,
  getActiveTab: activeTab,
  getExecCounter: () => execCounter,
  setExecCounter: (val) => { execCounter = val; },
  incrementExecCounter: () => ++execCounter,
  getSessionRuntimeExports: () => sessionRuntimeExports,
  setSessionRuntimeExports: (val) => { sessionRuntimeExports = val; },
  getLastFocusedCell: () => lastFocusedCell,
  setStatus,
  requireTauri,
  serializeDocument,
  applySavedCellOutput,
  renderSessionExports,
  scheduleWriteOutputsSidecar,
  saveActiveTabSnapshot,
  updateCellCollapseUI,
  updateCollapseToolbarButtons,
  renderOutline: () => renderOutline(),
  updateActiveInterpreterUI,
  markDirty,
  refreshFileTree,
  clearPlotReplStates: () => plotGalleryCtrl.clearPlotReplStates(),
  renumberCells,
  getActiveInterpreterPath: () => activeInterpreterPath,
  setCellCollapseMode,
  ensureActiveTabInterpreter,
  applyCellKindUI,
  renderMediaCellViewer,
  createCellCard,
  persistCollapsedStateForActiveTab,
});
const runDepsCell = executionEngineCtrl.runDepsCell;
const endDebugSession = executionEngineCtrl.endDebugSession;
const startCellDebugging = executionEngineCtrl.startCellDebugging;
const handleDebugAction = executionEngineCtrl.handleDebugAction;
const getFocusedOrActiveCell = executionEngineCtrl.getFocusedOrActiveCell;
const debugActiveCell = executionEngineCtrl.debugActiveCell;
const runSingleCell = executionEngineCtrl.runSingleCell;
const resetSession = executionEngineCtrl.resetSession;
const runAllCells = executionEngineCtrl.runAllCells;
const runAllAbove = executionEngineCtrl.runAllAbove;
const runAllBelow = executionEngineCtrl.runAllBelow;

// --- Python preview & File I/O ---------------------------------------------

async function refreshPython() {
  if (pythonPane.hidden || !backend.inTauri) return;
  try {
    setDoc(viewer, await backend.transpile(serializeDocument()));
  } catch (e) {
    setDoc(viewer, `# ${String(e).trim().replace(/\n/g, "\n# ")}`);
  }
}

function togglePython(): boolean {
  pythonPane.hidden = !pythonPane.hidden;
  void refreshPython();
  return true;
}

async function openFile(): Promise<boolean> {
  if (!requireTauri()) return true;
  const file = await backend.openFile();
  if (file) {
    logger.info("editor", `Opened file: ${file.path}`);
    const existing = tabs.find((t) => t.path === file.path);
    if (existing) {
      switchToTab(existing.id);
    } else {
      createNewTab({ path: file.path, content: file.contents, dirty: false });
    }
  }
  return true;
}

async function formatNotebookCells(): Promise<boolean> {
  if (!backend.inTauri) return false;
  const cur = activeTab();
  if (!cur || cur.kind !== "notebook") return false;
  const codeCells = cells.filter((c) => c.kind === "code");
  if (codeCells.length === 0) return false;
  const rawSources = codeCells.map((c) => c.view.state.doc.toString());
  try {
    const formattedSources = await backend.formatCells(rawSources);
    let changed = false;
    for (let i = 0; i < codeCells.length; i++) {
      const cell = codeCells[i];
      const oldText = rawSources[i];
      const newText = formattedSources[i];
      if (newText !== undefined && newText !== oldText) {
        cell.view.dispatch({
          changes: { from: 0, to: cell.view.state.doc.length, insert: newText },
        });
        changed = true;
      }
    }
    if (changed) {
      markDirty();
    }
    return changed;
  } catch (err) {
    logger.warn("editor", "formatNotebookCells failed", err);
    return false;
  }
}

function trimTrailingWhitespaceInNotebookCells(): boolean {
  let changed = false;
  for (const cell of cells) {
    if (cell.kind !== "code" && cell.kind !== "markdown" && cell.kind !== "deps") continue;
    const oldText = cell.view.state.doc.toString();
    const trimmed = oldText.replace(/[ \t]+$/gm, "");
    if (trimmed !== oldText) {
      cell.view.dispatch({
        changes: { from: 0, to: oldText.length, insert: trimmed },
      });
      changed = true;
    }
  }
  if (changed) {
    markDirty();
  }
  return changed;
}

async function saveFile(): Promise<boolean> {
  if (!requireTauri()) return true;
  if (activeTab()?.kind === "settings") {
    await saveSettingsScope();
    return true;
  }
  const cur = activeTab();
  if (!cur || cur.kind === "image" || cur.kind === "pdf") {
    return true;
  }
  if (cur && cur.kind === "notebook") {
    const shouldFormat = currentConfig ? currentConfig.format_on_save !== false : true;
    if (shouldFormat) {
      await formatNotebookCells();
    }
    const shouldTrimTrailing = currentConfig ? currentConfig.trim_trailing_whitespace !== false : true;
    if (shouldTrimTrailing) {
      trimTrailingWhitespaceInNotebookCells();
    }
  }
  let serialized = getActiveTabSerializedContent();
  if (cur.kind === "latex" || cur.kind === "text") {
    const shouldTrimTrailing = currentConfig ? currentConfig.trim_trailing_whitespace !== false : true;
    if (shouldTrimTrailing) {
      serialized = serialized.replace(/[ \t]+$/gm, "");
    }
  }
  const path = await backend.saveFile(serialized, currentPath);
  if (path) {
    logger.info("editor", `Saved file: ${path}`);
    currentPath = path;
    dirty = false;
    const cur = activeTab();
    if (cur) {
      cur.path = path;
      cur.content = serialized;
      cur.dirty = false;
      if (cur.kind === "csv") {
        csvEditor?.markSaved();
      } else if (cur.kind === "latex") {
        latexEditor?.markSaved(true);
      } else if (cur.kind === "text") {
        textEditor?.markSaved(true);
      } else {
        cur.savedOutputs = snapshotNotebookOutputs();
        void writeOutputsSidecarNow(path);
        if (cur.fileBoundInterpreter && cur.interpreterInfo?.path) {
          void backend.setFileInterpreter(path, cur.interpreterInfo.path).then((bound) => {
            if (bound) updateActiveInterpreterUI(bound, true);
          });
        }
      }
    }
    updateTitle();
    setStatus(`Saved ${path}`);
    void refreshFileTree();
    if (cur?.kind === "latex" && latexEditor?.shouldBuildOnSave()) {
      void latexEditor.triggerBuild(path);
    } else if (latexEditor && latexEditor.shouldBuildOnSave() && latexEditor.resolveTargetPath(null)) {
      void latexEditor.triggerBuild(null);
    }
  }
  return true;
}

// --- Boot ------------------------------------------------------------------

const wrap = (fn: () => Promise<boolean> | boolean) => () => (void fn(), true);

$("btn-sidebar").addEventListener("click", wrap(toggleSidebar));
$("btn-collapse-sidebar").addEventListener("click", wrap(toggleSidebar));
$("btn-add-to-workspace").addEventListener("click", (e) => {
  e.stopPropagation();
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const actions: MenuAction[] = [
    { label: "Add Folder to Workspace…", run: () => void addFoldersToWorkspace() },
    { label: "Add File to Workspace…", run: () => void addFilesToWorkspace() },
    { separator: true },
    { label: "New Project…", run: () => void createNewProject() },
    { label: "Open Project…", run: () => void openProjectDialog() },
    { label: "Save Workspace as Project…", run: () => void saveWorkspaceAsProject() },
  ];
  const restoreAction = buildRestoreExcludedMenuAction();
  if (restoreAction) {
    actions.push({ separator: true }, restoreAction);
  }
  openContextMenu(rect.left, rect.bottom + 4, actions);
});
$("btn-change-folder").addEventListener("click", () => void changeRootFolder());
$("btn-refresh-tree").addEventListener("click", () => void refreshFileTree());
$("btn-new-tab").addEventListener("click", () => createNewTab());
$("btn-split-right")?.addEventListener("click", () => {
  if (secondaryPaneCtrl.isOpen()) {
    secondaryPaneCtrl.close();
    return;
  }
  const cur = activeTab();
  if (cur && cur.kind !== "settings") {
    void secondaryPaneCtrl.openTab(cur, getActiveTabSerializedContent());
  } else {
    setStatus("Open a file tab first to split right");
  }
});
$("btn-empty-new-tab").addEventListener("click", () => createNewTab());
$("btn-empty-open-file").addEventListener("click", () => void openFile());
$("btn-run-all").addEventListener("click", wrap(runAllCells));
$("btn-reset").addEventListener("click", wrap(() => resetSession(false)));
function handleToggleCollapseAll() {
  const cur = activeTab();
  if (cur && (cur.kind === "settings" || cur.kind === "csv" || cur.kind === "latex" || cur.kind === "text")) return;
  const allCollapsed = cells.length > 0 && cells.every((c) => c.collapseMode === "collapsed");
  setAllCellsCollapseMode(allCollapsed ? "expanded" : "collapsed");
}

function handleReportView() {
  const cur = activeTab();
  if (cur && (cur.kind === "settings" || cur.kind === "csv" || cur.kind === "latex" || cur.kind === "text")) return;
  toggleReportView();
}

$("btn-variables").addEventListener("click", wrap(toggleVariablesDrawer));
$("btn-warnings").addEventListener("click", wrap(toggleWarningsDrawer));
$("tab-drawer-variables").addEventListener("click", () => setDrawerTab("variables"));
$("tab-drawer-warnings").addEventListener("click", () => setDrawerTab("warnings"));
$("tab-drawer-constants").addEventListener("click", () => setDrawerTab("constants"));
$("btn-drawer-reset-constants")?.addEventListener("click", () => {
  applyConstantOverridesEverywhere({}, true);
  setStatus("Reset all physical constants to defaults");
});
$("btn-drawer-constants-settings")?.addEventListener("click", () => {
  openSettingsTab(rootDir ? "workspace" : "global");
});
$("btn-close-variables").addEventListener("click", wrap(closeDrawer));
$("btn-interpreter").addEventListener("click", wrap(openPythonDialog));
$("btn-python").addEventListener("click", wrap(togglePython));
$("btn-snapshots")?.addEventListener("click", () => void snapshotsModalCtrl.openSnapshotsModal());
$("btn-ai-chat").addEventListener("click", wrap(() => toggleAiChatPane()));

backend.onMenuOpenSettings(() => {
  openSettingsTab();
});

backend.onMenuOpenRecentFolder((folderPath) => {
  void openWorkspaceFolder(folderPath);
});

backend.onMenuOpenRecentProject((projectPath) => {
  void openProjectFile(projectPath);
});

backend.onMenuAction((actionId) => {
  if (actionId === "menu_new_tab") {
    createNewTab();
  } else if (actionId === "menu_open_file") {
    void openFile();
  } else if (actionId === "menu_open_folder") {
    void changeRootFolder();
  } else if (actionId === "menu_clear_recent_folders") {
    clearRecentFolders();
    setStatus("Cleared recently opened folders");
  } else if (actionId === "menu_new_project") {
    void createNewProject();
  } else if (actionId === "menu_open_project") {
    void openProjectDialog();
  } else if (actionId === "menu_save_project") {
    void saveWorkspaceAsProject();
  } else if (actionId === "menu_clear_recent_projects") {
    clearRecentProjects();
    setStatus("Cleared recent projects");
  } else if (actionId === "menu_save") {
    void saveFile();
  } else if (actionId === "menu_export_html") {
    openExportHtmlDialog();
  } else if (actionId === "menu_close_tab") {
    closeTab(activeTabId);
  } else if (actionId === "menu_toggle_collapse_all") {
    handleToggleCollapseAll();
  } else if (actionId === "menu_report_view") {
    handleReportView();
  } else if (actionId === "menu_variables") {
    toggleVariablesDrawer();
  } else if (actionId === "menu_warnings") {
    toggleWarningsDrawer();
  } else if (actionId === "menu_constants") {
    openDrawerTab("constants");
  } else if (actionId === "menu_python_code") {
    togglePython();
  } else if (actionId === "menu_toggle_sidebar") {
    toggleSidebar();
  } else if (actionId === "menu_run_cell") {
    const target = getFocusedOrActiveCell();
    if (target) void runSingleCell(target, false);
  } else if (actionId === "menu_run_all") {
    void runAllCells();
  } else if (actionId === "menu_debug_cell") {
    debugActiveCell();
  } else if (actionId === "menu_reset_session") {
    void resetSession(false);
  } else if (actionId === "menu_format_document") {
    void formatNotebookCells().then((changed) => {
      if (changed) setStatus("Formatted notebook cells");
    });
  } else if (
    actionId === "menu_latex_toggle_wrap" ||
    actionId === "menu_latex_toggle_spellcheck" ||
    actionId === "menu_latex_jump_to_pdf" ||
    actionId === "menu_latex_clean" ||
    actionId === "menu_latex_proofread"
  ) {
    if (activeTab()?.kind !== "latex") {
      setStatus("Open a LaTeX (.tex) file first");
      return;
    }
    const ed = getLatexEditor();
    if (actionId === "menu_latex_toggle_wrap") ed.toggleWordWrap();
    else if (actionId === "menu_latex_toggle_spellcheck") ed.toggleSpellcheck();
    else if (actionId === "menu_latex_jump_to_pdf") void ed.jumpToPdf();
    else if (actionId === "menu_latex_clean") void ed.cleanAuxiliaryFiles();
    else if (actionId === "menu_latex_proofread") void ed.proofread();
  }
});

window.addEventListener("keydown", (e) => {
  if (document.activeElement?.hasAttribute("data-kb-recording")) {
    return;
  }
  if (executionEngineCtrl.getActiveDebugSession()) {
    if (matchesKeybinding(e, getKeybinding("debug_step_over"))) {
      e.preventDefault();
      void handleDebugAction("step_over");
      return;
    }
    if (matchesKeybinding(e, getKeybinding("debug_step_into"))) {
      e.preventDefault();
      void handleDebugAction("step_into");
      return;
    }
    if (matchesKeybinding(e, getKeybinding("debug_step_out"))) {
      e.preventDefault();
      void handleDebugAction("step_out");
      return;
    }
    if (matchesKeybinding(e, getKeybinding("debug_continue"))) {
      e.preventDefault();
      void handleDebugAction("continue");
      return;
    }
    if (e.key === "Escape" || (e.key === "F5" && e.shiftKey)) {
      e.preventDefault();
      void handleDebugAction("stop");
      return;
    }
  }

  if (matchesKeybinding(e, getKeybinding("voice_ptt"))) {
    e.preventDefault();
    if (!e.repeat) {
      void startVoicePushToTalk(true);
    }
    return;
  }

  const inCodeMirror = Boolean(document.activeElement?.closest(".cm-editor"));

  if (matchesKeybinding(e, getKeybinding("open_settings"))) {
    e.preventDefault();
    openSettingsTab();
  } else if (matchesKeybinding(e, getKeybinding("find"))) {
    e.preventDefault();
    openGlobalFindBar(false);
  } else if (
    matchesKeybinding(e, getKeybinding("find_and_replace")) ||
    ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && e.altKey)
  ) {
    e.preventDefault();
    openGlobalFindBar(true);
  } else if (matchesKeybinding(e, getKeybinding("format_notebook"))) {
    e.preventDefault();
    void formatNotebookCells().then((changed) => {
      if (changed) setStatus("Formatted notebook cells");
    });
  } else if (matchesKeybinding(e, getKeybinding("save_file")) && activeTab()?.kind === "settings") {
    e.preventDefault();
    void saveSettingsScope();
  } else if (matchesKeybinding(e, getKeybinding("save_file")) && (activeTab()?.kind === "csv" || activeTab()?.kind === "latex" || activeTab()?.kind === "text")) {
    e.preventDefault();
    void saveFile();
  } else if (!inCodeMirror) {
    if (matchesKeybinding(e, getKeybinding("save_file"))) {
      e.preventDefault();
      void saveFile();
    } else if (matchesKeybinding(e, getKeybinding("new_file"))) {
      e.preventDefault();
      createNewTab();
    } else if (matchesKeybinding(e, getKeybinding("open_file"))) {
      e.preventDefault();
      void openFile();
    } else if (matchesKeybinding(e, getKeybinding("open_folder"))) {
      e.preventDefault();
      void changeRootFolder();
    } else if (matchesKeybinding(e, getKeybinding("close_tab"))) {
      e.preventDefault();
      closeTab(activeTabId);
    } else if (matchesKeybinding(e, getKeybinding("run_all_cells"))) {
      e.preventDefault();
      void runAllCells();
    } else if (matchesKeybinding(e, getKeybinding("toggle_warnings"))) {
      e.preventDefault();
      toggleWarningsDrawer();
    } else if (matchesKeybinding(e, getKeybinding("toggle_variables"))) {
      e.preventDefault();
      toggleVariablesDrawer();
    } else if (matchesKeybinding(e, getKeybinding("toggle_sidebar"))) {
      e.preventDefault();
      toggleSidebar();
    } else if (matchesKeybinding(e, getKeybinding("toggle_python_preview"))) {
      e.preventDefault();
      togglePython();
    } else if (matchesKeybinding(e, getKeybinding("toggle_ai_chat"))) {
      e.preventDefault();
      toggleAiChatPane();
    } else if (matchesKeybinding(e, getKeybinding("open_matrix_builder"))) {
      e.preventDefault();
      openMatrixDialog();
    } else if (matchesKeybinding(e, getKeybinding("export_html"))) {
      e.preventDefault();
      openExportHtmlDialog();
    } else if (matchesKeybinding(e, getKeybinding("debug_cell"))) {
      e.preventDefault();
      debugActiveCell();
    }
  }
});

const refactorOutlineCtrl = createRefactorAndOutlineController({
  getCells: () => cells,
  getSessionRuntimeExports: () => sessionRuntimeExports,
  getActiveTab: activeTab,
  getLatexEditor: () => latexEditor,
  scanExportsInCells,
  setStatus,
  markDirty,
  markCellAndBelowStale: (c) => markCellAndBelowStale(c),
  renderSessionExports,
  scanVariableDescriptionsInCells,
  setCellCollapseMode: (c, m, p) => setCellCollapseMode(c, m, p),
  updateCellCollapseUI: (c) => updateCellCollapseUI(c),
  openContextMenu,
  moveCell,
  deleteCell,
  createCellCard,
  renumberCells,
  runSingleCell,
  runAllAbove,
  runAllBelow,
  applyCellKindUI,
  attachDialogLightDismiss,
});
const openRefactorDialog = refactorOutlineCtrl.openRefactorDialog;
const openVarDescriptionDialog = refactorOutlineCtrl.openVarDescriptionDialog;
const getHoverInfoForVar = refactorOutlineCtrl.getHoverInfoForVar;
const goToVariableDefinition = refactorOutlineCtrl.goToVariableDefinition;
const renderOutline = refactorOutlineCtrl.renderOutline;

const globalFindBarCtrl = createGlobalFindBarController({
  getCells: () => cells,
  getActiveTab: activeTab,
  getLatexEditor: () => latexEditor,
  getTextEditor: () => textEditor,
  applyCellKindUI,
  setCellCollapseMode,
  markDirty,
  setStatus,
});
const openGlobalFindBar = globalFindBarCtrl.open;

function rememberPlotDir(savedPath: string): void {
  const savedDir = savedPath.replace(/[\\/][^\\/]+$/, "");
  if (savedDir && savedDir !== savedPath) {
    try {
      localStorage.setItem("physpy_last_plot_dir", savedDir);
    } catch {
      // Ignore localStorage errors
    }
  }
}

function getPlotDefaultPath(
  cell: CellState,
  cellIdx: number,
  plotIdx: number,
  totalPlots: number,
  ext: string,
): string {
  let lastPlotDir = "";
  try {
    lastPlotDir = localStorage.getItem("physpy_last_plot_dir") ?? "";
  } catch {
    // Ignore localStorage errors
  }
  const baseDir =
    lastPlotDir || (currentPath ? currentPath.replace(/[\\/][^\\/]+$/, "") : (rootDir ?? ""));
  const stem =
    (cell.title || `cell-${cellIdx + 1}`)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "") || `plot_${cellIdx + 1}`;
  const fileName = totalPlots > 1 ? `${stem}_${plotIdx + 1}.${ext}` : `${stem}.${ext}`;
  return baseDir ? `${baseDir.replace(/[\\/]+$/, "")}/${fileName}` : fileName;
}

function markCellAndBelowStale(editedCell: CellState): void {
  if (editedCell.kind !== "code") return;
  const startIdx = cells.indexOf(editedCell);
  if (startIdx === -1) return;
  let changed = false;
  for (let i = startIdx; i < cells.length; i++) {
    const c = cells[i];
    if (c.kind !== "code") continue;
    const hasOut =
      c.lastFullStdout.length > 0 ||
      c.lastStderr.length > 0 ||
      c.lastPlots.length > 0 ||
      c.lastTables.length > 0 ||
      c.lastLatex !== null ||
      Object.keys(c.lastExported).length > 0;
    if (hasOut && !c.outputStale) {
      c.outputStale = true;
      c.outputWrap.classList.add("is-stale");
      c.staleBadgeEl.hidden = false;
      changed = true;
    }
  }
  if (changed) {
    renumberCells();
  }
}

// --- Pinned Plots Gallery, Lightbox & Plot REPL -----------------------------

const plotGalleryCtrl = createPlotGalleryController({
  getCells: () => cells,
  setStatus,
  requireTauri,
  rememberPlotDir,
  getPlotDefaultPath,
  serializeDocument,
  scheduleWriteOutputsSidecar,
  saveActiveTabSnapshot,
  scanVariableDescriptionsInCells,
});
const pinPlotItem = plotGalleryCtrl.pinPlotItem;
const openPlotLightbox = plotGalleryCtrl.openPlotLightbox;

// --- Right-side AI Chat Sidebar --------------------------------------------

const aiChatPanelCtrl = createAiChatPanelController({
  getCells: () => cells,
  getTabs: () => tabs,
  getActiveTabId: () => activeTabId,
  getRootDir: () => rootDir,
  getWorkspaceRoots: () => workspaceRoots,
  getExcludedWorkspacePaths: () => excludedWorkspacePaths,
  getActiveConfig: () => currentConfig,
  getSessionRuntimeExports: () => sessionRuntimeExports,
  getActiveAiProvider: () => (currentConfig?.ai_provider || cfgAiProviderSelect.value || "gemini").toLowerCase(),
  getActiveAiSystemPrompt: () => getActiveAiSystemPromptWithAgents(),
  getActiveTabSerializedContent,
  getCsvEditor,
  getLatexEditor,
  getTextEditor,
  loadDocumentIntoCells,
  createCellCard,
  renderTabsBar,
  isSupportedFilePath,
  requireTauri,
  setDirty: (val) => { dirty = val; },
  updateTitle,
  markDirty,
  setStatus,
  refreshFileTree,
  transcribePromptDictation: (...args) => transcribePromptDictation(...args),
  getVoiceSttModeSummary: () => getVoiceSttModeSummary(),
});
const toggleAiChatPane = aiChatPanelCtrl.toggle;
aiChatPanelCtrlRef = aiChatPanelCtrl;

// --- Image File Preview Tab (#image-view) ----------------------------------

const imagePreviewCtrl = createImagePreviewController({
  imageViewEl,
  getRootDir: () => rootDir,
  mimeForPath,
  toWorkspaceRelativeIfPossible,
  setStatus,
});
const loadImagePreviewTab = imagePreviewCtrl.load;

async function initializeAppStartup() {
  logger.installGlobalErrorHandlers();
  logger.info("app", `Frontend startup (minLevel=${logger.getMinLevel()})`);
  const cfg = await applyHierarchicalConfig(null, true);
  if (!backend.inTauri) {
    try {
      const savedConstRaw = localStorage.getItem(CONSTANTS_STORAGE_KEY);
      if (savedConstRaw) {
        const parsed = JSON.parse(savedConstRaw);
        if (parsed && typeof parsed === "object") {
          applyConstantOverridesEverywhere(parsed as Record<string, number>, false);
        }
      }
    } catch {
      // ignore invalid stored constants
    }
  }
  const startupMode = cfg?.startup_mode || "restore";

  let restoredAny = false;

  if (startupMode === "restore") {
    try {
      const raw = localStorage.getItem("physpy_session");
      if (raw) {
        const session = JSON.parse(raw);
        if (Array.isArray(session.workspaceRoots)) {
          workspaceRoots = normalizeWorkspaceRoots(session.workspaceRoots, null);
          hasCustomWorkspaceState = true;
          syncRootDirFromWorkspace();
        } else if (session.rootDir && typeof session.rootDir === "string") {
          workspaceRoots = [{ path: session.rootDir, kind: "folder" }];
          hasCustomWorkspaceState = true;
          syncRootDirFromWorkspace();
        }
        if (Array.isArray(session.excludedWorkspacePaths)) {
          excludedWorkspacePaths = normalizeExcludedPaths(session.excludedWorkspacePaths);
        }
        if (typeof session.activeProjectPath === "string" && session.activeProjectPath.trim()) {
          activeProjectPath = session.activeProjectPath.trim();
        }
        if (Array.isArray(session.fileTabs) && session.fileTabs.length > 0) {
          for (const filePath of session.fileTabs) {
            try {
              const contents = isImagePath(filePath) || isPdfPath(filePath) ? "" : await backend.readFileByPath(filePath);
              createNewTab({ path: filePath, content: contents, dirty: false });
              restoredAny = true;
            } catch {
              // File might have been moved or deleted
            }
          }
          if (session.activePath && typeof session.activePath === "string") {
            const found = tabs.find((t) => t.path === session.activePath);
            if (found) {
              switchToTab(found.id);
            }
          }
        }
      }
    } catch {
      // Ignore session restore error
    }
  } else if (startupMode === "file" && cfg?.startup_file) {
    try {
      const contents = await backend.readFileByPath(cfg.startup_file);
      createNewTab({ path: cfg.startup_file, content: contents, dirty: false });
      restoredAny = true;
    } catch (e) {
      setStatus(`Could not open startup file ${cfg.startup_file}: ${String(e)}`);
    }
  } else if (startupMode === "demo") {
    createNewTab({ path: null, content: demo, dirty: false });
    tabs[0].untitledName = "demo.ppy";
    restoredAny = true;
  }

  // Fallback: if empty mode, or nothing was restored/found
  if (!restoredAny) {
    if (startupMode === "empty") {
      createNewTab({ path: null, content: "# %% Cell 1\n", dirty: false });
    } else {
      createNewTab({ path: null, content: demo, dirty: false });
      tabs[0].untitledName = "demo.ppy";
    }
  }

  updateTitle();
  await refreshFileTree();
  setStatus(backend.inTauri ? "Ready — Shift+Enter or Cmd+Enter runs a cell" : "Browser mode: editing only");
  if (cells[0] && cells[0].collapseMode === "expanded") {
    cells[0].view.focus();
  }
}

// --- Voice Push-to-Talk (AP-11) ---------------------------------------------

const voicePttCtrl = createVoicePttController({
  getCells: () => cells,
  getLastFocusedCell: () => lastFocusedCell,
  getFocusedOrActiveCell,
  getActiveTab: activeTab,
  getCurrentConfig: () => currentConfig,
  getSessionRuntimeExports: () => sessionRuntimeExports,
  getRootDir: () => rootDir,
  getActiveAiProvider: () => (currentConfig?.ai_provider || cfgAiProviderSelect.value || "gemini").toLowerCase(),
  getActiveAiSystemPrompt: () => getActiveAiSystemPromptWithAgents(),
  openSettingsTab,
  serializeDocument,
  createCellCard,
  renumberCells,
  renderOutline,
  renderSessionExports,
  runSingleCell,
  markDirty,
  setStatus,
});
const getVoiceSttModeSummary = voicePttCtrl.getVoiceSttModeSummary;
const transcribePromptDictation = voicePttCtrl.transcribePromptDictation;
const startVoicePushToTalk = voicePttCtrl.startVoicePushToTalk;

const snapshotsModalCtrl = createSnapshotsModalController({
  getWorkspaceRoots: () => workspaceRoots,
  getActiveProjectPath: () => activeProjectPath,
  getOpenTabPaths: () =>
    tabs
      .map((t) => t.path)
      .filter((p): p is string => typeof p === "string" && p.trim().length > 0),
  getActiveTabPath: () => currentPath,
  setStatus,
  openProjectFile,
  openCloudSettings: () => openSettingsTab("global"),
  onAfterRestore: async () => {
    await refreshFileTree();
    const curId = activeTabId;
    for (const tab of tabs) {
      if (!tab.path || tab.kind === "settings" || tab.kind === "image" || tab.kind === "pdf") {
        continue;
      }
      try {
        const refreshed = await backend.readFileByPath(tab.path);
        tab.content = refreshed;
        tab.dirty = false;
        if (tab.path === currentPath) {
          dirty = false;
        }
      } catch {
        // File might not exist or be unreadable after restore
      }
    }
    renderTabsBar();
    const cur = tabs.find((t) => t.id === curId);
    if (cur) {
      updateActiveTabId(0);
      switchToTab(cur.id);
    }
  },
});

window.addEventListener("beforeunload", () => {
  pdfViewer?.saveCurrentPosition();
});

function refreshKeybindingHintsInDom(): void {
  document.querySelectorAll<HTMLElement>("kbd[data-kb]").forEach((kbd) => {
    const actionId = kbd.dataset.kb as KeybindingActionId | undefined;
    if (!actionId) return;
    const badge = formatKeybindingBadge(getKeybinding(actionId));
    kbd.textContent = badge;
    kbd.hidden = !badge;
  });
  document.querySelectorAll<HTMLElement>("[data-kb-title-action]").forEach((el) => {
    const actionId = el.dataset.kbTitleAction as KeybindingActionId | undefined;
    const prefix = el.dataset.kbTitlePrefix;
    if (!actionId || !prefix) return;
    const label = formatKeybindingLabel(getKeybinding(actionId));
    if (actionId === "run_cell") {
      const advLabel = formatKeybindingLabel(getKeybinding("run_cell_and_advance"));
      const parts = [label, advLabel].filter(Boolean);
      el.title = parts.length > 0 ? `${prefix} (${parts.join(" or ")})` : prefix;
    } else {
      el.title = label ? `${prefix} (${label})` : prefix;
    }
  });
  document.querySelectorAll<HTMLElement>("[data-kb-text-action]").forEach((el) => {
    const actionId = el.dataset.kbTextAction as KeybindingActionId | undefined;
    const prefix = el.dataset.kbTextPrefix;
    if (!actionId || !prefix) return;
    const badge = formatKeybindingBadge(getKeybinding(actionId));
    el.textContent = badge ? `${prefix} (${badge})` : prefix;
  });
}

subscribeKeybindings(() => {
  for (const c of cells) {
    reconfigureEditorKeybindings(c.view);
  }
  refreshKeybindingHintsInDom();
});

if (!backend.inTauri) {
  setKeybindingOverrides(loadKeybindingsFromStorage());
}
refreshKeybindingHintsInDom();

void initializeAppStartup();
