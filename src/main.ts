import katex from "katex";
import "katex/dist/katex.min.css";
(window as any).katex = katex;
import "./styles.css";
import { EditorView } from "@codemirror/view";
import demo from "../examples/demo.ppy?raw";
import * as backend from "./backend";
import {
  clearFindHighlights,
  createEditor,
  createViewer,
  reconfigureEditorCodeMode,
  reconfigureEditorIndent,
  setDebugLine,
  setDoc,
  setFindHighlights,
  setGlobalIndentConfig,
  type VariableHoverInfo,
} from "./editor/setup";
import {
  PHYSICAL_CONSTANTS,
  getConstantOverrides,
  getEffectiveConstant,
  replaceSymbolsInIdent,
  setConstantOverrides,
  varNameToLatex,
} from "./editor/symbols";
import { refreshMathSymbolsEffect } from "./editor/mathSymbols";
import { type ConstLocation, setNotebookExportedConsts } from "./editor/constLint";
import { convertIpynbToPpy } from "./ipynbImport";
import { renderMarkdownWithLatex, renderStdoutWithLatexHtml } from "./markdownLatex";
import { type CsvDelimiter, CsvEditorController, type CsvViewMode } from "./csvEditor";
import { LatexEditorController } from "./latexEditor";
import { PdfViewerController } from "./pdfViewer";
import { pathsMatch } from "./synctexUtils";
import {
  extractVariableDescriptions,
  updateVariableDescriptionInSource,
} from "./variableDescriptions";
import { getBasename, getParentDir, remapPathPrefix, toRelativePath } from "./pathUtils";
import {
  type WorkspaceRoot,
  addExcludedPath,
  addWorkspaceRoot,
  getPrimaryRootDir,
  getWorkspaceRootDisplayName,
  isPathExcluded,
  normalizeExcludedPaths,
  normalizeWorkspaceRoots,
  pathBasename,
  removeExcludedPath,
  removeWorkspaceRoot,
  renameWorkspaceRoot,
  resolveRelativeCopyBase,
} from "./workspaceRoots";
import {
  ensureProjectFileExtension,
  getProjectDisplayName,
  isProjectFilePath,
  parseProjectFile,
  serializeProjectFile,
} from "./projectFile";
import { formatWarningLocationLabel } from "./warningUtils";
import {
  type AiChatContextFile,
  type AttachedFileDescriptor,
  collectWorkspaceTextFiles,
  computeLineDiffSummary,
  isAttachableTextPath,
  resolveAttachedFileTarget,
  splitAiChatSegments,
} from "./aiChatContext";
import {
  generateStaticNotebookHtml,
  type CodeExportVisibility,
} from "./htmlExport";
import {
  callCloudAiAssist,
  callCloudAiChat,
  deletePublishedReport,
  getCloudAccountStatus,
  getCurrentCloudUser,
  listMyPublishedReports,
  onCloudAuthChange,
  publishHtmlReport,
  signInCloud,
  signOutCloud,
  signUpCloud,
  type VoiceTargetCell,
} from "./firebaseCloud";
import {
  MAX_PTT_DURATION_MS,
  PushToTalkRecorder,
  describeVoiceSttMode,
  extractNotebookDictionary,
  transcribeAndRefineVoice,
  transcribeAudioToText,
  type VoiceSttEngine,
} from "./voicePtt";
import {
  findVariableAtOffset,
  findVariableDefinition,
  findVariableOccurrences,
  getExportedNamesInCell,
  validateVariableName,
} from "./refactor";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type CellKind = "code" | "markdown" | "media" | "deps";
type CellCollapseMode = "expanded" | "output-only" | "collapsed";

export interface CellState {
  id: number;
  kind: CellKind;
  title: string;
  collapseMode: CellCollapseMode;
  view: EditorView;
  el: HTMLElement;
  btnCollapse: HTMLButtonElement;
  collapseSummaryEl: HTMLSpanElement;
  badgeEl: HTMLSpanElement;
  kindSelect: HTMLSelectElement;
  titleInput: HTMLInputElement;
  editorHost: HTMLDivElement;
  mdPreviewEl: HTMLDivElement;
  mdEditing: boolean;
  mediaWrap: HTMLDivElement;
  mediaInput: HTMLInputElement;
  mediaViewer: HTMLDivElement;
  mediaPath: string;
  mediaBlobUrl: string | null;
  pdfTall: boolean;
  depsWrap: HTMLDivElement;
  depsVenvBadge: HTMLSpanElement;
  depsLogPre: HTMLPreElement;
  venvPath: string;
  depsInstalling: boolean;
  btnRun: HTMLButtonElement;
  btnDebug: HTMLButtonElement;
  debugBar: HTMLDivElement;
  debugLineNumEl: HTMLElement;
  debugFilenameEl: HTMLElement;
  debugLocalsEl: HTMLDivElement;
  btnAi: HTMLButtonElement;
  aiWrap: HTMLDivElement;
  aiPromptInput: HTMLTextAreaElement;
  aiOpen: boolean;
  outputWrap: HTMLDivElement;
  staleBadgeEl: HTMLSpanElement;
  btnCopyOutput: HTMLButtonElement;
  tableModeGroup: HTMLDivElement;
  btnTableView: HTMLButtonElement;
  btnTextView: HTMLButtonElement;
  outputPre: HTMLPreElement;
  tablesWrap: HTMLDivElement;
  plotsWrap: HTMLDivElement;
  exportedBar: HTMLDivElement;
  latexWrap: HTMLDivElement;
  lastTables: backend.TableOutput[];
  lastFullStdout: string;
  lastNonTableStdout: string;
  lastStderr: string;
  lastExported: Record<string, string>;
  lastPlots: string[];
  lastPlotMeta?: backend.PlotMeta[];
  lastLatex: string | null;
  tableViewMode: "table" | "text";
  runCount: number | null;
  outputStale: boolean;
}

interface SavedCellOutput {
  runCount: number | null;
  outputStale?: boolean;
  exported: Record<string, string>;
  stdout: string;
  nonTableStdout: string;
  stderr: string;
  tables: backend.TableOutput[];
  plots: string[];
  plotMeta?: backend.PlotMeta[];
  latex: string | null;
  tableViewMode: "table" | "text";
}

interface NotebookOutputsFile {
  version: 1;
  execCounter: number;
  allExports: Record<string, string>;
  cells: (SavedCellOutput | null)[];
}

type TabKind = "notebook" | "settings" | "csv" | "latex" | "image" | "pdf";

interface TabDoc {
  id: number;
  kind?: TabKind;
  path: string | null;
  untitledName: string;
  content: string;
  dirty: boolean;
  interpreterInfo?: backend.PythonInterpreterInfo | null;
  fileBoundInterpreter?: boolean;
  collapsedCells?: CellCollapseMode[];
  savedOutputs?: NotebookOutputsFile | null;
  csvMode?: CsvViewMode;
  csvDelimiter?: CsvDelimiter;
  csvHasHeader?: boolean;
}

function isCsvPath(path: string | null | undefined): boolean {
  return !!path && /\.(csv|tsv)$/i.test(path.trim());
}

function isLatexPath(path: string | null | undefined): boolean {
  return !!path && /\.(tex|bib|sty|cls)$/i.test(path.trim());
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
  if (isImagePath(path)) return "image";
  if (isPdfPath(path)) return "pdf";
  return "notebook";
}

let nextCellId = 1;
let nextTabId = 1;
let untitledCounter = 1;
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
const expandedDirs = new Set<string>();
let activeSettingsScope: "global" | "workspace" = "global";

const notebookEl = $<HTMLDivElement>("notebook");
const emptyWorkspaceEl = $<HTMLDivElement>("empty-workspace");
const settingsViewEl = $<HTMLDivElement>("settings-view");
const csvViewEl = $<HTMLDivElement>("csv-view");
const latexViewEl = $<HTMLDivElement>("latex-view");
const imageViewEl = $<HTMLDivElement>("image-view");
const pdfViewEl = $<HTMLDivElement>("pdf-view");
let csvEditor: CsvEditorController | null = null;
let latexEditor: LatexEditorController | null = null;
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
    });
  }
  return latexEditor;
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

function getActiveTabSerializedContent(): string {
  const cur = activeTab();
  if (cur?.kind === "csv") {
    return csvEditor ? csvEditor.getText() : cur.content;
  }
  if (cur?.kind === "latex") {
    return latexEditor ? latexEditor.serialize() : cur.content;
  }
  if (cur?.kind === "image" || cur?.kind === "pdf") {
    return "";
  }
  return serializeDocument();
}
const btnCfgScopeGlobal = $<HTMLButtonElement>("btn-cfg-scope-global");
const btnCfgScopeWorkspace = $<HTMLButtonElement>("btn-cfg-scope-workspace");
const cfgFilePathEl = $<HTMLElement>("cfg-file-path");
const cfgFileBadgeEl = $<HTMLSpanElement>("cfg-file-badge");
const cfgFontFamilyInput = $<HTMLInputElement>("cfg-font-family");
const cfgFontSizeInput = $<HTMLInputElement>("cfg-font-size");
const cfgMatrixFontSizeInput = $<HTMLInputElement>("cfg-matrix-font-size");
const cfgLineNumbersInput = $<HTMLInputElement>("cfg-line-numbers");
const cfgFormatOnSaveInput = $<HTMLInputElement>("cfg-format-on-save");
const cfgTrimTrailingWhitespaceInput = $<HTMLInputElement>("cfg-trim-trailing-whitespace");
const cfgHideUnsupportedFilesInput = $<HTMLInputElement>("cfg-hide-unsupported-files");
const cfgIndentTypeSelect = $<HTMLSelectElement>("cfg-indent-type");
const cfgTabSizeInput = $<HTMLInputElement>("cfg-tab-size");
const cfgTabSizeRow = $<HTMLDivElement>("cfg-tab-size-row");
const cfgPythonPathInput = $<HTMLInputElement>("cfg-python-path");
const cfgStartupDirInput = $<HTMLInputElement>("cfg-startup-dir");
const cfgStartupModeSelect = $<HTMLSelectElement>("cfg-startup-mode");
const cfgStartupFileInput = $<HTMLInputElement>("cfg-startup-file");
const cfgStartupFileRow = $<HTMLDivElement>("cfg-startup-file-row");
const cfgAutoSaveSelect = $<HTMLSelectElement>("cfg-auto-save");
const cfgAutoSaveDelayInput = $<HTMLInputElement>("cfg-auto-save-delay");
const cfgAutoSaveDelayRow = $<HTMLDivElement>("cfg-auto-save-delay-row");
const cfgAiProviderSelect = $<HTMLSelectElement>("cfg-ai-provider");
const cfgAiCloudPanel = $<HTMLDivElement>("cfg-ai-cloud-panel");
const cfgCloudSignedOut = $<HTMLDivElement>("cfg-cloud-signed-out");
const cfgCloudSignedIn = $<HTMLDivElement>("cfg-cloud-signed-in");
const cfgCloudEmailInput = $<HTMLInputElement>("cfg-cloud-email");
const cfgCloudPasswordInput = $<HTMLInputElement>("cfg-cloud-password");
const cfgCloudAuthError = $<HTMLParagraphElement>("cfg-cloud-auth-error");
const btnCfgCloudSignin = $<HTMLButtonElement>("btn-cfg-cloud-signin");
const btnCfgCloudSignup = $<HTMLButtonElement>("btn-cfg-cloud-signup");
const cfgCloudUserInfo = $<HTMLSpanElement>("cfg-cloud-user-info");
const btnCfgCloudSignout = $<HTMLButtonElement>("btn-cfg-cloud-signout");
const cfgAiLocalModelRow = $<HTMLDivElement>("cfg-ai-local-model-row");
const cfgAiApiKeyRow = $<HTMLDivElement>("cfg-ai-api-key-row");
const cfgAiModelSelect = $<HTMLSelectElement>("cfg-ai-model-select");
const cfgAiModelInput = $<HTMLInputElement>("cfg-ai-model");
const btnCfgAiRefreshModels = $<HTMLButtonElement>("btn-cfg-ai-refresh-models");
const cfgAiModelsStatus = $<HTMLSpanElement>("cfg-ai-models-status");
const cfgAiApiKeyInput = $<HTMLInputElement>("cfg-ai-api-key");
const btnCfgAiToggleKey = $<HTMLButtonElement>("btn-cfg-ai-toggle-key");
const cfgAiSystemPromptInput = $<HTMLInputElement>("cfg-ai-system-prompt");
const cfgVoiceSttEngineSelect = $<HTMLSelectElement>("cfg-voice-stt-engine");
const cfgVoiceCloudFallbackCheck = $<HTMLInputElement>("cfg-voice-cloud-fallback");
const cfgVoiceWhisperModelInput = $<HTMLInputElement>("cfg-voice-whisper-model");
const btnCfgVoiceCheckStt = $<HTMLButtonElement>("btn-cfg-voice-check-stt");
const cfgVoiceWhisperSizeSelect = $<HTMLSelectElement>("cfg-voice-whisper-size");
const btnCfgVoiceInstallStt = $<HTMLButtonElement>("btn-cfg-voice-install-stt");
const cfgVoiceSttStatusEl = $<HTMLSpanElement>("cfg-voice-stt-status");
const btnVoicePtt = $<HTMLButtonElement>("btn-voice-ptt");
const voicePttBar = $<HTMLDivElement>("voice-ptt-bar");
const voicePttIndicator = $<HTMLSpanElement>("voice-ptt-indicator");
const voicePttStatusText = $<HTMLSpanElement>("voice-ptt-status-text");
const voicePttMeta = $<HTMLSpanElement>("voice-ptt-meta");
const btnVoiceClose = $<HTMLButtonElement>("btn-voice-close");
const voicePttPreviewRow = $<HTMLDivElement>("voice-ptt-preview-row");
const voicePttPrompt = $<HTMLTextAreaElement>("voice-ptt-prompt");
const btnVoiceTargetNew = $<HTMLButtonElement>("btn-voice-target-new");
const btnVoiceTargetCurrent = $<HTMLButtonElement>("btn-voice-target-current");
const voicePttContextCheck = $<HTMLInputElement>("voice-ptt-context");
const btnVoiceRun = $<HTMLButtonElement>("btn-voice-run");
const cfgConstantsFilterInput = $<HTMLInputElement>("cfg-constants-filter");
const cfgConstantsListEl = $<HTMLDivElement>("cfg-constants-list");
const btnCfgResetAllConstants = $<HTMLButtonElement>("btn-cfg-reset-all-constants");
const cfgRawYamlInput = $<HTMLTextAreaElement>("cfg-raw-yaml");

const DEFAULT_AI_MODEL = "gemini-3.8-flash";
let fetchedAiModels: backend.GeminiModelInfo[] = [];
const tabsListEl = $<HTMLDivElement>("tabs-list");
const sidebarEl = $<HTMLElement>("sidebar");
const fileTreeEl = $<HTMLDivElement>("file-tree");
const sidebarRootNameEl = $<HTMLSpanElement>("sidebar-root-name");
const status = $<HTMLSpanElement>("status");
const pythonPane = $<HTMLDivElement>("python-pane");
const variablesDrawerEl = $<HTMLElement>("variables-drawer");
const variablesTbodyEl = $<HTMLTableSectionElement>("variables-tbody");
const varsSortNameEl = $<HTMLTableCellElement>("vars-sort-name");
const varsSortDefinedEl = $<HTMLTableCellElement>("vars-sort-defined");
const varInspectDialog = $<HTMLDialogElement>("var-inspect-dialog");
const varInspectNameEl = $<HTMLSpanElement>("var-inspect-name");
const varInspectTypeEl = $<HTMLSpanElement>("var-inspect-type");
const varInspectPreEl = $<HTMLPreElement>("var-inspect-pre");
const btnVarInspectCopy = $<HTMLButtonElement>("btn-var-inspect-copy");
const btnVarInspectClose = $<HTMLButtonElement>("btn-var-inspect-close");
const variablesCountEl = $<HTMLSpanElement>("variables-count");
const btnVariablesEl = $<HTMLButtonElement>("btn-variables");
const btnWarningsEl = $<HTMLButtonElement>("btn-warnings");
const warningsCountEl = $<HTMLSpanElement>("warnings-count");
const tabDrawerVariablesEl = $<HTMLButtonElement>("tab-drawer-variables");
const tabDrawerWarningsEl = $<HTMLButtonElement>("tab-drawer-warnings");
const tabDrawerConstantsEl = $<HTMLButtonElement>("tab-drawer-constants");
const drawerVarsCountEl = $<HTMLSpanElement>("drawer-vars-count");
const drawerWarnCountEl = $<HTMLSpanElement>("drawer-warn-count");
const drawerConstCountEl = $<HTMLSpanElement>("drawer-const-count");
const drawerPaneVariablesEl = $<HTMLDivElement>("drawer-pane-variables");
const drawerPaneWarningsEl = $<HTMLDivElement>("drawer-pane-warnings");
const drawerPaneConstantsEl = $<HTMLDivElement>("drawer-pane-constants");
const warningsTbodyEl = $<HTMLTableSectionElement>("warnings-tbody");
const constantsTbodyEl = $<HTMLTableSectionElement>("constants-tbody");
const drawerConstantsFilterInput = $<HTMLInputElement>("drawer-constants-filter");
const interpreterLabelEl = $<HTMLSpanElement>("interpreter-label");
const pythonDialog = $<HTMLDialogElement>("python-dialog");
const pythonListEl = $<HTMLDivElement>("python-list");
const pythonCustomInput = $<HTMLInputElement>("python-custom-input");
const pythonDialogError = $<HTMLParagraphElement>("python-dialog-error");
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
const exportHtmlDialog = $<HTMLDialogElement>("export-html-dialog");
const exportHtmlForm = $<HTMLFormElement>("export-html-form");
const exportHtmlDocTitle = $<HTMLInputElement>("export-html-doc-title");
const exportHtmlCodeMode = $<HTMLSelectElement>("export-html-code-mode");
const exportHtmlCellList = $<HTMLDivElement>("export-html-cell-list");
const btnExportSelectAll = $<HTMLButtonElement>("btn-export-select-all");
const btnExportDeselectAll = $<HTMLButtonElement>("btn-export-deselect-all");
const btnExportSelectOutputs = $<HTMLButtonElement>("btn-export-select-outputs");
const btnCancelExportHtml = $<HTMLButtonElement>("btn-cancel-export-html");
const btnPublishHtmlCloud = $<HTMLButtonElement>("btn-publish-html-cloud");
const publishCloudDialog = $<HTMLDialogElement>("publish-cloud-dialog");
const cloudUserBadge = $<HTMLSpanElement>("cloud-user-badge");
const cloudAuthForm = $<HTMLFormElement>("cloud-auth-form");
const cloudAuthEmail = $<HTMLInputElement>("cloud-auth-email");
const cloudAuthPassword = $<HTMLInputElement>("cloud-auth-password");
const cloudAuthError = $<HTMLParagraphElement>("cloud-auth-error");
const btnCloudCloseAuth = $<HTMLButtonElement>("btn-cloud-close-auth");
const btnCloudSignup = $<HTMLButtonElement>("btn-cloud-signup");
const btnCloudSignin = $<HTMLButtonElement>("btn-cloud-signin");
const cloudPublishView = $<HTMLDivElement>("cloud-publish-view");
const cloudQuotaText = $<HTMLSpanElement>("cloud-quota-text");
const btnCloudSignout = $<HTMLButtonElement>("btn-cloud-signout");
const cloudResultBox = $<HTMLDivElement>("cloud-result-box");
const cloudResultUrl = $<HTMLInputElement>("cloud-result-url");
const btnCloudCopyUrl = $<HTMLButtonElement>("btn-cloud-copy-url");
const cloudResultOpen = $<HTMLAnchorElement>("cloud-result-open");
const cloudPublishError = $<HTMLParagraphElement>("cloud-publish-error");
const btnCloudRefresh = $<HTMLButtonElement>("btn-cloud-refresh");
const cloudReportsList = $<HTMLDivElement>("cloud-reports-list");
const btnCloudClose = $<HTMLButtonElement>("btn-cloud-close");
const btnCloudPublishNow = $<HTMLButtonElement>("btn-cloud-publish-now");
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

export interface MenuAction {
  label?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  children?: MenuAction[];
  run?: () => void | Promise<void>;
}

// Fallback for browsers without native `focusgroup` support
if (!("focusGroup" in HTMLElement.prototype)) {
  contextMenuGroupEl.setAttribute("role", "menu");
  contextMenuGroupEl.addEventListener(
    "keydown",
    (event) => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = [...contextMenuGroupEl.querySelectorAll<HTMLButtonElement>("button")].filter(
        (item) => !item.disabled && item.getAttribute("aria-disabled") !== "true",
      );
      if (items.length === 0) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      event.preventDefault();
      event.stopImmediatePropagation();
      items[next].focus({ preventScroll: true });
    },
    true,
  );
}

let contextMenuOpenedAt = 0;

let activeSubmenuEl: HTMLDivElement | null = null;
let activeSubmenuTrigger: HTMLButtonElement | null = null;

function closeContextSubmenu() {
  if (activeSubmenuEl) {
    activeSubmenuEl.remove();
    activeSubmenuEl = null;
  }
  if (activeSubmenuTrigger) {
    activeSubmenuTrigger.setAttribute("aria-expanded", "false");
    activeSubmenuTrigger = null;
  }
}

function closeContextMenu() {
  closeContextSubmenu();
  if (contextMenuEl.matches(":popover-open")) {
    contextMenuEl.hidePopover();
  }
}

window.addEventListener(
  "pointerdown",
  (e) => {
    if (performance.now() - contextMenuOpenedAt < 150) return;
    if (
      contextMenuEl.matches(":popover-open") &&
      !contextMenuEl.contains(e.target as Node)
    ) {
      closeContextMenu();
    }
  },
  true,
);

window.addEventListener(
  "keydown",
  (e) => {
    if (e.key === "Escape" && contextMenuEl.matches(":popover-open")) {
      e.preventDefault();
      closeContextMenu();
    }
  },
  true,
);

window.addEventListener("resize", closeContextMenu);

function populateMenuContainer(
  container: HTMLElement,
  items: MenuAction[],
  isSubmenu: boolean,
) {
  container.innerHTML = "";
  for (const item of items) {
    if (item.separator) {
      container.append(document.createElement("hr"));
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    if (!("focusGroup" in HTMLElement.prototype) || isSubmenu) {
      btn.setAttribute("role", "menuitem");
    }
    if (item.danger) btn.classList.add("danger");
    if (item.disabled) btn.disabled = true;

    const lbl = document.createElement("span");
    lbl.textContent = item.label ?? "";
    btn.append(lbl);

    const hasChildren = Boolean(item.children && item.children.length > 0);
    if (hasChildren) {
      btn.setAttribute("aria-haspopup", "menu");
      btn.setAttribute("aria-expanded", "false");
      const arrow = document.createElement("span");
      arrow.className = "hint submenu-arrow";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "▸";
      btn.append(arrow);
    } else if (item.shortcut) {
      const hint = document.createElement("span");
      hint.className = "hint";
      hint.setAttribute("aria-hidden", "true");
      hint.textContent = item.shortcut;
      btn.append(hint);
    }

    const openChildSubmenu = (focusFirstChild: boolean) => {
      if (!hasChildren || btn.disabled || !item.children) return;
      if (activeSubmenuTrigger === btn && activeSubmenuEl) {
        if (focusFirstChild) {
          activeSubmenuEl
            .querySelector<HTMLButtonElement>("button:not([disabled])")
            ?.focus({ preventScroll: true });
        }
        return;
      }
      closeContextSubmenu();
      const sub = document.createElement("div");
      sub.className = "context-submenu";
      sub.setAttribute("role", "menu");
      populateMenuContainer(sub, item.children, true);
      contextMenuEl.append(sub);
      activeSubmenuEl = sub;
      activeSubmenuTrigger = btn;
      btn.setAttribute("aria-expanded", "true");

      const triggerRect = btn.getBoundingClientRect();
      const subRect = sub.getBoundingClientRect();
      let left = triggerRect.right - 2;
      if (left + subRect.width > window.innerWidth - 6) {
        left = Math.max(4, triggerRect.left - subRect.width + 2);
      }
      let top = triggerRect.top - 4;
      if (top + subRect.height > window.innerHeight - 6) {
        top = Math.max(4, window.innerHeight - subRect.height - 6);
      }
      sub.style.left = `${left}px`;
      sub.style.top = `${top}px`;

      if (focusFirstChild) {
        sub
          .querySelector<HTMLButtonElement>("button:not([disabled])")
          ?.focus({ preventScroll: true });
      }
    };

    btn.addEventListener("pointermove", () => {
      if (!btn.disabled) btn.focus({ preventScroll: true });
      if (!isSubmenu) {
        if (hasChildren && !btn.disabled) {
          openChildSubmenu(false);
        } else {
          closeContextSubmenu();
        }
      }
    });

    if (hasChildren) {
      btn.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          openChildSubmenu(true);
        }
      });
    }

    if (isSubmenu) {
      btn.addEventListener("keydown", (e) => {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          e.stopPropagation();
          const trigger = activeSubmenuTrigger;
          closeContextSubmenu();
          trigger?.focus({ preventScroll: true });
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopPropagation();
          const siblings = [
            ...container.querySelectorAll<HTMLButtonElement>("button:not([disabled])"),
          ];
          if (siblings.length === 0) return;
          const idx = siblings.indexOf(btn);
          const nextIdx =
            (idx + (e.key === "ArrowUp" ? -1 : 1) + siblings.length) % siblings.length;
          siblings[nextIdx].focus({ preventScroll: true });
        }
      });
    }

    btn.addEventListener("click", (e) => {
      // Ignore stray click generated when releasing macOS Ctrl+click that opened the menu
      if (e.ctrlKey && performance.now() - contextMenuOpenedAt < 300) {
        return;
      }
      if (hasChildren) {
        e.stopPropagation();
        openChildSubmenu(true);
        return;
      }
      closeContextMenu();
      void item.run?.();
    });
    container.append(btn);
  }
}

function openContextMenu(x: number, y: number, items: MenuAction[]) {
  contextMenuOpenedAt = performance.now();
  closeContextSubmenu();
  populateMenuContainer(contextMenuGroupEl, items, false);

  const targetX = x + 2;
  const targetY = y + 2;
  contextMenuEl.style.left = `${targetX}px`;
  contextMenuEl.style.top = `${targetY}px`;
  if (!contextMenuEl.matches(":popover-open")) {
    contextMenuEl.showPopover();
  }

  // Clamp inside viewport so the menu never clips off-screen
  const rect = contextMenuEl.getBoundingClientRect();
  const clampedX = Math.max(4, Math.min(targetX, window.innerWidth - rect.width - 6));
  const clampedY = Math.max(4, Math.min(targetY, window.innerHeight - rect.height - 6));
  contextMenuEl.style.left = `${clampedX}px`;
  contextMenuEl.style.top = `${clampedY}px`;

  const firstBtn = contextMenuGroupEl.querySelector<HTMLButtonElement>("button:not([disabled])");
  firstBtn?.focus({ preventScroll: true });
}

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

function saveActiveTabSnapshot() {
  const cur = activeTab();
  if (cur && cur.kind !== "settings") {
    cur.content = getActiveTabSerializedContent();
    if (cur.kind === "notebook" || !cur.kind) {
      cur.collapsedCells = cells.map((c) => c.collapseMode);
      cur.savedOutputs = snapshotNotebookOutputs();
    }
    if (cur.kind === "csv" && csvEditor) {
      const s = csvEditor.getState();
      cur.csvMode = s.mode;
      cur.csvDelimiter = s.delimiter;
      cur.csvHasHeader = s.hasHeader;
    }
    if (cur.kind === "pdf" && pdfViewer) {
      pdfViewer.saveCurrentPosition();
    }
    cur.path = currentPath;
    cur.dirty = dirty;
    if (currentConfig?.auto_save === "onFocusChange" || currentConfig?.auto_save === "onWindowChange") {
      void triggerAutoSave("onFocusChange");
    }
  }
  saveSessionState();
}

function saveSessionState() {
  try {
    const fileTabs = tabs
      .filter((t) => t.kind !== "settings" && t.path)
      .map((t) => t.path!);
    const activeTabObj = activeTab();
    const activePath = activeTabObj && activeTabObj.kind !== "settings" ? activeTabObj.path : null;
    const session = {
      rootDir,
      workspaceRoots,
      excludedWorkspacePaths,
      activeProjectPath,
      fileTabs,
      activePath,
    };
    localStorage.setItem("physpy_session", JSON.stringify(session));
  } catch {
    // Ignore localStorage errors
  }
}

function renderTabsBar() {
  tabsListEl.innerHTML = "";
  for (const tab of tabs) {
    const isSelected = tab.id === activeTabId;
    const item = document.createElement("div");
    item.className = "tab-item" + (isSelected ? " active" : "");
    item.setAttribute("role", "tab");
    item.setAttribute("aria-selected", String(isSelected));
    item.title = tab.kind === "settings" ? "PhysPy Configuration (Global & Local)" : (tab.path ?? tab.untitledName);

    const icon = document.createElement("span");
    icon.className = "tab-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = tab.kind === "settings" ? "⚙" : fileIcon(tabDisplayName(tab));

    const label = document.createElement("span");
    label.className = "tab-label";
    label.textContent = tabDisplayName(tab);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "tab-close" + (tab.dirty ? " is-dirty" : "");
    closeBtn.setAttribute("aria-label", `Close ${tabDisplayName(tab)}`);
    closeBtn.textContent = tab.dirty ? "●" : "×";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(tab.id);
    });

    item.append(icon, label, closeBtn);

    item.addEventListener("click", (e) => {
      if (e.button !== 0 || e.ctrlKey) return;
      if (tab.id !== activeTabId) switchToTab(tab.id);
    });
    item.addEventListener("auxclick", (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeTab(tab.id);
      }
    });
    item.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const idx = tabs.indexOf(tab);
      openContextMenu(e.clientX, e.clientY, [
        { label: "Close", shortcut: "⌘W", run: () => closeTab(tab.id) },
        {
          label: "Close Others",
          disabled: tabs.length <= 1,
          run: () => closeTabsWhere((t) => t.id !== tab.id),
        },
        {
          label: "Close to the Right",
          disabled: idx >= tabs.length - 1,
          run: () => closeTabsWhere((_, i) => i > idx),
        },
        {
          label: "Close Saved",
          run: () => closeTabsWhere((t) => !t.dirty),
        },
        { separator: true },
        {
          label: "Save",
          shortcut: "⌘S",
          run: async () => {
            if (tab.id !== activeTabId) switchToTab(tab.id);
            await saveFile();
          },
        },
        buildCopyPathAction(tab.path),
      ]);
    });

    tabsListEl.append(item);
  }
}

function createNewTab(opts?: { path?: string | null; content?: string; dirty?: boolean }): TabDoc {
  saveActiveTabSnapshot();
  const kind: TabKind = resolveTabKindForPath(opts?.path);
  const tab: TabDoc = {
    id: nextTabId++,
    kind,
    path: opts?.path ?? null,
    untitledName: `untitled-${untitledCounter++}.${kind === "latex" ? "tex" : kind === "csv" ? "csv" : "ppy"}`,
    content: opts?.content ?? (kind === "csv" || kind === "latex" ? "" : "# %% Cell 1\n"),
    dirty: opts?.dirty ?? false,
  };
  tabs.push(tab);
  switchToTab(tab.id);
  return tab;
}

function openSettingsTab(initialScope?: "global" | "workspace"): boolean {
  if (initialScope) {
    activeSettingsScope = initialScope;
  }
  const existing = tabs.find((t) => t.kind === "settings");
  if (existing) {
    switchToTab(existing.id);
    void loadSettingsScope(activeSettingsScope);
    return true;
  }
  saveActiveTabSnapshot();
  const tab: TabDoc = {
    id: nextTabId++,
    kind: "settings",
    path: null,
    untitledName: "Settings",
    content: "",
    dirty: false,
  };
  tabs.push(tab);
  switchToTab(tab.id);
  return true;
}

function switchToTab(tabId: number) {
  const target = tabs.find((t) => t.id === tabId);
  if (!target) return;
  clearTimeout(autoSaveTimer);
  if (activeTabId && activeTabId !== tabId) {
    saveActiveTabSnapshot();
  }
  activeTabId = target.id;
  emptyWorkspaceEl.hidden = true;
  if (target.kind === "settings") {
    notebookEl.hidden = true;
    csvViewEl.hidden = true;
    latexViewEl.hidden = true;
    imageViewEl.hidden = true;
    pdfViewEl.hidden = true;
    settingsViewEl.hidden = false;
    updateTitle();
    renderOutline();
    void loadSettingsScope(activeSettingsScope);
    return;
  }
  if (target.kind === "csv") {
    settingsViewEl.hidden = true;
    notebookEl.hidden = true;
    latexViewEl.hidden = true;
    imageViewEl.hidden = true;
    pdfViewEl.hidden = true;
    csvViewEl.hidden = false;
    currentPath = target.path;
    dirty = target.dirty;
    getCsvEditor().load(target.content, {
      path: target.path,
      mode: target.csvMode ?? "table",
      delimiter: target.csvDelimiter,
      hasHeader: target.csvHasHeader ?? true,
      dirty: target.dirty,
    });
    updateTitle();
    renderOutline();
    getCsvEditor().focus();
    saveSessionState();
    return;
  }
  if (target.kind === "latex") {
    settingsViewEl.hidden = true;
    notebookEl.hidden = true;
    csvViewEl.hidden = true;
    imageViewEl.hidden = true;
    pdfViewEl.hidden = true;
    latexViewEl.hidden = false;
    currentPath = target.path;
    dirty = target.dirty;
    getLatexEditor().load(target.content, {
      path: target.path,
      dirty: target.dirty,
    });
    updateTitle();
    renderOutline();
    getLatexEditor().focus();
    saveSessionState();
    return;
  }
  if (target.kind === "image") {
    settingsViewEl.hidden = true;
    notebookEl.hidden = true;
    csvViewEl.hidden = true;
    latexViewEl.hidden = true;
    pdfViewEl.hidden = true;
    imageViewEl.hidden = false;
    currentPath = target.path;
    dirty = false;
    updateTitle();
    renderOutline();
    void loadImagePreviewTab(target.path);
    saveSessionState();
    return;
  }
  if (target.kind === "pdf") {
    settingsViewEl.hidden = true;
    notebookEl.hidden = true;
    csvViewEl.hidden = true;
    latexViewEl.hidden = true;
    imageViewEl.hidden = true;
    pdfViewEl.hidden = false;
    currentPath = target.path;
    dirty = false;
    updateTitle();
    renderOutline();
    void getPdfViewer().load(target.path).then(() => {
      if (activeTabId === target.id) {
        getPdfViewer().focus();
      }
    });
    saveSessionState();
    return;
  }
  settingsViewEl.hidden = true;
  csvViewEl.hidden = true;
  latexViewEl.hidden = true;
  imageViewEl.hidden = true;
  pdfViewEl.hidden = true;
  notebookEl.hidden = false;
  currentPath = target.path;
  dirty = target.dirty;
  loadDocumentIntoCells(target.content, target.collapsedCells, target.savedOutputs, target.id);
  updateTitle();

  if (target.path && backend.inTauri) {
    void backend.getFileInterpreter(target.path, true).then((boundInfo) => {
      if (boundInfo) {
        target.interpreterInfo = boundInfo;
        target.fileBoundInterpreter = true;
        if (activeTabId === target.id) {
          updateActiveInterpreterUI(boundInfo, true);
        }
      } else if (target.interpreterInfo && target.interpreterInfo.path !== activeInterpreterPath) {
        const info = target.interpreterInfo;
        void backend.setPythonInterpreter(info.path).then(() => {
          if (activeTabId === target.id) {
            updateActiveInterpreterUI(info, false);
          }
        });
      } else if (activeInterpreterInfo && activeTabId === target.id) {
        updateActiveInterpreterUI(activeInterpreterInfo, false);
      }
    });
  } else if (target.interpreterInfo && target.interpreterInfo.path !== activeInterpreterPath) {
    const info = target.interpreterInfo;
    void backend.setPythonInterpreter(info.path).then(() => {
      updateActiveInterpreterUI(info, Boolean(target.fileBoundInterpreter));
    });
  } else if (!target.interpreterInfo && activeInterpreterInfo) {
    target.interpreterInfo = activeInterpreterInfo;
    updateActiveInterpreterUI(activeInterpreterInfo, false);
  }

  void refreshPython();
  if (cells[0] && cells[0].collapseMode === "expanded") {
    cells[0].view.focus();
  }
  saveSessionState();
}

function showEmptyWorkspace() {
  clearTimeout(autoSaveTimer);
  activeTabId = 0;
  currentPath = null;
  dirty = false;
  clearNotebookCells();
  notebookEl.hidden = true;
  settingsViewEl.hidden = true;
  csvViewEl.hidden = true;
  latexViewEl.hidden = true;
  imageViewEl.hidden = true;
  pdfViewEl.hidden = true;
  emptyWorkspaceEl.hidden = false;
  updateCollapseToolbarButtons();
  renderSessionExports();
  updateTitle();
  renderOutline();
  saveSessionState();
}

function closeTab(tabId: number) {
  const idx = tabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return;
  if (tabId === activeTabId && tabs[idx]?.kind === "pdf") {
    pdfViewer?.saveCurrentPosition();
  }
  const wasActive = tabId === activeTabId;
  tabs.splice(idx, 1);
  if (tabs.length === 0) {
    showEmptyWorkspace();
    return;
  }
  if (wasActive) {
    const nextIdx = Math.min(idx, tabs.length - 1);
    activeTabId = 0;
    switchToTab(tabs[nextIdx].id);
  } else {
    renderTabsBar();
  }
  saveSessionState();
}

function closeTabsWhere(predicate: (t: TabDoc, idx: number) => boolean) {
  saveActiveTabSnapshot();
  const remaining = tabs.filter((t, i) => !predicate(t, i));
  if (remaining.length === 0) {
    tabs.length = 0;
    showEmptyWorkspace();
    return;
  }
  tabs.length = 0;
  tabs.push(...remaining);
  if (!tabs.some((t) => t.id === activeTabId)) {
    activeTabId = 0;
    switchToTab(tabs[tabs.length - 1].id);
  } else {
    renderTabsBar();
  }
}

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
    if (pressedOutside && outside(e)) dialog.close();
  });
}

attachDialogLightDismiss(pythonDialog);
attachDialogLightDismiss(ipynbDialog);
attachDialogLightDismiss(matrixDialog);
attachDialogLightDismiss(exportHtmlDialog);
attachDialogLightDismiss(publishCloudDialog);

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
          active.closest("#latex-view"));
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
    return cfg;
  } catch {
    return null;
  }
}

// --- Settings Tab (Global ~/.physpy/config.yaml & Local .physpy-config.yaml) ---

function markSettingsTabDirty(isDirty: boolean) {
  const sTab = tabs.find((t) => t.kind === "settings");
  if (sTab) {
    sTab.dirty = isDirty;
    updateTitle();
  }
}

function updateStartupFileRowVisibility() {
  if (cfgStartupFileRow) {
    cfgStartupFileRow.style.display =
      cfgStartupModeSelect.value === "file" ? "flex" : "none";
  }
}

function updateAutoSaveDelayRowVisibility() {
  if (cfgAutoSaveDelayRow) {
    cfgAutoSaveDelayRow.style.display =
      cfgAutoSaveSelect.value === "afterDelay" ? "flex" : "none";
  }
}

function updateTabSizeRowVisibility() {
  if (cfgTabSizeRow) {
    cfgTabSizeRow.style.display =
      cfgIndentTypeSelect.value === "spaces" ? "flex" : "none";
  }
}

const CONSTANTS_STORAGE_KEY = "physpy_constant_overrides_v1";
let settingsConstantOverrides: Record<string, number> = {};

function parseFiniteConstantValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function applyConstantOverridesEverywhere(
  overrides: Record<string, number>,
  syncWorker = true,
) {
  setConstantOverrides(overrides);
  const active = getConstantOverrides();
  const count = Object.keys(active).length;
  drawerConstCountEl.textContent = String(count);
  drawerConstCountEl.hidden = count === 0;

  for (const c of cells) {
    c.view.dispatch({ effects: refreshMathSymbolsEffect.of(null) });
  }
  renderDrawerConstantsTable();

  if (syncWorker && backend.inTauri) {
    void backend.setConstantOverrides(active);
  } else if (!backend.inTauri) {
    try {
      if (count > 0) {
        localStorage.setItem(CONSTANTS_STORAGE_KEY, JSON.stringify(active));
      } else {
        localStorage.removeItem(CONSTANTS_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }
}

function renderSettingsConstantsTable() {
  if (!cfgConstantsListEl) return;
  const filter = (cfgConstantsFilterInput?.value ?? "").trim().toLowerCase();
  const table = document.createElement("table");
  table.className = "constants-table";
  table.innerHTML = `
    <thead>
      <tr>
        <th style="width: 120px;">Constant</th>
        <th>Description</th>
        <th style="width: 110px;">Unit</th>
        <th style="width: 145px;">Default</th>
        <th style="width: 220px;">Override Value</th>
      </tr>
    </thead>
  `;
  const tbody = document.createElement("tbody");
  for (const [name, info] of Object.entries(PHYSICAL_CONSTANTS)) {
    if (
      filter &&
      !name.toLowerCase().includes(filter) &&
      !info.label.toLowerCase().includes(filter) &&
      !info.unit.toLowerCase().includes(filter)
    ) {
      continue;
    }
    const hasOverride = Object.prototype.hasOwnProperty.call(settingsConstantOverrides, name);
    const tr = document.createElement("tr");
    if (hasOverride) tr.classList.add("is-overridden");

    const tdName = document.createElement("td");
    const code = document.createElement("code");
    code.textContent = `\\const{${name}}`;
    tdName.append(code);

    const tdLabel = document.createElement("td");
    tdLabel.textContent = info.label;

    const tdUnit = document.createElement("td");
    const unitCode = document.createElement("code");
    unitCode.textContent = info.unit;
    tdUnit.append(unitCode);

    const tdDefault = document.createElement("td");
    const defCode = document.createElement("code");
    defCode.textContent = String(info.value);
    tdDefault.append(defCode);

    const tdVal = document.createElement("td");
    const group = document.createElement("div");
    group.className = "constants-val-group";

    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "decimal";
    input.className = "constants-val-input";
    if (hasOverride) input.classList.add("is-overridden");
    input.placeholder = String(info.value);
    input.value = hasOverride ? String(settingsConstantOverrides[name]) : "";
    input.setAttribute("aria-label", `Override value for ${name}`);

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "constants-reset-btn";
    resetBtn.textContent = "↺";
    resetBtn.title = `Reset ${name} to ${info.value}`;
    resetBtn.disabled = !hasOverride;

    input.addEventListener("input", () => {
      const raw = input.value.trim();
      if (!raw) {
        delete settingsConstantOverrides[name];
        input.classList.remove("is-invalid", "is-overridden");
        tr.classList.remove("is-overridden");
        resetBtn.disabled = true;
        cfgRawYamlInput.value = buildYamlFromSettingsForm();
        markSettingsTabDirty(true);
        return;
      }
      const parsed = parseFiniteConstantValue(raw);
      if (parsed === null) {
        input.classList.add("is-invalid");
        return;
      }
      input.classList.remove("is-invalid");
      input.classList.add("is-overridden");
      tr.classList.add("is-overridden");
      resetBtn.disabled = false;
      settingsConstantOverrides[name] = parsed;
      cfgRawYamlInput.value = buildYamlFromSettingsForm();
      markSettingsTabDirty(true);
    });

    resetBtn.addEventListener("click", () => {
      delete settingsConstantOverrides[name];
      input.value = "";
      input.classList.remove("is-invalid", "is-overridden");
      tr.classList.remove("is-overridden");
      resetBtn.disabled = true;
      cfgRawYamlInput.value = buildYamlFromSettingsForm();
      markSettingsTabDirty(true);
    });

    group.append(input, resetBtn);
    tdVal.append(group);
    tr.append(tdName, tdLabel, tdUnit, tdDefault, tdVal);
    tbody.append(tr);
  }
  table.append(tbody);
  cfgConstantsListEl.innerHTML = "";
  cfgConstantsListEl.append(table);
}

function buildYamlFromSettingsForm(): string {
  const scopeTitle =
    activeSettingsScope === "workspace"
      ? "PhysPy Workspace Configuration (.physpy-config.yaml)"
      : "PhysPy Global Configuration (~/.physpy/config.yaml)";
  const fontFam = cfgFontFamilyInput.value.trim().replace(/'/g, "''");
  const fontSize = Number(cfgFontSizeInput.value) || 14.5;
  const matrixSize = Number(cfgMatrixFontSizeInput.value) || 135;
  const lineNums = cfgLineNumbersInput.checked;
  const formatOnSave = cfgFormatOnSaveInput.checked;
  const trimTrailingWhitespace = cfgTrimTrailingWhitespaceInput.checked;
  const hideUnsupported = cfgHideUnsupportedFilesInput.checked;
  const indentType = cfgIndentTypeSelect.value === "tab" ? "tab" : "spaces";
  const tabSize = Math.max(1, Math.min(16, Math.round(Number(cfgTabSizeInput.value) || 4)));
  const pyPath = cfgPythonPathInput.value.trim().replace(/"/g, '\\"');
  const startDir = (cfgStartupDirInput.value.trim() || "~").replace(/"/g, '\\"');
  const startMode = cfgStartupModeSelect.value || "restore";
  const startFile = cfgStartupFileInput.value.trim().replace(/"/g, '\\"');
  const autoSave = cfgAutoSaveSelect.value || "off";
  const autoSaveDelay = Number(cfgAutoSaveDelayInput.value) || 1000;
  const aiProvider = (cfgAiProviderSelect.value || "gemini").trim();
  const aiModel = (cfgAiModelInput.value.trim() || DEFAULT_AI_MODEL).replace(/"/g, '\\"');
  const aiApiKey = cfgAiApiKeyInput.value.trim().replace(/"/g, '\\"');
  const aiSystemPrompt = cfgAiSystemPromptInput.value.trim().replace(/"/g, '\\"');

  const lines = [
    `# ${scopeTitle}`,
    "",
    "# 1. Editor font family, size (px), and matrix KaTeX font size (%)",
    `font_family: '${fontFam}'`,
    `font_size: ${fontSize}`,
    `matrix_font_size: ${matrixSize}`,
    "",
    "# 2. Show line numbers in notebook cells (true / false)",
    `line_numbers: ${lineNums}`,
    "",
    "# 3. Format code cells on save (true / false)",
    `format_on_save: ${formatOnSave}`,
    `trim_trailing_whitespace: ${trimTrailingWhitespace}`,
    "",
    "# 3b. Hide unsupported file types from file explorer (true / false)",
    `hide_unsupported_files: ${hideUnsupported}`,
    "",
    "# 4. Indentation: spaces | tab, and spaces per Tab",
    `indent_type: ${indentType}`,
    `tab_size: ${tabSize}`,
    "",
    "# 5. Default Python interpreter path (leave empty for automatic detection)",
    `python_path: "${pyPath}"`,
    "",
    "# 4. Default directory where PhysPy opens on startup (~ expands to $HOME)",
    `startup_dir: "${startDir}"`,
    "",
    "# 5. What to open on startup: restore (previous session) | empty (nothing) | demo (demo.ppy) | file (startup_file)",
    `startup_mode: ${startMode}`,
    `startup_file: "${startFile}"`,
    "",
    "# 6. Auto Save: off (never) | afterDelay (every X ms) | onFocusChange | onWindowChange",
    `auto_save: ${autoSave}`,
    `auto_save_delay: ${autoSaveDelay}`,
    "",
    "# 7. AI Cell Assistant (Gemini)",
    `ai_provider: ${aiProvider}`,
    `ai_model: "${aiModel}"`,
  ];
  if (activeSettingsScope === "global" || aiApiKey) {
    lines.push(`ai_api_key: "${aiApiKey}"`);
  }
  const voiceSttEngine = (cfgVoiceSttEngineSelect.value || "auto").trim();
  const voiceCloudFallback = cfgVoiceCloudFallbackCheck.checked;
  const voiceWhisperModel = cfgVoiceWhisperModelInput.value
    .trim()
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
  lines.push(
    `ai_system_prompt: "${aiSystemPrompt}"`,
    `voice_stt_engine: ${voiceSttEngine}`,
    `voice_cloud_fallback: ${voiceCloudFallback}`,
    `voice_whisper_model: "${voiceWhisperModel}"`,
    "",
  );
  const constKeys = Object.keys(settingsConstantOverrides).sort();
  if (constKeys.length > 0) {
    lines.push("# 8. Physical Constants Overrides", "constants:");
    for (const k of constKeys) {
      lines.push(`  ${k}: ${settingsConstantOverrides[k]}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function renderAiModelSelectOptions(selectedModel: string) {
  const target = selectedModel.trim() || DEFAULT_AI_MODEL;
  cfgAiModelInput.value = target;
  cfgAiModelSelect.innerHTML = "";

  const candidates: { id: string; label: string }[] =
    fetchedAiModels.length > 0
      ? fetchedAiModels.map((m) => ({
          id: m.id,
          label: m.display_name && m.display_name !== m.id ? `${m.id} — ${m.display_name}` : m.id,
        }))
      : [{ id: DEFAULT_AI_MODEL, label: `${DEFAULT_AI_MODEL} (Default)` }];

  const hasTarget = candidates.some((c) => c.id === target);
  if (!hasTarget && fetchedAiModels.length === 0) {
    candidates.unshift({ id: target, label: target });
  }

  for (const item of candidates) {
    const opt = document.createElement("option");
    opt.value = item.id;
    opt.textContent = item.label;
    cfgAiModelSelect.append(opt);
  }

  const customOpt = document.createElement("option");
  customOpt.value = "__custom__";
  customOpt.textContent = "Custom model ID…";
  cfgAiModelSelect.append(customOpt);

  if (candidates.some((c) => c.id === target)) {
    cfgAiModelSelect.value = target;
    cfgAiModelInput.hidden = true;
  } else {
    cfgAiModelSelect.value = "__custom__";
    cfgAiModelInput.hidden = false;
  }
}

async function refreshAiModelsList(silent = false) {
  if (!backend.inTauri) return;
  const currentModel = cfgAiModelInput.value.trim() || DEFAULT_AI_MODEL;
  const typedKey = cfgAiApiKeyInput.value.trim() || null;

  btnCfgAiRefreshModels.disabled = true;
  btnCfgAiRefreshModels.textContent = "Loading…";
  if (!silent) {
    cfgAiModelsStatus.textContent = "Fetching available models from Gemini API…";
    cfgAiModelsStatus.style.color = "";
  }
  try {
    const models = await backend.listAiModels(typedKey, rootDir);
    fetchedAiModels = models;
    renderAiModelSelectOptions(currentModel);
    cfgAiModelsStatus.textContent = `✓ Loaded ${models.length} models from Gemini API`;
    cfgAiModelsStatus.style.color = "#98c379";
  } catch (err) {
    if (!silent) {
      cfgAiModelsStatus.textContent = String(err);
      cfgAiModelsStatus.style.color = "#e06c75";
    }
  } finally {
    btnCfgAiRefreshModels.disabled = false;
    btnCfgAiRefreshModels.textContent = "↻ Fetch Models";
  }
}

function syncSettingsFormFromYamlText(yamlText: string) {
  let inConstantsSection = false;
  const parsedConstants: Record<string, number> = {};
  for (const rawLine of yamlText.split("\n")) {
    const indent = rawLine.length - rawLine.trimStart().length;
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (indent === 0) inConstantsSection = false;
    const colonIdx = line.indexOf(":");
    if (colonIdx < 0) continue;
    const key = line.slice(0, colonIdx).trim();
    let val = line.slice(colonIdx + 1).trim();
    // Strip inline comment outside quotes
    if (!val.startsWith('"') && !val.startsWith("'")) {
      val = val.replace(/\s+#.*$/, "").trim();
    }
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1).replace(/\\"/g, '"').replace(/''/g, "'");
    }
    if (indent === 0 && key === "constants" && !val) {
      inConstantsSection = true;
      continue;
    }
    if (inConstantsSection && indent > 0) {
      if (key in PHYSICAL_CONSTANTS) {
        const num = parseFiniteConstantValue(val);
        if (num !== null) parsedConstants[key] = num;
      }
      continue;
    }
    if (key === "font_family" || key === "fontFamily") {
      cfgFontFamilyInput.value = val;
    } else if (key === "font_size" || key === "fontSize") {
      const n = parseFloat(val);
      if (!Number.isNaN(n)) cfgFontSizeInput.value = String(n);
    } else if (key === "matrix_font_size" || key === "matrixFontSize") {
      const n = parseFloat(val.replace("%", ""));
      if (!Number.isNaN(n)) cfgMatrixFontSizeInput.value = String(n);
    } else if (key === "line_numbers" || key === "lineNumbers") {
      cfgLineNumbersInput.checked = /^(true|yes|on|1)$/i.test(val);
    } else if (key === "format_on_save" || key === "formatOnSave" || key === "linter_on_save") {
      cfgFormatOnSaveInput.checked = /^(true|yes|on|1)$/i.test(val);
    } else if (
      key === "trim_trailing_whitespace" ||
      key === "trimTrailingWhitespace" ||
      key === "editor.trimTrailingWhitespace" ||
      key === "files.trimTrailingWhitespace"
    ) {
      cfgTrimTrailingWhitespaceInput.checked = /^(true|yes|on|1)$/i.test(val);
    } else if (key === "hide_unsupported_files" || key === "hideUnsupportedFiles") {
      cfgHideUnsupportedFilesInput.checked = /^(true|yes|on|1)$/i.test(val);
    } else if (key === "indent_type" || key === "indentType" || key === "tab_mode" || key === "tabMode") {
      const m = val.toLowerCase();
      cfgIndentTypeSelect.value = m === "tab" || m === "tabs" ? "tab" : "spaces";
    } else if (key === "tab_size" || key === "tabSize" || key === "indent_size" || key === "indentSize") {
      const n = parseInt(val, 10);
      if (!Number.isNaN(n)) cfgTabSizeInput.value = String(Math.max(1, Math.min(16, n)));
    } else if (key === "python_path" || key === "pythonPath") {
      cfgPythonPathInput.value = val;
    } else if (key === "startup_dir" || key === "startupDir" || key === "default_dir") {
      cfgStartupDirInput.value = val;
    } else if (key === "startup_mode" || key === "startupMode") {
      const m = val.toLowerCase();
      if (["restore", "empty", "demo", "file"].includes(m)) {
        cfgStartupModeSelect.value = m;
      }
    } else if (key === "startup_file" || key === "startupFile") {
      cfgStartupFileInput.value = val;
    } else if (
      key === "auto_save" ||
      key === "autoSave" ||
      key === "files.autoSave" ||
      key === "autosave"
    ) {
      const m = val.toLowerCase();
      if (["off", "afterdelay", "onfocuschange", "onwindowchange"].includes(m)) {
        cfgAutoSaveSelect.value =
          m === "afterdelay"
            ? "afterDelay"
            : m === "onfocuschange"
              ? "onFocusChange"
              : m === "onwindowchange"
                ? "onWindowChange"
                : "off";
      }
    } else if (
      key === "auto_save_delay" ||
      key === "autoSaveDelay" ||
      key === "autosave_delay"
    ) {
      const n = parseInt(val, 10);
      if (!Number.isNaN(n)) cfgAutoSaveDelayInput.value = String(n);
    } else if (key === "ai_provider" || key === "aiProvider" || key === "ai.provider") {
      const p = val.toLowerCase();
      if (p === "gemini" || p === "physpy_cloud") {
        cfgAiProviderSelect.value = p;
      }
    } else if (key === "ai_model" || key === "aiModel" || key === "ai.model" || key === "gemini_model") {
      renderAiModelSelectOptions(val || DEFAULT_AI_MODEL);
    } else if (key === "ai_api_key" || key === "aiApiKey" || key === "ai.api_key" || key === "gemini_api_key") {
      cfgAiApiKeyInput.value = val;
    } else if (key === "ai_system_prompt" || key === "aiSystemPrompt" || key === "ai.system_prompt") {
      cfgAiSystemPromptInput.value = val;
    } else if (key === "voice_stt_engine" || key === "voiceSttEngine") {
      const eng = val.toLowerCase();
      if (eng === "auto" || eng === "local" || eng === "cloud") {
        cfgVoiceSttEngineSelect.value = eng;
      }
    } else if (key === "voice_cloud_fallback" || key === "voiceCloudFallback") {
      cfgVoiceCloudFallbackCheck.checked = !["false", "0", "no"].includes(val.toLowerCase());
    } else if (key === "voice_whisper_model" || key === "voiceWhisperModel") {
      cfgVoiceWhisperModelInput.value = val;
    }
  }
  updateStartupFileRowVisibility();
  updateAutoSaveDelayRowVisibility();
  updateTabSizeRowVisibility();
  updateAiProviderRowsVisibility();
  settingsConstantOverrides = parsedConstants;
  renderSettingsConstantsTable();
}

async function loadSettingsScope(scope: "global" | "workspace") {
  activeSettingsScope = scope;
  btnCfgScopeGlobal.classList.toggle("active", scope === "global");
  btnCfgScopeWorkspace.classList.toggle("active", scope === "workspace");

  if (!backend.inTauri) {
    cfgFilePathEl.textContent =
      scope === "global" ? "~/.physpy/config.yaml" : ".physpy-config.yaml";
    cfgFileBadgeEl.textContent = "Browser mode";
    return;
  }

  try {
    const data = await backend.readConfigScope(scope, rootDir);
    cfgFilePathEl.textContent = data.file_path;
    if (data.exists) {
      cfgFileBadgeEl.className = "settings-badge";
      cfgFileBadgeEl.textContent = "Active file on disk";
    } else {
      cfgFileBadgeEl.className = "settings-badge missing";
      cfgFileBadgeEl.textContent = "Will be created on Save";
    }

    cfgFontFamilyInput.value = data.parsed.font_family;
    cfgFontSizeInput.value = String(data.parsed.font_size);
    cfgMatrixFontSizeInput.value = String(data.parsed.matrix_font_size || 135);
    cfgLineNumbersInput.checked = data.parsed.line_numbers;
    cfgFormatOnSaveInput.checked = data.parsed.format_on_save !== false;
    cfgTrimTrailingWhitespaceInput.checked = data.parsed.trim_trailing_whitespace !== false;
    cfgHideUnsupportedFilesInput.checked = Boolean(data.parsed.hide_unsupported_files);
    cfgIndentTypeSelect.value = data.parsed.indent_type === "tab" ? "tab" : "spaces";
    cfgTabSizeInput.value = String(data.parsed.tab_size || 4);
    cfgPythonPathInput.value = data.parsed.python_path;
    cfgStartupDirInput.value = data.parsed.startup_dir;
    cfgStartupModeSelect.value = data.parsed.startup_mode || "restore";
    cfgStartupFileInput.value = data.parsed.startup_file || "";
    cfgAutoSaveSelect.value = (data.parsed.auto_save as any) || "off";
    cfgAutoSaveDelayInput.value = String(data.parsed.auto_save_delay || 1000);
    cfgAiProviderSelect.value = data.parsed.ai_provider || "gemini";
    renderAiModelSelectOptions(data.parsed.ai_model || DEFAULT_AI_MODEL);
    cfgAiApiKeyInput.value = scope === "global" ? data.parsed.ai_api_key || "" : "";
    cfgAiSystemPromptInput.value = data.parsed.ai_system_prompt || "";
    settingsConstantOverrides = { ...(data.parsed.constants ?? {}) };
    cfgRawYamlInput.value = data.raw_yaml;
    syncSettingsFormFromYamlText(data.raw_yaml);
    renderSettingsConstantsTable();
    updateStartupFileRowVisibility();
    updateAutoSaveDelayRowVisibility();
    updateTabSizeRowVisibility();
    markSettingsTabDirty(false);
    if (data.effective.ai_api_key || cfgAiApiKeyInput.value.trim()) {
      void refreshAiModelsList(true);
    }
  } catch (e) {
    setStatus(`Failed to read config: ${String(e)}`);
  }
}

async function saveSettingsScope() {
  if (!requireTauri()) return;
  try {
    const prevStartup = rootDir;
    const saved = await backend.saveConfigScope(
      activeSettingsScope,
      rootDir,
      cfgRawYamlInput.value,
    );
    cfgFilePathEl.textContent = saved.file_path;
    cfgFileBadgeEl.className = "settings-badge";
    cfgFileBadgeEl.textContent = "Saved";
    markSettingsTabDirty(false);

    const eff = await applyHierarchicalConfig(rootDir);
    if (eff && eff.resolved_startup_dir && eff.resolved_startup_dir !== prevStartup && activeSettingsScope === "global") {
      if (workspaceRoots.length <= 1 && workspaceRoots[0]?.kind !== "file") {
        workspaceRoots = [{ path: eff.resolved_startup_dir, kind: "folder" }];
        syncRootDirFromWorkspace();
      }
    }
    await refreshFileTree();
    setStatus(`Saved & applied ${saved.file_path}`);
  } catch (e) {
    setStatus(`Failed to save config: ${String(e)}`);
  }
}

for (const inputEl of [
  cfgFontFamilyInput,
  cfgFontSizeInput,
  cfgMatrixFontSizeInput,
  cfgLineNumbersInput,
  cfgFormatOnSaveInput,
  cfgHideUnsupportedFilesInput,
  cfgTabSizeInput,
  cfgPythonPathInput,
  cfgStartupDirInput,
  cfgStartupFileInput,
  cfgAutoSaveDelayInput,
  cfgAiProviderSelect,
  cfgAiModelInput,
  cfgAiApiKeyInput,
  cfgAiSystemPromptInput,
]) {
  inputEl.addEventListener("input", () => {
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  });
  inputEl.addEventListener("change", () => {
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  });
}

cfgMatrixFontSizeInput.addEventListener("input", () => {
  const val = Number(cfgMatrixFontSizeInput.value);
  if (val >= 50 && val <= 300) {
    document.documentElement.style.setProperty("--editor-matrix-font-size", `${val}%`);
  }
});

cfgAiModelSelect.addEventListener("change", () => {
  if (cfgAiModelSelect.value === "__custom__") {
    cfgAiModelInput.hidden = false;
    cfgAiModelInput.focus();
  } else {
    cfgAiModelInput.hidden = true;
    cfgAiModelInput.value = cfgAiModelSelect.value || DEFAULT_AI_MODEL;
  }
  cfgRawYamlInput.value = buildYamlFromSettingsForm();
  markSettingsTabDirty(true);
});

btnCfgAiRefreshModels.addEventListener("click", () => void refreshAiModelsList(false));

cfgAiApiKeyInput.addEventListener("change", () => {
  if (cfgAiApiKeyInput.value.trim()) {
    void refreshAiModelsList(true);
  }
});

btnCfgAiToggleKey.addEventListener("click", () => {
  const isHidden = cfgAiApiKeyInput.type === "password";
  cfgAiApiKeyInput.type = isHidden ? "text" : "password";
  btnCfgAiToggleKey.textContent = isHidden ? "Hide" : "Show";
});

cfgStartupModeSelect.addEventListener("change", () => {
  updateStartupFileRowVisibility();
  cfgRawYamlInput.value = buildYamlFromSettingsForm();
  markSettingsTabDirty(true);
});

cfgAutoSaveSelect.addEventListener("change", () => {
  updateAutoSaveDelayRowVisibility();
  cfgRawYamlInput.value = buildYamlFromSettingsForm();
  markSettingsTabDirty(true);
});

cfgIndentTypeSelect.addEventListener("change", () => {
  updateTabSizeRowVisibility();
  cfgRawYamlInput.value = buildYamlFromSettingsForm();
  markSettingsTabDirty(true);
});

cfgRawYamlInput.addEventListener("input", () => {
  syncSettingsFormFromYamlText(cfgRawYamlInput.value);
  markSettingsTabDirty(true);
});

btnCfgScopeGlobal.addEventListener("click", () => void loadSettingsScope("global"));
btnCfgScopeWorkspace.addEventListener("click", () => void loadSettingsScope("workspace"));
$("btn-cfg-reload").addEventListener("click", () => void loadSettingsScope(activeSettingsScope));
$("btn-cfg-save").addEventListener("click", () => void saveSettingsScope());

cfgConstantsFilterInput?.addEventListener("input", () => {
  renderSettingsConstantsTable();
});

btnCfgResetAllConstants?.addEventListener("click", () => {
  settingsConstantOverrides = {};
  renderSettingsConstantsTable();
  cfgRawYamlInput.value = buildYamlFromSettingsForm();
  markSettingsTabDirty(true);
});

$("btn-cfg-browse-python").addEventListener("click", async () => {
  if (!requireTauri()) return;
  const picked = await backend.pickPythonBinary(rootDir);
  if (picked) {
    cfgPythonPathInput.value = picked;
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  }
});

$("btn-cfg-browse-dir").addEventListener("click", async () => {
  if (!requireTauri()) return;
  const picked = await backend.pickFolder(rootDir);
  if (picked) {
    cfgStartupDirInput.value = picked;
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  }
});

$("btn-cfg-browse-startup-file")?.addEventListener("click", async () => {
  if (!requireTauri()) return;
  const picked = await backend.pickPythonBinary(rootDir);
  if (picked) {
    cfgStartupFileInput.value = picked;
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  }
});

async function refreshInterpreterBadge() {
  if (!backend.inTauri) return;
  try {
    const res = await backend.listPythonInterpreters(rootDir);
    const active =
      (activeInterpreterPath ? res.interpreters.find((i) => i.path === activeInterpreterPath) : null) ??
      res.interpreters.find((i) => i.path === res.current);
    if (active) {
      updateActiveInterpreterUI(active);
    }
  } catch {
    // ignore at startup
  }
}

async function autoSelectWorkspacePython(folderPath: string) {
  if (!backend.inTauri) return;
  try {
    const res = await backend.listPythonInterpreters(folderPath);
    const wsVenv = res.interpreters.find((i) => i.label.includes("(workspace "));
    if (wsVenv && wsVenv.path !== res.current) {
      const info = await backend.setPythonInterpreter(wsVenv.path);
      updateActiveInterpreterUI(info);
      await resetSession(true);
      setStatus(`Opened folder ${folderPath} · Switched Python to ${info.label}`);
    } else {
      await refreshInterpreterBadge();
    }
  } catch {
    // ignore
  }
}

async function openPythonDialog(): Promise<boolean> {
  if (!requireTauri()) return true;
  pythonDialogError.hidden = true;
  pythonListEl.innerHTML = `<div class="tree-empty">Scanning Python environments…</div>`;
  pythonDialog.returnValue = "";

  const bindCheck = $<HTMLInputElement>("python-bind-to-file");
  const bindLabel = $("python-bind-file-label");
  const btnUnbind = $<HTMLButtonElement>("btn-unbind-file-python");
  const cur = activeTab();
  const isNotebookTab = !cur || !cur.kind || cur.kind === "notebook";
  $("python-file-bind-row").hidden = !isNotebookTab;
  bindCheck.checked = true;

  if (currentPath && isNotebookTab) {
    const shortName = currentPath.split(/[\\/]/).pop() ?? currentPath;
    bindLabel.innerHTML = `Assign interpreter to <strong>${shortName}</strong> (stored in <code>~/.physpy/file_interpreters.json</code>, not inside the <code>.ppy</code> file)`;
    btnUnbind.hidden = !cur?.fileBoundInterpreter;
  } else if (isNotebookTab) {
    bindLabel.innerHTML = `Assign interpreter to this tab (saved to <code>~/.physpy/file_interpreters.json</code> when the file is saved)`;
    btnUnbind.hidden = true;
  } else {
    btnUnbind.hidden = true;
  }

  pythonDialog.showModal();

  try {
    const res = await backend.listPythonInterpreters(rootDir);
    pythonCustomInput.value = res.current;
    pythonListEl.innerHTML = "";
    for (const item of res.interpreters) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "python-option" + (item.path === res.current ? " selected" : "");
      btn.innerHTML = `<span class="py-opt-label"></span><code class="py-opt-path"></code>`;
      btn.querySelector(".py-opt-label")!.textContent = item.label;
      btn.querySelector(".py-opt-path")!.textContent = item.path;
      btn.addEventListener("click", () => {
        pythonCustomInput.value = item.path;
        for (const el of pythonListEl.querySelectorAll(".python-option")) {
          el.classList.toggle("selected", el === btn);
        }
      });
      btn.addEventListener("dblclick", () => {
        pythonCustomInput.value = item.path;
        void applyPythonSelection();
      });
      pythonListEl.append(btn);
    }
  } catch (e) {
    pythonListEl.innerHTML = `<div class="tree-empty">${String(e)}</div>`;
  }
  return true;
}

async function applyPythonSelection() {
  const chosen = pythonCustomInput.value.trim();
  if (!chosen) return;
  const bindCheck = $<HTMLInputElement>("python-bind-to-file");
  const cur = activeTab();
  const isNotebookTab = !cur || !cur.kind || cur.kind === "notebook";
  const shouldBind = Boolean(isNotebookTab && bindCheck.checked);

  try {
    let info: backend.PythonInterpreterInfo;
    if (shouldBind && currentPath) {
      const bound = await backend.setFileInterpreter(currentPath, chosen);
      info = bound ?? (await backend.setPythonInterpreter(chosen));
      updateActiveInterpreterUI(info, true);
    } else {
      info = await backend.setPythonInterpreter(chosen);
      updateActiveInterpreterUI(info, shouldBind);
    }
    await resetSession(true);
    const shortFile = currentPath ? currentPath.split(/[\\/]/).pop() : null;
    setStatus(
      shouldBind && shortFile
        ? `Assigned ${info.label} (${info.path}) to ${shortFile} in ~/.physpy/file_interpreters.json`
        : `Switched Python interpreter to ${info.label} (${info.path})`,
    );
    pythonDialog.close();
  } catch (e) {
    pythonDialogError.hidden = false;
    pythonDialogError.textContent = String(e);
  }
}

$("btn-unbind-file-python").addEventListener("click", async () => {
  if (!currentPath) return;
  try {
    await backend.setFileInterpreter(currentPath, null);
    const cur = activeTab();
    if (cur) cur.fileBoundInterpreter = false;
    if (activeInterpreterInfo) {
      updateActiveInterpreterUI(activeInterpreterInfo, false);
    }
    const shortFile = currentPath.split(/[\\/]/).pop() ?? currentPath;
    setStatus(`Removed custom interpreter binding for ${shortFile}`);
    pythonDialog.close();
  } catch (e) {
    pythonDialogError.hidden = false;
    pythonDialogError.textContent = String(e);
  }
});

pythonDialog.addEventListener("close", () => {
  pythonDialog.returnValue = "";
});

$<HTMLFormElement>("python-dialog-form").addEventListener("submit", (e) => {
  const submitter = e.submitter as HTMLButtonElement | null;
  if (submitter?.value === "apply") {
    e.preventDefault();
    void applyPythonSelection();
  }
});

let managedPythonSetupRunning = false;

async function runManagedPythonSetup(reset: boolean): Promise<void> {
  if (!backend.inTauri || managedPythonSetupRunning) return;
  managedPythonSetupRunning = true;

  const setupDialog = $<HTMLDialogElement>("python-setup-dialog");
  const progressBar = $("python-setup-progress-bar");
  const statusEl = $("python-setup-status");
  const errorEl = $("python-setup-error");
  const closeBtn = $<HTMLButtonElement>("btn-python-setup-close");
  const retryBtn = $<HTMLButtonElement>("btn-python-setup-retry");

  progressBar.style.width = "5%";
  statusEl.textContent = reset
    ? "Resetting built-in Python environment…"
    : "Preparing built-in Python environment…";
  errorEl.hidden = true;
  errorEl.textContent = "";
  closeBtn.hidden = true;
  retryBtn.hidden = true;

  if (!setupDialog.open) {
    setupDialog.showModal();
  }

  const unlisten = await backend.onManagedPythonProgress((p) => {
    progressBar.style.width = `${Math.max(5, Math.min(100, p.progress))}%`;
    statusEl.textContent = p.message;
    if (p.error) {
      errorEl.hidden = false;
      errorEl.textContent = p.error;
    }
  });

  try {
    const info = await backend.setupManagedPython(reset);
    updateActiveInterpreterUI(info);
    await resetSession(true);
    setStatus(`Built-in Python ${info.version} is ready (${info.path})`);
    if (setupDialog.open) setupDialog.close();
  } catch (e) {
    errorEl.hidden = false;
    errorEl.textContent = String(e);
    closeBtn.hidden = false;
    retryBtn.hidden = false;
  } finally {
    unlisten();
    managedPythonSetupRunning = false;
  }
}

$("btn-reset-managed-python").addEventListener("click", () => {
  if (pythonDialog.open) pythonDialog.close();
  void runManagedPythonSetup(true);
});

$("btn-python-setup-close").addEventListener("click", () => {
  const setupDialog = $<HTMLDialogElement>("python-setup-dialog");
  if (setupDialog.open) setupDialog.close();
});

$("btn-python-setup-retry").addEventListener("click", () => {
  void runManagedPythonSetup(true);
});

$("btn-browse-python").addEventListener("click", async () => {
  const picked = await backend.pickPythonBinary(rootDir);
  if (picked) {
    pythonCustomInput.value = picked;
  }
});

// --- Jupyter Notebook (.ipynb -> .ppy) Import Modal Dialog ----------------

let activeIpynbRawJson = "";
let activeIpynbConvertedPpy = "";

function refreshIpynbPreview() {
  if (!activeIpynbRawJson) return;
  const res = convertIpynbToPpy(activeIpynbRawJson, {
    autoExport: ipynbOptExport.checked,
    convertPltShow: ipynbOptPlt.checked,
  });
  activeIpynbConvertedPpy = res.ppySource;

  if (!res.ok) {
    ipynbStatusBanner.className = "ipynb-status-banner is-error";
    ipynbStatusBanner.textContent = `✗ Import failed: ${res.error ?? "Unknown error"}`;
    ipynbPreviewEl.textContent = "";
    btnSaveIpynb.disabled = true;
    return;
  }

  const details: string[] = [
    `${res.codeCellCount} code cell${res.codeCellCount === 1 ? "" : "s"}`,
  ];
  if (res.markdownCellCount > 0) {
    details.push(`${res.markdownCellCount} markdown block${res.markdownCellCount === 1 ? "" : "s"}`);
  }
  if (res.autoExportedNames.length > 0) {
    details.push(`auto-exported: ${res.autoExportedNames.join(", ")}`);
  }
  if (res.convertedPlotsCount > 0) {
    details.push(`${res.convertedPlotsCount} plt.show() → plot plt`);
  }

  ipynbStatusBanner.className = "ipynb-status-banner is-ok";
  ipynbStatusBanner.textContent = `✓ Successfully converted to PhysPy format (${details.join(" · ")})`;
  ipynbPreviewEl.textContent = res.ppySource;
  btnSaveIpynb.disabled = false;
}

async function openIpynbImportDialog(ipynbPath: string) {
  if (!requireTauri()) return;
  ipynbDialogError.hidden = true;
  activeIpynbRawJson = "";
  activeIpynbConvertedPpy = "";
  const defaultTarget = ipynbPath.replace(/\.ipynb$/i, "") + ".ppy";
  ipynbTargetInput.value = defaultTarget;
  ipynbStatusBanner.className = "ipynb-status-banner";
  ipynbStatusBanner.textContent = "Reading Jupyter Notebook…";
  ipynbPreviewEl.textContent = "";
  btnSaveIpynb.disabled = true;
  ipynbDialog.returnValue = "";
  ipynbDialog.showModal();

  try {
    activeIpynbRawJson = await backend.readFileByPath(ipynbPath);
    refreshIpynbPreview();
  } catch (e) {
    ipynbStatusBanner.className = "ipynb-status-banner is-error";
    ipynbStatusBanner.textContent = `✗ Could not read file: ${String(e)}`;
    btnSaveIpynb.disabled = true;
  }
}

async function saveImportedIpynb() {
  const targetPath = ipynbTargetInput.value.trim();
  if (!targetPath) {
    ipynbDialogError.hidden = false;
    ipynbDialogError.textContent = "Please provide a destination .ppy file path.";
    return;
  }
  if (!activeIpynbConvertedPpy) return;
  const finalPath = targetPath.endsWith(".ppy") ? targetPath : `${targetPath}.ppy`;
  try {
    await backend.writeFileByPath(finalPath, activeIpynbConvertedPpy);
    ipynbDialog.close();
    await refreshFileTree();
    await openFileByPath(finalPath);
    setStatus(`Imported Jupyter Notebook to ${finalPath}`);
  } catch (e) {
    ipynbDialogError.hidden = false;
    ipynbDialogError.textContent = `Failed to save file: ${String(e)}`;
  }
}

ipynbOptExport.addEventListener("change", refreshIpynbPreview);
ipynbOptPlt.addEventListener("change", refreshIpynbPreview);

$("btn-browse-ipynb-target").addEventListener("click", async () => {
  const picked = await backend.pickSavePpyPath(ipynbTargetInput.value.trim() || "imported.ppy");
  if (picked) {
    ipynbTargetInput.value = picked;
  }
});

ipynbDialog.addEventListener("close", () => {
  ipynbDialog.returnValue = "";
});

$<HTMLFormElement>("ipynb-dialog-form").addEventListener("submit", (e) => {
  const submitter = e.submitter as HTMLButtonElement | null;
  if (submitter?.value === "save") {
    e.preventDefault();
    void saveImportedIpynb();
  }
});

// --- Matrix Dialog (Visual Grid Editor) -----------------------------------

let matrixCurrentTargetView: EditorView | null = null;

function getMatrixDimensions(): { rows: number; cols: number } {
  const r = Math.max(1, Math.min(8, parseInt(matrixRowsInput.value, 10) || 2));
  const c = Math.max(1, Math.min(8, parseInt(matrixColsInput.value, 10) || 2));
  return { rows: r, cols: c };
}

function updateMatrixPreview() {
  const { rows, cols } = getMatrixDimensions();
  const latexRows: string[] = [];

  for (let r = 0; r < rows; r++) {
    const rowVals: string[] = [];
    for (let c = 0; c < cols; c++) {
      const inp = matrixInputsGrid.querySelector<HTMLInputElement>(`input[data-r="${r}"][data-c="${c}"]`);
      const val = inp?.value.trim() || "0";
      rowVals.push(val.replace(/j\b/g, "i").replace(/\\([a-zA-Z]+)/g, "$1"));
    }
    latexRows.push(rowVals.join(" & "));
  }

  const varName = matrixVarName.value.trim();
  const prefix = varName ? `${varName} = ` : "";
  const latex = `${prefix}\\begin{pmatrix}\n${latexRows.join(" \\\\[0.5em]\n")}\n\\end{pmatrix}`;

  try {
    katex.render(latex, matrixPreviewRender, { displayMode: true, throwOnError: false });
  } catch (err) {
    matrixPreviewRender.textContent = latex;
  }
}

function buildMatrixInputsGrid(preserveExisting = true) {
  const { rows, cols } = getMatrixDimensions();
  const existingValues: Map<string, string> = new Map();

  if (preserveExisting) {
    const currentInputs = matrixInputsGrid.querySelectorAll<HTMLInputElement>("input");
    currentInputs.forEach((inp) => {
      const r = inp.getAttribute("data-r");
      const c = inp.getAttribute("data-c");
      if (r !== null && c !== null) {
        existingValues.set(`${r},${c}`, inp.value);
      }
    });
  }

  matrixInputsGrid.innerHTML = "";
  matrixInputsGrid.style.gridTemplateColumns = `repeat(${cols}, minmax(60px, 1fr))`;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "matrix-cell-inp";
      inp.setAttribute("data-r", String(r));
      inp.setAttribute("data-c", String(c));
      inp.placeholder = "0";
      inp.spellcheck = false;

      const prevVal = existingValues.get(`${r},${c}`);
      inp.value = prevVal !== undefined ? prevVal : (r === c ? "1" : "0");

      inp.addEventListener("input", () => updateMatrixPreview());
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (r === rows - 1 && c === cols - 1) {
            submitMatrixDialog();
          } else {
            const nextC = (c + 1) % cols;
            const nextR = nextC === 0 ? r + 1 : r;
            const nextInp = matrixInputsGrid.querySelector<HTMLInputElement>(`input[data-r="${nextR}"][data-c="${nextC}"]`);
            nextInp?.focus();
            nextInp?.select();
          }
        } else if (e.key === "ArrowRight" && inp.selectionStart === inp.value.length) {
          const nextInp = matrixInputsGrid.querySelector<HTMLInputElement>(`input[data-r="${r}"][data-c="${c + 1}"]`);
          if (nextInp) { nextInp.focus(); nextInp.select(); }
        } else if (e.key === "ArrowLeft" && inp.selectionStart === 0) {
          const prevInp = matrixInputsGrid.querySelector<HTMLInputElement>(`input[data-r="${r}"][data-c="${c - 1}"]`);
          if (prevInp) { prevInp.focus(); prevInp.select(); }
        } else if (e.key === "ArrowDown") {
          const downInp = matrixInputsGrid.querySelector<HTMLInputElement>(`input[data-r="${r + 1}"][data-c="${c}"]`);
          if (downInp) { downInp.focus(); downInp.select(); }
        } else if (e.key === "ArrowUp") {
          const upInp = matrixInputsGrid.querySelector<HTMLInputElement>(`input[data-r="${r - 1}"][data-c="${c}"]`);
          if (upInp) { upInp.focus(); upInp.select(); }
        }
      });

      matrixInputsGrid.append(inp);
    }
  }

  updateMatrixPreview();
}

function openMatrixDialog(targetView?: EditorView) {
  if (targetView) {
    matrixCurrentTargetView = targetView;
  } else {
    const focused = cells.find((c) => c.view.hasFocus);
    matrixCurrentTargetView = focused ? focused.view : (cells[0]?.view ?? null);
  }

  buildMatrixInputsGrid(false);
  matrixDialog.showModal();
  setTimeout(() => {
    const first = matrixInputsGrid.querySelector<HTMLInputElement>("input");
    first?.focus();
    first?.select();
  }, 50);
}

function submitMatrixDialog() {
  const { rows, cols } = getMatrixDimensions();
  const rowLines: string[] = [];

  for (let r = 0; r < rows; r++) {
    const rowVals: string[] = [];
    for (let c = 0; c < cols; c++) {
      const inp = matrixInputsGrid.querySelector<HTMLInputElement>(`input[data-r="${r}"][data-c="${c}"]`);
      const val = inp?.value.trim() || "0";
      rowVals.push(val);
    }
    rowLines.push(rowVals.join(", "));
  }

  let code = "";
  const varName = matrixVarName.value.trim();
  const assign = varName ? `${varName} = ` : "";

  if (rows === 1) {
    code = `${assign}[${rowLines[0]}]`;
  } else {
    const formatted = rowLines.map((line, idx) => {
      const isLast = idx === rows - 1;
      return `    ${line}${isLast ? "" : " ;"}`;
    }).join("\n");
    code = `${assign}[\n${formatted}\n]`;
  }

  if (matrixCurrentTargetView) {
    const state = matrixCurrentTargetView.state;
    const sel = state.selection.main;
    matrixCurrentTargetView.dispatch({
      changes: { from: sel.from, to: sel.to, insert: code },
      selection: { anchor: sel.from + code.length },
    });
    matrixCurrentTargetView.focus();
  }

  matrixDialog.close();
  markDirty();
}

btnInsertMatrix.addEventListener("click", () => openMatrixDialog());
btnCloseMatrixDialog.addEventListener("click", () => matrixDialog.close());
btnCancelMatrix.addEventListener("click", () => matrixDialog.close());
matrixRowsInput.addEventListener("change", () => buildMatrixInputsGrid(true));
matrixColsInput.addEventListener("change", () => buildMatrixInputsGrid(true));
matrixVarName.addEventListener("input", () => updateMatrixPreview());

document.querySelectorAll<HTMLButtonElement>(".matrix-preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const r = btn.getAttribute("data-r");
    const c = btn.getAttribute("data-c");
    if (r && c) {
      matrixRowsInput.value = r;
      matrixColsInput.value = c;
      buildMatrixInputsGrid(false);
    }
  });
});

matrixDialogForm.addEventListener("submit", (e) => {
  const submitter = e.submitter as HTMLButtonElement | null;
  if (submitter?.value === "insert") {
    e.preventDefault();
    submitMatrixDialog();
  }
});

// --- Static HTML Export Dialog ----------------------------------------------

function openExportHtmlDialog() {
  const tab = activeTab();
  if (!tab || tab.kind === "settings" || tab.kind === "csv" || tab.kind === "latex") {
    setStatus("Static HTML export is available for Python notebooks.");
    return;
  }

  // Pre-fill default title based on current filename
  const baseName = currentPath
    ? currentPath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") ?? ""
    : tab.untitledName.replace(/\.[^.]+$/, "");
  exportHtmlDocTitle.value = baseName;
  exportHtmlCodeMode.value = "folded";

  // Build cell selection list
  exportHtmlCellList.innerHTML = "";
  if (cells.length === 0) {
    exportHtmlCellList.innerHTML = `<div style="padding:10px;color:var(--dim);font-size:12px;">Notebook has no cells.</div>`;
  } else {
    cells.forEach((c, idx) => {
      const row = document.createElement("label");
      row.className = "export-cell-row";

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = true;
      cb.dataset.cellId = String(c.id);

      const idxSpan = document.createElement("span");
      idxSpan.className = "export-cell-idx";
      idxSpan.textContent = `#${idx + 1}`;

      const kindBadge = document.createElement("span");
      kindBadge.className = `export-cell-kind ${c.kind}`;
      kindBadge.textContent =
        c.kind === "markdown"
          ? "MD"
          : c.kind === "media"
            ? "MEDIA"
            : c.kind === "deps"
              ? "DEPS"
              : "CODE";

      const descSpan = document.createElement("span");
      descSpan.className = "export-cell-preview";
      const rawText =
        c.title.trim() ||
        c.view.state.doc.sliceString(0, 60).trim().replace(/\s+/g, " ") ||
        "(empty)";
      descSpan.textContent = rawText;
      descSpan.title = rawText;

      const pillsWrap = document.createElement("span");
      pillsWrap.className = "export-cell-badges";

      const hasPlots = Boolean(c.lastPlots && c.lastPlots.length > 0);
      const hasTables = Boolean(c.lastTables && c.lastTables.length > 0);
      const hasOut = Boolean(
        c.lastFullStdout.trim() || c.lastNonTableStdout.trim() || c.lastLatex,
      );
      const hasErr = Boolean(c.lastStderr.trim());

      if (hasPlots) {
        const p = document.createElement("span");
        p.className = "export-output-pill";
        p.textContent = "plot";
        pillsWrap.appendChild(p);
      }
      if (hasTables) {
        const p = document.createElement("span");
        p.className = "export-output-pill";
        p.textContent = "table";
        pillsWrap.appendChild(p);
      }
      if (hasOut) {
        const p = document.createElement("span");
        p.className = "export-output-pill";
        p.textContent = "out";
        pillsWrap.appendChild(p);
      }
      if (hasErr) {
        const p = document.createElement("span");
        p.className = "export-output-pill";
        p.style.color = "var(--danger)";
        p.textContent = "err";
        pillsWrap.appendChild(p);
      }

      row.append(cb, idxSpan, kindBadge, descSpan, pillsWrap);
      exportHtmlCellList.appendChild(row);
    });
  }

  exportHtmlDialog.showModal();
}

btnExportSelectAll.addEventListener("click", () => {
  exportHtmlCellList.querySelectorAll<HTMLInputElement>("input[type='checkbox']").forEach((cb) => {
    cb.checked = true;
  });
});

btnExportDeselectAll.addEventListener("click", () => {
  exportHtmlCellList.querySelectorAll<HTMLInputElement>("input[type='checkbox']").forEach((cb) => {
    cb.checked = false;
  });
});

btnExportSelectOutputs.addEventListener("click", () => {
  cells.forEach((c) => {
    const cb = exportHtmlCellList.querySelector<HTMLInputElement>(
      `input[data-cell-id="${c.id}"]`,
    );
    if (!cb) return;
    if (c.kind === "markdown" || c.kind === "media") {
      cb.checked = true;
    } else if (c.kind === "code") {
      const hasContent = Boolean(
        (c.lastPlots && c.lastPlots.length > 0) ||
          (c.lastTables && c.lastTables.length > 0) ||
          c.lastFullStdout.trim() ||
          c.lastNonTableStdout.trim() ||
          c.lastLatex ||
          c.lastStderr.trim(),
      );
      cb.checked = hasContent;
    } else {
      cb.checked = false;
    }
  });
});

btnCancelExportHtml.addEventListener("click", () => {
  exportHtmlDialog.close();
});

exportHtmlForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const selectedIds = new Set<number>();
  exportHtmlCellList
    .querySelectorAll<HTMLInputElement>("input[type='checkbox']:checked")
    .forEach((cb) => {
      const id = Number(cb.dataset.cellId);
      if (!Number.isNaN(id)) selectedIds.add(id);
    });

  if (selectedIds.size === 0) {
    setStatus("No cells selected for HTML export.");
    return;
  }

  const title = exportHtmlDocTitle.value.trim();
  const codeVisibility = (exportHtmlCodeMode.value || "folded") as CodeExportVisibility;
  const notebookName = currentPath
    ? currentPath.split(/[\\/]/).pop() ?? "notebook.ppy"
    : (activeTab()?.untitledName ?? "notebook.ppy");

  exportHtmlDialog.close();

  try {
    const html = generateStaticNotebookHtml(cells, {
      title,
      notebookName,
      documentPath: currentPath,
      codeVisibility,
      selectedCellIds: selectedIds,
    });

    let defaultPath: string;
    if (currentPath) {
      defaultPath = currentPath.replace(/\.ppy$/i, "") + ".html";
    } else {
      defaultPath = notebookName.replace(/\.ppy$/i, "") + ".html";
    }

    const saved = await backend.exportHtmlFile(html, defaultPath);
    if (saved) {
      setStatus(`Exported static HTML report to ${saved}`);
    }
  } catch (err) {
    setStatus(`Failed to export HTML: ${String(err)}`);
  }
});

// --- Cloud Publish (Firebase) -----------------------------------------------

interface PendingCloudReport {
  html: string;
  title: string;
  notebookName: string;
}

let pendingCloudReport: PendingCloudReport | null = null;

function collectExportHtmlPayload(): PendingCloudReport | null {
  const selectedIds = new Set<number>();
  exportHtmlCellList
    .querySelectorAll<HTMLInputElement>("input[type='checkbox']:checked")
    .forEach((cb) => {
      const id = Number(cb.dataset.cellId);
      if (!Number.isNaN(id)) selectedIds.add(id);
    });

  if (selectedIds.size === 0) {
    setStatus("No cells selected for HTML export.");
    return null;
  }

  const title = exportHtmlDocTitle.value.trim();
  const codeVisibility = (exportHtmlCodeMode.value || "folded") as CodeExportVisibility;
  const notebookName = currentPath
    ? currentPath.split(/[\\/]/).pop() ?? "notebook.ppy"
    : (activeTab()?.untitledName ?? "notebook.ppy");

  const html = generateStaticNotebookHtml(cells, {
    title,
    notebookName,
    documentPath: currentPath,
    codeVisibility,
    selectedCellIds: selectedIds,
  });

  return {
    html,
    title: title || notebookName.replace(/\.ppy$/i, ""),
    notebookName,
  };
}

function setCloudAuthError(msg: string | null) {
  if (!msg) {
    cloudAuthError.hidden = true;
    cloudAuthError.textContent = "";
  } else {
    cloudAuthError.hidden = false;
    cloudAuthError.textContent = msg;
  }
}

function setCloudPublishError(msg: string | null) {
  if (!msg) {
    cloudPublishError.hidden = true;
    cloudPublishError.textContent = "";
  } else {
    cloudPublishError.hidden = false;
    cloudPublishError.textContent = msg;
  }
}

async function refreshCloudReportsList() {
  if (!getCurrentCloudUser()) return;
  cloudQuotaText.textContent = "Loading reports…";
  setCloudPublishError(null);
  try {
    const res = await listMyPublishedReports();
    cloudQuotaText.textContent = `Plan: ${res.plan.toUpperCase()} · ${res.reportsCount} / ${res.maxReports} reports`;
    cloudReportsList.innerHTML = "";
    if (res.reports.length === 0) {
      cloudReportsList.innerHTML = `<div class="cloud-reports-empty">No published reports yet.</div>`;
      return;
    }
    for (const item of res.reports) {
      const row = document.createElement("div");
      row.className = "cloud-report-row";

      const info = document.createElement("div");
      info.className = "cloud-report-info";

      const titleEl = document.createElement("div");
      titleEl.className = "cloud-report-title";
      titleEl.textContent = item.title || item.notebookName;

      const metaEl = document.createElement("div");
      metaEl.className = "cloud-report-meta";
      const kb = Math.max(1, Math.round(item.sizeBytes / 1024));
      metaEl.textContent = `${kb} KB · ${item.views} views · /r/${item.reportId}`;

      info.appendChild(titleEl);
      info.appendChild(metaEl);

      const actions = document.createElement("div");
      actions.className = "cloud-report-actions";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "export-link-btn";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", async () => {
        await navigator.clipboard.writeText(item.url);
        copyBtn.textContent = "Copied!";
        setTimeout(() => {
          copyBtn.textContent = "Copy";
        }, 1500);
      });

      const openLink = document.createElement("a");
      openLink.href = item.url;
      openLink.target = "_blank";
      openLink.rel = "noopener noreferrer";
      openLink.className = "export-link-btn";
      openLink.textContent = "Open";
      openLink.addEventListener("click", (e) => {
        e.preventDefault();
        void backend.openExternalUrl(item.url);
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "export-link-btn";
      delBtn.style.color = "#f87171";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        delBtn.disabled = true;
        try {
          await deletePublishedReport(item.reportId);
          await refreshCloudReportsList();
        } catch (err) {
          setCloudPublishError(`Delete failed: ${String(err)}`);
          delBtn.disabled = false;
        }
      });

      actions.appendChild(copyBtn);
      actions.appendChild(openLink);
      actions.appendChild(delBtn);

      row.appendChild(info);
      row.appendChild(actions);
      cloudReportsList.appendChild(row);
    }
  } catch (err) {
    cloudQuotaText.textContent = "Could not load reports";
    setCloudPublishError(err instanceof Error ? err.message : String(err));
  }
}

function updateAiProviderRowsVisibility() {
  const isCloud = cfgAiProviderSelect.value === "physpy_cloud";
  cfgAiCloudPanel.hidden = !isCloud;
  cfgAiLocalModelRow.hidden = isCloud;
  cfgAiApiKeyRow.hidden = isCloud;
  if (isCloud && getCurrentCloudUser()) {
    void refreshSettingsCloudStatus();
  }
}

async function refreshSettingsCloudStatus() {
  const user = getCurrentCloudUser();
  if (!user) return;
  cfgCloudUserInfo.textContent = `${user.email || user.uid} · Loading quota…`;
  try {
    const st = await getCloudAccountStatus();
    cfgCloudUserInfo.textContent = `${st.email || st.uid} · ${st.plan.toUpperCase()} (${st.aiRequestsToday}/${st.aiDailyLimit} AI today)`;
  } catch {
    cfgCloudUserInfo.textContent = `${user.email || user.uid} · Signed in`;
  }
}

cfgAiProviderSelect.addEventListener("change", () => {
  updateAiProviderRowsVisibility();
});

btnCfgCloudSignin.addEventListener("click", async () => {
  cfgCloudAuthError.hidden = true;
  btnCfgCloudSignin.disabled = true;
  try {
    await signInCloud(cfgCloudEmailInput.value.trim(), cfgCloudPasswordInput.value);
  } catch (err) {
    cfgCloudAuthError.hidden = false;
    cfgCloudAuthError.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    btnCfgCloudSignin.disabled = false;
  }
});

btnCfgCloudSignup.addEventListener("click", async () => {
  cfgCloudAuthError.hidden = true;
  const email = cfgCloudEmailInput.value.trim();
  const password = cfgCloudPasswordInput.value;
  if (!email || password.length < 6) {
    cfgCloudAuthError.hidden = false;
    cfgCloudAuthError.textContent = "Enter a valid email and a password of at least 6 characters.";
    return;
  }
  btnCfgCloudSignup.disabled = true;
  try {
    await signUpCloud(email, password);
  } catch (err) {
    cfgCloudAuthError.hidden = false;
    cfgCloudAuthError.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    btnCfgCloudSignup.disabled = false;
  }
});

btnCfgCloudSignout.addEventListener("click", async () => {
  await signOutCloud();
});

onCloudAuthChange((user) => {
  if (user) {
    cloudAuthForm.hidden = true;
    cloudPublishView.hidden = false;
    cloudUserBadge.hidden = false;
    cloudUserBadge.textContent = user.email || user.uid;
    cfgCloudSignedOut.hidden = true;
    cfgCloudSignedIn.hidden = false;
    void refreshSettingsCloudStatus();
    if (publishCloudDialog.open) {
      void refreshCloudReportsList();
    }
  } else {
    cloudAuthForm.hidden = false;
    cloudPublishView.hidden = true;
    cloudUserBadge.hidden = true;
    cloudUserBadge.textContent = "";
    cloudResultBox.hidden = true;
    cfgCloudSignedOut.hidden = false;
    cfgCloudSignedIn.hidden = true;
    cfgCloudUserInfo.textContent = "Signed out";
  }
});

btnPublishHtmlCloud.addEventListener("click", () => {
  const payload = collectExportHtmlPayload();
  if (!payload) return;
  pendingCloudReport = payload;
  exportHtmlDialog.close();
  cloudResultBox.hidden = true;
  setCloudAuthError(null);
  setCloudPublishError(null);
  btnCloudPublishNow.disabled = false;
  btnCloudPublishNow.textContent = "Publish Current Report";
  publishCloudDialog.showModal();
  if (getCurrentCloudUser()) {
    void refreshCloudReportsList();
  }
});

btnCloudCloseAuth.addEventListener("click", () => publishCloudDialog.close());
btnCloudClose.addEventListener("click", () => publishCloudDialog.close());

cloudAuthForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  setCloudAuthError(null);
  btnCloudSignin.disabled = true;
  try {
    await signInCloud(cloudAuthEmail.value.trim(), cloudAuthPassword.value);
  } catch (err) {
    setCloudAuthError(err instanceof Error ? err.message : String(err));
  } finally {
    btnCloudSignin.disabled = false;
  }
});

btnCloudSignup.addEventListener("click", async () => {
  setCloudAuthError(null);
  const email = cloudAuthEmail.value.trim();
  const password = cloudAuthPassword.value;
  if (!email || password.length < 6) {
    setCloudAuthError("Enter a valid email and a password of at least 6 characters.");
    return;
  }
  btnCloudSignup.disabled = true;
  try {
    await signUpCloud(email, password);
  } catch (err) {
    setCloudAuthError(err instanceof Error ? err.message : String(err));
  } finally {
    btnCloudSignup.disabled = false;
  }
});

btnCloudSignout.addEventListener("click", async () => {
  await signOutCloud();
});

btnCloudRefresh.addEventListener("click", () => {
  void refreshCloudReportsList();
});

btnCloudCopyUrl.addEventListener("click", async () => {
  if (!cloudResultUrl.value) return;
  await navigator.clipboard.writeText(cloudResultUrl.value);
  btnCloudCopyUrl.textContent = "Copied!";
  setTimeout(() => {
    btnCloudCopyUrl.textContent = "Copy";
  }, 1500);
});

cloudResultOpen.addEventListener("click", (e) => {
  e.preventDefault();
  if (cloudResultUrl.value) {
    void backend.openExternalUrl(cloudResultUrl.value);
  }
});

btnCloudPublishNow.addEventListener("click", async () => {
  if (!pendingCloudReport) return;
  setCloudPublishError(null);
  btnCloudPublishNow.disabled = true;
  btnCloudPublishNow.textContent = "Publishing…";
  try {
    const res = await publishHtmlReport(pendingCloudReport);
    cloudResultUrl.value = res.url;
    cloudResultOpen.href = res.url;
    cloudResultBox.hidden = false;
    setStatus(`Published report online: ${res.url}`);
    await refreshCloudReportsList();
  } catch (err) {
    setCloudPublishError(err instanceof Error ? err.message : String(err));
  } finally {
    btnCloudPublishNow.disabled = false;
    btnCloudPublishNow.textContent = "Publish Current Report";
  }
});

// --- Collapsible File Explorer Sidebar ------------------------------------

function toggleSidebar(): boolean {
  sidebarEl.hidden = !sidebarEl.hidden;
  return true;
}

function highlightActiveFileInTree() {
  for (const row of fileTreeEl.querySelectorAll<HTMLElement>(".tree-row")) {
    row.classList.toggle("active", row.dataset.path === currentPath);
  }
}

function isMediaFilename(name: string): boolean {
  return /\.(pdf|png|jpe?g|webp|svg|gif)$/i.test(name);
}

function fileIcon(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".ppy")) return "📘";
  if (lower.endsWith(".ipynb")) return "📓";
  if (lower.endsWith(".tex") || lower.endsWith(".bib") || lower.endsWith(".sty") || lower.endsWith(".cls")) return "𝑳";
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) return "📊";
  if (lower.endsWith(".py")) return "🐍";
  if (lower.endsWith(".pdf")) return "📕";
  if (/\.(png|jpe?g|webp|svg|gif)$/.test(lower)) return "🖼";
  if (lower.endsWith(".md") || lower.endsWith(".txt")) return "📄";
  if (lower.endsWith(".json") || lower.endsWith(".toml") || lower.endsWith(".yaml") || lower.endsWith(".yml")) return "⚙";
  if (lower.endsWith(".physpy-proj")) return "🗂";
  return "❓";
}

function validateEntryName(value: string): string | null {
  if (!value) return "Name cannot be empty.";
  if (value === "." || value === "..") return "Invalid name.";
  if (/[\\/]/.test(value)) return "Name cannot contain path separators (/ or \\).";
  return null;
}

function openTextPromptDialog(opts: {
  title: string;
  label: string;
  defaultValue?: string;
  confirmLabel?: string;
  selectStem?: boolean;
  validate?: (value: string) => string | null;
}): Promise<string | null> {
  const dialog = document.getElementById("text-prompt-dialog") as HTMLDialogElement | null;
  const form = document.getElementById("text-prompt-form") as HTMLFormElement | null;
  const titleEl = document.getElementById("text-prompt-title") as HTMLHeadingElement | null;
  const labelEl = document.getElementById("text-prompt-label") as HTMLLabelElement | null;
  const inputEl = document.getElementById("text-prompt-input") as HTMLInputElement | null;
  const errorEl = document.getElementById("text-prompt-error") as HTMLParagraphElement | null;
  const cancelBtn = document.getElementById("btn-cancel-text-prompt") as HTMLButtonElement | null;
  const confirmBtn = document.getElementById("btn-confirm-text-prompt") as HTMLButtonElement | null;

  if (!dialog || !form || !titleEl || !labelEl || !inputEl || !errorEl || !cancelBtn || !confirmBtn) {
    return Promise.resolve(null);
  }

  titleEl.textContent = opts.title;
  labelEl.textContent = opts.label;
  confirmBtn.textContent = opts.confirmLabel ?? "OK";
  inputEl.value = opts.defaultValue ?? "";
  errorEl.textContent = "";
  dialog.returnValue = "";

  return new Promise((resolve) => {
    const onSubmit = (e: SubmitEvent) => {
      const trimmed = inputEl.value.trim();
      const err = opts.validate ? opts.validate(trimmed) : null;
      if (err) {
        e.preventDefault();
        errorEl.textContent = err;
        inputEl.focus();
      }
    };

    const onCancelClick = () => {
      dialog.close("");
    };

    const onInput = () => {
      if (errorEl.textContent) errorEl.textContent = "";
    };

    const onClose = () => {
      form.removeEventListener("submit", onSubmit);
      cancelBtn.removeEventListener("click", onCancelClick);
      inputEl.removeEventListener("input", onInput);
      dialog.removeEventListener("close", onClose);
      const result = dialog.returnValue === "confirm" ? inputEl.value.trim() : null;
      dialog.returnValue = "";
      resolve(result);
    };

    form.addEventListener("submit", onSubmit);
    cancelBtn.addEventListener("click", onCancelClick);
    inputEl.addEventListener("input", onInput);
    dialog.addEventListener("close", onClose);

    if (!dialog.open) dialog.showModal();
    inputEl.focus();
    if (opts.selectStem) {
      const dotIdx = inputEl.value.lastIndexOf(".");
      if (dotIdx > 0) {
        inputEl.setSelectionRange(0, dotIdx);
      } else {
        inputEl.select();
      }
    } else {
      inputEl.select();
    }
  });
}

function openConfirmDialog(opts: {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}): Promise<boolean> {
  const dialog = document.getElementById("confirm-dialog") as HTMLDialogElement | null;
  const titleEl = document.getElementById("confirm-dialog-title") as HTMLHeadingElement | null;
  const msgEl = document.getElementById("confirm-dialog-message") as HTMLParagraphElement | null;
  const cancelBtn = document.getElementById("btn-confirm-cancel") as HTMLButtonElement | null;
  const okBtn = document.getElementById("btn-confirm-ok") as HTMLButtonElement | null;

  if (!dialog || !titleEl || !msgEl || !cancelBtn || !okBtn) {
    return Promise.resolve(false);
  }

  titleEl.textContent = opts.title;
  msgEl.textContent = opts.message;
  cancelBtn.textContent = opts.cancelLabel ?? "Cancel";
  okBtn.textContent = opts.confirmLabel ?? "OK";
  dialog.returnValue = "";

  return new Promise((resolve) => {
    const onClose = () => {
      dialog.removeEventListener("close", onClose);
      const confirmed = dialog.returnValue === "confirm";
      dialog.returnValue = "";
      resolve(confirmed);
    };
    dialog.addEventListener("close", onClose);
    if (!dialog.open) dialog.showModal();
  });
}

async function promptNewFileIn(dirPath: string) {
  const name = await openTextPromptDialog({
    title: "New File",
    label: "File name:",
    defaultValue: "notebook.ppy",
    confirmLabel: "Create",
    selectStem: true,
    validate: validateEntryName,
  });
  if (!name) return;
  const fullPath = `${dirPath.replace(/\/+$/, "")}/${name}`;
  const initialContent = isCsvPath(name)
    ? ""
    : isLatexPath(name)
      ? "\\documentclass[11pt,a4paper]{article}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amsmath,amssymb,graphicx}\n\n\\title{Report}\n\\author{}\n\\date{\\today}\n\n\\begin{document}\n\\maketitle\n\n\\section{Introduction}\n\n\\end{document}\n"
      : "# %% Cell 1\n";
  try {
    await backend.writeFileByPath(fullPath, initialContent);
    expandedDirs.add(dirPath);
    await refreshFileTree();
    await openFileByPath(fullPath);
  } catch (e) {
    setStatus(`Error creating file: ${String(e)}`);
  }
}

async function promptNewFolderIn(dirPath: string) {
  const name = await openTextPromptDialog({
    title: "New Folder",
    label: "Folder name:",
    defaultValue: "new-folder",
    confirmLabel: "Create",
    validate: validateEntryName,
  });
  if (!name) return;
  const fullPath = `${dirPath.replace(/\/+$/, "")}/${name}`;
  try {
    await backend.createDir(fullPath);
    expandedDirs.add(dirPath);
    await refreshFileTree();
    setStatus(`Created folder ${fullPath}`);
  } catch (e) {
    setStatus(`Error creating folder: ${String(e)}`);
  }
}

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const IS_WINDOWS =
  typeof navigator !== "undefined" && /Win/i.test(navigator.platform || navigator.userAgent);
const MOD_SYMBOL = IS_MAC ? "⌘" : "Ctrl+";
const REVEAL_IN_FOLDER_LABEL = IS_MAC
  ? "Reveal in Finder"
  : IS_WINDOWS
    ? "Show in Explorer"
    : "Open Containing Folder";

interface FileClipboardItem {
  path: string;
  isDir: boolean;
  mode: "copy" | "cut";
}

let fileClipboard: FileClipboardItem | null = null;
let selectedTreePath: string | null = null;
let selectedTreeIsDir = false;

fileTreeEl.tabIndex = 0;

function syncTreeSelectionAndCutClasses() {
  for (const row of fileTreeEl.querySelectorAll<HTMLElement>(".tree-row")) {
    const p = row.dataset.path;
    row.classList.toggle("selected", Boolean(p && p === selectedTreePath));
    row.classList.toggle("is-cut", Boolean(p && fileClipboard?.mode === "cut" && fileClipboard.path === p));
  }
}

function selectTreeEntry(path: string, isDir: boolean, _isRoot = false) {
  selectedTreePath = path;
  selectedTreeIsDir = isDir;
  syncTreeSelectionAndCutClasses();
}

function remapMovedOrRenamedPath(oldPath: string, newPath: string, isDir: boolean) {
  for (const t of tabs) {
    if (t.path) {
      t.path = remapPathPrefix(t.path, oldPath, newPath, isDir);
    }
  }
  if (currentPath) {
    currentPath = remapPathPrefix(currentPath, oldPath, newPath, isDir);
  }
  if (selectedTreePath) {
    selectedTreePath = remapPathPrefix(selectedTreePath, oldPath, newPath, isDir);
  }
  if (isDir) {
    const updatedExpanded = new Set<string>();
    for (const dir of expandedDirs) {
      updatedExpanded.add(remapPathPrefix(dir, oldPath, newPath, true));
    }
    expandedDirs.clear();
    for (const dir of updatedExpanded) {
      expandedDirs.add(dir);
    }
  }
  let rootsChanged = false;
  workspaceRoots = workspaceRoots.map((r) => {
    const mapped = remapPathPrefix(r.path, oldPath, newPath, isDir);
    if (mapped !== r.path) {
      rootsChanged = true;
      return { ...r, path: mapped };
    }
    return r;
  });
  if (rootsChanged) {
    syncRootDirFromWorkspace();
  }
}

function copyTreeEntry(path: string, isDir: boolean) {
  fileClipboard = { path, isDir, mode: "copy" };
  syncTreeSelectionAndCutClasses();
  setStatus(`Copied ${getBasename(path)}`);
}

function cutTreeEntry(path: string, isDir: boolean) {
  fileClipboard = { path, isDir, mode: "cut" };
  syncTreeSelectionAndCutClasses();
  setStatus(`Cut ${getBasename(path)}`);
}

async function pasteIntoDir(targetDir: string) {
  if (!fileClipboard) return;
  const clip = fileClipboard;
  try {
    if (clip.mode === "copy") {
      const destPath = await backend.copyPath(clip.path, targetDir);
      expandedDirs.add(targetDir);
      selectedTreePath = destPath;
      selectedTreeIsDir = clip.isDir;
      await refreshFileTree();
      setStatus(`Pasted ${getBasename(destPath)}`);
    } else {
      const destPath = await backend.movePath(clip.path, targetDir);
      fileClipboard = null;
      remapMovedOrRenamedPath(clip.path, destPath, clip.isDir);
      expandedDirs.add(targetDir);
      selectedTreePath = destPath;
      selectedTreeIsDir = clip.isDir;
      renderTabsBar();
      updateTitle();
      saveSessionState();
      await refreshFileTree();
      setStatus(`Moved ${getBasename(destPath)}`);
    }
  } catch (e) {
    setStatus(`Paste failed: ${String(e)}`);
  }
}

async function duplicateTreeEntry(path: string, isDir: boolean) {
  const parentDir = getParentDir(path);
  if (!parentDir) return;
  try {
    const destPath = await backend.copyPath(path, parentDir);
    const wasFileRoot = !isDir && workspaceRoots.some((r) => r.kind === "file" && r.path === path);
    if (wasFileRoot) {
      const res = addWorkspaceRoot(workspaceRoots, { path: destPath, kind: "file" });
      workspaceRoots = res.roots;
      syncRootDirFromWorkspace();
      saveSessionState();
    }
    selectedTreePath = destPath;
    selectedTreeIsDir = isDir;
    await refreshFileTree();
    setStatus(`Duplicated to ${getBasename(destPath)}`);
  } catch (e) {
    setStatus(`Duplicate failed: ${String(e)}`);
  }
}

async function revealPathInFolder(path: string) {
  try {
    await backend.revealInFolder(path);
  } catch (e) {
    setStatus(`Reveal failed: ${String(e)}`);
  }
}

function buildFileOpsMenuActions(
  targetPath: string,
  isDir: boolean,
  targetPasteDir: string,
): MenuAction[] {
  return [
    {
      label: "Copy",
      shortcut: `${MOD_SYMBOL}C`,
      run: () => copyTreeEntry(targetPath, isDir),
    },
    {
      label: "Cut",
      shortcut: `${MOD_SYMBOL}X`,
      run: () => cutTreeEntry(targetPath, isDir),
    },
    {
      label: "Paste",
      shortcut: `${MOD_SYMBOL}V`,
      disabled: !fileClipboard,
      run: () => void pasteIntoDir(targetPasteDir),
    },
    {
      label: "Duplicate",
      run: () => void duplicateTreeEntry(targetPath, isDir),
    },
    { separator: true },
    {
      label: REVEAL_IN_FOLDER_LABEL,
      run: () => void revealPathInFolder(targetPath),
    },
  ];
}

async function promptRenameEntry(entry: backend.DirEntryItem) {
  const newName = await openTextPromptDialog({
    title: entry.is_dir ? "Rename Folder" : "Rename File",
    label: "New name:",
    defaultValue: entry.name,
    confirmLabel: "Rename",
    selectStem: !entry.is_dir,
    validate: validateEntryName,
  });
  if (!newName || newName === entry.name) return;
  const sepMatch = entry.path.match(/([\\/])[^\\/]+$/);
  const sep = sepMatch ? sepMatch[1] : "/";
  const parentDir = sepMatch ? entry.path.slice(0, entry.path.length - sepMatch[0].length) : "";
  const newPath = parentDir ? `${parentDir}${sep}${newName}` : newName;
  try {
    await backend.renamePath(entry.path, newPath);
    remapMovedOrRenamedPath(entry.path, newPath, entry.is_dir);
    renderTabsBar();
    updateTitle();
    saveSessionState();
    await refreshFileTree();
    setStatus(`Renamed to ${newName}`);
  } catch (e) {
    setStatus(`Rename failed: ${String(e)}`);
  }
}

async function confirmDeleteEntry(entry: backend.DirEntryItem) {
  if (!window.confirm(`Delete "${entry.name}"?`)) return;
  try {
    await backend.deletePath(entry.path);
    const openTab = tabs.find((t) => t.path === entry.path);
    if (openTab) closeTab(openTab.id);
    if (!entry.is_dir && workspaceRoots.some((r) => r.kind === "file" && r.path === entry.path)) {
      workspaceRoots = removeWorkspaceRoot(workspaceRoots, entry.path, "file");
      syncRootDirFromWorkspace();
      saveSessionState();
    }
    await refreshFileTree();
    setStatus(`Deleted ${entry.name}`);
  } catch (e) {
    setStatus(`Delete failed: ${String(e)}`);
  }
}

function formatHiddenUnsupportedCount(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (count === 1) return "1 ukryty nieobsługiwany plik";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${count} ukryte nieobsługiwane pliki`;
  }
  return `${count} ukrytych nieobsługiwanych plików`;
}

function appendFileRow(
  container: HTMLElement,
  entry: backend.DirEntryItem,
  depth: number,
  workspaceRoot?: WorkspaceRoot,
) {
  const itemWrap = document.createElement("div");
  itemWrap.className = "tree-item";

  const row = document.createElement("div");
  row.className = `tree-row is-file${workspaceRoot ? " is-workspace-root" : ""}`;
  row.style.paddingLeft = `${10 + depth * 14}px`;
  row.dataset.path = entry.path;
  row.title = workspaceRoot?.name ? `${workspaceRoot.name} (${entry.path})` : entry.path;
  if (entry.path === currentPath) row.classList.add("active");
  if (entry.path === selectedTreePath) row.classList.add("selected");
  if (fileClipboard?.mode === "cut" && fileClipboard.path === entry.path) row.classList.add("is-cut");

  const icon = document.createElement("span");
  icon.className = "tree-icon";

  const label = document.createElement("span");
  label.className = "tree-label";
  label.textContent = workspaceRoot ? getWorkspaceRootDisplayName(workspaceRoot) : entry.name;

  row.append(icon, label);
  if (workspaceRoot) {
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "tree-root-remove-btn";
    removeBtn.title = "Remove from Workspace";
    removeBtn.setAttribute("aria-label", `Remove ${getWorkspaceRootDisplayName(workspaceRoot)} from Workspace`);
    removeBtn.textContent = "✕";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void removeRootFromWorkspace(workspaceRoot);
    });
    row.append(removeBtn);
  }
  itemWrap.append(row);

  const isIpynb = entry.name.toLowerCase().endsWith(".ipynb");
  const isImage = isImagePath(entry.name);
  const isPdf = isPdfPath(entry.name);
  const isMedia = isMediaFilename(entry.name);
  const isSupported = isSupportedFilePath(entry.name);
  icon.textContent = fileIcon(entry.name);
  if (!isSupported) {
    row.classList.add("is-unsupported");
    row.title = `${row.title} (nieobsługiwany typ pliku)`;
  }
  row.addEventListener("click", () => {
    selectTreeEntry(entry.path, false, Boolean(workspaceRoot));
    if (isIpynb) {
      void openIpynbImportDialog(entry.path);
    } else if (isImage || isPdf) {
      void openFileByPath(entry.path);
    } else if (isMedia) {
      insertMediaCellWithFile(entry.path);
    } else {
      void openFileByPath(entry.path);
    }
  });
  row.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    selectTreeEntry(entry.path, false, Boolean(workspaceRoot));
    fileTreeEl.focus({ preventScroll: true });
    const parentDir = getParentDir(entry.path);
    const actions: MenuAction[] = [];
    if (isIpynb) {
      actions.push(
        {
          label: "✨ Import to PhysPy (.ppy)…",
          run: () => openIpynbImportDialog(entry.path),
        },
        { separator: true },
      );
    }
    if (isImage) {
      actions.push({
        label: "🖼 Open Image Preview in Tab",
        run: () => openFileByPath(entry.path),
      });
    }
    if (isPdf) {
      actions.push({
        label: "📕 Open PDF in Tab",
        run: () => openFileByPath(entry.path),
      });
    }
    if (isMedia) {
      actions.push(
        {
          label: "📄 Embed in Notebook as Media Cell",
          run: () => insertMediaCellWithFile(entry.path),
        },
        { separator: true },
      );
    }
    if (!isMedia) {
      actions.push({
        label: isIpynb
          ? "Open Raw JSON in Tab"
          : isSupported
            ? "Open in Tab"
            : "❓ Open as Text in Tab",
        run: () => openFileByPath(entry.path),
      });
    }
    if (workspaceRoot) {
      actions.push(
        { label: "New File…", run: () => promptNewFileIn(parentDir) },
        { label: "New Folder…", run: () => promptNewFolderIn(parentDir) },
        { separator: true },
        ...buildFileOpsMenuActions(entry.path, false, parentDir),
        { separator: true },
        { label: "Rename…", run: () => promptRenameEntry(entry) },
        { label: "Delete File", danger: true, run: () => confirmDeleteEntry(entry) },
        { separator: true },
        { label: "Rename Workspace Label…", run: () => void promptRenameWorkspaceRoot(workspaceRoot) },
        { label: "Remove from Workspace", run: () => void removeRootFromWorkspace(workspaceRoot) },
      );
    } else {
      actions.push(
        { label: "New File…", run: () => promptNewFileIn(parentDir) },
        { label: "New Folder…", run: () => promptNewFolderIn(parentDir) },
        { separator: true },
        ...buildFileOpsMenuActions(entry.path, false, parentDir),
        { separator: true },
        { label: "Hide from Workspace", run: () => void excludePathFromWorkspace(entry.path) },
        { label: "Rename…", run: () => promptRenameEntry(entry) },
        { label: "Delete File", danger: true, run: () => confirmDeleteEntry(entry) },
      );
    }
    actions.push(
      { separator: true },
      buildCopyPathAction(entry.path),
    );
    openContextMenu(e.clientX, e.clientY, actions);
  });

  container.append(itemWrap);
}

function appendFolderRootNode(root: WorkspaceRoot) {
  const itemWrap = document.createElement("div");
  itemWrap.className = "tree-item";

  const row = document.createElement("div");
  row.className = "tree-row is-dir is-workspace-root";
  row.style.paddingLeft = "10px";
  row.dataset.path = root.path;
  row.title = root.name ? `${root.name} (${root.path})` : root.path;
  if (root.path === selectedTreePath) row.classList.add("selected");

  const icon = document.createElement("span");
  icon.className = "tree-icon";

  const label = document.createElement("span");
  label.className = "tree-label";
  label.textContent = getWorkspaceRootDisplayName(root);

  row.append(icon, label);
  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "tree-root-remove-btn";
  removeBtn.title = "Remove from Workspace";
  removeBtn.setAttribute("aria-label", `Remove ${getWorkspaceRootDisplayName(root)} from Workspace`);
  removeBtn.textContent = "✕";
  removeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    void removeRootFromWorkspace(root);
  });
  row.append(removeBtn);
  itemWrap.append(row);

  const childrenWrap = document.createElement("div");
  childrenWrap.className = "tree-children";
  const isOpen = expandedDirs.has(root.path);
  childrenWrap.hidden = !isOpen;
  icon.textContent = isOpen ? "▾ 📁" : "▸ 📁";
  itemWrap.append(childrenWrap);

  if (isOpen) {
    void renderTreeBranch(childrenWrap, root.path, 1);
  }

  const toggleDir = async () => {
    if (expandedDirs.has(root.path)) {
      expandedDirs.delete(root.path);
      childrenWrap.hidden = true;
      icon.textContent = "▸ 📁";
    } else {
      expandedDirs.add(root.path);
      childrenWrap.hidden = false;
      icon.textContent = "▾ 📁";
      await renderTreeBranch(childrenWrap, root.path, 1);
    }
  };

  row.addEventListener("click", () => {
    selectTreeEntry(root.path, true, true);
    fileTreeEl.focus({ preventScroll: true });
    void toggleDir();
  });
  row.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    selectTreeEntry(root.path, true, true);
    fileTreeEl.focus({ preventScroll: true });
    openContextMenu(e.clientX, e.clientY, [
      {
        label: expandedDirs.has(root.path) ? "Collapse Folder" : "Expand Folder",
        run: toggleDir,
      },
      { label: "New File…", run: () => promptNewFileIn(root.path) },
      { label: "New Folder…", run: () => promptNewFolderIn(root.path) },
      { separator: true },
      ...buildFileOpsMenuActions(root.path, true, root.path),
      { separator: true },
      { label: "Rename Workspace Label…", run: () => void promptRenameWorkspaceRoot(root) },
      { label: "Remove from Workspace", run: () => void removeRootFromWorkspace(root) },
      { separator: true },
      buildCopyPathAction(root.path),
    ]);
  });

  fileTreeEl.append(itemWrap);
}

async function renderTreeBranch(container: HTMLElement, dirPath: string, depth: number) {
  const seq = Number(container.dataset.renderSeq || "0") + 1;
  container.dataset.renderSeq = String(seq);

  let entries: backend.DirEntryItem[];
  try {
    entries = await backend.listDir(dirPath);
  } catch (e) {
    if (container.dataset.renderSeq !== String(seq)) return;
    container.innerHTML = "";
    const errEl = document.createElement("div");
    errEl.className = "tree-empty";
    errEl.textContent = String(e);
    container.append(errEl);
    return;
  }

  if (container.dataset.renderSeq !== String(seq)) return;
  container.innerHTML = "";

  const nonExcludedEntries = entries.filter(
    (entry) => !isPathExcluded(excludedWorkspacePaths, entry.path),
  );
  const visibleEntries = currentConfig?.hide_unsupported_files
    ? nonExcludedEntries.filter((entry) => entry.is_dir || isSupportedFilePath(entry.name))
    : nonExcludedEntries;
  const hiddenCount = nonExcludedEntries.length - visibleEntries.length;

  if (visibleEntries.length === 0 && depth === 0) {
    const emptyEl = document.createElement("div");
    emptyEl.className = "tree-empty";
    emptyEl.textContent =
      hiddenCount > 0
        ? `Brak obsługiwanych plików (${formatHiddenUnsupportedCount(hiddenCount)})`
        : "Empty folder";
    container.append(emptyEl);
    return;
  }

  for (const entry of visibleEntries) {
    if (entry.is_dir) {
      const itemWrap = document.createElement("div");
      itemWrap.className = "tree-item";

      const row = document.createElement("div");
      row.className = "tree-row is-dir";
      row.style.paddingLeft = `${10 + depth * 14}px`;
      row.dataset.path = entry.path;
      row.title = entry.path;
      if (entry.path === currentPath) row.classList.add("active");
      if (entry.path === selectedTreePath) row.classList.add("selected");
      if (fileClipboard?.mode === "cut" && fileClipboard.path === entry.path) row.classList.add("is-cut");

      const icon = document.createElement("span");
      icon.className = "tree-icon";

      const label = document.createElement("span");
      label.className = "tree-label";
      label.textContent = entry.name;

      row.append(icon, label);
      itemWrap.append(row);

      const childrenWrap = document.createElement("div");
      childrenWrap.className = "tree-children";
      const isOpen = expandedDirs.has(entry.path);
      childrenWrap.hidden = !isOpen;
      icon.textContent = isOpen ? "▾ 📁" : "▸ 📁";
      itemWrap.append(childrenWrap);

      if (isOpen) {
        void renderTreeBranch(childrenWrap, entry.path, depth + 1);
      }

      const toggleDir = async () => {
        if (expandedDirs.has(entry.path)) {
          expandedDirs.delete(entry.path);
          childrenWrap.hidden = true;
          icon.textContent = "▸ 📁";
        } else {
          expandedDirs.add(entry.path);
          childrenWrap.hidden = false;
          icon.textContent = "▾ 📁";
          await renderTreeBranch(childrenWrap, entry.path, depth + 1);
        }
      };

      row.addEventListener("click", () => {
        selectTreeEntry(entry.path, true, false);
        fileTreeEl.focus({ preventScroll: true });
        void toggleDir();
      });
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectTreeEntry(entry.path, true, false);
        fileTreeEl.focus({ preventScroll: true });
        openContextMenu(e.clientX, e.clientY, [
          {
            label: expandedDirs.has(entry.path) ? "Collapse Folder" : "Expand Folder",
            run: toggleDir,
          },
          { label: "New File…", run: () => promptNewFileIn(entry.path) },
          { label: "New Folder…", run: () => promptNewFolderIn(entry.path) },
          { separator: true },
          ...buildFileOpsMenuActions(entry.path, true, entry.path),
          { separator: true },
          { label: "Hide from Workspace", run: () => void excludePathFromWorkspace(entry.path) },
          { label: "Rename…", run: () => promptRenameEntry(entry) },
          { label: "Delete Folder", danger: true, run: () => confirmDeleteEntry(entry) },
          { separator: true },
          buildCopyPathAction(entry.path),
        ]);
      });

      container.append(itemWrap);
    } else {
      appendFileRow(container, entry, depth);
    }
  }

  if (hiddenCount > 0) {
    const hiddenInfo = document.createElement("div");
    hiddenInfo.className = "tree-hidden-info";
    hiddenInfo.style.paddingLeft = `${10 + depth * 14}px`;
    hiddenInfo.textContent = formatHiddenUnsupportedCount(hiddenCount);
    container.append(hiddenInfo);
  }
}

fileTreeEl.addEventListener("contextmenu", (e) => {
  if (e.target !== fileTreeEl) return;
  e.preventDefault();
  fileTreeEl.focus({ preventScroll: true });
  const actions: MenuAction[] = [];
  if (rootDir) {
    actions.push(
      { label: "New File…", run: () => promptNewFileIn(rootDir!) },
      { label: "New Folder…", run: () => promptNewFolderIn(rootDir!) },
      {
        label: "Paste",
        shortcut: `${MOD_SYMBOL}V`,
        disabled: !fileClipboard,
        run: () => void pasteIntoDir(rootDir!),
      },
      {
        label: REVEAL_IN_FOLDER_LABEL,
        run: () => void revealPathInFolder(rootDir!),
      },
      { separator: true },
    );
  }
  actions.push(
    { label: "Add Folder to Workspace…", run: () => void addFoldersToWorkspace() },
    { label: "Add File to Workspace…", run: () => void addFilesToWorkspace() },
  );
  const restoreAction = buildRestoreExcludedMenuAction();
  if (restoreAction) {
    actions.push(restoreAction);
  }
  actions.push(
    { separator: true },
    { label: "Refresh Explorer", run: () => refreshFileTree() },
  );
  openContextMenu(e.clientX, e.clientY, actions);
});

fileTreeEl.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === "c") {
    if (selectedTreePath) {
      e.preventDefault();
      e.stopPropagation();
      copyTreeEntry(selectedTreePath, selectedTreeIsDir);
    }
  } else if (key === "x") {
    if (selectedTreePath) {
      e.preventDefault();
      e.stopPropagation();
      cutTreeEntry(selectedTreePath, selectedTreeIsDir);
    }
  } else if (key === "v") {
    if (fileClipboard) {
      const targetDir = selectedTreePath
        ? selectedTreeIsDir
          ? selectedTreePath
          : getParentDir(selectedTreePath)
        : rootDir;
      if (targetDir) {
        e.preventDefault();
        e.stopPropagation();
        void pasteIntoDir(targetDir);
      }
    }
  } else if (key === "d") {
    if (selectedTreePath) {
      e.preventDefault();
      e.stopPropagation();
      void duplicateTreeEntry(selectedTreePath, selectedTreeIsDir);
    }
  }
});

const RECENT_FOLDERS_KEY = "physpy.recentFolders.v1";
const MAX_RECENT_FOLDERS = 10;

function loadRecentFolders(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_FOLDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  } catch {
    return [];
  }
}

function saveRecentFolders(folders: string[]): void {
  try {
    localStorage.setItem(RECENT_FOLDERS_KEY, JSON.stringify(folders));
  } catch {
    // ignore storage errors
  }
  void backend.setRecentFolders(folders);
}

function recordRecentFolder(folderPath: string): void {
  const trimmed = folderPath.trim();
  if (!trimmed || trimmed === ".") return;
  const existing = loadRecentFolders().filter((f) => f !== trimmed);
  const next = [trimmed, ...existing].slice(0, MAX_RECENT_FOLDERS);
  saveRecentFolders(next);
}

function clearRecentFolders(): void {
  saveRecentFolders([]);
}

const RECENT_PROJECTS_KEY = "physpy.recentProjects.v1";
const MAX_RECENT_PROJECTS = 10;

function loadRecentProjects(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  } catch {
    return [];
  }
}

function saveRecentProjects(projects: string[]): void {
  try {
    localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(projects));
  } catch {
    // ignore storage errors
  }
  void backend.setRecentProjects(projects);
}

function recordRecentProject(projectPath: string): void {
  const trimmed = projectPath.trim();
  if (!trimmed) return;
  const existing = loadRecentProjects().filter((p) => p !== trimmed);
  const next = [trimmed, ...existing].slice(0, MAX_RECENT_PROJECTS);
  saveRecentProjects(next);
}

function clearRecentProjects(): void {
  saveRecentProjects([]);
}

async function openWorkspaceFolder(folderPath: string): Promise<void> {
  if (tabs.length > 0 && folderPath !== rootDir) {
    const folderName = folderPath.split(/[\\/]/).filter(Boolean).pop() ?? folderPath;
    const hasDirty = tabs.some((t) => t.dirty);
    const shouldCloseTabs = await openConfirmDialog({
      title: "Open Folder",
      message: hasDirty
        ? `Close currently open tabs before opening "${folderName}"? Unsaved changes will be lost.`
        : `Close currently open tabs before opening "${folderName}"?`,
      confirmLabel: "Close Tabs",
      cancelLabel: "Keep Tabs",
    });
    if (shouldCloseTabs) {
      closeTabsWhere(() => true);
    }
  }
  workspaceRoots = [{ path: folderPath, kind: "folder" }];
  excludedWorkspacePaths = [];
  activeProjectPath = null;
  hasCustomWorkspaceState = true;
  syncRootDirFromWorkspace();
  expandedDirs.clear();
  sidebarEl.hidden = false;
  recordRecentFolder(folderPath);
  saveSessionState();
  await refreshFileTree();
  setStatus(`Opened folder ${folderPath}`);
  const cfg = await applyHierarchicalConfig(folderPath);
  if (!cfg?.python_path) {
    await autoSelectWorkspacePython(folderPath);
  }
}

async function addFoldersToWorkspace(): Promise<void> {
  if (!requireTauri()) return;
  const picked = await backend.pickWorkspaceFolders(rootDir);
  if (picked.length === 0) return;

  const wasEmpty = workspaceRoots.length === 0;
  let addedCount = 0;
  for (const folderPath of picked) {
    const res = addWorkspaceRoot(workspaceRoots, { path: folderPath, kind: "folder" });
    workspaceRoots = res.roots;
    if (res.added) {
      addedCount++;
      expandedDirs.add(folderPath);
      recordRecentFolder(folderPath);
    }
  }
  if (addedCount === 0) {
    setStatus("Selected folder(s) already in workspace");
    return;
  }

  hasCustomWorkspaceState = true;
  syncRootDirFromWorkspace();
  sidebarEl.hidden = false;
  saveSessionState();
  await refreshFileTree();
  setStatus(
    addedCount === 1
      ? `Added folder ${pathBasename(picked[0])} to workspace`
      : `Added ${addedCount} folders to workspace`,
  );

  if (wasEmpty && rootDir) {
    const cfg = await applyHierarchicalConfig(rootDir);
    if (!cfg?.python_path) {
      await autoSelectWorkspacePython(rootDir);
    }
  }
}

async function addFilesToWorkspace(): Promise<void> {
  if (!requireTauri()) return;
  const picked = await backend.pickWorkspaceFiles(rootDir);
  if (picked.length === 0) return;

  let addedCount = 0;
  for (const filePath of picked) {
    const res = addWorkspaceRoot(workspaceRoots, { path: filePath, kind: "file" });
    workspaceRoots = res.roots;
    if (res.added) addedCount++;
  }
  if (addedCount === 0) {
    setStatus("Selected file(s) already in workspace");
    return;
  }

  hasCustomWorkspaceState = true;
  syncRootDirFromWorkspace();
  sidebarEl.hidden = false;
  saveSessionState();
  await refreshFileTree();
  setStatus(
    addedCount === 1
      ? `Added file ${pathBasename(picked[0])} to workspace`
      : `Added ${addedCount} files to workspace`,
  );
}

async function removeRootFromWorkspace(root: WorkspaceRoot): Promise<void> {
  workspaceRoots = removeWorkspaceRoot(workspaceRoots, root.path, root.kind);
  if (root.kind === "folder") {
    expandedDirs.delete(root.path);
  }
  hasCustomWorkspaceState = true;
  syncRootDirFromWorkspace();
  saveSessionState();
  await refreshFileTree();
  setStatus(`Removed "${getWorkspaceRootDisplayName(root)}" from workspace`);
}

async function excludePathFromWorkspace(targetPath: string): Promise<void> {
  excludedWorkspacePaths = addExcludedPath(excludedWorkspacePaths, targetPath);
  saveSessionState();
  await refreshFileTree();
  setStatus(`Hidden "${pathBasename(targetPath)}" from workspace`);
}

async function restoreExcludedPathFromWorkspace(targetPath: string): Promise<void> {
  excludedWorkspacePaths = removeExcludedPath(excludedWorkspacePaths, targetPath);
  saveSessionState();
  await refreshFileTree();
  setStatus(`Restored "${pathBasename(targetPath)}" to workspace`);
}

async function restoreAllExcludedPathsFromWorkspace(): Promise<void> {
  excludedWorkspacePaths = [];
  saveSessionState();
  await refreshFileTree();
  setStatus("Restored all hidden items to workspace");
}

function buildRestoreExcludedMenuAction(): MenuAction | null {
  if (excludedWorkspacePaths.length === 0) return null;
  const children: MenuAction[] = excludedWorkspacePaths.map((p) => ({
    label: `Restore ${pathBasename(p)}`,
    run: () => void restoreExcludedPathFromWorkspace(p),
  }));
  children.push(
    { separator: true },
    { label: "Restore All Hidden", run: () => void restoreAllExcludedPathsFromWorkspace() },
  );
  return {
    label: `Hidden in Workspace (${excludedWorkspacePaths.length})`,
    children,
  };
}

async function promptRenameWorkspaceRoot(root: WorkspaceRoot): Promise<void> {
  const nextName = await openTextPromptDialog({
    title: "Rename Workspace Label",
    label: "Display name (leave empty to reset):",
    defaultValue: root.name ?? "",
    confirmLabel: "Save",
  });
  if (nextName === null) return;
  workspaceRoots = renameWorkspaceRoot(workspaceRoots, root.path, nextName, root.kind);
  hasCustomWorkspaceState = true;
  saveSessionState();
  await refreshFileTree();
}

async function saveWorkspaceAsProject(): Promise<void> {
  if (!requireTauri()) return;
  saveActiveTabSnapshot();
  const defaultName = activeProjectPath ? pathBasename(activeProjectPath) : "workspace.physpy-proj";
  const picked = await backend.pickProjectSavePath(rootDir, defaultName);
  if (!picked) return;
  const targetPath = ensureProjectFileExtension(picked);
  const fileTabs = tabs
    .filter((t) => t.kind !== "settings" && t.path)
    .map((t) => t.path!);
  const active = activeTab();
  const activeTabPath = active && active.kind !== "settings" ? active.path : null;

  const content = serializeProjectFile({
    roots: workspaceRoots,
    excludedPaths: excludedWorkspacePaths,
    pythonPath: activeInterpreterPath,
    constants: getConstantOverrides(),
    tabs: fileTabs,
    activeTabPath,
  });

  try {
    await backend.writeFileByPath(targetPath, content);
    activeProjectPath = targetPath;
    recordRecentProject(targetPath);
    saveSessionState();
    await refreshFileTree();
    setStatus(`Saved project ${targetPath}`);
  } catch (e) {
    setStatus(`Failed to save project: ${String(e)}`);
  }
}

async function openProjectFile(projectPath: string): Promise<void> {
  if (!requireTauri()) return;
  let project;
  try {
    const raw = await backend.readFileByPath(projectPath);
    project = parseProjectFile(raw);
  } catch (e) {
    setStatus(`Failed to open project ${projectPath}: ${String(e)}`);
    return;
  }

  const projectLabel = getProjectDisplayName(projectPath, project);
  if (tabs.length > 0) {
    const hasDirty = tabs.some((t) => t.dirty);
    const shouldCloseTabs = await openConfirmDialog({
      title: "Open Project",
      message: hasDirty
        ? `Close currently open tabs before opening project "${projectLabel}"? Unsaved changes will be lost.`
        : `Close currently open tabs before opening project "${projectLabel}"?`,
      confirmLabel: "Close Tabs",
      cancelLabel: "Keep Tabs",
    });
    if (shouldCloseTabs) {
      closeTabsWhere(() => true);
    }
  }

  workspaceRoots = project.roots;
  excludedWorkspacePaths = project.excludedPaths ?? [];
  activeProjectPath = projectPath;
  hasCustomWorkspaceState = true;
  syncRootDirFromWorkspace();
  expandedDirs.clear();
  for (const r of workspaceRoots) {
    if (r.kind === "folder") {
      expandedDirs.add(r.path);
    }
  }
  sidebarEl.hidden = false;
  recordRecentProject(projectPath);
  saveSessionState();
  await refreshFileTree();

  await applyHierarchicalConfig(rootDir);
  if (project.constants) {
    applyConstantOverridesEverywhere(project.constants, true);
  }

  if (project.pythonPath) {
    try {
      const info = await backend.setPythonInterpreter(project.pythonPath);
      updateActiveInterpreterUI(info);
    } catch {
      setStatus(`Opened project "${projectLabel}" (interpreter not found: ${project.pythonPath})`);
    }
  } else if (rootDir) {
    await autoSelectWorkspacePython(rootDir);
  }

  for (const tabPath of project.tabs) {
    try {
      await openFileByPath(tabPath, { skipUnsupportedConfirm: true });
    } catch {
      // Ignore missing files from project
    }
  }
  if (project.activeTabPath) {
    const targetTab = tabs.find((t) => t.path === project.activeTabPath);
    if (targetTab) {
      switchToTab(targetTab.id);
    }
  }

  saveSessionState();
  setStatus(`Opened project "${projectLabel}"`);
}

async function openProjectDialog(): Promise<void> {
  if (!requireTauri()) return;
  const picked = await backend.pickProjectFile(rootDir);
  if (picked) {
    await openProjectFile(picked);
  }
}

async function refreshFileTree() {
  if (!backend.inTauri) {
    fileTreeEl.innerHTML = `<div class="tree-empty">Browser mode</div>`;
    return;
  }
  if (workspaceRoots.length === 0 && !hasCustomWorkspaceState) {
    let initialDir = rootDir;
    if (!initialDir) {
      try {
        initialDir = await backend.initialRootDir();
      } catch {
        initialDir = ".";
      }
    }
    workspaceRoots = [{ path: initialDir, kind: "folder" }];
  }
  syncRootDirFromWorkspace();
  if (rootDir && rootDir !== ".") {
    recordRecentFolder(rootDir);
  } else {
    void backend.setRecentFolders(loadRecentFolders());
  }
  void backend.setRecentProjects(loadRecentProjects());

  if (workspaceRoots.length === 0) {
    sidebarRootNameEl.textContent = "Workspace";
    sidebarRootNameEl.title = "Empty workspace";
    fileTreeEl.innerHTML = "";
    const emptyWrap = document.createElement("div");
    emptyWrap.className = "tree-empty-actions";
    const msg = document.createElement("div");
    msg.textContent = "No folders or files in workspace.";
    const btnAddFolder = document.createElement("button");
    btnAddFolder.type = "button";
    btnAddFolder.textContent = "+ Add Folder to Workspace…";
    btnAddFolder.addEventListener("click", () => void addFoldersToWorkspace());
    const btnAddFile = document.createElement("button");
    btnAddFile.type = "button";
    btnAddFile.textContent = "+ Add File to Workspace…";
    btnAddFile.addEventListener("click", () => void addFilesToWorkspace());
    emptyWrap.append(msg, btnAddFolder, btnAddFile);
    fileTreeEl.append(emptyWrap);
    return;
  }

  const isSingleFolder =
    workspaceRoots.length === 1 && workspaceRoots[0].kind === "folder";

  if (isSingleFolder) {
    const onlyRoot = workspaceRoots[0];
    sidebarRootNameEl.textContent = activeProjectPath
      ? `🗂 ${getProjectDisplayName(activeProjectPath)}`
      : getWorkspaceRootDisplayName(onlyRoot);
    sidebarRootNameEl.title = activeProjectPath
      ? `${activeProjectPath}\n${onlyRoot.path}`
      : onlyRoot.path;
    await renderTreeBranch(fileTreeEl, onlyRoot.path, 0);
    return;
  }

  sidebarRootNameEl.textContent = activeProjectPath
    ? `🗂 ${getProjectDisplayName(activeProjectPath)}`
    : `Workspace (${workspaceRoots.length})`;
  sidebarRootNameEl.title = activeProjectPath
    ? `${activeProjectPath}\n${workspaceRoots.map((r) => r.path).join("\n")}`
    : workspaceRoots.map((r) => r.path).join("\n");
  fileTreeEl.innerHTML = "";

  for (const root of workspaceRoots) {
    if (root.kind === "folder") {
      appendFolderRootNode(root);
    } else {
      appendFileRow(
        fileTreeEl,
        {
          name: pathBasename(root.path),
          path: root.path,
          is_dir: false,
        },
        0,
        root,
      );
    }
  }
}

async function changeRootFolder(): Promise<boolean> {
  if (!requireTauri()) return true;
  const picked = await backend.pickFolder();
  if (picked) {
    await openWorkspaceFolder(picked);
  }
  return true;
}

async function openFileByPath(
  path: string,
  opts?: { skipUnsupportedConfirm?: boolean },
) {
  if (!requireTauri()) return;
  if (/\.physpy-config\.ya?ml$/i.test(path)) {
    openSettingsTab("workspace");
    return;
  }
  if (/\.physpy[\\/]config\.ya?ml$/i.test(path)) {
    openSettingsTab("global");
    return;
  }
  if (isProjectFilePath(path)) {
    await openProjectFile(path);
    return;
  }
  const existing = tabs.find((t) => pathsMatch(t.path, path));
  if (existing) {
    switchToTab(existing.id);
    setStatus(`Switched to ${path}`);
    return;
  }
  if (!opts?.skipUnsupportedConfirm && !isSupportedFilePath(path)) {
    const fileName = path.split(/[\\/]/).pop() ?? path;
    const confirmed = window.confirm(
      `Plik "${fileName}" nie jest obsługiwany przez PhysPy.\n\nCzy na pewno chcesz otworzyć go jako plik tekstowy?`,
    );
    if (!confirmed) return;
  }
  try {
    const contents = isImagePath(path) || isPdfPath(path) ? "" : await backend.readFileByPath(path);
    // Replace current tab if it is an untouched untitled tab
    const cur = activeTab();
    if (cur && !cur.path && !cur.dirty && tabs.length === 1) {
      await resetSession(true);
      cur.kind = resolveTabKindForPath(path);
      cur.path = path;
      cur.content = contents;
      cur.dirty = false;
      cur.csvMode = undefined;
      cur.csvDelimiter = undefined;
      cur.csvHasHeader = undefined;
      activeTabId = 0;
      switchToTab(cur.id);
    } else {
      createNewTab({ path, content: contents, dirty: false });
    }
    setStatus(`Opened ${path}`);
    void refreshPython();
  } catch (e) {
    setStatus(`Cannot open file: ${String(e)}`);
  }
}

// --- Parsing & serializing `# %%` cells ------------------------------------

interface ParsedCell {
  kind: CellKind;
  title: string;
  source: string;
  venv?: string;
}

const CELL_HEADER_RE = /^# %%[^\S\n]*(.*)$/gm;

function uncommentMarkdownBlock(raw: string): string {
  const lines = raw.split("\n");
  const allCommented = lines.every((l) => !l.trim() || /^\s*#/.test(l));
  if (!allCommented) return raw;
  return lines.map((l) => l.replace(/^\s*# ?/, "")).join("\n");
}

function looksLikeCommentedMarkdownCell(raw: string): boolean {
  const lines = raw.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return false;
  if (!lines.every((l) => /^\s*#/.test(l))) return false;
  return lines.some((l) => /^\s*#\s*(\$\$|\\\[|#{1,6}\s)/.test(l));
}

function extractMediaPathFromBlock(raw: string): string {
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*#\s*@media:\s*(.+)$/);
    if (m) return m[1].trim();
  }
  const stripped = uncommentMarkdownBlock(raw).trim();
  return stripped.split("\n")[0]?.trim() ?? "";
}

function parseCellHeaderTag(rawTitle: string): { kind: CellKind; title: string } {
  const mdMatch = rawTitle.match(/^\[(?:markdown|md)\]\s*(.*)$/i);
  if (mdMatch) return { kind: "markdown", title: mdMatch[1].trim() };
  const mediaMatch = rawTitle.match(/^\[(?:media|pdf|image)\]\s*(.*)$/i);
  if (mediaMatch) return { kind: "media", title: mediaMatch[1].trim() };
  const depsMatch = rawTitle.match(/^\[(?:deps|dependencies|packages|requirements)\]\s*(.*)$/i);
  if (depsMatch) return { kind: "deps", title: depsMatch[1].trim() };
  return { kind: "code", title: rawTitle.trim() };
}

function parseDocument(src: string): ParsedCell[] {
  const matches = [...src.matchAll(CELL_HEADER_RE)];
  if (matches.length === 0) {
    return [{ kind: "code", title: "", source: src }];
  }
  const out: ParsedCell[] = [];
  if (matches[0].index! > 0) {
    const pre = src.slice(0, matches[0].index!);
    if (pre.trim()) {
      out.push({ kind: "code", title: "", source: pre.replace(/\n+$/, "") });
    }
  }
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    let { kind, title } = parseCellHeaderTag(m[1].trim());
    let bodyStart = m.index! + m[0].length;
    if (src[bodyStart] === "\n") bodyStart++;
    const bodyEnd = i + 1 < matches.length ? matches[i + 1].index! : src.length;
    const rawBody = src.slice(bodyStart, bodyEnd).replace(/\n+$/, "");
    if (kind === "code" && looksLikeCommentedMarkdownCell(rawBody)) {
      kind = "markdown";
    }
    let source = rawBody;
    let venv = "";
    if (kind === "markdown") {
      source = uncommentMarkdownBlock(rawBody);
    } else if (kind === "media") {
      source = extractMediaPathFromBlock(rawBody);
    } else if (kind === "deps") {
      const remaining: string[] = [];
      for (const line of rawBody.split("\n")) {
        const vMatch = line.match(/^\s*#\s*@venv:\s*(.+)$/);
        if (vMatch) {
          venv = vMatch[1].trim();
        } else {
          remaining.push(line.replace(/^\s*#\s?/, ""));
        }
      }
      source = remaining.join("\n").trim();
    }
    out.push({ kind, title, source, venv });
  }
  return out.length ? out : [{ kind: "code", title: "", source: "" }];
}

function serializeDocument(): string {
  return (
    cells
      .map((c) => {
        const t = c.title.trim();
        if (c.kind === "markdown") {
          const header = t ? `# %% [markdown] ${t}` : "# %% [markdown]";
          const rawMd = c.view.state.doc.toString().replace(/\n+$/, "");
          const commented = rawMd
            ? rawMd
                .split("\n")
                .map((line) => (line.length > 0 ? `# ${line}` : "#"))
                .join("\n")
            : "#";
          return `${header}\n${commented}\n`;
        }
        if (c.kind === "media") {
          const header = t ? `# %% [media] ${t}` : "# %% [media]";
          const p = c.mediaPath.trim();
          return `${header}\n# @media: ${p}\n`;
        }
        if (c.kind === "deps") {
          const header = t ? `# %% [deps] ${t}` : "# %% [deps]";
          const venvLine = c.venvPath ? `# @venv: ${c.venvPath}\n` : "";
          const rawDeps = c.view.state.doc.toString().replace(/\n+$/, "");
          const commented = rawDeps
            ? rawDeps
                .split("\n")
                .map((line) => (line.length > 0 ? `# ${line}` : "#"))
                .join("\n")
            : "";
          return `${header}\n${venvLine}${commented}\n`;
        }
        const header = t ? `# %% ${t}` : "# %%";
        const body = c.view.state.doc.toString().replace(/\n+$/, "");
        return `${header}\n${body}\n`;
      })
      .join("\n")
      .replace(/\n+$/, "") + "\n"
  );
}

// --- Static + Runtime Exports Scanner & Variables Drawer -------------------

interface ScannedExport {
  name: string;
  isConst: boolean;
  occurrences: { cellIndex: number; line: number }[];
}

function parseImportTargets(clause: string): string[] {
  const out: string[] = [];
  for (const part of clause.split(",")) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === "*") continue;
    const asMatch = trimmed.match(/^([A-Za-z0-9_.]+)\s+as\s+([A-Za-z_]\w*)$/);
    if (asMatch) {
      out.push(asMatch[2]);
    } else {
      out.push(trimmed.split(".")[0].trim());
    }
  }
  return out.filter(Boolean);
}

function scanVariableDescriptionsInCells(preferCell?: CellState): Map<string, string> {
  const merged = new Map<string, string>();
  for (const cell of cells) {
    if (cell.kind !== "code" || cell === preferCell) continue;
    const cellMap = extractVariableDescriptions(cell.view.state.doc.toString());
    for (const [k, v] of cellMap) {
      merged.set(k, v);
    }
  }
  if (preferCell && preferCell.kind === "code") {
    const localMap = extractVariableDescriptions(preferCell.view.state.doc.toString());
    for (const [k, v] of localMap) {
      merged.set(k, v);
    }
  }
  return merged;
}

function scanExportsInCells(): Map<string, ScannedExport> {
  const map = new Map<string, ScannedExport>();
  const exportedConstsMap = new Map<string, ConstLocation[]>();

  const record = (rawName: string, cellIndex: number, line: number, isConst = false) => {
    const name = replaceSymbolsInIdent(rawName.trim());
    if (!name) return;
    let entry = map.get(name);
    if (!entry) {
      entry = { name, isConst, occurrences: [] };
      map.set(name, entry);
    } else if (isConst) {
      entry.isConst = true;
    }
    entry.occurrences.push({ cellIndex, line });

    if (isConst) {
      let cList = exportedConstsMap.get(name);
      if (!cList) {
        cList = [];
        exportedConstsMap.set(name, cList);
      }
      cList.push({ cellIndex, line });
    }
  };

  cells.forEach((cell, idx) => {
    if (cell.kind !== "code") return;
    const cellIndex = idx + 1;
    const lines = cell.view.state.doc.toString().split("\n");
    lines.forEach((rawLine, lineIdx) => {
      const codePart = rawLine.replace(/#.*$/, "").trim();
      const kwMatch = codePart.match(/^(export\s+const|const\s+export|export)\b\s*(.*)$/);
      if (!kwMatch) return;
      const isConst = /\bconst\b/.test(kwMatch[1]);
      const rest = kwMatch[2].trim();
      if (!rest) return;
      const lineNo = lineIdx + 1;

      // 1. `export def foo(...):` or `export class Bar...:`
      const defMatch = rest.match(/^(?:def|class)\s+((?:\\[A-Za-z]+\w*|[A-Za-z_]\w*))/);
      if (defMatch) {
        record(defMatch[1], cellIndex, lineNo, isConst);
        return;
      }

      // 2. `export from mod import a, b as c`
      const fromMatch = rest.match(/^from\s+[A-Za-z0-9_.]+\s+import\s+(.+)$/);
      if (fromMatch) {
        for (const n of parseImportTargets(fromMatch[1])) record(n, cellIndex, lineNo, isConst);
        return;
      }

      // 3. `export import a, b as c`
      const impMatch = rest.match(/^import\s+(.+)$/);
      if (impMatch) {
        for (const n of parseImportTargets(impMatch[1])) record(n, cellIndex, lineNo, isConst);
        return;
      }

      // 4. `export [const] a, b = ...` or `export a, b`
      const lhs = rest.split("=")[0].trim();
      for (const piece of lhs.split(",")) {
        const tok = piece.trim();
        if (/^(?:\\[A-Za-z]+\w*|[A-Za-z_]\w*)$/.test(tok)) {
          record(tok, cellIndex, lineNo, isConst);
        }
      }
    });
  });

  setNotebookExportedConsts(
    exportedConstsMap,
    cells.map((c) => c.view),
  );
  return map;
}

type DrawerTab = "variables" | "warnings" | "constants";
let activeDrawerTab: DrawerTab = "variables";

interface NotebookWarning {
  id: string;
  type: string;
  symbol: string;
  message: string;
  locations: Array<{ cellIndex: number; line: number }>;
}

function renderDrawerConstantsTable() {
  if (!constantsTbodyEl) return;
  const filter = (drawerConstantsFilterInput?.value ?? "").trim().toLowerCase();
  constantsTbodyEl.innerHTML = "";
  const active = getConstantOverrides();

  for (const [name, info] of Object.entries(PHYSICAL_CONSTANTS)) {
    if (
      filter &&
      !name.toLowerCase().includes(filter) &&
      !info.label.toLowerCase().includes(filter) &&
      !info.unit.toLowerCase().includes(filter)
    ) {
      continue;
    }
    const eff = getEffectiveConstant(name)!;
    const tr = document.createElement("tr");
    if (eff.overridden) tr.classList.add("is-overridden");

    const tdName = document.createElement("td");
    const code = document.createElement("code");
    code.textContent = `\\const{${name}}`;
    tdName.append(code);

    const tdDesc = document.createElement("td");
    tdDesc.textContent = info.label;

    const tdUnit = document.createElement("td");
    const unitCode = document.createElement("code");
    unitCode.textContent = info.unit;
    tdUnit.append(unitCode);

    const tdDefault = document.createElement("td");
    const defCode = document.createElement("code");
    defCode.textContent = String(info.value);
    tdDefault.append(defCode);

    const tdVal = document.createElement("td");
    const group = document.createElement("div");
    group.className = "constants-val-group";

    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "decimal";
    input.className = "constants-val-input";
    if (eff.overridden) input.classList.add("is-overridden");
    input.placeholder = String(info.value);
    input.value = eff.overridden ? String(active[name]) : "";
    input.setAttribute("aria-label", `Active value for ${name}`);

    const commitValue = () => {
      const raw = input.value.trim();
      const next = { ...getConstantOverrides() };
      if (!raw) {
        if (name in next) {
          delete next[name];
          applyConstantOverridesEverywhere(next, true);
          setStatus(`Reset \\const{${name}} to default (${info.value} ${info.unit})`);
        } else {
          input.classList.remove("is-invalid");
        }
        return;
      }
      const parsed = parseFiniteConstantValue(raw);
      if (parsed === null) {
        input.classList.add("is-invalid");
        return;
      }
      input.classList.remove("is-invalid");
      if (next[name] !== parsed) {
        next[name] = parsed;
        applyConstantOverridesEverywhere(next, true);
        setStatus(`Updated \\const{${name}} = ${parsed} ${info.unit}`);
      }
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitValue();
        input.blur();
      } else if (e.key === "Escape") {
        const cur = getConstantOverrides();
        input.value = name in cur ? String(cur[name]) : "";
        input.classList.remove("is-invalid");
        input.blur();
      }
    });
    input.addEventListener("blur", commitValue);

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "constants-reset-btn";
    resetBtn.textContent = "↺";
    resetBtn.title = `Reset ${name} to ${info.value}`;
    resetBtn.disabled = !eff.overridden;
    resetBtn.addEventListener("click", () => {
      const next = { ...getConstantOverrides() };
      delete next[name];
      applyConstantOverridesEverywhere(next, true);
      setStatus(`Reset \\const{${name}} to default (${info.value} ${info.unit})`);
    });

    group.append(input, resetBtn);
    tdVal.append(group);
    tr.append(tdName, tdDesc, tdUnit, tdDefault, tdVal);
    constantsTbodyEl.append(tr);
  }
}

function setDrawerTab(tab: DrawerTab) {
  activeDrawerTab = tab;
  const isVars = tab === "variables";
  const isWarn = tab === "warnings";
  const isConst = tab === "constants";

  tabDrawerVariablesEl.classList.toggle("active", isVars);
  tabDrawerVariablesEl.setAttribute("aria-selected", String(isVars));
  drawerPaneVariablesEl.hidden = !isVars;

  tabDrawerWarningsEl.classList.toggle("active", isWarn);
  tabDrawerWarningsEl.setAttribute("aria-selected", String(isWarn));
  drawerPaneWarningsEl.hidden = !isWarn;
  if (isVars || isWarn) {
    renderSessionExports();
  }

  tabDrawerConstantsEl.classList.toggle("active", isConst);
  tabDrawerConstantsEl.setAttribute("aria-selected", String(isConst));
  drawerPaneConstantsEl.hidden = !isConst;
  if (isConst) {
    renderDrawerConstantsTable();
  }

  if (!variablesDrawerEl.hidden) {
    btnVariablesEl.classList.toggle("active-toggle", isVars);
    btnWarningsEl.classList.toggle("active-toggle", isWarn);
    btnVariablesEl.setAttribute("aria-expanded", String(isVars));
    btnWarningsEl.setAttribute("aria-expanded", String(isWarn));
  }
}

function openDrawerTab(tab: DrawerTab) {
  if (variablesDrawerEl.hidden) {
    variablesDrawerEl.hidden = false;
    setDrawerTab(tab);
  } else if (activeDrawerTab === tab) {
    closeDrawer();
  } else {
    setDrawerTab(tab);
  }
}

function closeDrawer(): boolean {
  variablesDrawerEl.hidden = true;
  btnVariablesEl.classList.remove("active-toggle");
  btnWarningsEl.classList.remove("active-toggle");
  btnVariablesEl.setAttribute("aria-expanded", "false");
  btnWarningsEl.setAttribute("aria-expanded", "false");
  return true;
}

function toggleVariablesDrawer(): boolean {
  openDrawerTab("variables");
  return true;
}

function toggleWarningsDrawer(): boolean {
  openDrawerTab("warnings");
  return true;
}

function jumpToCellLine(cellIndex: number, line: number) {
  const cell = cells[cellIndex - 1];
  if (!cell) return;
  if (cell.collapseMode !== "expanded") {
    setCellCollapseMode(cell, "expanded");
  }
  cell.el.scrollIntoView({ behavior: "smooth", block: "center" });
  cell.view.focus();
  if (line > 0 && line <= cell.view.state.doc.lines) {
    const lineObj = cell.view.state.doc.line(line);
    cell.view.dispatch({
      selection: { anchor: lineObj.from },
      scrollIntoView: true,
    });
  }
}

function appendLocationButtons(
  container: HTMLElement,
  locations: Array<{ cellIndex: number; line: number }>,
): void {
  for (const loc of locations) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "warn-loc-link";
    const cell = cells[loc.cellIndex - 1];
    const { text, title } = formatWarningLocationLabel(loc.cellIndex, loc.line, cell?.title);
    btn.textContent = text;
    btn.title = title;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      jumpToCellLine(loc.cellIndex, loc.line);
    });
    container.append(btn);
  }
}

function renderNotebookWarnings(warnings: NotebookWarning[]) {
  warningsTbodyEl.innerHTML = "";
  const count = warnings.length;

  warningsCountEl.textContent = String(count);
  warningsCountEl.hidden = count === 0;

  drawerWarnCountEl.textContent = String(count);
  drawerWarnCountEl.hidden = count === 0;

  if (count === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.className = "warnings-empty";
    td.innerHTML = "✓ No warnings detected in this notebook";
    tr.append(td);
    warningsTbodyEl.append(tr);
    return;
  }

  for (const warn of warnings) {
    const tr = document.createElement("tr");

    const tdType = document.createElement("td");
    const typeBadge = document.createElement("span");
    typeBadge.className = "warn-badge-tag";
    typeBadge.textContent = warn.type;
    tdType.append(typeBadge);

    const tdSymbol = document.createElement("td");
    tdSymbol.className = "warn-symbol-cell";
    const code = document.createElement("code");
    code.textContent = warn.symbol;
    tdSymbol.append(code);

    const tdMsg = document.createElement("td");
    tdMsg.className = "warn-msg-cell";
    tdMsg.textContent = warn.message;

    const tdLoc = document.createElement("td");
    tdLoc.className = "warn-loc-cell";
    appendLocationButtons(tdLoc, warn.locations);

    tr.append(tdType, tdSymbol, tdMsg, tdLoc);
    warningsTbodyEl.append(tr);
  }
}

type VariablesSortKey = "name" | "defined";
let variablesSortKey: VariablesSortKey = "name";
let variablesSortDir: "asc" | "desc" = "asc";
const PINNED_VARS_STORAGE_KEY = "physpy.pinnedVars";
const pinnedVariables = new Set<string>(
  (() => {
    try {
      const raw = localStorage.getItem(PINNED_VARS_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  })(),
);

function savePinnedVariables(): void {
  try {
    localStorage.setItem(PINNED_VARS_STORAGE_KEY, JSON.stringify([...pinnedVariables]));
  } catch {
    // ignore storage errors
  }
}

async function openVarInspectModal(name: string, fallbackVal: string): Promise<void> {
  varInspectNameEl.textContent = name;
  varInspectTypeEl.hidden = true;
  varInspectTypeEl.textContent = "";
  varInspectPreEl.textContent = fallbackVal;
  if (!varInspectDialog.open) {
    varInspectDialog.showModal();
  }
  try {
    const info = await backend.inspectVariable(name);
    if (info && varInspectNameEl.textContent === name) {
      varInspectPreEl.textContent = info.value;
      if (info.type) {
        varInspectTypeEl.textContent = info.type;
        varInspectTypeEl.hidden = false;
      }
    }
  } catch {
    // Keep fallback value if worker is not running
  }
}

btnVarInspectClose.addEventListener("click", () => varInspectDialog.close());
varInspectDialog.addEventListener("click", (e) => {
  if (e.target === varInspectDialog) varInspectDialog.close();
});
btnVarInspectCopy.addEventListener("click", async () => {
  const txt = varInspectPreEl.textContent ?? "";
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
    btnVarInspectCopy.textContent = "✓ Copied";
    window.setTimeout(() => {
      btnVarInspectCopy.textContent = "📋 Copy";
    }, 1200);
  } catch {
    // ignore clipboard error
  }
});

function updateVariablesSortHeaders(): void {
  const arrow = variablesSortDir === "asc" ? "▲" : "▼";
  const setCol = (el: HTMLTableCellElement, active: boolean) => {
    el.classList.toggle("is-sorted", active);
    const ind = el.querySelector<HTMLSpanElement>(".sort-indicator");
    if (ind) ind.textContent = active ? arrow : "";
  };
  setCol(varsSortNameEl, variablesSortKey === "name");
  setCol(varsSortDefinedEl, variablesSortKey === "defined");
}

function toggleVariablesSort(key: VariablesSortKey): void {
  if (variablesSortKey === key) {
    variablesSortDir = variablesSortDir === "asc" ? "desc" : "asc";
  } else {
    variablesSortKey = key;
    variablesSortDir = "asc";
  }
  updateVariablesSortHeaders();
  renderSessionExports();
}

varsSortNameEl.addEventListener("click", () => toggleVariablesSort("name"));
varsSortDefinedEl.addEventListener("click", () => toggleVariablesSort("defined"));

function renderSessionExports(allExports?: Record<string, string>) {
  if (allExports !== undefined) {
    sessionRuntimeExports = allExports;
  }
  const scanned = scanExportsInCells();
  const descriptions = scanVariableDescriptionsInCells();
  // Also include any runtime exports that might still be in session
  for (const k of Object.keys(sessionRuntimeExports)) {
    if (!scanned.has(k)) {
      scanned.set(k, { name: k, isConst: false, occurrences: [] });
    }
  }

  variablesTbodyEl.innerHTML = "";
  const dir = variablesSortDir === "asc" ? 1 : -1;
  const items = [...scanned.values()].sort((a, b) => {
    const aPinned = pinnedVariables.has(a.name) ? 0 : 1;
    const bPinned = pinnedVariables.has(b.name) ? 0 : 1;
    if (aPinned !== bPinned) return aPinned - bPinned;
    if (variablesSortKey === "defined") {
      const aOcc = a.occurrences[0];
      const bOcc = b.occurrences[0];
      const aCell = aOcc ? aOcc.cellIndex : Number.MAX_SAFE_INTEGER;
      const bCell = bOcc ? bOcc.cellIndex : Number.MAX_SAFE_INTEGER;
      if (aCell !== bCell) return (aCell - bCell) * dir;
      const aLine = aOcc ? aOcc.line : Number.MAX_SAFE_INTEGER;
      const bLine = bOcc ? bOcc.line : Number.MAX_SAFE_INTEGER;
      if (aLine !== bLine) return (aLine - bLine) * dir;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) * dir;
  });
  updateVariablesSortHeaders();

  variablesCountEl.textContent = String(items.length);
  variablesCountEl.hidden = items.length === 0;
  drawerVarsCountEl.textContent = String(items.length);

  if (items.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.className = "exports-empty";
    td.innerHTML = "No exported variables in this file (use <code>export x = …</code> in a cell)";
    tr.append(td);
    variablesTbodyEl.append(tr);
  } else {
    for (const item of items) {
      const hasValue = Object.prototype.hasOwnProperty.call(sessionRuntimeExports, item.name);
      const val = sessionRuntimeExports[item.name];

      const tr = document.createElement("tr");
      const isPinned = pinnedVariables.has(item.name);
      if (isPinned) tr.classList.add("row-pinned");

      const th = document.createElement("th");
      th.scope = "row";
      th.className = "var-name";

      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = isPinned ? "var-pin-btn is-pinned" : "var-pin-btn";
      pinBtn.textContent = "📌";
      pinBtn.title = isPinned ? "Odepnij zmienną" : "Przypnij zmienną na górze";
      pinBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (pinnedVariables.has(item.name)) {
          pinnedVariables.delete(item.name);
        } else {
          pinnedVariables.add(item.name);
        }
        savePinnedVariables();
        renderSessionExports();
      });

      const nameSpan = document.createElement("span");
      nameSpan.textContent = item.name;
      th.append(pinBtn, nameSpan);
      if (item.isConst) {
        const cBadge = document.createElement("span");
        cBadge.className = "const-badge";
        cBadge.textContent = "const";
        th.append(cBadge);
      }

      const tdDesc = document.createElement("td");
      tdDesc.className = "var-desc is-editable";
      tdDesc.title = "Kliknij, aby dodać lub edytować opis zmiennej";
      const descText = descriptions.get(item.name);
      if (descText) {
        const descSpan = document.createElement("span");
        descSpan.textContent = descText;
        tdDesc.append(descSpan);
      } else {
        const emptyDesc = document.createElement("span");
        emptyDesc.className = "var-desc-empty";
        emptyDesc.textContent = "+ dodaj opis";
        tdDesc.append(emptyDesc);
      }
      tdDesc.addEventListener("click", (e) => {
        e.stopPropagation();
        openVarDescriptionDialog(item.name);
      });

      const tdCells = document.createElement("td");
      tdCells.className = "var-cells";
      if (item.occurrences.length > 0) {
        appendLocationButtons(tdCells, item.occurrences);
      } else {
        tdCells.textContent = "session";
      }

      const tdVal = document.createElement("td");
      tdVal.className = "var-value";
      if (hasValue) {
        const valWrap = document.createElement("div");
        valWrap.className = "var-value-wrap";
        const valText = document.createElement("span");
        valText.className = "var-value-text";
        valText.textContent = val;
        const inspectBtn = document.createElement("button");
        inspectBtn.type = "button";
        inspectBtn.className = "var-inspect-btn";
        inspectBtn.textContent = "⤢";
        inspectBtn.title = "Pokaż pełną wartość w oknie";
        inspectBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          void openVarInspectModal(item.name, val);
        });
        valWrap.append(valText, inspectBtn);
        tdVal.append(valWrap);
      } else {
        const pending = document.createElement("span");
        pending.className = "var-pending";
        pending.textContent = "no value yet (cell not run)";
        tdVal.append(pending);
      }

      tr.append(th, tdDesc, tdCells, tdVal);
      variablesTbodyEl.append(tr);
    }
  }

  // Collect warnings for Warnings tab
  const notebookWarnings: NotebookWarning[] = [];
  for (const item of items) {
    if (item.occurrences.length > 1) {
      notebookWarnings.push({
        id: `dup-${item.name}`,
        type: item.isConst ? "Const Reassigned" : "Duplicate Export",
        symbol: item.name,
        message: item.isConst
          ? `Constant '${item.name}' is exported ${item.occurrences.length} times across cells. Constants should only be defined once.`
          : `Variable '${item.name}' is exported ${item.occurrences.length} times. The later export will overwrite earlier values.`,
        locations: item.occurrences,
      });
    }
  }

  renderNotebookWarnings(notebookWarnings);
}

// --- Cell lifecycle --------------------------------------------------------

function renumberCells() {
  cells.forEach((c, idx) => {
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
  dirty = true;
  updateTitle();
  const curKind = activeTab()?.kind;
  if (curKind === "latex") {
    renderOutline();
  } else if (curKind !== "csv" && curKind !== "image" && curKind !== "pdf" && curKind !== "settings") {
    renderSessionExports();
    renderOutline();
    clearTimeout(transpileTimer);
    transpileTimer = window.setTimeout(refreshPython, 400);
  }

  if (currentConfig?.auto_save === "afterDelay") {
    clearTimeout(autoSaveTimer);
    const delay = Math.max(100, currentConfig.auto_save_delay || 1000);
    autoSaveTimer = window.setTimeout(() => {
      void triggerAutoSave("afterDelay");
    }, delay);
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
  const baseDir = currentPath
    ? currentPath.replace(/[\\/][^\\/]+$/, "")
    : (rootDir ?? "");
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
    const baseDir = currentPath
      ? currentPath.replace(/[\\/][^\\/]+$/, "")
      : rootDir;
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
  const cur = activeTab();
  if (cur && cur.kind !== "settings" && cur.kind !== "csv" && cur.kind !== "latex") {
    cur.collapsedCells = cells.map((c) => c.collapseMode);
  }
  if (!currentPath) return;
  try {
    const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY);
    const map: Record<string, unknown> = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const nonExpanded: Record<number, "output-only" | "collapsed"> = {};
    let hasAny = false;
    cells.forEach((c, idx) => {
      if (c.collapseMode === "output-only" || c.collapseMode === "collapsed") {
        nonExpanded[idx] = c.collapseMode;
        hasAny = true;
      }
    });
    if (hasAny) {
      map[currentPath] = nonExpanded;
    } else {
      delete map[currentPath];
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
  if (cells.length === 0) return false;
  let hasHideableCode = false;
  for (const c of cells) {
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
    const allCollapsed = cells.length > 0 && cells.every((c) => c.collapseMode === "collapsed");
    btn.textContent = allCollapsed ? "⊞ Expand All" : "⊟ Collapse All";
    btn.title = allCollapsed ? "Expand all cells" : "Collapse all cells";
  }
  const btnReport = document.getElementById("btn-report-view") as HTMLButtonElement | null;
  if (btnReport) {
    const active = isReportViewActive();
    btnReport.classList.toggle("active-toggle", active);
    btnReport.title = active
      ? "Exit Report View (expand all cells)"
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
  for (const cell of cells) {
    cell.collapseMode = mode;
    updateCellCollapseUI(cell);
  }
  updateCollapseToolbarButtons();
  persistCollapsedStateForActiveTab();
}

function applyReportView() {
  for (const cell of cells) {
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
    cell.btnDebug.hidden = false;
    cell.aiWrap.hidden = !cell.aiOpen;
    cell.btnRun.innerHTML = "▶ Run <kbd>⌘↵</kbd>";
    cell.btnRun.title = "Run this code cell (Cmd+Enter or Shift+Enter)";
  } else if (cell.kind === "markdown") {
    cell.depsWrap.hidden = true;
    cell.mediaWrap.hidden = true;
    cell.outputWrap.hidden = true;
    cell.btnAi.hidden = true;
    cell.btnDebug.hidden = true;
    cell.aiWrap.hidden = true;
    updateMarkdownPreview(cell);
    cell.editorHost.hidden = !cell.mdEditing;
    cell.mdPreviewEl.hidden = cell.mdEditing;
    if (cell.mdEditing) {
      cell.btnRun.innerHTML = "✓ Render <kbd>⌘↵</kbd>";
      cell.btnRun.title = "Render Markdown + LaTeX (Cmd+Enter or Shift+Enter)";
    } else {
      cell.btnRun.innerHTML = "✎ Edit";
      cell.btnRun.title = "Edit Markdown + LaTeX source (or double-click preview)";
    }
  } else if (cell.kind === "deps") {
    cell.editorHost.hidden = false;
    cell.mdPreviewEl.hidden = true;
    cell.mediaWrap.hidden = true;
    cell.outputWrap.hidden = true;
    cell.btnAi.hidden = true;
    cell.btnDebug.hidden = true;
    cell.aiWrap.hidden = true;
    cell.depsWrap.hidden = false;
    cell.depsVenvBadge.textContent = cell.venvPath || ".venv";
    cell.btnRun.innerHTML = "⚡ Install <kbd>⌘↵</kbd>";
    cell.btnRun.title = "Install packages into virtual environment (Cmd+Enter)";
    cell.badgeEl.textContent = "Pkg";
  } else {
    cell.depsWrap.hidden = true;
    cell.editorHost.hidden = true;
    cell.mdPreviewEl.hidden = true;
    cell.outputWrap.hidden = true;
    cell.btnAi.hidden = true;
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
  const id = nextCellId++;
  const card = document.createElement("div");
  card.className = "cell-card";
  card.addEventListener("focusin", () => {
    lastFocusedCell = state;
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
    if (!variablesDrawerEl.hidden && (activeDrawerTab === "variables" || activeDrawerTab === "warnings")) {
      renderSessionExports();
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
  btnAi.innerHTML = "✨ AI <kbd>⌘K</kbd>";
  btnAi.title = "Ask Gemini AI to edit or generate code for this cell (Cmd+K)";

  const btnRun = document.createElement("button");
  btnRun.type = "button";
  btnRun.className = "cell-btn run";
  btnRun.innerHTML = "▶ Run <kbd>⌘↵</kbd>";
  btnRun.title = "Run this cell (Cmd+Enter or Shift+Enter)";

  const btnDebug = document.createElement("button");
  btnDebug.type = "button";
  btnDebug.className = "cell-btn debug";
  btnDebug.innerHTML = "🐞 Debug";
  btnDebug.title = "Step-by-step debugger (F10/F11)";
  btnDebug.addEventListener("click", () => {
    void startCellDebugging(state);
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

  actions.append(btnAi, btnDebug, btnRun, btnAdd, btnUp, btnDown, btnDel);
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
  btnStepOver.addEventListener("click", () => void handleDebugAction("step_over"));

  const btnStepInto = document.createElement("button");
  btnStepInto.type = "button";
  btnStepInto.className = "debug-btn";
  btnStepInto.innerHTML = "⤓ Into <kbd>F11</kbd>";
  btnStepInto.title = "Step Into: step inside function (F11)";
  btnStepInto.addEventListener("click", () => void handleDebugAction("step_into"));

  const btnStepOut = document.createElement("button");
  btnStepOut.type = "button";
  btnStepOut.className = "debug-btn";
  btnStepOut.innerHTML = "⤒ Out <kbd>⇧F11</kbd>";
  btnStepOut.title = "Step Out: return from current function (Shift+F11)";
  btnStepOut.addEventListener("click", () => void handleDebugAction("step_out"));

  const btnContinue = document.createElement("button");
  btnContinue.type = "button";
  btnContinue.className = "debug-btn";
  btnContinue.innerHTML = "▶ Continue <kbd>F5</kbd>";
  btnContinue.title = "Continue execution to the end of cell (F5)";
  btnContinue.addEventListener("click", () => void handleDebugAction("continue"));

  const btnStop = document.createElement("button");
  btnStop.type = "button";
  btnStop.className = "debug-btn danger";
  btnStop.innerHTML = "⏹ Stop <kbd>Esc</kbd>";
  btnStop.title = "Stop debugging session (Escape or Shift+F5)";
  btnStop.addEventListener("click", () => void handleDebugAction("stop"));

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

  outputActions.append(staleBadgeEl, tableModeGroup, btnCopyOutput);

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
  card.append(header, debugBar, aiWrap, depsWrap, editorHost, mdPreviewEl, mediaWrap, outputWrap);

  const view = createEditor({
    parent: editorHost,
    doc: initial.kind === "media" ? "" : initial.source,
    keys: [
      { key: "Mod-Enter", run: () => (void runSingleCell(state, false), true) },
      { key: "Shift-Enter", run: () => (void runSingleCell(state, true), true) },
      { key: "Mod-Shift-Enter", run: () => (void runAllCells(), true) },
      {
        key: "Mod-k",
        run: () => {
          if (state.kind !== "code") return false;
          openAiPanel();
          return true;
        },
      },
      { key: "F10", run: () => (activeDebugSession ? (void handleDebugAction("step_over"), true) : false) },
      { key: "F11", run: () => (activeDebugSession ? (void handleDebugAction("step_into"), true) : false) },
      { key: "Shift-F11", run: () => (activeDebugSession ? (void handleDebugAction("step_out"), true) : false) },
      { key: "F5", run: () => (activeDebugSession ? (void handleDebugAction("continue"), true) : false) },
      { key: "Mod-s", run: () => (void saveFile(), true) },
      { key: "Mod-o", run: () => (void openFile(), true) },
      { key: "Mod-Shift-o", run: () => (void changeRootFolder(), true) },
      { key: "Mod-n", run: () => (createNewTab(), true) },
      { key: "Mod-w", run: () => (closeTab(activeTabId), true) },
      { key: "Mod-b", run: () => toggleSidebar() },
      { key: "Mod-j", run: () => toggleVariablesDrawer() },
      { key: "Mod-Shift-j", run: () => toggleWarningsDrawer() },
      { key: "Mod-Shift-m", run: () => (openMatrixDialog(), true) },
      { key: "Mod-Shift-e", run: () => (openExportHtmlDialog(), true) },
      { key: "Mod-Shift-d", run: () => (void startCellDebugging(state), true) },
      { key: "Mod-Shift-k", run: () => toggleAiChatPane() },
      { key: "Mod-p", run: () => togglePython() },
      { key: "Mod-f", run: () => (openGlobalFindBar(false, state), true) },
      { key: "Mod-Shift-f", run: () => (openGlobalFindBar(true, state), true) },
      { key: "Mod-Alt-f", run: () => (openGlobalFindBar(true, state), true) },
      { key: "Mod-Alt-[", run: () => (setCellCollapseMode(state, nextCellCollapseMode(state)), true) },
      { key: "Mod-Alt-]", run: () => (setCellCollapseMode(state, "expanded"), true) },
    ],
    onChange: () => {
      markCellAndBelowStale(state);
      markDirty();
    },
    onBlur: () => handleEditorBlur(),
    pythonAssist: {
      isEnabled: () => state.kind === "code",
      getDocSource: () =>
        cells
          .filter((c) => c !== state && c.kind === "code")
          .map((c) => c.view.state.doc.toString())
          .join("\n\n"),
      getVariableDescription: (varName) => {
        const map = scanVariableDescriptionsInCells(state);
        return map.get(varName) ?? map.get(replaceSymbolsInIdent(varName));
      },
      complete: (req) =>
        backend.inTauri ? backend.completePython(req) : Promise.resolve([]),
      signature: (req) =>
        backend.inTauri ? backend.signaturePython(req) : Promise.resolve(null),
    },
    codeIntelligence: {
      getHoverInfo: (varName) => getHoverInfoForVar(varName, state),
      onGoToDefinition: (varName) => goToVariableDefinition(varName, state),
      onEditDescription: (varName) => openVarDescriptionDialog(varName, state),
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
    aiWrap,
    aiPromptInput,
    aiOpen: false,
    outputWrap,
    staleBadgeEl,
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
    scheduleWriteOutputsSidecar();
  });
  btnTextView.addEventListener("click", () => {
    state.tableViewMode = "text";
    applyCellOutputView(state);
    scheduleWriteOutputsSidecar();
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
      setStatus(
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
      setStatus(`Failed to copy output: ${String(err)}`);
    }
  });

  let proposedAiCode = "";

  const buildAiContext = () => {
    const idx = cells.indexOf(state);
    const contextBefore = aiContextCheck.checked
      ? cells
          .slice(0, Math.max(0, idx))
          .filter((c) => c.kind === "code" && c.view.state.doc.toString().trim().length > 0)
          .map(
            (c, i) =>
              `# --- Cell ${i + 1}${c.title ? `: ${c.title}` : ""} ---\n${c.view.state.doc.toString()}`,
          )
          .join("\n\n")
      : "";
    const exportsCtx = aiContextCheck.checked ? { ...sessionRuntimeExports } : {};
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
    if (!requireTauri()) return;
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
      const activeProvider = (currentConfig?.ai_provider || cfgAiProviderSelect.value || "gemini").toLowerCase();
      const res =
        activeProvider === "physpy_cloud"
          ? await callCloudAiAssist({
              prompt: promptText,
              cellSource: state.view.state.doc.toString(),
              contextBefore,
              exports: exportsCtx,
              extraSystemPrompt: currentConfig?.ai_system_prompt || cfgAiSystemPromptInput.value.trim(),
            })
          : await backend.aiAssist({
              prompt: promptText,
              cellSource: state.view.state.doc.toString(),
              contextBefore,
              exports: exportsCtx,
              workspaceDir: rootDir,
            });
      proposedAiCode = res.code;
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
        btnCfg.addEventListener("click", () => openSettingsTab("global"));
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
      const res = await transcribePromptDictation(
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
    const sttSummary = getVoiceSttModeSummary();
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
    setStatus("Applied AI code suggestion (Cmd+Z to undo)");
  });
  btnAiInsertBelow.addEventListener("click", () => {
    if (!proposedAiCode) return;
    const idx = cells.indexOf(state);
    const created = createCellCard({ kind: "code", title: "", source: proposedAiCode }, idx + 1);
    markDirty();
    aiProposal.hidden = true;
    openAiPanel(false);
    created.view.focus();
    setStatus("Inserted AI suggestion below");
  });
  btnAiCopy.addEventListener("click", async () => {
    if (!proposedAiCode) return;
    try {
      await navigator.clipboard.writeText(proposedAiCode);
      setStatus("Copied AI suggestion to clipboard");
    } catch (err) {
      setStatus(`Copy failed: ${String(err)}`);
    }
  });
  btnAiDiscard.addEventListener("click", () => {
    proposedAiCode = "";
    aiProposal.hidden = true;
    aiStatusBar.hidden = true;
  });

  btnSelectVenv.addEventListener("click", async () => {
    if (!requireTauri()) return;
    const baseDir = currentPath
      ? currentPath.replace(/[\\/][^\\/]+$/, "")
      : (rootDir ?? "");
    const picked = await backend.pickFolder(baseDir);
    if (picked) {
      const rel = await backend.computeRelativePath(baseDir, picked);
      state.venvPath = rel;
      depsVenvBadge.textContent = rel;
      const info = await backend.resolveVenv(baseDir, rel);
      if (info) {
        await backend.setPythonInterpreter(info.path);
        updateActiveInterpreterUI(info);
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
    if (!requireTauri()) return;
    const baseDir = currentPath
      ? currentPath.replace(/[\\/][^\\/]+$/, "")
      : (rootDir ?? "");
    setStatus("Creating virtualenv .venv…");
    depsLogPre.textContent = "Creating virtual environment .venv…";
    depsLogPre.className = "cell-deps-log";
    depsLogPre.hidden = false;
    try {
      const info = await backend.createVenv(baseDir, ".venv");
      state.venvPath = ".venv";
      depsVenvBadge.textContent = ".venv";
      updateActiveInterpreterUI(info);
      depsLogPre.textContent = `✓ Created virtual environment .venv successfully!\nActive Python: ${info.label}`;
      depsLogPre.className = "cell-deps-log success";
      setStatus("✓ Created .venv");
      markDirty();
    } catch (err) {
      depsLogPre.textContent = `✕ Failed to create venv: ${String(err)}`;
      depsLogPre.className = "cell-deps-log error";
      setStatus("✕ Failed to create venv");
    }
  });

  btnSyncDeps.addEventListener("click", () => void runDepsCell(state));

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
    if (!requireTauri()) return;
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
      void startCellDebugging(state);
      return;
    }
    void runSingleCell(state, false);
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
    const idx = cells.indexOf(state);
    openContextMenu(rect.left, rect.bottom + 4, [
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
    const idx = cells.indexOf(state);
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
      ? cells.some((c) => c.kind === "code" && getExportedNamesInCell(c.view.state.doc.toString()).has(clickedVar!))
      : false;

    openContextMenu(e.clientX, e.clientY, [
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
        shortcut: state.kind === "media" ? undefined : "⌘↵",
        run: () => void runSingleCell(state, false),
      },
      {
        label: "🐞 Debug Cell",
        shortcut: "⇧⌘D",
        disabled: state.kind !== "code",
        run: () => void startCellDebugging(state),
      },
      { label: "▶▶ Run All Cells", shortcut: "⇧⌘↵", run: () => void runAllCells() },
      {
        label: "⬆ Run All Above",
        disabled: idx <= 0,
        run: () => void runAllAbove(state),
      },
      {
        label: "⬇ Run All Below",
        run: () => void runAllBelow(state),
      },
      { separator: true },
      {
        label: clickedVar
          ? `✏️ Refactor "${clickedVar}" (${isExportedVar ? "cały plik" : "komórka"})…`
          : "✏️ Refactor Variable…",
        disabled: !clickedVar,
        run: () => {
          if (clickedVar) openRefactorDialog(state, clickedVar, isExportedVar);
        },
      },
      {
        label: clickedVar ? `🔎 Go to Definition "${clickedVar}"` : "🔎 Go to Definition",
        shortcut: "F12",
        disabled: !clickedVar,
        run: () => {
          if (clickedVar) goToVariableDefinition(clickedVar, state);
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
            { kind: "deps", title: "Dependencies", source: "numpy\nscipy\nmatplotlib" },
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
          void runSingleCell(created, false);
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
        disabled: idx >= cells.length - 1,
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
        disabled: cells.every((c) => c.collapseMode === "collapsed"),
        run: () => setAllCellsCollapseMode("collapsed"),
      },
      {
        label: "Expand All Cells",
        disabled: cells.every((c) => c.collapseMode === "expanded"),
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
          state.tablesWrap.innerHTML = "";
          state.plotsWrap.innerHTML = "";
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
          scheduleWriteOutputsSidecar();
        },
      },
      {
        label: "Delete Cell",
        danger: true,
        run: () => deleteCell(state),
      },
    ]);
  });

  if (insertAt !== undefined && insertAt < cells.length) {
    notebookEl.insertBefore(card, cells[insertAt].el);
    cells.splice(insertAt, 0, state);
  } else {
    notebookEl.append(card);
    cells.push(state);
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
  setStatus(`Embedded ${fileName} in media cell`);
}

function moveCell(cell: CellState, delta: -1 | 1) {
  const idx = cells.indexOf(cell);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= cells.length) return;
  cells.splice(idx, 1);
  cells.splice(target, 0, cell);
  if (delta === -1) {
    notebookEl.insertBefore(cell.el, cells[target + 1].el);
  } else {
    notebookEl.insertBefore(cell.el, cells[target - 1].el.nextSibling);
  }
  renumberCells();
  persistCollapsedStateForActiveTab();
  scheduleWriteOutputsSidecar();
  markDirty();
}

function deleteCell(cell: CellState) {
  if (activeDebugSession?.targetCell === cell) {
    void handleDebugAction("stop");
    endDebugSession();
  }
  if (cell.mediaBlobUrl) {
    URL.revokeObjectURL(cell.mediaBlobUrl);
    cell.mediaBlobUrl = null;
  }
  if (cells.length <= 1) {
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
    setCellCollapseMode(cell, "expanded");
    applyCellKindUI(cell);
    scheduleWriteOutputsSidecar();
    markDirty();
    return;
  }
  const idx = cells.indexOf(cell);
  if (idx < 0) return;
  cell.view.destroy();
  cell.el.remove();
  cells.splice(idx, 1);
  renumberCells();
  persistCollapsedStateForActiveTab();
  updateCollapseToolbarButtons();
  scheduleWriteOutputsSidecar();
  markDirty();
}

function getOutputsSidecarPath(notebookPath: string): string {
  const sepIdx = Math.max(notebookPath.lastIndexOf("/"), notebookPath.lastIndexOf("\\"));
  const dir = sepIdx >= 0 ? notebookPath.slice(0, sepIdx + 1) : "";
  const file = sepIdx >= 0 ? notebookPath.slice(sepIdx + 1) : notebookPath;
  const dotIdx = file.lastIndexOf(".");
  const stem = dotIdx > 0 ? file.slice(0, dotIdx) : file;
  return `${dir}.${stem}.ppyout`;
}

function serializeCellOutput(cell: CellState): SavedCellOutput | null {
  const hasAny =
    !cell.outputWrap.hidden ||
    cell.runCount !== null ||
    cell.lastPlots.length > 0 ||
    cell.lastTables.length > 0 ||
    Boolean(cell.lastLatex) ||
    Boolean(cell.lastFullStdout) ||
    Boolean(cell.lastStderr) ||
    Object.keys(cell.lastExported).length > 0;
  if (!hasAny) return null;
  return {
    runCount: cell.runCount,
    outputStale: cell.outputStale,
    exported: { ...cell.lastExported },
    stdout: cell.lastFullStdout,
    nonTableStdout: cell.lastNonTableStdout,
    stderr: cell.lastStderr,
    tables: cell.lastTables,
    plots: [...cell.lastPlots],
    latex: cell.lastLatex,
    tableViewMode: cell.tableViewMode,
  };
}

function snapshotNotebookOutputs(): NotebookOutputsFile {
  return {
    version: 1,
    execCounter,
    allExports: { ...sessionRuntimeExports },
    cells: cells.map(serializeCellOutput),
  };
}

function formatExportedNumberPreview(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("<")) return raw;
  return raw.replace(
    /(?<![A-Za-z0-9_.])(-?\d+\.\d+(?:[eE][+-]?\d+)?)(?![A-Za-z0-9_])/g,
    (full) => {
      const n = Number(full);
      if (!Number.isFinite(n)) return full;
      const clean = Number(n.toPrecision(12));
      if (clean === 0) return "0";
      if (Math.abs(clean) >= 1e6 || Math.abs(clean) < 1e-4) {
        return Number(clean.toPrecision(5)).toExponential();
      }
      return String(Number(clean.toPrecision(6)));
    },
  );
}

function renderExportedBar(bar: HTMLDivElement, exported: Record<string, string>): void {
  const entries = Object.entries(exported).sort(([a], [b]) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
  );
  bar.innerHTML = "";
  if (entries.length === 0) {
    bar.hidden = true;
    bar.classList.remove("is-expanded");
    delete bar.dataset.rawExported;
    return;
  }

  bar.hidden = false;
  bar.dataset.rawExported = entries.map(([k, v]) => `${k} = ${v}`).join(", ");

  const summary = document.createElement("button");
  summary.type = "button";
  summary.className = "cell-exported-summary";
  const updateArrow = () => {
    const expanded = bar.classList.contains("is-expanded");
    summary.textContent = `${expanded ? "▾" : "▸"} ↳ exported (${entries.length})`;
  };
  updateArrow();
  summary.addEventListener("click", () => {
    bar.classList.toggle("is-expanded");
    updateArrow();
  });

  const tableWrap = document.createElement("div");
  tableWrap.className = "cell-exported-table-wrap";

  const table = document.createElement("table");
  table.className = "cell-exported-table";
  const tbody = document.createElement("tbody");

  for (const [name, rawVal] of entries) {
    const tr = document.createElement("tr");
    const tdName = document.createElement("td");
    tdName.className = "cell-exported-name";
    tdName.textContent = name;

    const tdVal = document.createElement("td");
    tdVal.className = "cell-exported-val";
    tdVal.textContent = formatExportedNumberPreview(rawVal);
    if (tdVal.textContent !== rawVal) {
      tdVal.title = rawVal;
    }

    tr.append(tdName, tdVal);
    tbody.append(tr);
  }

  table.append(tbody);
  tableWrap.append(table);
  bar.append(summary, tableWrap);
}

function applySavedCellOutput(
  cell: CellState,
  out: SavedCellOutput,
  cellIdx: number,
  fromDisk = false,
): boolean {
  cell.runCount = out.runCount;
  cell.outputStale = fromDisk ? true : Boolean(out.outputStale);
  cell.lastExported = { ...(out.exported ?? {}) };
  renderExportedBar(cell.exportedBar, cell.lastExported);

  cell.lastTables = out.tables ?? [];
  cell.lastFullStdout = out.stdout ?? "";
  cell.lastNonTableStdout = out.nonTableStdout ?? "";
  cell.lastStderr = out.stderr ?? "";
  cell.tableViewMode = out.tableViewMode ?? "table";

  if (cell.lastTables.length > 0) {
    renderCellTables(cell.tablesWrap, cell.lastTables);
  } else {
    cell.tablesWrap.innerHTML = "";
  }
  applyCellOutputView(cell);

  cell.plotsWrap.innerHTML = "";
  const plots = out.plots ?? [];
  const rawPlotMeta = out.plotMeta ?? [];
  const plotMeta = fromDisk
    ? rawPlotMeta.map((m) => (m ? { ...m, plot_id: "" } : m))
    : rawPlotMeta;
  cell.lastPlots = [...plots];
  cell.lastPlotMeta = [...plotMeta];
  plots.forEach((b64, plotIdx) => {
    const meta = plotMeta[plotIdx];
    const plotTitle = cell.title || `Cell ${cellIdx + 1}`;
    const img = document.createElement("img");
    img.className = "cell-plot";
    img.src = `data:image/png;base64,${b64}`;
    img.alt = "matplotlib plot";
    img.title = "Click to inspect/zoom · Right-click for options";
    img.addEventListener("click", () => {
      openPlotLightbox(b64, meta, plotTitle, cell, cellIdx, plotIdx, plots.length);
    });
    img.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const defaultPng = getPlotDefaultPath(cell, cellIdx, plotIdx, plots.length, "png");
      const defaultSvg = getPlotDefaultPath(cell, cellIdx, plotIdx, plots.length, "svg");
      const defaultPdf = getPlotDefaultPath(cell, cellIdx, plotIdx, plots.length, "pdf");

      openContextMenu(e.clientX, e.clientY, [
        {
          label: "🔍 Inspect / Zoom Plot",
          run: () => openPlotLightbox(b64, meta, plotTitle, cell, cellIdx, plotIdx, plots.length),
        },
        {
          label: "📌 Pin Plot for Comparison",
          run: () => pinPlotItem(b64, meta, plotTitle),
        },
        { separator: true },
        {
          label: "💾 Save Plot as PNG…",
          run: async () => {
            try {
              const saved = await backend.savePlotPng(b64, defaultPng);
              if (saved) {
                rememberPlotDir(saved);
                setStatus(`Saved plot to ${saved}`);
                await refreshFileTree();
              }
            } catch (err) {
              setStatus(`Failed to save plot: ${String(err)}`);
            }
          },
        },
        ...(meta?.svg
          ? [
              {
                label: "📐 Save Plot as SVG…",
                run: async () => {
                  try {
                    const saved = await backend.savePlotSvg(meta.svg, defaultSvg);
                    if (saved) {
                      rememberPlotDir(saved);
                      setStatus(`Saved vector plot to ${saved}`);
                      await refreshFileTree();
                    }
                  } catch (err) {
                    setStatus(`Failed to save SVG: ${String(err)}`);
                  }
                },
              },
            ]
          : []),
        ...(meta?.pdf
          ? [
              {
                label: "📄 Save Plot as PDF…",
                run: async () => {
                  try {
                    const saved = await backend.savePlotPdf(meta.pdf, defaultPdf);
                    if (saved) {
                      rememberPlotDir(saved);
                      setStatus(`Saved PDF plot to ${saved}`);
                      await refreshFileTree();
                    }
                  } catch (err) {
                    setStatus(`Failed to save PDF: ${String(err)}`);
                  }
                },
              },
            ]
          : []),
        {
          label: "📋 Copy Image to Clipboard",
          run: async () => {
            try {
              const resp = await fetch(`data:image/png;base64,${b64}`);
              const blob = await resp.blob();
              await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
              setStatus("Copied plot image to clipboard");
            } catch (err) {
              setStatus(`Could not copy image: ${String(err)}`);
            }
          },
        },
      ]);
    });
    cell.plotsWrap.append(img);
  });
  cell.plotsWrap.hidden = plots.length === 0;

  cell.lastLatex = out.latex ?? null;
  if (cell.lastLatex) {
    cell.latexWrap.hidden = false;
    cell.latexWrap.dataset.latex = cell.lastLatex;
    cell.latexWrap.innerHTML = "";
    try {
      katex.render(cell.lastLatex, cell.latexWrap, { displayMode: true, throwOnError: false });
    } catch {
      cell.latexWrap.textContent = cell.lastLatex;
    }
  } else {
    cell.latexWrap.hidden = true;
    delete cell.latexWrap.dataset.latex;
    cell.latexWrap.innerHTML = "";
  }

  const hasCopyableText = Boolean(
    cell.lastFullStdout ||
      cell.lastStderr ||
      cell.lastLatex ||
      Object.keys(cell.lastExported).length > 0 ||
      cell.lastTables.length > 0,
  );
  const hasOut = Boolean(hasCopyableText || plots.length > 0);
  cell.outputWrap.hidden = !hasOut;
  cell.outputWrap.classList.toggle("is-stale", hasOut && cell.outputStale);
  cell.staleBadgeEl.hidden = !(hasOut && cell.outputStale);
  cell.btnCopyOutput.hidden = !hasCopyableText;
  return hasOut;
}

function restoreNotebookOutputs(snapshot: NotebookOutputsFile, fromDisk = false) {
  if (!fromDisk && typeof snapshot.execCounter === "number" && snapshot.execCounter > execCounter) {
    execCounter = snapshot.execCounter;
  }
  const count = Math.min(cells.length, snapshot.cells?.length ?? 0);
  for (let i = 0; i < count; i++) {
    const out = snapshot.cells[i];
    if (out) {
      applySavedCellOutput(cells[i], out, i, fromDisk);
      updateCellCollapseUI(cells[i]);
    }
  }
  renumberCells();
  updateCollapseToolbarButtons();
  if (!fromDisk && snapshot.allExports && Object.keys(snapshot.allExports).length > 0) {
    renderSessionExports(snapshot.allExports);
  }
}

let outputsSaveTimer: number | undefined;

async function writeOutputsSidecarNow(notebookPath: string | null = currentPath): Promise<void> {
  if (!backend.inTauri || !notebookPath || isCsvPath(notebookPath) || isLatexPath(notebookPath)) return;
  const sidecarPath = getOutputsSidecarPath(notebookPath);
  const snapshot = snapshotNotebookOutputs();
  const hasAnyCellOutput = snapshot.cells.some((c) => c !== null);
  const hasExports = Object.keys(snapshot.allExports).length > 0;
  if (!hasAnyCellOutput && !hasExports) {
    try {
      await backend.deletePath(sidecarPath);
    } catch {
      // Sidecar may not exist
    }
    return;
  }
  try {
    await backend.writeFileByPath(sidecarPath, JSON.stringify(snapshot));
  } catch (err) {
    console.warn("Failed to write outputs sidecar:", sidecarPath, err);
  }
}

function scheduleWriteOutputsSidecar(immediate = false): void {
  clearTimeout(outputsSaveTimer);
  if (!backend.inTauri || !currentPath || isCsvPath(currentPath) || isLatexPath(currentPath)) return;
  const targetPath = currentPath;
  if (immediate) {
    void writeOutputsSidecarNow(targetPath);
    return;
  }
  outputsSaveTimer = window.setTimeout(() => {
    void writeOutputsSidecarNow(targetPath);
  }, 200);
}

async function loadOutputsSidecarForTab(tabId: number, filePath: string): Promise<void> {
  if (!backend.inTauri || isCsvPath(filePath) || isLatexPath(filePath)) return;
  try {
    const raw = await backend.readFileByPath(getOutputsSidecarPath(filePath));
    const parsed = JSON.parse(raw) as NotebookOutputsFile;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.cells)) return;
    const tab = tabs.find((t) => t.id === tabId);
    if (tab) {
      tab.savedOutputs = {
        ...parsed,
        cells: parsed.cells.map((c) => (c ? { ...c, outputStale: true } : null)),
      };
    }
    if (activeTabId === tabId && currentPath === filePath) {
      restoreNotebookOutputs(parsed, true);
    }
  } catch {
    // Missing or unreadable sidecar is normal for new/clean notebooks
  }
}

function clearNotebookCells() {
  for (const c of cells) {
    if (c.mediaBlobUrl) URL.revokeObjectURL(c.mediaBlobUrl);
    c.view.destroy();
    c.el.remove();
  }
  cells.length = 0;
}

function loadDocumentIntoCells(
  src: string,
  collapsedModes?: CellCollapseMode[],
  savedOutputs?: NotebookOutputsFile | null,
  tabId?: number,
) {
  clearNotebookCells();
  const parsedCells = parseDocument(src);
  const savedModes = collapsedModes ? null : loadCollapsedModesForPath(currentPath);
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
  renderSessionExports();
  renderOutline();
  if (savedOutputs) {
    restoreNotebookOutputs(savedOutputs, false);
  } else if (savedOutputs === undefined && currentPath && backend.inTauri) {
    void loadOutputsSidecarForTab(tabId ?? activeTabId, currentPath);
  }

  // If document defines dependencies with a venv, auto-resolve & activate that venv
  const deps = parsedCells.find((c) => c.kind === "deps");
  const cur = activeTab();
  if (deps && deps.venv && backend.inTauri) {
    const baseDir = currentPath
      ? currentPath.replace(/[\\/][^\\/]+$/, "")
      : (rootDir ?? "");
    void backend.resolveVenv(baseDir, deps.venv).then((info) => {
      if (info) {
        if (cur) cur.interpreterInfo = info;
        if (info.path !== activeInterpreterPath) {
          void backend.setPythonInterpreter(info.path).then(() => {
            updateActiveInterpreterUI(info);
          });
        }
      }
    });
  }
}

// --- Execution -------------------------------------------------------------

async function runDepsCell(cell: CellState): Promise<boolean> {
  if (!requireTauri()) return true;
  const reqs = cell.view.state.doc.toString().trim();
  if (!reqs) {
    setStatus("No packages specified in dependencies cell");
    return true;
  }
  const baseDir = currentPath
    ? currentPath.replace(/[\\/][^\\/]+$/, "")
    : (rootDir ?? "");
  cell.depsLogPre.hidden = false;
  cell.depsLogPre.className = "cell-deps-log";
  cell.depsLogPre.textContent = "Installing dependencies…";
  setStatus("Installing dependencies into virtual environment…");

  try {
    if (!cell.venvPath) {
      cell.venvPath = ".venv";
      cell.depsVenvBadge.textContent = ".venv";
    }
    let info = await backend.resolveVenv(baseDir, cell.venvPath);
    if (!info) {
      cell.depsLogPre.textContent = `Virtual environment '${cell.venvPath}' not found. Creating it now…\n`;
      info = await backend.createVenv(baseDir, cell.venvPath);
      updateActiveInterpreterUI(info);
    } else if (info.path !== activeInterpreterPath) {
      await backend.setPythonInterpreter(info.path);
      updateActiveInterpreterUI(info);
    }

    const res = await backend.installRequirements(info.path, reqs, baseDir, true);
    cell.depsLogPre.textContent = res.log;
    if (res.success) {
      cell.depsLogPre.className = "cell-deps-log success";
      setStatus("✓ Packages installed and synced to requirements.txt");
      return true;
    } else {
      cell.depsLogPre.className = "cell-deps-log error";
      setStatus("✕ Package installation failed (see log in cell)");
      return false;
    }
  } catch (err) {
    cell.depsLogPre.textContent = `✕ Error: ${String(err)}`;
    cell.depsLogPre.className = "cell-deps-log error";
    setStatus("✕ Error installing dependencies");
    return false;
  }
}

function tablesToTsv(tables: backend.TableOutput[]): string {
  return tables
    .map((t) => {
      const headers = t.columns.map((c) => (c.unit ? `${c.name} [${c.unit}]` : c.name));
      const lines = [headers.join("\t"), ...t.rows.map((r) => r.cells.join("\t"))];
      return lines.join("\n");
    })
    .join("\n\n");
}

function parseStdoutPipeTables(stdout: string): backend.TableOutput[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 3) return [];
  if (!lines.every((l) => l.startsWith("|") && l.endsWith("|"))) return [];

  const splitRow = (line: string) =>
    line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());

  const headers = splitRow(lines[0]);
  const sep = splitRow(lines[1]);
  if (
    headers.length === 0 ||
    sep.length !== headers.length ||
    !sep.every((s) => /^:?-{2,}:?$/.test(s))
  ) {
    return [];
  }

  const dataRows = lines.slice(2).map(splitRow);
  if (dataRows.some((r) => r.length !== headers.length)) return [];

  const isNumericCol = headers.map((_, ci) =>
    dataRows.every((r) => r[ci] === "" || /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(r[ci])),
  );

  return [
    {
      index_name: "",
      columns: headers.map((name, ci) => ({
        name,
        unit: null,
        is_numeric: isNumericCol[ci],
      })),
      rows: dataRows.map((cells, ri) => ({
        index: String(ri),
        cells,
      })),
      total_rows: dataRows.length,
      truncated: false,
      raw_text: stdout,
    },
  ];
}

function renderCellTables(container: HTMLDivElement, tables: backend.TableOutput[]): void {
  container.innerHTML = "";
  for (const tbl of tables) {
    const card = document.createElement("div");
    card.className = "cell-table-card";

    const scroll = document.createElement("div");
    scroll.className = "cell-table-scroll";

    const table = document.createElement("table");
    table.className = "csv-table cell-output-table";

    const thead = document.createElement("thead");
    const headTr = document.createElement("tr");

    const cornerTh = document.createElement("th");
    cornerTh.className = "csv-corner-th";
    cornerTh.textContent = tbl.index_name || "#";
    headTr.append(cornerTh);

    for (const col of tbl.columns) {
      const th = document.createElement("th");
      const inner = document.createElement("div");
      inner.className = "cell-table-th-inner";

      const nameSpan = document.createElement("span");
      nameSpan.className = "cell-table-th-name";
      nameSpan.textContent = col.name;
      inner.append(nameSpan);

      if (col.unit) {
        const unitSpan = document.createElement("span");
        unitSpan.className = "cell-table-unit";
        unitSpan.textContent = `[${col.unit}]`;
        inner.append(unitSpan);
      }

      th.append(inner);
      headTr.append(th);
    }
    thead.append(headTr);
    table.append(thead);

    const tbody = document.createElement("tbody");
    for (const row of tbl.rows) {
      const tr = document.createElement("tr");
      const idxTh = document.createElement("th");
      idxTh.className = "csv-row-th";
      idxTh.textContent = row.index;
      tr.append(idxTh);

      row.cells.forEach((val, ci) => {
        const td = document.createElement("td");
        td.className = tbl.columns[ci]?.is_numeric ? "cell-table-td num" : "cell-table-td";
        td.textContent = val;
        tr.append(td);
      });
      tbody.append(tr);
    }
    table.append(tbody);
    scroll.append(table);
    card.append(scroll);

    const footer = document.createElement("div");
    footer.className = "cell-table-footer";
    const rowWord = tbl.total_rows === 1 ? "row" : "rows";
    const colWord = tbl.columns.length === 1 ? "column" : "columns";
    footer.textContent = tbl.truncated
      ? `Showing first ${tbl.rows.length} of ${tbl.total_rows} ${rowWord} × ${tbl.columns.length} ${colWord}`
      : `${tbl.total_rows} ${rowWord} × ${tbl.columns.length} ${colWord}`;
    card.append(footer);

    container.append(card);
  }
}

function setOutputPreContent(pre: HTMLPreElement, stdout: string, stderr: string): void {
  pre.innerHTML = "";
  const rawParts: string[] = [];
  if (stdout) {
    rawParts.push(stdout);
    if (stdout.includes("$")) {
      pre.innerHTML = renderStdoutWithLatexHtml(stdout);
    } else {
      pre.append(stdout);
    }
  }
  if (stderr) {
    rawParts.push(stderr);
    const err = document.createElement("span");
    err.className = "stderr";
    err.textContent = stderr;
    pre.append(err);
  }
  pre.dataset.rawOutput = rawParts.join(stdout && stderr && !stdout.endsWith("\n") ? "\n" : "");
}

function applyCellOutputView(cell: CellState): void {
  const hasTables = cell.lastTables.length > 0;
  cell.tableModeGroup.hidden = !hasTables;
  cell.outputWrap.classList.toggle("has-table-toggle", hasTables);

  if (hasTables) {
    cell.btnTableView.classList.toggle("active", cell.tableViewMode === "table");
    cell.btnTextView.classList.toggle("active", cell.tableViewMode === "text");
    if (cell.tableViewMode === "table") {
      cell.tablesWrap.hidden = false;
      setOutputPreContent(cell.outputPre, cell.lastNonTableStdout, cell.lastStderr);
      cell.outputPre.hidden = !(cell.lastNonTableStdout || cell.lastStderr);
    } else {
      cell.tablesWrap.hidden = true;
      const fullText =
        cell.lastFullStdout || cell.lastTables.map((t) => t.raw_text).join("\n\n");
      setOutputPreContent(cell.outputPre, fullText, cell.lastStderr);
      cell.outputPre.hidden = !(fullText || cell.lastStderr);
    }
  } else {
    cell.tablesWrap.hidden = true;
    setOutputPreContent(cell.outputPre, cell.lastFullStdout, cell.lastStderr);
    cell.outputPre.hidden = !(cell.lastFullStdout || cell.lastStderr);
  }
}

// --- Cell Step Debugger -----------------------------------------------------

interface ActiveDebugSession {
  targetCell: CellState;
  currentHighlightedCell: CellState;
  currentLine: number | null;
  busy: boolean;
}

let activeDebugSession: ActiveDebugSession | null = null;

function clearAllDebugHighlights() {
  for (const c of cells) {
    c.view.dispatch({ effects: setDebugLine.of(null) });
    c.debugBar.hidden = true;
    c.el.classList.remove("is-debugging");
  }
}

function endDebugSession() {
  clearAllDebugHighlights();
  activeDebugSession = null;
}

function renderDebugLocals(localsEl: HTMLElement, locals: Record<string, string> | undefined) {
  localsEl.innerHTML = "";
  if (!locals || Object.keys(locals).length === 0) {
    localsEl.hidden = true;
    return;
  }
  localsEl.hidden = false;
  const label = document.createElement("span");
  label.className = "debug-locals-label";
  label.textContent = "Locals:";
  localsEl.appendChild(label);

  for (const [k, v] of Object.entries(locals)) {
    const pill = document.createElement("span");
    pill.className = "debug-local-pill";
    pill.innerHTML = `<strong>${k}</strong> = ${v}`;
    pill.title = `${k}: ${v}`;
    localsEl.appendChild(pill);
  }
}

function handleDebugEvent(ev: backend.DebugEvent) {
  if (!activeDebugSession) return;
  activeDebugSession.busy = false;

  if (ev.event === "paused") {
    const line = ev.line ?? 1;
    activeDebugSession.currentLine = line;

    // Determine target cell
    let targetCell = activeDebugSession.targetCell;
    if (typeof ev.cell_index === "number" && ev.cell_index >= 1 && ev.cell_index <= cells.length) {
      targetCell = cells[ev.cell_index - 1];
    }

    if (activeDebugSession.currentHighlightedCell !== targetCell) {
      activeDebugSession.currentHighlightedCell.view.dispatch({ effects: setDebugLine.of(null) });
      activeDebugSession.currentHighlightedCell = targetCell;
    }

    if (targetCell.collapseMode !== "expanded") {
      setCellCollapseMode(targetCell, "expanded");
    }

    const docLines = targetCell.view.state.doc.lines;
    const clampedLine = Math.max(1, Math.min(line, docLines));
    const lineObj = targetCell.view.state.doc.line(clampedLine);

    targetCell.view.dispatch({
      effects: [setDebugLine.of(clampedLine), EditorView.scrollIntoView(lineObj.from)],
    });

    const initiatingCell = activeDebugSession.targetCell;
    initiatingCell.debugBar.hidden = false;
    initiatingCell.el.classList.add("is-debugging");
    initiatingCell.debugLineNumEl.textContent = String(clampedLine);

    if (targetCell !== initiatingCell) {
      const idx = cells.indexOf(targetCell);
      initiatingCell.debugFilenameEl.textContent = `(in Cell ${idx + 1})`;
    } else {
      initiatingCell.debugFilenameEl.textContent = "";
    }

    renderDebugLocals(initiatingCell.debugLocalsEl, ev.locals);
    setStatus(`Paused at line ${clampedLine}`);
  } else if (ev.event === "finished") {
    const cell = activeDebugSession.targetCell;
    const idx = cells.indexOf(cell);
    endDebugSession();

    if (ev.result) {
      const res = ev.result;
      const structuredTables = res.tables ?? [];
      const tables =
        structuredTables.length > 0
          ? structuredTables
          : !res.stderr && res.stdout
            ? parseStdoutPipeTables(res.stdout)
            : [];
      const pipeFallbackUsed = structuredTables.length === 0 && tables.length > 0;

      applySavedCellOutput(
        cell,
        {
          runCount: ++execCounter,
          exported: res.exported,
          stdout: res.stdout,
          nonTableStdout: pipeFallbackUsed
            ? ""
            : (res.non_table_stdout ?? (structuredTables.length > 0 ? "" : res.stdout)),
          stderr: res.stderr,
          tables,
          plots: res.plots ?? [],
          plotMeta: res.plot_meta ?? [],
          latex: res.latex ?? null,
          tableViewMode: "table",
        },
        idx,
      );
      renumberCells();
      renderSessionExports(res.all_exports);
      scheduleWriteOutputsSidecar();
    }
    setStatus(`Debugging cell ${idx + 1} completed.`);
  } else if (ev.event === "error") {
    setStatus(`Debugger error: ${ev.error || "Unknown error"}`);
    endDebugSession();
  }
}

async function startCellDebugging(cell: CellState) {
  if (cell.kind !== "code") return;
  if (!requireTauri()) return;

  if (activeDebugSession) {
    await handleDebugAction("stop");
  }
  await ensureActiveTabInterpreter();

  const idx = cells.indexOf(cell);
  setStatus(`Starting debugger on cell ${idx + 1}…`);
  if (cell.collapseMode !== "expanded") {
    setCellCollapseMode(cell, "expanded");
  }

  activeDebugSession = {
    targetCell: cell,
    currentHighlightedCell: cell,
    currentLine: 1,
    busy: true,
  };

  cell.debugBar.hidden = false;
  cell.el.classList.add("is-debugging");
  cell.debugLineNumEl.textContent = "1";
  cell.debugFilenameEl.textContent = "";

  try {
    const ev = await backend.debugStartCell(
      cell.view.state.doc.toString(),
      currentPath,
      rootDir,
      idx + 1,
      serializeDocument(),
    );
    handleDebugEvent(ev);
  } catch (err) {
    setStatus(`Failed to start debugger: ${String(err)}`);
    endDebugSession();
  }
}

async function handleDebugAction(action: backend.DebugAction) {
  if (!activeDebugSession) return;
  if (activeDebugSession.busy) return;
  activeDebugSession.busy = true;

  try {
    const ev = await backend.debugAction(action);
    handleDebugEvent(ev);
  } catch (err) {
    setStatus(`Debug error: ${String(err)}`);
    endDebugSession();
  }
}

function getFocusedOrActiveCell(): CellState | undefined {
  const focused = cells.find((c) => c.view.hasFocus);
  if (focused) return focused;
  const inDom = cells.find((c) => c.el.contains(document.activeElement));
  if (inDom) return inDom;
  return cells.find((c) => c.kind === "code") ?? cells[0];
}

function debugActiveCell() {
  const target = getFocusedOrActiveCell();
  if (target && target.kind === "code") {
    void startCellDebugging(target);
  } else {
    setStatus("Select a Python code cell to debug.");
  }
}

async function runSingleCell(cell: CellState, advanceFocus: boolean): Promise<boolean> {
  const idx = cells.indexOf(cell);

  if (cell.kind === "deps") {
    const ok = await runDepsCell(cell);
    if (advanceFocus && idx + 1 < cells.length) {
      if (cells[idx + 1].collapseMode !== "expanded") setCellCollapseMode(cells[idx + 1], "expanded");
      cells[idx + 1].view.focus();
    }
    return ok;
  }

  if (cell.kind === "markdown") {
    const curDoc = cell.view.state.doc.toString();
    if (looksLikeCommentedMarkdownCell(curDoc)) {
      setDoc(cell.view, uncommentMarkdownBlock(curDoc));
    }
    cell.mdEditing = false;
    applyCellKindUI(cell);
    setStatus(`Rendered Markdown cell ${idx + 1}`);
    if (advanceFocus && idx + 1 < cells.length) {
      if (cells[idx + 1].collapseMode !== "expanded") setCellCollapseMode(cells[idx + 1], "expanded");
      cells[idx + 1].view.focus();
    }
    return true;
  }

  if (cell.kind === "media") {
    await renderMediaCellViewer(cell);
    return true;
  }

  if (!requireTauri()) return true;
  await ensureActiveTabInterpreter();
  setStatus(`Running cell ${idx + 1}…`);
  cell.el.classList.add("running");

  try {
    const res = await backend.runCell(
      cell.view.state.doc.toString(),
      currentPath,
      rootDir,
      idx + 1,
      serializeDocument(),
    );
    const structuredTables = res.tables ?? [];
    const tables =
      structuredTables.length > 0
        ? structuredTables
        : !res.stderr && res.stdout
          ? parseStdoutPipeTables(res.stdout)
          : [];
    const pipeFallbackUsed = structuredTables.length === 0 && tables.length > 0;

    const hasOut = applySavedCellOutput(
      cell,
      {
        runCount: ++execCounter,
        exported: res.exported,
        stdout: res.stdout,
        nonTableStdout: pipeFallbackUsed
          ? ""
          : (res.non_table_stdout ?? (structuredTables.length > 0 ? "" : res.stdout)),
        stderr: res.stderr,
        tables,
        plots: res.plots ?? [],
        plotMeta: res.plot_meta ?? [],
        latex: res.latex ?? null,
        tableViewMode: "table",
      },
      idx,
    );
    renumberCells();
    renderSessionExports(res.all_exports);
    scheduleWriteOutputsSidecar();
    setStatus(`Cell ${idx + 1} finished (exit code ${res.code})`);
    if (res.code !== 0 && cell.collapseMode !== "expanded") {
      setCellCollapseMode(cell, "expanded");
    } else if (cell.collapseMode === "output-only" && !hasOut) {
      setCellCollapseMode(cell, "collapsed");
    } else {
      updateCellCollapseUI(cell);
    }

    if (advanceFocus) {
      if (idx + 1 < cells.length) {
        if (cells[idx + 1].collapseMode !== "expanded") setCellCollapseMode(cells[idx + 1], "expanded");
        cells[idx + 1].view.focus();
      } else {
        const next = createCellCard({ kind: "code", title: "", source: "" });
        markDirty();
        next.view.focus();
      }
    }
    return res.code === 0;
  } catch (e) {
    if (cell.collapseMode !== "expanded") setCellCollapseMode(cell, "expanded");
    cell.outputStale = false;
    cell.outputWrap.classList.remove("is-stale");
    cell.staleBadgeEl.hidden = true;
    cell.lastStderr = String(e);
    cell.outputWrap.hidden = false;
    cell.outputPre.hidden = false;
    cell.outputPre.textContent = String(e);
    cell.btnCopyOutput.hidden = false;
    scheduleWriteOutputsSidecar();
    setStatus("Error");
    return false;
  } finally {
    cell.el.classList.remove("running");
  }
}

async function resetSession(quiet = false): Promise<boolean> {
  endDebugSession();
  plotReplStates.clear();
  if (!requireTauri()) return true;
  await backend.resetSession();
  execCounter = 0;
  for (const c of cells) {
    c.runCount = null;
    c.outputStale = false;
    c.outputWrap.hidden = true;
    c.outputWrap.classList.remove("has-table-toggle", "is-stale");
    c.staleBadgeEl.hidden = true;
    c.tableModeGroup.hidden = true;
    c.btnCopyOutput.hidden = true;
    c.tablesWrap.hidden = true;
    c.tablesWrap.innerHTML = "";
    c.lastTables = [];
    c.lastFullStdout = "";
    c.lastNonTableStdout = "";
    c.lastStderr = "";
    c.lastExported = {};
    c.lastPlots = [];
    c.lastLatex = null;
    c.plotsWrap.innerHTML = "";
    c.plotsWrap.hidden = true;
    c.exportedBar.hidden = true;
    c.exportedBar.classList.remove("is-expanded");
    delete c.exportedBar.dataset.rawExported;
    c.exportedBar.innerHTML = "";
    c.latexWrap.hidden = true;
    delete c.latexWrap.dataset.latex;
    c.latexWrap.innerHTML = "";
    if (!quiet && c.collapseMode === "output-only") {
      c.collapseMode = "collapsed";
    }
    updateCellCollapseUI(c);
  }
  renumberCells();
  updateCollapseToolbarButtons();
  if (!quiet) persistCollapsedStateForActiveTab();
  renderSessionExports({});
  if (!quiet) scheduleWriteOutputsSidecar(true);
  if (!quiet) setStatus("Session reset (all exported variables cleared)");
  return true;
}

async function runCellsRange(startIdx: number, endIdx: number, resetBefore: boolean): Promise<boolean> {
  if (!requireTauri()) return true;
  const curKind = activeTab()?.kind;
  if (curKind === "csv" || curKind === "settings" || curKind === "latex") return true;
  if (resetBefore) {
    await resetSession(true);
  }
  const from = Math.max(0, startIdx);
  const to = Math.min(cells.length - 1, endIdx);
  for (let i = from; i <= to; i++) {
    const c = cells[i];
    if (c.kind === "deps") {
      const ok = await runDepsCell(c);
      if (!ok) break;
      continue;
    }
    if (c.kind === "markdown") {
      c.mdEditing = false;
      applyCellKindUI(c);
      continue;
    }
    if (c.kind === "media") {
      await renderMediaCellViewer(c);
      continue;
    }
    const ok = await runSingleCell(c, false);
    if (!ok) break;
  }
  return true;
}

async function runAllCells(): Promise<boolean> {
  return runCellsRange(0, cells.length - 1, true);
}

async function runAllAbove(targetCell: CellState): Promise<boolean> {
  const idx = cells.indexOf(targetCell);
  if (idx <= 0) return true;
  return runCellsRange(0, idx - 1, true);
}

async function runAllBelow(targetCell: CellState): Promise<boolean> {
  const idx = cells.indexOf(targetCell);
  if (idx === -1) return true;
  return runCellsRange(idx, cells.length - 1, false);
}

// --- Python preview & File I/O ---------------------------------------------

let transpileTimer: number | undefined;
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
    console.warn("formatNotebookCells failed:", err);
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
  if (cur.kind === "latex") {
    const shouldTrimTrailing = currentConfig ? currentConfig.trim_trailing_whitespace !== false : true;
    if (shouldTrimTrailing) {
      serialized = serialized.replace(/[ \t]+$/gm, "");
    }
  }
  const path = await backend.saveFile(serialized, currentPath);
  if (path) {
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
$("btn-empty-new-tab").addEventListener("click", () => createNewTab());
$("btn-empty-open-file").addEventListener("click", () => void openFile());
$("btn-run-all").addEventListener("click", wrap(runAllCells));
$("btn-reset").addEventListener("click", wrap(() => resetSession(false)));
function handleToggleCollapseAll() {
  const cur = activeTab();
  if (cur && (cur.kind === "settings" || cur.kind === "csv" || cur.kind === "latex")) return;
  const allCollapsed = cells.length > 0 && cells.every((c) => c.collapseMode === "collapsed");
  setAllCellsCollapseMode(allCollapsed ? "expanded" : "collapsed");
}

function handleReportView() {
  const cur = activeTab();
  if (cur && (cur.kind === "settings" || cur.kind === "csv" || cur.kind === "latex")) return;
  toggleReportView();
}

$("btn-variables").addEventListener("click", wrap(toggleVariablesDrawer));
$("btn-warnings").addEventListener("click", wrap(toggleWarningsDrawer));
$("tab-drawer-variables").addEventListener("click", () => setDrawerTab("variables"));
$("tab-drawer-warnings").addEventListener("click", () => setDrawerTab("warnings"));
$("tab-drawer-constants").addEventListener("click", () => setDrawerTab("constants"));
drawerConstantsFilterInput?.addEventListener("input", () => renderDrawerConstantsTable());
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
$("btn-ai-chat").addEventListener("click", wrap(toggleAiChatPane));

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
  }
});

window.addEventListener("keydown", (e) => {
  if (activeDebugSession) {
    if (e.key === "F10") {
      e.preventDefault();
      void handleDebugAction("step_over");
      return;
    }
    if (e.key === "F11" && !e.shiftKey) {
      e.preventDefault();
      void handleDebugAction("step_into");
      return;
    }
    if (e.key === "F11" && e.shiftKey) {
      e.preventDefault();
      void handleDebugAction("step_out");
      return;
    }
    if (e.key === "F5" && !e.shiftKey) {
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

  if (e.altKey && e.code === "Space" && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    e.preventDefault();
    if (!e.repeat) {
      void startVoicePushToTalk(true);
    }
    return;
  }

  if ((e.metaKey || e.ctrlKey) && e.key === ",") {
    e.preventDefault();
    openSettingsTab();
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    openGlobalFindBar(false);
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && (e.shiftKey || e.altKey)) {
    e.preventDefault();
    openGlobalFindBar(true);
  } else if (e.shiftKey && e.altKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    void formatNotebookCells().then((changed) => {
      if (changed) setStatus("Formatted notebook cells");
    });
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && activeTab()?.kind === "settings") {
    e.preventDefault();
    void saveSettingsScope();
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && (activeTab()?.kind === "csv" || activeTab()?.kind === "latex")) {
    e.preventDefault();
    void saveFile();
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j" && e.shiftKey) {
    if (!document.activeElement?.closest(".cm-editor")) {
      e.preventDefault();
      toggleWarningsDrawer();
    }
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j" && !e.shiftKey) {
    if (!document.activeElement?.closest(".cm-editor")) {
      e.preventDefault();
      toggleVariablesDrawer();
    }
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "m" && e.shiftKey) {
    if (!document.activeElement?.closest(".cm-editor")) {
      e.preventDefault();
      openMatrixDialog();
    }
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e" && e.shiftKey) {
    if (!document.activeElement?.closest(".cm-editor")) {
      e.preventDefault();
      openExportHtmlDialog();
    }
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d" && e.shiftKey) {
    if (!document.activeElement?.closest(".cm-editor")) {
      e.preventDefault();
      debugActiveCell();
    }
  }
});

function openRefactorDialog(cell: CellState, varName: string, isExported: boolean): void {
  const dialog = $<HTMLDialogElement>("refactor-dialog");
  const form = $<HTMLFormElement>("refactor-form");
  const scopeHint = $<HTMLParagraphElement>("refactor-scope-hint");
  const input = $<HTMLInputElement>("refactor-new-name");
  const errorEl = $<HTMLParagraphElement>("refactor-error");
  const btnCancel = $<HTMLButtonElement>("btn-cancel-refactor");

  const targetCells = isExported ? cells.filter((c) => c.kind === "code") : [cell];
  const cellOccurrences = targetCells
    .map((c) => ({
      cell: c,
      ranges: findVariableOccurrences(c.view.state.doc.toString(), varName),
    }))
    .filter((item) => item.ranges.length > 0);
  const totalCount = cellOccurrences.reduce((acc, item) => acc + item.ranges.length, 0);

  scopeHint.textContent = isExported
    ? `Zmienna "${varName}" jest eksportowana — zmiana w całym pliku (${totalCount} wystąpień w ${cellOccurrences.length} komórkach).`
    : `Zmienna "${varName}" jest lokalna — zmiana tylko w tej komórce (${totalCount} wystąpień).`;

  input.value = varName;
  errorEl.textContent = "";

  const closeDialog = () => {
    form.onsubmit = null;
    btnCancel.onclick = null;
    if (dialog.open) dialog.close();
  };

  btnCancel.onclick = () => closeDialog();

  form.onsubmit = (ev) => {
    ev.preventDefault();
    const res = validateVariableName(input.value);
    if (!res.ok) {
      errorEl.textContent = res.reason;
      input.focus();
      return;
    }
    const newName = res.name;
    if (newName === varName) {
      closeDialog();
      return;
    }

    for (const { cell: targetCell, ranges } of cellOccurrences) {
      targetCell.view.dispatch({
        changes: ranges.map((r) => ({ from: r.from, to: r.to, insert: newName })),
      });
    }
    markDirty();
    closeDialog();
    cell.view.focus();
    setStatus(`Refactored "${varName}" → "${newName}" (${totalCount})`);
  };

  dialog.showModal();
  input.focus();
  input.select();
}

let varDescDialogBound = false;
let activeVarDescState: { varName: string; targetCell: CellState | null } | null = null;

function findCellDefiningVariable(varName: string, preferCell?: CellState): CellState | null {
  const candidates = preferCell
    ? [preferCell, ...cells.filter((c) => c !== preferCell && c.kind === "code")]
    : cells.filter((c) => c.kind === "code");
  for (const cell of candidates) {
    if (cell.kind !== "code") continue;
    const probe = updateVariableDescriptionInSource(cell.view.state.doc.toString(), varName, "probe");
    if (probe.changed) return cell;
  }
  return null;
}

function applyVarDescriptionSave(nextDesc: string): boolean {
  if (!activeVarDescState) return false;
  const errorEl = $<HTMLParagraphElement>("var-desc-error");
  const { varName, targetCell } = activeVarDescState;
  const cell = targetCell ?? findCellDefiningVariable(varName);
  if (!cell) {
    errorEl.textContent = `Nie znaleziono definicji zmiennej "${varName}" w komórkach kodu.`;
    return false;
  }
  const currentDoc = cell.view.state.doc.toString();
  const res = updateVariableDescriptionInSource(currentDoc, varName, nextDesc);
  if (!res.changed) {
    errorEl.textContent = `Nie udało się zaktualizować definicji "${varName}".`;
    return false;
  }
  if (res.updated !== currentDoc) {
    cell.view.dispatch({
      changes: { from: 0, to: cell.view.state.doc.length, insert: res.updated },
    });
    markDirty();
  }
  renderSessionExports();
  setStatus(
    nextDesc.trim()
      ? `Zapisano opis zmiennej ${varName}`
      : `Usunięto opis zmiennej ${varName}`,
  );
  return true;
}

function openVarDescriptionDialog(varName: string, preferCell?: CellState): void {
  const dialog = $<HTMLDialogElement>("var-desc-dialog");
  const form = $<HTMLFormElement>("var-desc-form");
  const targetEl = $<HTMLParagraphElement>("var-desc-target");
  const input = $<HTMLInputElement>("var-desc-input");
  const errorEl = $<HTMLParagraphElement>("var-desc-error");
  const btnClear = $<HTMLButtonElement>("btn-clear-var-desc");
  const btnCancel = $<HTMLButtonElement>("btn-cancel-var-desc");

  if (!varDescDialogBound) {
    varDescDialogBound = true;
    attachDialogLightDismiss(dialog);
    btnCancel.addEventListener("click", () => {
      if (dialog.open) dialog.close();
    });
    btnClear.addEventListener("click", () => {
      if (applyVarDescriptionSave("") && dialog.open) {
        dialog.close();
      }
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (applyVarDescriptionSave(input.value) && dialog.open) {
        dialog.close();
      }
    });
  }

  const defCell = findCellDefiningVariable(varName, preferCell);
  activeVarDescState = { varName, targetCell: defCell };

  const descriptions = scanVariableDescriptionsInCells(defCell ?? preferCell);
  const currentDesc = descriptions.get(varName) ?? descriptions.get(replaceSymbolsInIdent(varName)) ?? "";

  targetEl.innerHTML = "";
  const labelPrefix = document.createTextNode("Zmienna: ");
  targetEl.append(labelPrefix);
  const latex = varNameToLatex(varName);
  if (latex) {
    const mathSpan = document.createElement("span");
    mathSpan.className = "var-desc-target-math";
    katex.render(latex, mathSpan, { throwOnError: false, output: "html" });
    targetEl.append(mathSpan);
    const rawCode = document.createElement("code");
    rawCode.textContent = ` (${varName})`;
    targetEl.append(rawCode);
  } else {
    const rawCode = document.createElement("code");
    rawCode.textContent = varName;
    targetEl.append(rawCode);
  }

  input.value = currentDesc;
  btnClear.hidden = !currentDesc;
  errorEl.textContent = defCell
    ? ""
    : `Zmienna "${varName}" pochodzi z sesji i nie ma definicji w komórce kodu.`;

  dialog.showModal();
  input.focus();
  input.select();
}

function getHoverInfoForVar(varName: string, cell: CellState): VariableHoverInfo | null {
  const pyName = replaceSymbolsInIdent(varName);
  const scanned = scanExportsInCells();
  const exportMeta = scanned.get(pyName) ?? scanned.get(varName);
  const runtimeVal = sessionRuntimeExports[pyName] ?? sessionRuntimeExports[varName];

  const isLocalConst = new RegExp(`(?:^|\\n)[ \\t]*const[ \\t]+${varName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(
    cell.view.state.doc.toString(),
  );
  const isExported = !!exportMeta || runtimeVal !== undefined;
  const isConst = !!exportMeta?.isConst || isLocalConst;

  if (!isExported && !isConst && runtimeVal === undefined) {
    // Check if variable is defined in this cell at all (avoid noisy tooltips on unknown/external names)
    const def = findVariableDefinition(cell.view.state.doc.toString(), varName);
    if (!def) return null;
  }

  const descriptions = scanVariableDescriptionsInCells(cell);
  const description = descriptions.get(varName) ?? descriptions.get(pyName);

  return {
    name: varName,
    value: runtimeVal,
    description,
    isExported,
    isConst,
  };
}

function goToVariableDefinition(varName: string, fromCell: CellState): boolean {
  const isExported = cells.some(
    (c) => c.kind === "code" && getExportedNamesInCell(c.view.state.doc.toString()).has(varName),
  );
  const searchCells = isExported
    ? [
        ...cells.filter((c) => c.kind === "code" && getExportedNamesInCell(c.view.state.doc.toString()).has(varName)),
        ...cells.filter((c) => c.kind === "code"),
      ]
    : [fromCell];

  const seen = new Set<CellState>();
  for (const c of searchCells) {
    if (seen.has(c) || c.kind !== "code") continue;
    seen.add(c);
    const def = findVariableDefinition(c.view.state.doc.toString(), varName);
    if (def) {
      if (c.collapseMode !== "expanded") {
        setCellCollapseMode(c, "expanded");
      }
      c.el.scrollIntoView({ behavior: "smooth", block: "center" });
      c.view.dispatch({
        selection: { anchor: def.from, head: def.to },
        scrollIntoView: true,
      });
      c.view.focus();
      return true;
    }
  }
  setStatus(`Nie znaleziono definicji dla "${varName}"`);
  return false;
}

let outlineCollapsed = false;
function initOutlineToggle(): void {
  const header = $("outline-header");
  const list = $("outline-list");
  const chevron = $("outline-chevron");
  header.addEventListener("click", () => {
    outlineCollapsed = !outlineCollapsed;
    list.hidden = outlineCollapsed;
    chevron.textContent = outlineCollapsed ? "▸" : "▾";
    header.setAttribute("aria-expanded", String(!outlineCollapsed));
  });
}
initOutlineToggle();

function renderOutline(): void {
  const listEl = $("outline-list");
  const countEl = $("outline-count");
  listEl.innerHTML = "";

  const cur = activeTab();
  if (!cur || cur.kind === "settings" || cur.kind === "csv" || cur.kind === "image" || cur.kind === "pdf") {
    countEl.textContent = "";
    const empty = document.createElement("div");
    empty.className = "outline-empty";
    empty.textContent = "Brak struktury dla tego typu karty";
    listEl.append(empty);
    return;
  }

  if (cur.kind === "latex") {
    const src = latexEditor ? latexEditor.serialize() : cur.content;
    const texEntries: { label: string; badge: string; level: number; offset: number }[] = [];
    const lines = src.split(/\r?\n/);
    let pos = 0;
    for (const line of lines) {
      const m = /^\s*\\(part|chapter|section|subsection|subsubsection)\*?\{([^}]*)\}/.exec(line);
      if (m) {
        const kind = m[1];
        const title = m[2].trim();
        if (title) {
          const level =
            kind === "part" || kind === "chapter" || kind === "section"
              ? 1
              : kind === "subsection"
                ? 2
                : 3;
          const badge =
            kind === "part"
              ? "PT"
              : kind === "chapter"
                ? "CH"
                : kind === "section"
                  ? "§"
                  : kind === "subsection"
                    ? "§§"
                    : "§§§";
          texEntries.push({ label: title, badge, level, offset: pos });
        }
      }
      pos += line.length + 1;
    }

    countEl.textContent = texEntries.length > 0 ? String(texEntries.length) : "";
    if (texEntries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "outline-empty";
      empty.textContent = "Brak sekcji \\section{...} w tym pliku .tex";
      listEl.append(empty);
      return;
    }

    for (const item of texEntries) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `outline-item level-${item.level}`;
      btn.title = item.label;

      const badge = document.createElement("span");
      badge.className = "outline-kind-badge md";
      badge.textContent = item.badge;

      const text = document.createElement("span");
      text.textContent = item.label;

      btn.append(badge, text);
      btn.addEventListener("click", () => {
        latexEditor?.scrollToOffset(item.offset);
      });
      listEl.append(btn);
    }
    return;
  }

  interface OutlineEntry {
    label: string;
    badge: string;
    badgeClass: string;
    level: number;
    cell: CellState;
    offset?: number;
  }

  const entries: OutlineEntry[] = [];
  cells.forEach((cell, idx) => {
    const title = cell.title.trim();
    if (title) {
      entries.push({
        label: title,
        badge: cell.kind === "markdown" ? "MD" : cell.kind === "deps" ? "PKG" : `[${idx + 1}]`,
        badgeClass: cell.kind === "markdown" ? "md" : "",
        level: 1,
        cell,
      });
    }
    if (cell.kind === "markdown") {
      const lines = cell.view.state.doc.toString().split(/\r?\n/);
      let pos = 0;
      for (const line of lines) {
        const m = /^(#{1,3})\s+(.+)$/.exec(line);
        if (m) {
          const text = m[2].trim();
          if (text && text !== title) {
            entries.push({
              label: text,
              badge: m[1],
              badgeClass: "md",
              level: m[1].length,
              cell,
              offset: pos,
            });
          }
        }
        pos += line.length + 1;
      }
    } else if (cell.kind === "code") {
      const exported = getExportedNamesInCell(cell.view.state.doc.toString());
      if (!title && exported.size > 0) {
        const preview = [...exported].slice(0, 3).join(", ") + (exported.size > 3 ? "…" : "");
        entries.push({
          label: preview,
          badge: "exp",
          badgeClass: "export",
          level: 1,
          cell,
        });
      }
    }
  });

  countEl.textContent = entries.length > 0 ? String(entries.length) : "";
  if (entries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "outline-empty";
    empty.textContent = "Brak tytułów komórek ani nagłówków";
    listEl.append(empty);
    return;
  }

  for (const item of entries) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `outline-item level-${item.level}`;
    btn.title = item.label;

    const badge = document.createElement("span");
    badge.className = `outline-kind-badge ${item.badgeClass}`;
    badge.textContent = item.badge;

    const text = document.createElement("span");
    text.textContent = item.label;

    btn.append(badge, text);
    btn.addEventListener("click", () => {
      if (item.cell.collapseMode !== "expanded") {
        setCellCollapseMode(item.cell, "expanded");
      }
      item.cell.el.scrollIntoView({ behavior: "smooth", block: "center" });
      if (item.cell.kind === "code" || (item.cell.kind === "markdown" && item.cell.mdEditing)) {
        const pos = item.offset ?? 0;
        item.cell.view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
        item.cell.view.focus();
      }
    });
    listEl.append(btn);
  }
}

interface GlobalMatch {
  cell?: CellState;
  view: EditorView;
  from: number;
  to: number;
}

let findCaseSensitive = false;
let findMatches: GlobalMatch[] = [];
let findActiveIdx = -1;

function syncGlobalFindHighlights(): void {
  const byView = new Map<EditorView, { from: number; to: number; active: boolean }[]>();
  findMatches.forEach((m, idx) => {
    const arr = byView.get(m.view) ?? [];
    arr.push({ from: m.from, to: m.to, active: idx === findActiveIdx });
    byView.set(m.view, arr);
  });

  const allViews = new Set<EditorView>();
  for (const c of cells) {
    if (c.kind !== "media") allViews.add(c.view);
  }
  if (latexEditor) {
    allViews.add(latexEditor.getEditorView());
  }

  for (const view of allViews) {
    const ranges = byView.get(view);
    if (ranges && ranges.length > 0) {
      setFindHighlights(view, ranges);
    } else {
      clearFindHighlights(view);
    }
  }
}

function collectMatchesInView(
  view: EditorView,
  needle: string,
  cell?: CellState,
): void {
  const doc = view.state.doc.toString();
  const haystack = findCaseSensitive ? doc : doc.toLowerCase();
  let idx = 0;
  while (idx <= haystack.length - needle.length) {
    const hit = haystack.indexOf(needle, idx);
    if (hit === -1) break;
    findMatches.push({ cell, view, from: hit, to: hit + needle.length });
    idx = hit + Math.max(1, needle.length);
  }
}

function computeGlobalFindMatches(): void {
  const query = $<HTMLInputElement>("global-find-input").value;
  const statusEl = $<HTMLSpanElement>("global-find-status");
  findMatches = [];
  if (!query) {
    findActiveIdx = -1;
    statusEl.textContent = "0 / 0";
    syncGlobalFindHighlights();
    return;
  }

  const needle = findCaseSensitive ? query : query.toLowerCase();
  const curTab = activeTab();
  if (curTab?.kind === "latex" && latexEditor) {
    collectMatchesInView(latexEditor.getEditorView(), needle);
  } else {
    for (const c of cells) {
      if (c.kind === "media") continue;
      collectMatchesInView(c.view, needle, c);
    }
  }

  if (findMatches.length === 0) {
    findActiveIdx = -1;
    statusEl.textContent = "0 / 0";
  } else {
    if (findActiveIdx < 0 || findActiveIdx >= findMatches.length) {
      findActiveIdx = 0;
    }
    statusEl.textContent = `${findActiveIdx + 1} / ${findMatches.length}`;
  }
  syncGlobalFindHighlights();
}

function jumpToGlobalMatch(index: number, focusEditor = false): void {
  if (findMatches.length === 0) return;
  findActiveIdx = ((index % findMatches.length) + findMatches.length) % findMatches.length;
  const match = findMatches[findActiveIdx];
  $<HTMLSpanElement>("global-find-status").textContent = `${findActiveIdx + 1} / ${findMatches.length}`;
  syncGlobalFindHighlights();

  if (match.cell) {
    if (match.cell.collapseMode !== "expanded") {
      setCellCollapseMode(match.cell, "expanded");
    }
    if (match.cell.kind === "markdown" && !match.cell.mdEditing) {
      match.cell.mdEditing = true;
      applyCellKindUI(match.cell);
    }
    match.cell.el.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  match.view.dispatch({
    selection: { anchor: match.from, head: match.to },
    scrollIntoView: true,
  });
  if (focusEditor) {
    match.view.focus();
  }
}

function closeGlobalFindBar(): void {
  $("global-find-bar").hidden = true;
  findMatches = [];
  findActiveIdx = -1;
  syncGlobalFindHighlights();
}

function initGlobalFindBar(): void {
  const findInput = $<HTMLInputElement>("global-find-input");
  const replaceRow = $("global-replace-row");
  const replaceInput = $<HTMLInputElement>("global-replace-input");
  const btnCase = $<HTMLButtonElement>("btn-find-case");
  const btnPrev = $<HTMLButtonElement>("btn-find-prev");
  const btnNext = $<HTMLButtonElement>("btn-find-next");
  const btnReplaceToggle = $<HTMLButtonElement>("btn-find-replace-toggle");
  const btnReplaceOne = $<HTMLButtonElement>("btn-replace-one");
  const btnReplaceAll = $<HTMLButtonElement>("btn-replace-all");
  const btnClose = $<HTMLButtonElement>("btn-find-close");

  findInput.addEventListener("input", () => {
    findActiveIdx = 0;
    computeGlobalFindMatches();
    if (findMatches.length > 0) jumpToGlobalMatch(0, false);
  });

  findInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (findMatches.length === 0) computeGlobalFindMatches();
      jumpToGlobalMatch(e.shiftKey ? findActiveIdx - 1 : findActiveIdx + 1, false);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeGlobalFindBar();
    }
  });

  replaceInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeGlobalFindBar();
    }
  });

  btnCase.addEventListener("click", () => {
    findCaseSensitive = !findCaseSensitive;
    btnCase.classList.toggle("active", findCaseSensitive);
    findActiveIdx = 0;
    computeGlobalFindMatches();
    if (findMatches.length > 0) jumpToGlobalMatch(0, false);
  });

  btnPrev.addEventListener("click", () => jumpToGlobalMatch(findActiveIdx - 1, false));
  btnNext.addEventListener("click", () => jumpToGlobalMatch(findActiveIdx + 1, false));

  btnReplaceToggle.addEventListener("click", () => {
    replaceRow.hidden = !replaceRow.hidden;
    btnReplaceToggle.classList.toggle("active", !replaceRow.hidden);
  });

  btnReplaceOne.addEventListener("click", () => {
    if (findMatches.length === 0 || findActiveIdx < 0) return;
    const match = findMatches[findActiveIdx];
    const replacement = replaceInput.value;
    match.view.dispatch({
      changes: { from: match.from, to: match.to, insert: replacement },
    });
    markDirty();
    computeGlobalFindMatches();
    if (findMatches.length > 0) {
      jumpToGlobalMatch(Math.min(findActiveIdx, findMatches.length - 1), false);
    }
  });

  btnReplaceAll.addEventListener("click", () => {
    const query = findInput.value;
    if (!query) return;
    computeGlobalFindMatches();
    if (findMatches.length === 0) return;

    const replacement = replaceInput.value;
    const byView = new Map<EditorView, GlobalMatch[]>();
    for (const m of findMatches) {
      const arr = byView.get(m.view) ?? [];
      arr.push(m);
      byView.set(m.view, arr);
    }
    const count = findMatches.length;
    for (const [view, list] of byView) {
      view.dispatch({
        changes: list.map((m) => ({ from: m.from, to: m.to, insert: replacement })),
      });
    }
    markDirty();
    computeGlobalFindMatches();
    setStatus(`Replaced ${count} occurrence(s)`);
  });

  btnClose.addEventListener("click", () => {
    closeGlobalFindBar();
  });
}
initGlobalFindBar();

function openGlobalFindBar(showReplace: boolean, fromCell?: CellState): void {
  const bar = $("global-find-bar");
  const findInput = $<HTMLInputElement>("global-find-input");
  const replaceRow = $("global-replace-row");
  const btnReplaceToggle = $<HTMLButtonElement>("btn-find-replace-toggle");

  bar.hidden = false;
  replaceRow.hidden = !showReplace;
  btnReplaceToggle.classList.toggle("active", showReplace);

  if (fromCell) {
    const sel = fromCell.view.state.selection.main;
    if (!sel.empty && sel.to - sel.from <= 80) {
      const selected = fromCell.view.state.doc.sliceString(sel.from, sel.to);
      if (!selected.includes("\n")) {
        findInput.value = selected;
      }
    }
  }

  findActiveIdx = 0;
  computeGlobalFindMatches();
  findInput.focus();
  findInput.select();
}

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

interface PinnedPlotItem {
  id: number;
  b64: string;
  meta?: backend.PlotMeta;
  title: string;
  timeLabel: string;
}

let nextPinnedId = 1;
const pinnedPlots: PinnedPlotItem[] = [];

function pinPlotItem(b64: string, meta: backend.PlotMeta | undefined, title: string): void {
  const now = new Date();
  const timeLabel = now.toTimeString().slice(0, 8);
  pinnedPlots.push({ id: nextPinnedId++, b64, meta, title, timeLabel });
  renderPinnedPlots();
  setStatus(`Pinned plot from "${title}"`);
}

let dragPinnedIdx: number | null = null;

function movePinnedPlot(fromIdx: number, toIdx: number): void {
  if (
    fromIdx < 0 ||
    toIdx < 0 ||
    fromIdx >= pinnedPlots.length ||
    toIdx >= pinnedPlots.length ||
    fromIdx === toIdx
  ) {
    return;
  }
  const [moved] = pinnedPlots.splice(fromIdx, 1);
  pinnedPlots.splice(toIdx, 0, moved);
  renderPinnedPlots();
  const compareDialog = $<HTMLDialogElement>("pinned-compare-dialog");
  if (compareDialog.open) {
    renderPinnedCompareStrip();
  }
}

function createPinnedTitleInput(item: PinnedPlotItem): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "pinned-title-input";
  input.value = item.title;
  input.title = "Click to rename plot";
  input.addEventListener("input", () => {
    item.title = input.value;
  });
  input.addEventListener("change", () => {
    item.title = input.value.trim() || "Plot";
    renderPinnedPlots();
    const compareDialog = $<HTMLDialogElement>("pinned-compare-dialog");
    if (compareDialog.open) renderPinnedCompareStrip();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
  });
  return input;
}

function renderPinnedPlots(): void {
  const bar = $("pinned-plots-bar");
  const grid = $("pinned-plots-grid");
  const countEl = $("pinned-plots-count");
  const btnCompare = $<HTMLButtonElement>("btn-compare-pinned-plots");
  countEl.textContent = String(pinnedPlots.length);
  bar.hidden = pinnedPlots.length === 0;
  btnCompare.disabled = pinnedPlots.length < 2;
  grid.innerHTML = "";

  pinnedPlots.forEach((item, idx) => {
    const card = document.createElement("div");
    card.className = "pinned-plot-card";
    card.draggable = true;

    card.addEventListener("dragstart", (e) => {
      if (document.activeElement?.classList.contains("pinned-title-input")) {
        e.preventDefault();
        return;
      }
      dragPinnedIdx = idx;
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    });
    card.addEventListener("dragover", (e) => {
      if (dragPinnedIdx === null || dragPinnedIdx === idx) return;
      e.preventDefault();
      card.classList.add("drag-over");
    });
    card.addEventListener("dragleave", () => {
      card.classList.remove("drag-over");
    });
    card.addEventListener("drop", (e) => {
      e.preventDefault();
      card.classList.remove("drag-over");
      if (dragPinnedIdx !== null && dragPinnedIdx !== idx) {
        const from = dragPinnedIdx;
        dragPinnedIdx = null;
        movePinnedPlot(from, idx);
      }
    });
    card.addEventListener("dragend", () => {
      dragPinnedIdx = null;
      card.classList.remove("drag-over");
    });

    const hdr = document.createElement("div");
    hdr.className = "pinned-plot-card-header";
    const titleInput = createPinnedTitleInput(item);

    const controls = document.createElement("div");
    controls.className = "pinned-card-controls";

    const btnLeft = document.createElement("button");
    btnLeft.type = "button";
    btnLeft.className = "pinned-move-btn";
    btnLeft.textContent = "◀";
    btnLeft.title = "Move left";
    btnLeft.disabled = idx === 0;
    btnLeft.addEventListener("click", () => movePinnedPlot(idx, idx - 1));

    const btnRight = document.createElement("button");
    btnRight.type = "button";
    btnRight.className = "pinned-move-btn";
    btnRight.textContent = "▶";
    btnRight.title = "Move right";
    btnRight.disabled = idx === pinnedPlots.length - 1;
    btnRight.addEventListener("click", () => movePinnedPlot(idx, idx + 1));

    const btnUnpin = document.createElement("button");
    btnUnpin.type = "button";
    btnUnpin.className = "pinned-unpin-btn";
    btnUnpin.textContent = "✕";
    btnUnpin.title = "Unpin plot";
    btnUnpin.addEventListener("click", () => {
      const curIdx = pinnedPlots.findIndex((p) => p.id === item.id);
      if (curIdx !== -1) {
        pinnedPlots.splice(curIdx, 1);
        renderPinnedPlots();
        const compareDialog = $<HTMLDialogElement>("pinned-compare-dialog");
        if (compareDialog.open) {
          if (pinnedPlots.length === 0) compareDialog.close();
          else renderPinnedCompareStrip();
        }
      }
    });

    controls.append(btnLeft, btnRight, btnUnpin);
    hdr.append(titleInput, controls);

    const img = document.createElement("img");
    img.src = `data:image/png;base64,${item.b64}`;
    img.alt = item.title;
    img.title = `Click to inspect/zoom (${item.timeLabel}) · Drag card to reorder`;
    img.addEventListener("click", () => {
      openPlotLightbox(item.b64, item.meta, `${item.title} (${item.timeLabel})`);
    });

    card.append(hdr, img);
    grid.append(card);
  });
}

function renderPinnedCompareStrip(): void {
  const strip = $("pinned-compare-strip");
  strip.innerHTML = "";

  pinnedPlots.forEach((item, idx) => {
    const card = document.createElement("div");
    card.className = "pinned-compare-card";

    const hdr = document.createElement("div");
    hdr.className = "pinned-compare-card-header";
    const titleInput = createPinnedTitleInput(item);
    const timeEl = document.createElement("span");
    timeEl.className = "pinned-compare-time";
    timeEl.textContent = item.timeLabel;

    const btnLeft = document.createElement("button");
    btnLeft.type = "button";
    btnLeft.className = "pinned-move-btn";
    btnLeft.textContent = "◀";
    btnLeft.title = "Move left";
    btnLeft.disabled = idx === 0;
    btnLeft.addEventListener("click", () => movePinnedPlot(idx, idx - 1));

    const btnRight = document.createElement("button");
    btnRight.type = "button";
    btnRight.className = "pinned-move-btn";
    btnRight.textContent = "▶";
    btnRight.title = "Move right";
    btnRight.disabled = idx === pinnedPlots.length - 1;
    btnRight.addEventListener("click", () => movePinnedPlot(idx, idx + 1));

    hdr.append(titleInput, timeEl, btnLeft, btnRight);

    const imgWrap = document.createElement("div");
    imgWrap.className = "pinned-compare-img-wrap";
    const img = document.createElement("img");
    img.src = item.meta?.svg
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(item.meta.svg)}`
      : `data:image/png;base64,${item.b64}`;
    img.alt = item.title;
    img.title = "Click to inspect/zoom";
    img.addEventListener("click", () => {
      openPlotLightbox(item.b64, item.meta, `${item.title} (${item.timeLabel})`);
    });
    imgWrap.append(img);

    card.append(hdr, imgWrap);
    strip.append(card);
  });
}

$("btn-compare-pinned-plots").addEventListener("click", () => {
  if (pinnedPlots.length < 1) return;
  renderPinnedCompareStrip();
  const dialog = $<HTMLDialogElement>("pinned-compare-dialog");
  if (!dialog.open) dialog.showModal();
});

$("btn-compare-close").addEventListener("click", () => {
  const dialog = $<HTMLDialogElement>("pinned-compare-dialog");
  if (dialog.open) dialog.close();
});

$("btn-clear-pinned-plots").addEventListener("click", () => {
  pinnedPlots.length = 0;
  renderPinnedPlots();
  const dialog = $<HTMLDialogElement>("pinned-compare-dialog");
  if (dialog.open) dialog.close();
});

function formatCoordVal(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return "0";
  const abs = Math.abs(v);
  if (abs < 1e-3 || abs >= 1e5) return v.toExponential(4);
  return Number(v.toPrecision(5)).toString();
}

function mapNormToAxes(
  normX: number,
  normY: number,
  axes: backend.PlotAxesMeta[],
): { x: number; y: number; ax: backend.PlotAxesMeta } | null {
  for (const ax of axes) {
    if (normX >= ax.left && normX <= ax.right && normY >= ax.top && normY <= ax.bottom) {
      const w = ax.right - ax.left;
      const h = ax.bottom - ax.top;
      if (w <= 0 || h <= 0) continue;
      const u = (normX - ax.left) / w;
      const v = (ax.bottom - normY) / h;

      let x: number;
      if (ax.xscale === "log" && ax.xlim[0] > 0 && ax.xlim[1] > 0) {
        const l0 = Math.log10(ax.xlim[0]);
        const l1 = Math.log10(ax.xlim[1]);
        x = 10 ** (l0 + u * (l1 - l0));
      } else {
        x = ax.xlim[0] + u * (ax.xlim[1] - ax.xlim[0]);
      }

      let y: number;
      if (ax.yscale === "log" && ax.ylim[0] > 0 && ax.ylim[1] > 0) {
        const l0 = Math.log10(ax.ylim[0]);
        const l1 = Math.log10(ax.ylim[1]);
        y = 10 ** (l0 + v * (l1 - l0));
      } else {
        y = ax.ylim[0] + v * (ax.ylim[1] - ax.ylim[0]);
      }

      return { x, y, ax };
    }
  }
  return null;
}

interface PlotReplLogEntry {
  cmd: string;
  stdout: string;
  stderr: string;
  isError: boolean;
}

interface PlotReplClientState {
  b64: string;
  meta: backend.PlotMeta;
  history: string[];
  logs: PlotReplLogEntry[];
}

const plotReplStates = new Map<string, PlotReplClientState>();
let plotReplEditorView: EditorView | null = null;
let plotReplBusy = false;

interface LightboxState {
  b64: string;
  meta?: backend.PlotMeta;
  isEditable: boolean;
  title: string;
  cell?: CellState;
  cellIdx: number;
  plotIdx: number;
  totalPlots: number;
  scale: number;
  tx: number;
  ty: number;
  lastCoordText: string;
}

let lbState: LightboxState | null = null;

function renderPlotLightboxImage(): void {
  if (!lbState) return;
  const img = $<HTMLImageElement>("plot-lightbox-img");
  const coordsEl = $("plot-lightbox-coords");
  const btnSvg = $<HTMLButtonElement>("btn-lb-save-svg");
  const btnPdf = $<HTMLButtonElement>("btn-lb-save-pdf");
  const meta = lbState.meta;

  coordsEl.textContent =
    meta && meta.axes.length > 0
      ? "Hover over axes for (x, y) · Wheel to zoom · Drag to pan · Shift+Drag to measure Δ"
      : "Wheel to zoom · Drag to pan";
  img.src = meta?.svg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(meta.svg)}`
    : `data:image/png;base64,${lbState.b64}`;
  btnSvg.hidden = !meta?.svg;
  btnPdf.hidden = !meta?.pdf;
}

function pyQuoteStr(val: string): string {
  return JSON.stringify(val);
}

function syncPlotQuickControls(): void {
  const lockedBanner = $("plot-repl-locked-banner");
  const qcWrap = $("plot-repl-quick-controls");
  const inputWrap = document.querySelector<HTMLElement>(".plot-repl-input-wrap");
  const titleIn = $<HTMLInputElement>("plot-qc-title");
  const xlabelIn = $<HTMLInputElement>("plot-qc-xlabel");
  const ylabelIn = $<HTMLInputElement>("plot-qc-ylabel");
  const seriesWrap = $("plot-qc-series-wrap");
  const btnGrid = $<HTMLButtonElement>("plot-qc-grid");
  const btnXScale = $<HTMLButtonElement>("plot-qc-xscale");
  const btnYScale = $<HTMLButtonElement>("plot-qc-yscale");
  const selLegend = $<HTMLSelectElement>("plot-qc-legend");
  const selFont = $<HTMLSelectElement>("plot-qc-fontsize");

  const isEditable = Boolean(lbState?.isEditable && lbState?.meta?.plot_id);
  const ax = lbState?.meta?.axes?.[0];
  const disabled = !isEditable || plotReplBusy || !ax;

  lockedBanner.hidden = isEditable;
  qcWrap.classList.toggle("is-locked", !isEditable);
  inputWrap?.classList.toggle("is-locked", !isEditable);

  titleIn.disabled = disabled;
  xlabelIn.disabled = disabled;
  ylabelIn.disabled = disabled;
  btnGrid.disabled = disabled;
  btnXScale.disabled = disabled;
  btnYScale.disabled = disabled;
  selLegend.disabled = disabled;
  selFont.disabled = disabled;

  if (!ax) {
    seriesWrap.hidden = true;
    seriesWrap.innerHTML = "";
    return;
  }

  if (document.activeElement !== titleIn) {
    titleIn.value = ax.title ?? "";
  }
  if (document.activeElement !== xlabelIn) {
    xlabelIn.value = ax.xlabel ?? "";
  }
  if (document.activeElement !== ylabelIn) {
    ylabelIn.value = ax.ylabel ?? "";
  }

  const seriesList = ax.series ?? [];
  if (seriesList.length > 0) {
    seriesWrap.hidden = false;
    seriesWrap.innerHTML = "";
    const hdr = document.createElement("div");
    hdr.className = "plot-qc-series-header";
    hdr.textContent = "Series / Legend Labels";
    seriesWrap.append(hdr);

    for (const s of seriesList) {
      const row = document.createElement("div");
      row.className = "plot-qc-series-row";

      const nameSpan = document.createElement("span");
      nameSpan.className = "plot-qc-series-name";
      nameSpan.textContent = `${s.name}:`;

      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "plot-qc-input";
      inp.placeholder = `${s.name} label (legend)…`;
      inp.value = s.label ?? "";
      inp.spellcheck = false;
      inp.disabled = disabled;

      const applySeriesLabel = () => {
        const nextVal = inp.value.trim();
        if (nextVal === (s.label ?? "")) return;
        if (nextVal) {
          void runPlotReplSnippet(`${s.target}.set_label(${pyQuoteStr(nextVal)}); ax.legend()`);
        } else {
          void runPlotReplSnippet(`${s.target}.set_label('_nolegend_'); ax.legend()`);
        }
      };

      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          applySeriesLabel();
          inp.blur();
        }
      });
      inp.addEventListener("change", () => applySeriesLabel());

      row.append(nameSpan, inp);
      seriesWrap.append(row);
    }
  } else {
    seriesWrap.hidden = true;
    seriesWrap.innerHTML = "";
  }

  const gridOn = Boolean(ax.grid);
  btnGrid.classList.toggle("is-active", gridOn);
  btnGrid.textContent = gridOn ? "⊞ Grid: On" : "⊞ Grid: Off";

  const xLog = ax.xscale === "log";
  btnXScale.classList.toggle("is-active", xLog);
  btnXScale.textContent = xLog ? "X: log" : "X: lin";

  const yLog = ax.yscale === "log";
  btnYScale.classList.toggle("is-active", yLog);
  btnYScale.textContent = yLog ? "Y: log" : "Y: lin";

  if (!ax.legend) {
    selLegend.value = "off";
  } else if (selLegend.value === "off") {
    selLegend.value = "best";
  }

  if (ax.fontsize) {
    const rounded = String(Math.round(ax.fontsize));
    const hasOpt = Array.from(selFont.options).some((o) => o.value === rounded);
    if (hasOpt) selFont.value = rounded;
  }
}

function renderPlotReplPanel(): void {
  const codePre = $("plot-repl-accumulated-code");
  const logEl = $("plot-repl-log");
  const btnCopyCode = $<HTMLButtonElement>("btn-plot-repl-copy-code");
  const btnReset = $<HTMLButtonElement>("btn-plot-repl-reset");
  const btnRun = $<HTMLButtonElement>("btn-plot-repl-run");

  syncPlotQuickControls();

  const plotId = lbState?.meta?.plot_id;
  const isEditable = Boolean(lbState?.isEditable && plotId);
  if (!isEditable || !plotId) {
    codePre.textContent = "# Uruchom komórkę (▶ Run), aby utworzyć kopię Figure do edycji";
    codePre.classList.remove("has-code");
    btnCopyCode.disabled = true;
    btnReset.disabled = true;
    btnRun.disabled = true;
    logEl.innerHTML = `<div class="plot-repl-log-empty">Brak aktywnego obiektu <code>fig</code> w pamięci sesji (wykres nie był jeszcze uruchomiony w bieżącej sesji Pythona). Uruchom komórkę, aby odblokować edycję.</div>`;
    return;
  }

  let st = plotReplStates.get(plotId);
  if (!st && lbState?.meta) {
    st = {
      b64: lbState.b64,
      meta: lbState.meta,
      history: [],
      logs: [],
    };
    plotReplStates.set(plotId, st);
  }

  const history = st?.history ?? [];
  const logs = st?.logs ?? [];

  if (history.length > 0) {
    codePre.textContent = history.join("\n");
    codePre.classList.add("has-code");
    btnCopyCode.disabled = false;
  } else {
    codePre.textContent = "# Commands executed on this figure copy appear here";
    codePre.classList.remove("has-code");
    btnCopyCode.disabled = true;
  }

  btnReset.disabled = plotReplBusy || (history.length === 0 && logs.length === 0);
  btnRun.disabled = plotReplBusy;

  logEl.innerHTML = "";
  if (logs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "plot-repl-log-empty";
    empty.innerHTML =
      "Run Python / PhysPy commands on this figure copy.<br/>" +
      "Examples:<br/>" +
      "<code>ax.set_title('New Title')</code><br/>" +
      "<code>ax.set_yscale('log')</code><br/>" +
      "<code>ax.axhline(0, ls='--', color='red')</code>";
    logEl.append(empty);
  } else {
    for (const item of logs) {
      const row = document.createElement("div");
      row.className = `plot-repl-entry${item.isError ? " is-error" : ""}`;

      const cmdDiv = document.createElement("div");
      cmdDiv.className = "plot-repl-entry-cmd";
      cmdDiv.title = "Click to copy command to REPL input";
      cmdDiv.textContent = item.cmd;
      cmdDiv.addEventListener("click", () => {
        if (!plotReplEditorView) return;
        setDoc(plotReplEditorView, item.cmd);
        plotReplEditorView.focus();
      });
      row.append(cmdDiv);

      if (item.stdout.trim()) {
        const outPre = document.createElement("pre");
        outPre.className = "plot-repl-entry-out";
        outPre.textContent = item.stdout.trimEnd();
        row.append(outPre);
      }
      if (item.stderr.trim()) {
        const errPre = document.createElement("pre");
        errPre.className = "plot-repl-entry-err";
        errPre.textContent = item.stderr.trimEnd();
        row.append(errPre);
      }

      logEl.append(row);
    }
    logEl.scrollTop = logEl.scrollHeight;
  }
}

async function runPlotReplSnippet(rawSource: string, fromEditor = false): Promise<void> {
  if (plotReplBusy || !lbState?.meta?.plot_id) return;
  if (!requireTauri()) return;
  const source = rawSource.trim();
  if (!source) return;

  const plotId = lbState.meta.plot_id;
  plotReplBusy = true;
  renderPlotReplPanel();

  try {
    const docSource = cells
      .filter((c) => c.kind === "code")
      .map((c) => c.view.state.doc.toString())
      .join("\n\n");
    const res = await backend.evalPlotCode(plotId, source, docSource);
    let st = plotReplStates.get(plotId);
    if (!st) {
      st = { b64: lbState.b64, meta: lbState.meta, history: [], logs: [] };
      plotReplStates.set(plotId, st);
    }

    if (!res.ok) {
      if (lbState) lbState.isEditable = false;
      st.logs.push({
        cmd: source,
        stdout: "",
        stderr: res.error || "Failed to execute command on figure copy.",
        isError: true,
      });
    } else {
      const isErr = res.code !== 0;
      st.logs.push({
        cmd: source,
        stdout: res.stdout || "",
        stderr: res.stderr || "",
        isError: isErr,
      });
      st.history = res.history ?? st.history;
      if (res.png) {
        st.b64 = res.png;
        lbState.b64 = res.png;
      }
      if (res.plot_meta) {
        st.meta = res.plot_meta;
        lbState.meta = res.plot_meta;
      }
      renderPlotLightboxImage();
      if (fromEditor && !isErr && plotReplEditorView) {
        setDoc(plotReplEditorView, "");
      }
    }
  } catch (err) {
    const st = plotReplStates.get(plotId);
    st?.logs.push({
      cmd: source,
      stdout: "",
      stderr: String(err),
      isError: true,
    });
  } finally {
    plotReplBusy = false;
    renderPlotReplPanel();
    if (fromEditor) {
      plotReplEditorView?.focus();
    }
  }
}

async function runPlotReplCommand(): Promise<void> {
  if (!plotReplEditorView) return;
  await runPlotReplSnippet(plotReplEditorView.state.doc.toString(), true);
}

async function resetPlotReplFigure(): Promise<void> {
  if (plotReplBusy || !lbState?.meta?.plot_id) return;
  if (!requireTauri()) return;
  const plotId = lbState.meta.plot_id;
  plotReplBusy = true;
  renderPlotReplPanel();

  try {
    const res = await backend.resetPlot(plotId);
    if (res.ok && res.png && res.plot_meta) {
      lbState.b64 = res.png;
      lbState.meta = res.plot_meta;
      plotReplStates.set(plotId, {
        b64: res.png,
        meta: res.plot_meta,
        history: [],
        logs: [],
      });
      renderPlotLightboxImage();
      setStatus("Reset figure copy to initial plot state");
    } else if (!res.ok && res.error) {
      const st = plotReplStates.get(plotId);
      st?.logs.push({
        cmd: "# reset",
        stdout: "",
        stderr: res.error,
        isError: true,
      });
    }
  } catch (err) {
    setStatus(`Failed to reset plot: ${String(err)}`);
  } finally {
    plotReplBusy = false;
    renderPlotReplPanel();
  }
}

function openPlotLightbox(
  b64: string,
  meta: backend.PlotMeta | undefined,
  title: string,
  cell?: CellState,
  cellIdx = 0,
  plotIdx = 0,
  totalPlots = 1,
): void {
  const dialog = $<HTMLDialogElement>("plot-lightbox-dialog");
  const canvas = $("plot-lightbox-canvas");
  const titleEl = $("plot-lightbox-title");

  let activeB64 = b64;
  let activeMeta = meta;
  if (meta?.plot_id) {
    const existing = plotReplStates.get(meta.plot_id);
    if (existing) {
      activeB64 = existing.b64;
      activeMeta = existing.meta;
    } else {
      plotReplStates.set(meta.plot_id, {
        b64,
        meta,
        history: [],
        logs: [],
      });
    }
  }

  const plotId = activeMeta?.plot_id ?? "";
  const isStaleCell = Boolean(cell?.outputStale);

  lbState = {
    b64: activeB64,
    meta: activeMeta,
    isEditable: Boolean(plotId && !isStaleCell),
    title,
    cell,
    cellIdx,
    plotIdx,
    totalPlots,
    scale: 1,
    tx: 0,
    ty: 0,
    lastCoordText: "",
  };

  titleEl.textContent = title;
  renderPlotLightboxImage();
  canvas.style.transform = "translate(0px, 0px) scale(1)";
  $("plot-lb-crosshair-x").hidden = true;
  $("plot-lb-crosshair-y").hidden = true;
  $("plot-lb-measure-box").hidden = true;

  renderPlotReplPanel();

  if (plotId && backend.inTauri) {
    void backend.checkPlotAvailable(plotId).then((avail) => {
      if (lbState && lbState.meta?.plot_id === plotId) {
        lbState.isEditable = avail;
        renderPlotReplPanel();
      }
    });
  }

  if (!dialog.open) dialog.showModal();
}

function initPlotLightbox(): void {
  const dialog = $<HTMLDialogElement>("plot-lightbox-dialog");
  const stage = $("plot-lightbox-stage");
  const canvas = $("plot-lightbox-canvas");
  const img = $<HTMLImageElement>("plot-lightbox-img");
  const coordsEl = $("plot-lightbox-coords");
  const chX = $("plot-lb-crosshair-x");
  const chY = $("plot-lb-crosshair-y");
  const measureBox = $("plot-lb-measure-box");

  const applyTransform = () => {
    if (!lbState) return;
    canvas.style.transform = `translate(${lbState.tx}px, ${lbState.ty}px) scale(${lbState.scale})`;
  };

  let dragging = false;
  let measuring = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let origTx = 0;
  let origTy = 0;
  let measureStartNormX = 0;
  let measureStartNormY = 0;
  let measureStartPxX = 0;
  let measureStartPxY = 0;

  stage.addEventListener(
    "wheel",
    (e) => {
      if (!lbState) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const nextScale = Math.max(0.5, Math.min(16, lbState.scale * factor));
      const rect = stage.getBoundingClientRect();
      const cx = e.clientX - (rect.left + rect.width / 2);
      const cy = e.clientY - (rect.top + rect.height / 2);
      const ratio = nextScale / lbState.scale;
      lbState.tx = cx - (cx - lbState.tx) * ratio;
      lbState.ty = cy - (cy - lbState.ty) * ratio;
      lbState.scale = nextScale;
      applyTransform();
    },
    { passive: false },
  );

  stage.addEventListener("mousedown", (e) => {
    if (!lbState || e.button !== 0) return;
    const imgRect = img.getBoundingClientRect();
    if (e.shiftKey && imgRect.width > 0 && imgRect.height > 0) {
      measuring = true;
      measureStartNormX = (e.clientX - imgRect.left) / imgRect.width;
      measureStartNormY = (e.clientY - imgRect.top) / imgRect.height;
      measureStartPxX = measureStartNormX * img.clientWidth;
      measureStartPxY = measureStartNormY * img.clientHeight;
      measureBox.hidden = false;
      measureBox.style.left = `${measureStartPxX}px`;
      measureBox.style.top = `${measureStartPxY}px`;
      measureBox.style.width = "0px";
      measureBox.style.height = "0px";
    } else {
      dragging = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      origTx = lbState.tx;
      origTy = lbState.ty;
    }
  });

  window.addEventListener("mousemove", (e) => {
    if (!lbState || !dialog.open) return;
    if (dragging) {
      lbState.tx = origTx + (e.clientX - dragStartX);
      lbState.ty = origTy + (e.clientY - dragStartY);
      applyTransform();
      return;
    }

    const imgRect = img.getBoundingClientRect();
    if (imgRect.width <= 0 || imgRect.height <= 0) return;
    const normX = (e.clientX - imgRect.left) / imgRect.width;
    const normY = (e.clientY - imgRect.top) / imgRect.height;
    const insideImg = normX >= 0 && normX <= 1 && normY >= 0 && normY <= 1;

    if (insideImg) {
      chX.hidden = false;
      chY.hidden = false;
      chX.style.left = `${normX * img.clientWidth}px`;
      chY.style.top = `${normY * img.clientHeight}px`;
    } else {
      chX.hidden = true;
      chY.hidden = true;
    }

    if (measuring) {
      const curPxX = Math.max(0, Math.min(img.clientWidth, normX * img.clientWidth));
      const curPxY = Math.max(0, Math.min(img.clientHeight, normY * img.clientHeight));
      measureBox.style.left = `${Math.min(measureStartPxX, curPxX)}px`;
      measureBox.style.top = `${Math.min(measureStartPxY, curPxY)}px`;
      measureBox.style.width = `${Math.abs(curPxX - measureStartPxX)}px`;
      measureBox.style.height = `${Math.abs(curPxY - measureStartPxY)}px`;

      if (lbState.meta && lbState.meta.axes.length > 0) {
        const p1 = mapNormToAxes(measureStartNormX, measureStartNormY, lbState.meta.axes);
        const p2 = mapNormToAxes(normX, normY, lbState.meta.axes);
        if (p1 && p2) {
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const slope = dx !== 0 ? dy / dx : NaN;
          const summary = `Δx = ${formatCoordVal(dx)}, Δy = ${formatCoordVal(dy)}` +
            (Number.isFinite(slope) ? `, Δy/Δx = ${formatCoordVal(slope)}` : "");
          lbState.lastCoordText = summary;
          coordsEl.textContent = summary;
        }
      }
      return;
    }

    if (insideImg && lbState.meta && lbState.meta.axes.length > 0) {
      const mapped = mapNormToAxes(normX, normY, lbState.meta.axes);
      if (mapped) {
        const txt = `x = ${formatCoordVal(mapped.x)}, y = ${formatCoordVal(mapped.y)}`;
        lbState.lastCoordText = `(${formatCoordVal(mapped.x)}, ${formatCoordVal(mapped.y)})`;
        coordsEl.textContent = txt;
      }
    }
  });

  window.addEventListener("mouseup", () => {
    dragging = false;
    measuring = false;
  });

  $("btn-lb-reset-zoom").addEventListener("click", () => {
    if (!lbState) return;
    lbState.scale = 1;
    lbState.tx = 0;
    lbState.ty = 0;
    measureBox.hidden = true;
    applyTransform();
  });

  $("btn-lb-copy-coords").addEventListener("click", async () => {
    if (!lbState?.lastCoordText) return;
    try {
      await navigator.clipboard.writeText(lbState.lastCoordText);
      setStatus(`Copied ${lbState.lastCoordText}`);
    } catch {
      // Ignore clipboard errors
    }
  });

  $("btn-lb-pin").addEventListener("click", () => {
    if (!lbState) return;
    pinPlotItem(lbState.b64, lbState.meta, lbState.title);
  });

  $("btn-lb-save-png").addEventListener("click", async () => {
    if (!lbState) return;
    const def = lbState.cell
      ? getPlotDefaultPath(lbState.cell, lbState.cellIdx, lbState.plotIdx, lbState.totalPlots, "png")
      : "plot.png";
    const saved = await backend.savePlotPng(lbState.b64, def);
    if (saved) {
      rememberPlotDir(saved);
      setStatus(`Saved plot to ${saved}`);
    }
  });

  $("btn-lb-save-svg").addEventListener("click", async () => {
    if (!lbState?.meta?.svg) return;
    const def = lbState.cell
      ? getPlotDefaultPath(lbState.cell, lbState.cellIdx, lbState.plotIdx, lbState.totalPlots, "svg")
      : "plot.svg";
    const saved = await backend.savePlotSvg(lbState.meta.svg, def);
    if (saved) {
      rememberPlotDir(saved);
      setStatus(`Saved vector plot to ${saved}`);
    }
  });

  $("btn-lb-save-pdf").addEventListener("click", async () => {
    if (!lbState?.meta?.pdf) return;
    const def = lbState.cell
      ? getPlotDefaultPath(lbState.cell, lbState.cellIdx, lbState.plotIdx, lbState.totalPlots, "pdf")
      : "plot.pdf";
    const saved = await backend.savePlotPdf(lbState.meta.pdf, def);
    if (saved) {
      rememberPlotDir(saved);
      setStatus(`Saved PDF plot to ${saved}`);
    }
  });

  $("btn-lb-toggle-repl").addEventListener("click", () => {
    const replAside = $("plot-lightbox-repl");
    replAside.hidden = !replAside.hidden;
    if (!replAside.hidden) {
      plotReplEditorView?.focus();
    }
  });

  const replEditorHost = $("plot-repl-editor");
  plotReplEditorView = createEditor({
    parent: replEditorHost,
    doc: "",
    keys: [
      { key: "Mod-Enter", run: () => (void runPlotReplCommand(), true) },
      { key: "Shift-Enter", run: () => (void runPlotReplCommand(), true) },
    ],
    pythonAssist: {
      isEnabled: () => dialog.open,
      getDocSource: () =>
        cells
          .filter((c) => c.kind === "code")
          .map((c) => c.view.state.doc.toString())
          .join("\n\n"),
      getVariableDescription: (varName) => {
        const map = scanVariableDescriptionsInCells();
        return map.get(varName) ?? map.get(replaceSymbolsInIdent(varName));
      },
      complete: (req) =>
        backend.inTauri ? backend.completePython(req) : Promise.resolve([]),
      signature: (req) =>
        backend.inTauri ? backend.signaturePython(req) : Promise.resolve(null),
    },
  });

  $("btn-plot-repl-run").addEventListener("click", () => {
    void runPlotReplCommand();
  });

  $("btn-plot-repl-reset").addEventListener("click", () => {
    void resetPlotReplFigure();
  });

  const qcTitle = $<HTMLInputElement>("plot-qc-title");
  const qcXLabel = $<HTMLInputElement>("plot-qc-xlabel");
  const qcYLabel = $<HTMLInputElement>("plot-qc-ylabel");
  const applyTitle = () => {
    const ax = lbState?.meta?.axes?.[0];
    if (!ax || qcTitle.value === (ax.title ?? "")) return;
    void runPlotReplSnippet(`ax.set_title(${pyQuoteStr(qcTitle.value)})`);
  };
  const applyXLabel = () => {
    const ax = lbState?.meta?.axes?.[0];
    if (!ax || qcXLabel.value === (ax.xlabel ?? "")) return;
    void runPlotReplSnippet(`ax.set_xlabel(${pyQuoteStr(qcXLabel.value)})`);
  };
  const applyYLabel = () => {
    const ax = lbState?.meta?.axes?.[0];
    if (!ax || qcYLabel.value === (ax.ylabel ?? "")) return;
    void runPlotReplSnippet(`ax.set_ylabel(${pyQuoteStr(qcYLabel.value)})`);
  };

  for (const [inputEl, applyFn] of [
    [qcTitle, applyTitle],
    [qcXLabel, applyXLabel],
    [qcYLabel, applyYLabel],
  ] as const) {
    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyFn();
        inputEl.blur();
      }
    });
    inputEl.addEventListener("change", () => applyFn());
  }

  $("plot-qc-grid").addEventListener("click", () => {
    const ax = lbState?.meta?.axes?.[0];
    if (!ax) return;
    const nextGrid = !ax.grid;
    void runPlotReplSnippet(nextGrid ? "ax.grid(True, alpha=0.35)" : "ax.grid(False)");
  });

  $("plot-qc-xscale").addEventListener("click", () => {
    const ax = lbState?.meta?.axes?.[0];
    if (!ax) return;
    const nextScale = ax.xscale === "log" ? "linear" : "log";
    void runPlotReplSnippet(`ax.set_xscale('${nextScale}')`);
  });

  $("plot-qc-yscale").addEventListener("click", () => {
    const ax = lbState?.meta?.axes?.[0];
    if (!ax) return;
    const nextScale = ax.yscale === "log" ? "linear" : "log";
    void runPlotReplSnippet(`ax.set_yscale('${nextScale}')`);
  });

  $<HTMLSelectElement>("plot-qc-legend").addEventListener("change", (e) => {
    const val = (e.target as HTMLSelectElement).value;
    if (val === "off") {
      void runPlotReplSnippet("if ax.get_legend(): ax.get_legend().remove()");
    } else if (val === "outside") {
      void runPlotReplSnippet("ax.legend(bbox_to_anchor=(1.02, 1), loc='upper left')");
    } else {
      void runPlotReplSnippet(`ax.legend(loc='${val}')`);
    }
  });

  $<HTMLSelectElement>("plot-qc-fontsize").addEventListener("change", (e) => {
    const size = Number((e.target as HTMLSelectElement).value) || 10;
    const titleSize = size + 2;
    const tickSize = Math.max(6, size - 1);
    void runPlotReplSnippet(
      `ax.title.set_fontsize(${titleSize}); ax.xaxis.label.set_fontsize(${size}); ax.yaxis.label.set_fontsize(${size}); ax.tick_params(labelsize=${tickSize})`,
    );
  });

  $("btn-plot-repl-copy-code").addEventListener("click", async () => {
    const plotId = lbState?.meta?.plot_id;
    const st = plotId ? plotReplStates.get(plotId) : undefined;
    if (!st || st.history.length === 0) return;
    const codeText = st.history.join("\n");
    try {
      await navigator.clipboard.writeText(codeText);
      const btn = $<HTMLButtonElement>("btn-plot-repl-copy-code");
      const orig = btn.textContent;
      btn.textContent = "✓ Copied";
      setTimeout(() => {
        btn.textContent = orig;
      }, 1200);
      setStatus("Copied figure edit code to clipboard");
    } catch {
      // Ignore clipboard errors
    }
  });

  $("btn-lb-close").addEventListener("click", () => dialog.close());
}
initPlotLightbox();

// --- Right-side AI Chat Sidebar --------------------------------------------

interface AiChatSession {
  id: string;
  title: string;
  messages: backend.AiChatMessage[];
  attachedFiles?: string[];
  appliedEdits?: Record<string, string>;
  createdAt: number;
}

const AI_CHAT_STORAGE_KEY = "physpy_ai_chat_sessions_v1";
let aiChatSessions: AiChatSession[] = [];
let activeAiChatSessionId = "";
let aiChatBusy = false;
const aiChatFileLenCache = new Map<string, number>();
let aiChatWorkspaceFilesCache: backend.DirEntryItem[] = [];

function loadAiChatSessions(): void {
  try {
    const raw = localStorage.getItem(AI_CHAT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.sessions) && parsed.sessions.length > 0) {
        aiChatSessions = parsed.sessions;
        activeAiChatSessionId =
          typeof parsed.activeId === "string" &&
          aiChatSessions.some((s) => s.id === parsed.activeId)
            ? parsed.activeId
            : aiChatSessions[0].id;
        return;
      }
    }
  } catch {
    // Ignore storage read errors
  }
  createNewAiChatSession(false);
}

function saveAiChatSessions(): void {
  try {
    localStorage.setItem(
      AI_CHAT_STORAGE_KEY,
      JSON.stringify({
        activeId: activeAiChatSessionId,
        sessions: aiChatSessions,
      }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

function getActiveAiChatSession(): AiChatSession {
  let found = aiChatSessions.find((s) => s.id === activeAiChatSessionId);
  if (!found) {
    if (aiChatSessions.length === 0) {
      createNewAiChatSession(false);
    }
    found = aiChatSessions[0];
    activeAiChatSessionId = found.id;
  }
  return found;
}

function createNewAiChatSession(render = true): AiChatSession {
  const nextNum = aiChatSessions.length + 1;
  const session: AiChatSession = {
    id: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: `Session ${nextNum}`,
    messages: [],
    createdAt: Date.now(),
  };
  aiChatSessions.push(session);
  activeAiChatSessionId = session.id;
  saveAiChatSessions();
  if (render) {
    renderAiChatPane();
    $<HTMLTextAreaElement>("ai-chat-input").focus();
  }
  return session;
}

function deleteAiChatSession(sessionId: string): void {
  const idx = aiChatSessions.findIndex((s) => s.id === sessionId);
  if (idx === -1) return;
  aiChatSessions.splice(idx, 1);
  if (aiChatSessions.length === 0) {
    createNewAiChatSession(false);
  } else if (activeAiChatSessionId === sessionId) {
    const nextIdx = Math.min(idx, aiChatSessions.length - 1);
    activeAiChatSessionId = aiChatSessions[nextIdx].id;
  }
  saveAiChatSessions();
  renderAiChatPane();
}

function getAiChatFileDisplayPath(filePath: string): string {
  if (rootDir) {
    const rel = toRelativePath(rootDir, filePath);
    if (rel && !rel.startsWith("..")) return rel;
  }
  return filePath.split(/[\\/]/).pop() || filePath;
}

function getAttachableOpenTabs(): TabDoc[] {
  return tabs.filter(
    (t) =>
      t.kind !== "settings" &&
      t.kind !== "image" &&
      t.kind !== "pdf" &&
      (!t.path || isAttachableTextPath(t.path)),
  );
}

function getTabLiveContent(tab: TabDoc): string {
  if (tab.id === activeTabId) {
    return getActiveTabSerializedContent();
  }
  return tab.content;
}

function getSessionAttachedDescriptors(session: AiChatSession): AttachedFileDescriptor[] {
  const keys = session.attachedFiles ?? [];
  const out: AttachedFileDescriptor[] = [];
  for (const key of keys) {
    if (key.startsWith("tab:")) {
      const tabId = Number(key.slice(4));
      const tab = tabs.find((t) => t.id === tabId);
      if (!tab) continue;
      out.push({
        key,
        path: tab.path,
        displayPath: tab.path ? getAiChatFileDisplayPath(tab.path) : tab.untitledName,
      });
    } else {
      out.push({
        key,
        path: key,
        displayPath: getAiChatFileDisplayPath(key),
      });
    }
  }
  return out;
}

async function readAttachedDescriptorContent(desc: AttachedFileDescriptor): Promise<string> {
  if (desc.key.startsWith("tab:")) {
    const tabId = Number(desc.key.slice(4));
    const tab = tabs.find((t) => t.id === tabId);
    const content = tab ? getTabLiveContent(tab) : "";
    aiChatFileLenCache.set(desc.key, Math.min(content.length, 20000));
    return content;
  }
  const openTab = desc.path ? tabs.find((t) => t.path === desc.path) : undefined;
  if (openTab) {
    const content = getTabLiveContent(openTab);
    aiChatFileLenCache.set(desc.key, Math.min(content.length, 20000));
    return content;
  }
  if (desc.path && backend.inTauri) {
    const content = await backend.readFileByPath(desc.path);
    aiChatFileLenCache.set(desc.key, Math.min(content.length, 20000));
    return content;
  }
  return "";
}

async function applyContentToAttachedTarget(
  target: AttachedFileDescriptor,
  newContent: string,
): Promise<string> {
  const previousContent = await readAttachedDescriptorContent(target);
  const openTab = target.key.startsWith("tab:")
    ? tabs.find((t) => t.id === Number(target.key.slice(4)))
    : target.path
      ? tabs.find((t) => t.path === target.path)
      : undefined;

  if (openTab) {
    openTab.content = newContent;
    if (openTab.id === activeTabId) {
      if (openTab.kind === "csv") {
        getCsvEditor().load(newContent, {
          path: openTab.path,
          delimiter: openTab.csvDelimiter,
          hasHeader: openTab.csvHasHeader ?? true,
          dirty: !openTab.path,
        });
      } else if (openTab.kind === "latex") {
        getLatexEditor().load(newContent, {
          path: openTab.path,
          dirty: !openTab.path,
        });
      } else {
        loadDocumentIntoCells(newContent, openTab.collapsedCells, openTab.savedOutputs, openTab.id);
      }
    }
    if (openTab.path && backend.inTauri) {
      await backend.writeFileByPath(openTab.path, newContent);
      openTab.dirty = false;
      if (openTab.id === activeTabId) {
        dirty = false;
        updateTitle();
      }
    } else {
      openTab.dirty = true;
      if (openTab.id === activeTabId) {
        markDirty();
      }
    }
    renderTabsBar();
  } else if (target.path && backend.inTauri) {
    await backend.writeFileByPath(target.path, newContent);
    void refreshFileTree();
  } else {
    throw new Error(`Cannot write to "${target.displayPath}" outside Tauri desktop runtime.`);
  }

  aiChatFileLenCache.set(target.key, Math.min(newContent.length, 20000));
  updateAiChatTokenEstimate();
  return previousContent;
}

function toggleSessionAttachedFile(key: string): void {
  const session = getActiveAiChatSession();
  const list = session.attachedFiles ? [...session.attachedFiles] : [];
  const idx = list.indexOf(key);
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.push(key);
  }
  session.attachedFiles = list;
  saveAiChatSessions();
  renderAiChatAttachments();
  const desc = getSessionAttachedDescriptors(session).find((d) => d.key === key);
  if (desc) {
    void readAttachedDescriptorContent(desc).then(() => updateAiChatTokenEstimate());
  } else {
    updateAiChatTokenEstimate();
  }
}

function renderAiChatAttachments(): void {
  const container = $("ai-chat-attachments");
  const attachBtn = $("btn-ai-chat-attach");
  const session = getActiveAiChatSession();
  const descriptors = getSessionAttachedDescriptors(session);

  attachBtn.textContent =
    descriptors.length > 0 ? `📎 Files (${descriptors.length})` : "📎 Files";

  container.innerHTML = "";
  if (descriptors.length === 0) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  for (const desc of descriptors) {
    const chip = document.createElement("span");
    chip.className = "ai-chat-file-chip";
    chip.title = desc.path ?? desc.displayPath;

    const nameSpan = document.createElement("span");
    nameSpan.className = "ai-chat-file-chip-name";
    nameSpan.textContent = desc.displayPath;
    chip.append(nameSpan);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "ai-chat-file-chip-remove";
    removeBtn.textContent = "✕";
    removeBtn.title = `Remove ${desc.displayPath} from AI context`;
    removeBtn.addEventListener("click", () => {
      toggleSessionAttachedFile(desc.key);
      if (!$("ai-chat-file-picker").hidden) {
        renderAiChatFilePickerList();
      }
    });
    chip.append(removeBtn);
    container.append(chip);
  }
}

function renderAiChatFilePickerList(): void {
  const listEl = $("ai-chat-file-picker-list");
  const filterVal = $<HTMLInputElement>("ai-chat-file-filter").value.trim().toLowerCase();
  const session = getActiveAiChatSession();
  const attachedSet = new Set(session.attachedFiles ?? []);

  const items: { key: string; label: string; badge: string; title: string }[] = [];
  const seenPaths = new Set<string>();

  for (const tab of getAttachableOpenTabs()) {
    const key = tab.path ?? `tab:${tab.id}`;
    if (tab.path) seenPaths.add(tab.path);
    const label = tab.path ? getAiChatFileDisplayPath(tab.path) : tab.untitledName;
    items.push({
      key,
      label,
      badge: tab.id === activeTabId ? "active tab" : "open tab",
      title: tab.path ?? tab.untitledName,
    });
  }

  for (const entry of aiChatWorkspaceFilesCache) {
    if (seenPaths.has(entry.path)) continue;
    const label = getAiChatFileDisplayPath(entry.path);
    items.push({
      key: entry.path,
      label,
      badge: "workspace",
      title: entry.path,
    });
  }

  const filtered = filterVal
    ? items.filter(
        (it) =>
          it.label.toLowerCase().includes(filterVal) ||
          it.title.toLowerCase().includes(filterVal),
      )
    : items;

  listEl.innerHTML = "";
  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "ai-chat-file-picker-empty";
    empty.textContent = items.length === 0 ? "No open tabs or workspace files found." : "No matching files.";
    listEl.append(empty);
    return;
  }

  for (const item of filtered) {
    const row = document.createElement("label");
    row.className = "ai-chat-file-picker-item";
    row.title = item.title;

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = attachedSet.has(item.key);
    cb.addEventListener("change", () => {
      toggleSessionAttachedFile(item.key);
    });

    const pathSpan = document.createElement("span");
    pathSpan.className = "ai-chat-file-picker-path";
    pathSpan.textContent = item.label;

    const badgeSpan = document.createElement("span");
    badgeSpan.className = "ai-chat-file-picker-badge";
    badgeSpan.textContent = item.badge;

    row.append(cb, pathSpan, badgeSpan);
    listEl.append(row);
  }
}

async function openAiChatFilePicker(): Promise<void> {
  const picker = $("ai-chat-file-picker");
  picker.hidden = false;
  if (backend.inTauri && (workspaceRoots.length > 0 || rootDir)) {
    const shouldExclude = (entryPath: string) => isPathExcluded(excludedWorkspacePaths, entryPath);
    const fileFilter = (entryName: string) =>
      !currentConfig?.hide_unsupported_files || isSupportedFilePath(entryName);

    const rootsToScan: WorkspaceRoot[] =
      workspaceRoots.length > 0
        ? workspaceRoots
        : rootDir
          ? [{ path: rootDir, kind: "folder" }]
          : [];

    const collected: backend.DirEntryItem[] = [];
    const seen = new Set<string>();

    for (const root of rootsToScan) {
      if (shouldExclude(root.path)) continue;
      if (root.kind === "folder") {
        const items = (await collectWorkspaceTextFiles(root.path, backend.listDir, {
          shouldExclude,
          fileFilter,
        })) as backend.DirEntryItem[];
        for (const item of items) {
          if (!seen.has(item.path)) {
            seen.add(item.path);
            collected.push(item);
          }
        }
      } else {
        const name = pathBasename(root.path);
        if (isAttachableTextPath(name) && fileFilter(name) && !seen.has(root.path)) {
          seen.add(root.path);
          collected.push({ name, path: root.path, is_dir: false });
        }
      }
    }
    aiChatWorkspaceFilesCache = collected;
  } else {
    aiChatWorkspaceFilesCache = [];
  }
  renderAiChatFilePickerList();
  $<HTMLInputElement>("ai-chat-file-filter").focus();
}

function updateAiChatTokenEstimate(): void {
  const estEl = $("ai-chat-token-est");
  const inputEl = $<HTMLTextAreaElement>("ai-chat-input");
  const includeCtx = $<HTMLInputElement>("ai-chat-include-ctx").checked;
  const session = getActiveAiChatSession();

  let chars = 950 + inputEl.value.length;
  for (const m of session.messages) {
    chars += m.content.length;
  }
  if (includeCtx) {
    const nb = cells
      .filter((c) => c.kind === "code")
      .map((c) => c.view.state.doc.toString())
      .join("\n\n");
    chars += Math.min(nb.length, 16000);
    for (const [k, v] of Object.entries(sessionRuntimeExports)) {
      chars += k.length + v.length + 4;
    }
  }
  for (const desc of getSessionAttachedDescriptors(session)) {
    if (desc.key.startsWith("tab:")) {
      const tab = tabs.find((t) => t.id === Number(desc.key.slice(4)));
      if (tab) chars += Math.min(getTabLiveContent(tab).length, 20000);
    } else {
      chars += aiChatFileLenCache.get(desc.key) ?? 0;
    }
  }
  const approxTokens = Math.max(1, Math.round(chars / 4));
  estEl.textContent = `~${approxTokens.toLocaleString()} tok`;
}

function renderAiChatPane(): void {
  const sessionsBar = $("ai-chat-sessions-bar");
  const messagesEl = $("ai-chat-messages");
  const btnSend = $<HTMLButtonElement>("btn-ai-chat-send");
  const btnNew = $<HTMLButtonElement>("btn-ai-new-session");
  const btnDelete = $<HTMLButtonElement>("btn-ai-delete-session");

  const active = getActiveAiChatSession();
  btnSend.disabled = aiChatBusy;
  btnNew.disabled = aiChatBusy;
  btnDelete.disabled = aiChatBusy;

  sessionsBar.innerHTML = "";
  for (const sess of aiChatSessions) {
    const pill = document.createElement("div");
    pill.className = `ai-chat-session-pill${sess.id === active.id ? " active" : ""}`;
    pill.title = sess.title;
    pill.addEventListener("click", () => {
      if (aiChatBusy) return;
      activeAiChatSessionId = sess.id;
      saveAiChatSessions();
      renderAiChatPane();
    });

    const nameSpan = document.createElement("span");
    nameSpan.className = "ai-chat-session-name";
    nameSpan.textContent = sess.title;
    pill.append(nameSpan);

    const closeSpan = document.createElement("span");
    closeSpan.className = "ai-chat-session-close";
    closeSpan.textContent = "✕";
    closeSpan.title = "Close & delete this session";
    closeSpan.addEventListener("click", (e) => {
      e.stopPropagation();
      if (aiChatBusy) return;
      deleteAiChatSession(sess.id);
    });
    pill.append(closeSpan);

    sessionsBar.append(pill);
  }

  messagesEl.innerHTML = "";
  const attachedDescriptors = getSessionAttachedDescriptors(active);
  if (active.messages.length === 0) {
    const empty = document.createElement("div");
    empty.className = "ai-chat-empty";
    empty.innerHTML =
      "<strong>New AI Chat Session</strong><br/>" +
      "Ask questions about physics, formulas, units, plots, or attach files via <strong>📎 Files</strong>.<br/>" +
      "AI can read and propose edits to your attached files.";
    messagesEl.append(empty);
  } else {
    active.messages.forEach((msg, msgIdx) => {
      const card = document.createElement("div");
      card.className = `ai-chat-msg ${msg.role === "user" ? "ai-chat-msg-user" : "ai-chat-msg-assistant"}`;

      const meta = document.createElement("div");
      meta.className = "ai-chat-msg-meta";
      const roleSpan = document.createElement("span");
      roleSpan.className = "ai-chat-msg-role";
      roleSpan.textContent = msg.role === "user" ? "You" : `AI (${msg.model || "Gemini"})`;
      meta.append(roleSpan);

      if (msg.role === "assistant" && (msg.input_tokens != null || msg.output_tokens != null)) {
        const tokSpan = document.createElement("span");
        const parts: string[] = [];
        if (msg.input_tokens != null) parts.push(`↑ ${msg.input_tokens.toLocaleString()}`);
        if (msg.output_tokens != null) parts.push(`↓ ${msg.output_tokens.toLocaleString()} tok`);
        tokSpan.textContent = parts.join(" · ");
        meta.append(tokSpan);
      }
      card.append(meta);

      if (msg.role === "user" && msg.attachedFiles && msg.attachedFiles.length > 0) {
        const msgFilesEl = document.createElement("div");
        msgFilesEl.className = "ai-chat-msg-attachments";
        for (const fileLabel of msg.attachedFiles) {
          const badge = document.createElement("span");
          badge.className = "ai-chat-msg-file-badge";
          badge.textContent = `📎 ${fileLabel}`;
          badge.title = fileLabel;
          msgFilesEl.append(badge);
        }
        card.append(msgFilesEl);
      }

      const body = document.createElement("div");
      body.className = "ai-chat-msg-body";
      if (msg.role === "user") {
        body.textContent = msg.content;
      } else {
        const segments = splitAiChatSegments(msg.content);
        for (const seg of segments) {
          if (seg.kind === "markdown") {
            const mdWrap = document.createElement("div");
            mdWrap.innerHTML = renderMarkdownWithLatex(seg.text);
            mdWrap.querySelectorAll("pre").forEach((preEl) => {
              const codeText = (preEl.textContent ?? "").trim();
              if (!codeText) return;
              const bar = document.createElement("div");
              bar.className = "ai-chat-code-toolbar";

              const btnCopy = document.createElement("button");
              btnCopy.type = "button";
              btnCopy.className = "ai-chat-code-btn";
              btnCopy.textContent = "📋 Copy";
              btnCopy.addEventListener("click", async () => {
                try {
                  await navigator.clipboard.writeText(codeText);
                  btnCopy.textContent = "✓ Copied";
                  setTimeout(() => {
                    btnCopy.textContent = "📋 Copy";
                  }, 1100);
                } catch {
                  // Ignore clipboard errors
                }
              });

              const btnInsert = document.createElement("button");
              btnInsert.type = "button";
              btnInsert.className = "ai-chat-code-btn";
              btnInsert.textContent = "+ Cell";
              btnInsert.title = "Insert as a new code cell in the notebook";
              btnInsert.addEventListener("click", () => {
                const newCell = createCellCard({
                  kind: "code",
                  title: "AI Snippet",
                  source: codeText + "\n",
                });
                markDirty();
                newCell.view.focus();
                setStatus("Inserted AI code block as a new cell");
              });

              bar.append(btnCopy, btnInsert);
              preEl.parentElement?.insertBefore(bar, preEl);
            });
            body.append(mdWrap);
          } else {
            const { edit } = seg;
            const editKey = `${msgIdx}:${edit.id}`;
            const target = resolveAttachedFileTarget(edit.path, attachedDescriptors);
            const isApplied = Boolean(active.appliedEdits && editKey in active.appliedEdits);

            const editCard = document.createElement("div");
            editCard.className = "ai-chat-edit-card";

            const editHead = document.createElement("div");
            editHead.className = "ai-chat-edit-header";

            const titleSpan = document.createElement("span");
            titleSpan.className = "ai-chat-edit-title";
            titleSpan.textContent = `📝 ${target ? target.displayPath : edit.path}`;
            titleSpan.title = target?.path ?? edit.path;

            const statsSpan = document.createElement("span");
            statsSpan.className = "ai-chat-edit-stats";
            statsSpan.textContent = target ? `${edit.content.split("\n").length} lines` : "Not attached";

            const actions = document.createElement("div");
            actions.className = "ai-chat-edit-actions";

            const btnApply = document.createElement("button");
            btnApply.type = "button";
            btnApply.className = `ai-chat-edit-apply-btn${isApplied ? " applied" : ""}`;
            btnApply.textContent = isApplied ? "✓ Applied" : "Apply";
            btnApply.disabled = !target || isApplied;
            btnApply.title = target
              ? `Apply proposed changes to ${target.displayPath}`
              : "Attach this file to AI Chat context to allow applying edits";

            btnApply.addEventListener("click", async () => {
              if (!target) return;
              btnApply.disabled = true;
              try {
                const prev = await applyContentToAttachedTarget(target, edit.content);
                if (!active.appliedEdits) active.appliedEdits = {};
                active.appliedEdits[editKey] = prev;
                saveAiChatSessions();
                setStatus(`Applied AI edit to ${target.displayPath}`);
                renderAiChatPane();
              } catch (err) {
                setStatus(`Failed to apply edit: ${String(err)}`);
                btnApply.disabled = false;
              }
            });

            actions.append(btnApply);

            if (isApplied && target) {
              const btnRevert = document.createElement("button");
              btnRevert.type = "button";
              btnRevert.className = "ai-chat-edit-revert-btn";
              btnRevert.textContent = "↩ Revert";
              btnRevert.title = `Restore ${target.displayPath} to its previous content`;
              btnRevert.addEventListener("click", async () => {
                const prev = active.appliedEdits?.[editKey];
                if (prev === undefined) return;
                btnRevert.disabled = true;
                try {
                  await applyContentToAttachedTarget(target, prev);
                  delete active.appliedEdits![editKey];
                  saveAiChatSessions();
                  setStatus(`Reverted AI edit on ${target.displayPath}`);
                  renderAiChatPane();
                } catch (err) {
                  setStatus(`Failed to revert edit: ${String(err)}`);
                  btnRevert.disabled = false;
                }
              });
              actions.append(btnRevert);
            }

            if (target) {
              void readAttachedDescriptorContent(target).then((currentContent) => {
                const diff = computeLineDiffSummary(currentContent, edit.content);
                if (!diff.changed) {
                  statsSpan.textContent = isApplied ? "applied" : "no changes";
                } else {
                  statsSpan.textContent = `+${diff.added} / -${diff.removed}`;
                }
              });
            }

            editHead.append(titleSpan, statsSpan, actions);

            const previewPre = document.createElement("pre");
            previewPre.className = "ai-chat-edit-preview";
            const previewCode = document.createElement("code");
            previewCode.textContent = edit.content;
            previewPre.append(previewCode);

            editCard.append(editHead, previewPre);
            body.append(editCard);
          }
        }
      }
      card.append(body);
      messagesEl.append(card);
    });
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  renderAiChatAttachments();
  updateAiChatTokenEstimate();
}

async function sendAiChatMessage(): Promise<void> {
  if (aiChatBusy) return;
  if (!requireTauri()) return;
  const inputEl = $<HTMLTextAreaElement>("ai-chat-input");
  const statusEl = $("ai-chat-status");
  const includeCtx = $<HTMLInputElement>("ai-chat-include-ctx").checked;
  const text = inputEl.value.trim();
  if (!text) return;

  const session = getActiveAiChatSession();
  if (session.messages.length === 0 && /^Session \d+$/.test(session.title)) {
    session.title = text.length > 26 ? text.slice(0, 25) + "…" : text;
  }

  const attachedDescriptors = getSessionAttachedDescriptors(session);
  session.messages.push({
    role: "user",
    content: text,
    attachedFiles:
      attachedDescriptors.length > 0
        ? attachedDescriptors.map((d) => d.displayPath)
        : undefined,
  });
  inputEl.value = "";
  aiChatBusy = true;
  statusEl.textContent = "Thinking…";
  saveAiChatSessions();
  renderAiChatPane();

  try {
    const notebookSource = includeCtx
      ? cells
          .filter((c) => c.kind === "code")
          .map((c, idx) => `# %% ${c.title || `Cell ${idx + 1}`}\n${c.view.state.doc.toString()}`)
          .join("\n\n")
      : "";
    const exportsPayload = includeCtx ? { ...sessionRuntimeExports } : {};
    const contextFiles: AiChatContextFile[] = [];
    for (const desc of attachedDescriptors) {
      try {
        const content = await readAttachedDescriptorContent(desc);
        contextFiles.push({
          path: desc.displayPath,
          content,
          editable: true,
        });
      } catch {
        // Skip unreadable files
      }
    }

    const activeProvider = (currentConfig?.ai_provider || cfgAiProviderSelect.value || "gemini").toLowerCase();
    const res =
      activeProvider === "physpy_cloud"
        ? await callCloudAiChat({
            messages: session.messages.map((m) => ({ role: m.role, content: m.content })),
            notebookSource,
            exports: exportsPayload,
            contextFiles,
            extraSystemPrompt: currentConfig?.ai_system_prompt || cfgAiSystemPromptInput.value.trim(),
          })
        : await backend.aiChat({
            messages: session.messages.map((m) => ({ role: m.role, content: m.content })),
            notebookSource,
            exports: exportsPayload,
            contextFiles,
            workspaceDir: rootDir,
          });

    session.messages.push({
      role: "assistant",
      content: res.reply,
      model: res.model,
      input_tokens: res.input_tokens,
      output_tokens: res.output_tokens,
    });
    statusEl.textContent = "";
    saveAiChatSessions();
  } catch (err) {
    session.messages.push({
      role: "assistant",
      content: `**Error:** ${String(err)}`,
    });
    statusEl.textContent = "Request failed";
    saveAiChatSessions();
  } finally {
    aiChatBusy = false;
    renderAiChatPane();
    inputEl.focus();
  }
}

function toggleAiChatPane(): boolean {
  const pane = $("ai-chat-pane");
  const btn = $("btn-ai-chat");
  pane.hidden = !pane.hidden;
  btn.setAttribute("aria-expanded", String(!pane.hidden));
  if (!pane.hidden) {
    renderAiChatPane();
    $<HTMLTextAreaElement>("ai-chat-input").focus();
  }
  return true;
}

function initAiChatSidebar(): void {
  loadAiChatSessions();

  $("btn-close-ai-chat").addEventListener("click", () => {
    toggleAiChatPane();
  });

  $("btn-ai-new-session").addEventListener("click", () => {
    if (aiChatBusy) return;
    createNewAiChatSession(true);
  });

  $("btn-ai-delete-session").addEventListener("click", () => {
    if (aiChatBusy) return;
    deleteAiChatSession(activeAiChatSessionId);
  });

  $("btn-ai-chat-send").addEventListener("click", () => {
    void sendAiChatMessage();
  });

  $("btn-ai-chat-attach").addEventListener("click", () => {
    const picker = $("ai-chat-file-picker");
    if (picker.hidden) {
      void openAiChatFilePicker();
    } else {
      picker.hidden = true;
    }
  });

  $("btn-ai-chat-close-picker").addEventListener("click", () => {
    $("ai-chat-file-picker").hidden = true;
  });

  $("ai-chat-file-filter").addEventListener("input", () => {
    renderAiChatFilePickerList();
  });

  $("btn-ai-chat-browse").addEventListener("click", async () => {
    const picked = await backend.pickContextFiles();
    if (picked.length === 0) return;
    const session = getActiveAiChatSession();
    const list = session.attachedFiles ? [...session.attachedFiles] : [];
    for (const p of picked) {
      if (!list.includes(p)) list.push(p);
    }
    session.attachedFiles = list;
    saveAiChatSessions();
    renderAiChatAttachments();
    if (!$("ai-chat-file-picker").hidden) {
      renderAiChatFilePickerList();
    }
    for (const desc of getSessionAttachedDescriptors(session)) {
      if (picked.includes(desc.key)) {
        void readAttachedDescriptorContent(desc).then(() => updateAiChatTokenEstimate());
      }
    }
  });

  const btnAiChatVoice = $<HTMLButtonElement>("btn-ai-chat-voice");
  const aiChatStatusEl = $("ai-chat-status");
  const aiChatVoiceRecorder = new PushToTalkRecorder();
  let aiChatVoiceBusy = false;

  const stopAiChatVoice = async () => {
    btnAiChatVoice.classList.remove("recording");
    if (!aiChatVoiceRecorder.isRecording) return;
    aiChatVoiceBusy = true;
    btnAiChatVoice.disabled = true;
    aiChatStatusEl.textContent = "Transcribing voice…";
    try {
      const audio = await aiChatVoiceRecorder.stop();
      if (audio.blob.size < 128) {
        aiChatStatusEl.textContent = "Recording too short. Hold 🎙️ while speaking.";
        return;
      }
      const res = await transcribePromptDictation(audio, false);
      const chatInput = $<HTMLTextAreaElement>("ai-chat-input");
      const existing = chatInput.value.trim();
      chatInput.value = existing ? `${existing} ${res.transcript}` : res.transcript;
      updateAiChatTokenEstimate();
      aiChatStatusEl.textContent = `Dictated (${res.sttEngineUsed}) — press Enter to send.`;
      chatInput.focus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== "RECORDING_CANCELLED") {
        aiChatStatusEl.textContent = msg;
      }
    } finally {
      aiChatVoiceBusy = false;
      btnAiChatVoice.disabled = false;
    }
  };

  btnAiChatVoice.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || aiChatVoiceBusy || aiChatBusy || aiChatVoiceRecorder.isRecording) return;
    e.preventDefault();
    btnAiChatVoice.classList.add("recording");
    const sttSummary = getVoiceSttModeSummary();
    aiChatStatusEl.textContent = `Listening… (${sttSummary.shortBadge})`;
    void aiChatVoiceRecorder
      .start(() => {
        void stopAiChatVoice();
      })
      .catch((err) => {
        btnAiChatVoice.classList.remove("recording");
        aiChatStatusEl.textContent = err instanceof Error ? err.message : String(err);
      });
  });

  const releaseAiChatVoice = () => {
    if (aiChatVoiceRecorder.isRecording) {
      void stopAiChatVoice();
    }
  };
  btnAiChatVoice.addEventListener("pointerup", releaseAiChatVoice);
  btnAiChatVoice.addEventListener("pointercancel", releaseAiChatVoice);

  const inputEl = $<HTMLTextAreaElement>("ai-chat-input");
  inputEl.addEventListener("input", () => {
    updateAiChatTokenEstimate();
  });
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void sendAiChatMessage();
    }
  });

  $("ai-chat-include-ctx").addEventListener("change", () => {
    updateAiChatTokenEstimate();
  });
}
initAiChatSidebar();

// --- Image File Preview Tab (#image-view) ----------------------------------

let currentImagePreviewBlobUrl: string | null = null;
let imagePreviewScale = 1;
let imagePreviewTx = 0;
let imagePreviewTy = 0;
let imagePreviewBg: "checker" | "white" | "dark" = "checker";

async function loadImagePreviewTab(filePath: string | null): Promise<void> {
  imageViewEl.innerHTML = "";
  if (currentImagePreviewBlobUrl) {
    URL.revokeObjectURL(currentImagePreviewBlobUrl);
    currentImagePreviewBlobUrl = null;
  }
  if (!filePath || !backend.inTauri) return;

  const fileName = filePath.split(/[\\/]/).pop() ?? filePath;

  const toolbar = document.createElement("div");
  toolbar.className = "image-view-toolbar";

  const titleEl = document.createElement("span");
  titleEl.className = "image-view-title";
  titleEl.textContent = `🖼 ${fileName}`;

  const metaEl = document.createElement("span");
  metaEl.className = "image-view-meta";
  metaEl.textContent = "Loading…";

  const spacer = document.createElement("div");
  spacer.className = "csv-toolbar-spacer";

  const btnZoomOut = document.createElement("button");
  btnZoomOut.type = "button";
  btnZoomOut.className = "latex-small-btn";
  btnZoomOut.textContent = "−";
  btnZoomOut.title = "Zoom out";

  const btnZoomReset = document.createElement("button");
  btnZoomReset.type = "button";
  btnZoomReset.className = "latex-small-btn";
  btnZoomReset.textContent = "100% / Fit";
  btnZoomReset.title = "Reset zoom and pan";

  const btnZoomIn = document.createElement("button");
  btnZoomIn.type = "button";
  btnZoomIn.className = "latex-small-btn";
  btnZoomIn.textContent = "+";
  btnZoomIn.title = "Zoom in";

  const btnBg = document.createElement("button");
  btnBg.type = "button";
  btnBg.className = "latex-small-btn";
  btnBg.textContent = `Bg: ${imagePreviewBg}`;
  btnBg.title = "Cycle image background (checkerboard / white / dark)";

  const btnCopyLatex = document.createElement("button");
  btnCopyLatex.type = "button";
  btnCopyLatex.className = "latex-small-btn";
  btnCopyLatex.textContent = "📋 \\includegraphics";
  btnCopyLatex.title = "Copy LaTeX \\includegraphics snippet for this image";

  const btnReload = document.createElement("button");
  btnReload.type = "button";
  btnReload.className = "latex-small-btn";
  btnReload.textContent = "↻ Reload";
  btnReload.title = "Reload image from disk";

  toolbar.append(
    titleEl,
    metaEl,
    spacer,
    btnZoomOut,
    btnZoomReset,
    btnZoomIn,
    btnBg,
    btnCopyLatex,
    btnReload,
  );

  const stage = document.createElement("div");
  stage.className = "image-view-stage";

  const canvas = document.createElement("div");
  canvas.className = "image-view-canvas";

  const img = document.createElement("img");
  img.className = `image-view-img bg-${imagePreviewBg}`;
  img.alt = fileName;
  img.draggable = false;

  canvas.append(img);
  stage.append(canvas);
  imageViewEl.append(toolbar, stage);

  imagePreviewScale = 1;
  imagePreviewTx = 0;
  imagePreviewTy = 0;

  const applyTransform = () => {
    canvas.style.transform = `translate(${imagePreviewTx}px, ${imagePreviewTy}px) scale(${imagePreviewScale})`;
    btnZoomReset.textContent = `${Math.round(imagePreviewScale * 100)}%`;
  };

  btnZoomOut.addEventListener("click", () => {
    imagePreviewScale = Math.max(0.2, Math.round((imagePreviewScale / 1.2) * 100) / 100);
    applyTransform();
  });

  btnZoomIn.addEventListener("click", () => {
    imagePreviewScale = Math.min(16, Math.round(imagePreviewScale * 1.2 * 100) / 100);
    applyTransform();
  });

  btnZoomReset.addEventListener("click", () => {
    imagePreviewScale = 1;
    imagePreviewTx = 0;
    imagePreviewTy = 0;
    applyTransform();
  });

  btnBg.addEventListener("click", () => {
    imagePreviewBg =
      imagePreviewBg === "checker"
        ? "white"
        : imagePreviewBg === "white"
          ? "dark"
          : "checker";
    img.className = `image-view-img bg-${imagePreviewBg}`;
    btnBg.textContent = `Bg: ${imagePreviewBg}`;
  });

  btnCopyLatex.addEventListener("click", async () => {
    const rel = toWorkspaceRelativeIfPossible(filePath);
    const snippet = `\\includegraphics[width=0.8\\textwidth]{${rel}}`;
    try {
      await navigator.clipboard.writeText(snippet);
      setStatus(`Copied ${snippet}`);
    } catch {
      // ignore clipboard errors
    }
  });

  btnReload.addEventListener("click", () => {
    void loadImagePreviewTab(filePath);
  });

  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const nextScale = Math.max(0.2, Math.min(16, imagePreviewScale * factor));
      const rect = stage.getBoundingClientRect();
      const cx = e.clientX - (rect.left + rect.width / 2);
      const cy = e.clientY - (rect.top + rect.height / 2);
      const ratio = nextScale / imagePreviewScale;
      imagePreviewTx = cx - (cx - imagePreviewTx) * ratio;
      imagePreviewTy = cy - (cy - imagePreviewTy) * ratio;
      imagePreviewScale = nextScale;
      applyTransform();
    },
    { passive: false },
  );

  let dragging = false;
  let startX = 0;
  let startY = 0;
  let origTx = 0;
  let origTy = 0;

  stage.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    origTx = imagePreviewTx;
    origTy = imagePreviewTy;
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging || imageViewEl.hidden) return;
    imagePreviewTx = origTx + (e.clientX - startX);
    imagePreviewTy = origTy + (e.clientY - startY);
    applyTransform();
  });

  window.addEventListener("mouseup", () => {
    dragging = false;
  });

  try {
    const bytes = await backend.readBinaryFile(filePath, rootDir);
    const sizeKb = (bytes.length / 1024).toFixed(1);
    const blob = new Blob([new Uint8Array(bytes)], { type: mimeForPath(filePath) });
    const url = URL.createObjectURL(blob);
    currentImagePreviewBlobUrl = url;
    img.addEventListener("load", () => {
      metaEl.textContent = `${img.naturalWidth} × ${img.naturalHeight} px · ${sizeKb} KB · Wheel to zoom · Drag to pan`;
    });
    img.src = url;
  } catch (err) {
    metaEl.textContent = `Failed to load image: ${String(err)}`;
  }
}

async function initializeAppStartup() {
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
const voiceRecorder = new PushToTalkRecorder();
let cachedLocalSttStatus: backend.LocalSttStatus | null = null;

function getVoiceSttModeSummary() {
  const sttEngine = (cfgVoiceSttEngineSelect.value || "auto") as VoiceSttEngine;
  const cloudFallback = cfgVoiceCloudFallbackCheck.checked;
  return describeVoiceSttMode(cachedLocalSttStatus, sttEngine, cloudFallback);
}

async function transcribePromptDictation(
  audio: { blob: Blob; mimeType: string; durationMs: number },
  hasActiveCell: boolean,
  activeCellPreview?: string,
) {
  const sttEngine = (cfgVoiceSttEngineSelect.value || "auto") as VoiceSttEngine;
  const cloudFallback = cfgVoiceCloudFallbackCheck.checked;
  const whisperModelPath = cfgVoiceWhisperModelInput.value.trim() || undefined;
  const codeSources = cells
    .filter((c) => c.kind === "code")
    .map((c) => c.view.state.doc.toString());
  const dictionaryTerms = extractNotebookDictionary(
    codeSources,
    Object.keys(sessionRuntimeExports),
  );
  return transcribeAudioToText({
    audio,
    sttEngine,
    cloudFallback,
    whisperModelPath,
    dictionaryTerms,
    hasActiveCell,
    activeCellPreview,
  });
}

function updateVoiceSttModeUi(): void {
  const summary = getVoiceSttModeSummary();
  cfgVoiceSttStatusEl.textContent = summary.detailMessage;
  cfgVoiceSttStatusEl.className = `voice-stt-status-hint is-${summary.mode}`;
  btnVoicePtt.title = `Push-to-Talk (Hold button or Alt+Space, max 60s)\n${summary.detailMessage}`;
}

async function refreshLocalSttStatus(): Promise<void> {
  cfgVoiceSttStatusEl.textContent = "Checking local Whisper…";
  cfgVoiceSttStatusEl.className = "voice-stt-status-hint";
  try {
    cachedLocalSttStatus = await backend.checkLocalSttStatus(
      cfgVoiceWhisperModelInput.value.trim() || undefined,
    );
  } catch {
    cachedLocalSttStatus = null;
  }
  updateVoiceSttModeUi();
}

btnCfgVoiceCheckStt.addEventListener("click", () => {
  void refreshLocalSttStatus();
});
btnCfgVoiceInstallStt.addEventListener("click", async () => {
  const size = (cfgVoiceWhisperSizeSelect.value || "base") as "tiny" | "base" | "small";
  btnCfgVoiceInstallStt.disabled = true;
  btnCfgVoiceCheckStt.disabled = true;
  btnCfgVoiceInstallStt.textContent = "Installing…";
  cfgVoiceSttStatusEl.textContent = `Installing faster-whisper (${size} model) into ~/.physpy/whisper-venv… this may take a minute.`;
  cfgVoiceSttStatusEl.className = "voice-stt-status-hint";
  try {
    cachedLocalSttStatus = await backend.installLocalStt(size);
    updateVoiceSttModeUi();
  } catch (err) {
    cfgVoiceSttStatusEl.textContent = `Installation failed: ${err instanceof Error ? err.message : String(err)}`;
    cfgVoiceSttStatusEl.className = "voice-stt-status-hint is-unavailable";
  } finally {
    btnCfgVoiceInstallStt.disabled = false;
    btnCfgVoiceCheckStt.disabled = false;
    btnCfgVoiceInstallStt.textContent = "⬇ Install Local Whisper";
  }
});
cfgVoiceSttEngineSelect.addEventListener("change", () => updateVoiceSttModeUi());
cfgVoiceCloudFallbackCheck.addEventListener("change", () => updateVoiceSttModeUi());
cfgVoiceWhisperModelInput.addEventListener("change", () => {
  void refreshLocalSttStatus();
});
void refreshLocalSttStatus();

let voicePttBusy = false;
let voiceShortcutHeld = false;
let voiceTimerInterval: ReturnType<typeof setInterval> | null = null;
let voiceRecordStartMs = 0;
let voiceSelectedTarget: VoiceTargetCell = "new_cell";
let voiceTargetCellRef: CellState | null = null;

function getVoiceActiveCodeCell(): CellState | null {
  const focused = cells.find((c) => c.view.hasFocus && c.kind === "code");
  if (focused) return focused;
  if (lastFocusedCell && cells.includes(lastFocusedCell) && lastFocusedCell.kind === "code") {
    return lastFocusedCell;
  }
  const fallback = getFocusedOrActiveCell();
  return fallback && fallback.kind === "code" ? fallback : null;
}

function setVoiceTarget(target: VoiceTargetCell): void {
  const hasCurrent = voiceTargetCellRef !== null && cells.includes(voiceTargetCellRef);
  const effective: VoiceTargetCell = target === "current_cell" && hasCurrent ? "current_cell" : "new_cell";
  voiceSelectedTarget = effective;
  btnVoiceTargetNew.classList.toggle("active", effective === "new_cell");
  btnVoiceTargetCurrent.classList.toggle("active", effective === "current_cell");
  btnVoiceTargetCurrent.disabled = !hasCurrent;
}

function setVoiceUiStatus(mode: "recording" | "loading" | "ready" | "error", text: string, meta = ""): void {
  voicePttBar.hidden = false;
  voicePttIndicator.className = `voice-ptt-indicator ${mode === "loading" ? "" : mode}`;
  voicePttStatusText.textContent = text;
  voicePttMeta.textContent = meta;
}

function closeVoicePttBar(): void {
  if (voiceTimerInterval) {
    clearInterval(voiceTimerInterval);
    voiceTimerInterval = null;
  }
  if (voiceRecorder.isRecording) {
    voiceRecorder.cancel();
  }
  btnVoicePtt.classList.remove("recording");
  btnVoicePtt.setAttribute("aria-pressed", "false");
  voicePttBar.hidden = true;
  voicePttPreviewRow.hidden = true;
  voiceShortcutHeld = false;
}

async function startVoicePushToTalk(fromShortcut = false): Promise<void> {
  if (voicePttBusy || voiceRecorder.isRecording) return;
  if (fromShortcut) voiceShortcutHeld = true;

  voiceTargetCellRef = getVoiceActiveCodeCell();
  voicePttPreviewRow.hidden = true;
  btnVoicePtt.classList.add("recording");
  btnVoicePtt.setAttribute("aria-pressed", "true");
  voiceRecordStartMs = Date.now();
  const maxSec = Math.round(MAX_PTT_DURATION_MS / 1000);
  const sttSummary = getVoiceSttModeSummary();
  setVoiceUiStatus(
    "recording",
    `Listening… 00s / ${maxSec}s (release to transcribe)`,
    sttSummary.shortBadge,
  );

  if (voiceTimerInterval) clearInterval(voiceTimerInterval);
  voiceTimerInterval = setInterval(() => {
    const elapsed = Math.min(maxSec, Math.floor((Date.now() - voiceRecordStartMs) / 1000));
    const padded = String(elapsed).padStart(2, "0");
    voicePttStatusText.textContent = `Listening… ${padded}s / ${maxSec}s (release to transcribe)`;
  }, 250);

  try {
    await voiceRecorder.start(() => {
      void stopVoicePushToTalkAndRefine();
    });
  } catch (err) {
    if (voiceTimerInterval) {
      clearInterval(voiceTimerInterval);
      voiceTimerInterval = null;
    }
    btnVoicePtt.classList.remove("recording");
    btnVoicePtt.setAttribute("aria-pressed", "false");
    voiceShortcutHeld = false;
    setVoiceUiStatus("error", err instanceof Error ? err.message : String(err));
  }
}

async function stopVoicePushToTalkAndRefine(): Promise<void> {
  if (voiceTimerInterval) {
    clearInterval(voiceTimerInterval);
    voiceTimerInterval = null;
  }
  voiceShortcutHeld = false;
  btnVoicePtt.classList.remove("recording");
  btnVoicePtt.setAttribute("aria-pressed", "false");

  if (!voiceRecorder.isRecording) return;

  voicePttBusy = true;
  btnVoicePtt.disabled = true;
  setVoiceUiStatus("loading", "Transcribing & refining prompt (Stage 1)…");

  try {
    const audio = await voiceRecorder.stop();
    if (audio.blob.size < 128) {
      setVoiceUiStatus("error", "Recording was too short. Hold the button or Alt+Space while speaking.");
      return;
    }

    const sttEngine = (cfgVoiceSttEngineSelect.value || "auto") as VoiceSttEngine;
    const cloudFallback = cfgVoiceCloudFallbackCheck.checked;
    const whisperModelPath = cfgVoiceWhisperModelInput.value.trim() || undefined;
    const codeSources = cells
      .filter((c) => c.kind === "code")
      .map((c) => c.view.state.doc.toString());
    const dictionaryTerms = extractNotebookDictionary(
      codeSources,
      Object.keys(sessionRuntimeExports),
    );
    const activePreview = voiceTargetCellRef
      ? voiceTargetCellRef.view.state.doc.toString().slice(0, 400)
      : "";

    const refined = await transcribeAndRefineVoice({
      audio,
      sttEngine,
      cloudFallback,
      whisperModelPath,
      dictionaryTerms,
      hasActiveCell: voiceTargetCellRef !== null,
      activeCellPreview: activePreview,
    });

    voicePttPrompt.value = refined.refinedPrompt;
    setVoiceTarget(refined.target);
    voicePttContextCheck.checked = refined.useContext;
    voicePttPreviewRow.hidden = false;

    const tokParts: string[] = [`STT: ${refined.sttEngineUsed}`];
    if (typeof refined.inputTokens === "number") tokParts.push(`↑ ${refined.inputTokens}`);
    if (typeof refined.outputTokens === "number") tokParts.push(`↓ ${refined.outputTokens} tok`);
    setVoiceUiStatus(
      "ready",
      `Transcript: “${refined.transcript}”`,
      tokParts.join(" · "),
    );
    voicePttPrompt.focus();
    voicePttPrompt.select();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg !== "RECORDING_CANCELLED") {
      setVoiceUiStatus("error", msg);
      if (/sign in to physpy cloud|pro plan|cloud/i.test(msg)) {
        const btnCfg = document.createElement("button");
        btnCfg.type = "button";
        btnCfg.className = "cell-ai-settings-link";
        btnCfg.textContent = "Open Settings →";
        btnCfg.addEventListener("click", () => openSettingsTab("global"));
        voicePttStatusText.append(" ", btnCfg);
      }
    }
  } finally {
    voicePttBusy = false;
    btnVoicePtt.disabled = false;
  }
}

async function runVoiceStage2Generate(): Promise<void> {
  if (voicePttBusy) return;
  const promptText = voicePttPrompt.value.trim();
  if (!promptText) {
    setVoiceUiStatus("error", "Prompt cannot be empty.");
    voicePttPrompt.focus();
    return;
  }

  voicePttBusy = true;
  btnVoiceRun.disabled = true;
  setVoiceUiStatus("loading", "Generating PhysPy code (Stage 2)…");

  try {
    const useContext = voicePttContextCheck.checked;
    const refCell =
      voiceTargetCellRef && cells.includes(voiceTargetCellRef)
        ? voiceTargetCellRef
        : getVoiceActiveCodeCell();

    let contextBefore = "";
    let exportsCtx: Record<string, string> = {};
    let cellSource = "";

    if (useContext) {
      const refIdx = refCell ? cells.indexOf(refCell) : cells.length;
      const limitIdx =
        voiceSelectedTarget === "new_cell" ? refIdx + 1 : Math.max(0, refIdx);
      contextBefore = cells
        .slice(0, limitIdx)
        .filter((c) => c.kind === "code" && c.view.state.doc.toString().trim().length > 0)
        .map(
          (c, i) =>
            `# --- Cell ${i + 1}${c.title ? `: ${c.title}` : ""} ---\n${c.view.state.doc.toString()}`,
        )
        .join("\n\n");
      exportsCtx = { ...sessionRuntimeExports };
      if (voiceSelectedTarget === "current_cell" && refCell) {
        cellSource = refCell.view.state.doc.toString();
      }
    }

    const activeProvider = (currentConfig?.ai_provider || cfgAiProviderSelect.value || "gemini").toLowerCase();
    const extraSystemPrompt = currentConfig?.ai_system_prompt || cfgAiSystemPromptInput.value.trim();

    const res =
      activeProvider === "physpy_cloud" || getCurrentCloudUser() !== null
        ? await callCloudAiAssist({
            prompt: promptText,
            cellSource,
            contextBefore,
            exports: exportsCtx,
            extraSystemPrompt,
          })
        : await backend.aiAssist({
            prompt: promptText,
            cellSource,
            contextBefore,
            exports: exportsCtx,
            workspaceDir: rootDir,
          });

    let targetCell: CellState;
    if (voiceSelectedTarget === "current_cell" && refCell) {
      targetCell = refCell;
    } else {
      const insertAt = refCell ? cells.indexOf(refCell) + 1 : cells.length;
      targetCell = createCellCard({ kind: "code", title: "", source: "" }, insertAt);
    }

    targetCell.view.dispatch({
      changes: {
        from: 0,
        to: targetCell.view.state.doc.length,
        insert: res.code,
      },
    });
    markDirty();
    targetCell.el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    targetCell.view.focus();

    const tokParts: string[] = [];
    if (typeof res.input_tokens === "number") tokParts.push(`↑ ${res.input_tokens}`);
    if (typeof res.output_tokens === "number") tokParts.push(`↓ ${res.output_tokens} tok`);
    setVoiceUiStatus(
      "ready",
      res.explanation || "Code inserted into cell.",
      tokParts.length > 0 ? tokParts.join(" · ") : "",
    );
    voicePttPreviewRow.hidden = true;
  } catch (err) {
    setVoiceUiStatus("error", err instanceof Error ? err.message : String(err));
  } finally {
    voicePttBusy = false;
    btnVoiceRun.disabled = false;
  }
}

btnVoicePtt.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  void startVoicePushToTalk(false);
});

const handleVoicePointerRelease = () => {
  if (voiceRecorder.isRecording) {
    void stopVoicePushToTalkAndRefine();
  }
};
btnVoicePtt.addEventListener("pointerup", handleVoicePointerRelease);
btnVoicePtt.addEventListener("pointercancel", handleVoicePointerRelease);

window.addEventListener("keyup", (e) => {
  if (voiceShortcutHeld && (e.code === "Space" || e.key === "Alt")) {
    void stopVoicePushToTalkAndRefine();
  }
});

window.addEventListener("blur", () => {
  if (voiceRecorder.isRecording) {
    void stopVoicePushToTalkAndRefine();
  }
});

btnVoiceTargetNew.addEventListener("click", () => setVoiceTarget("new_cell"));
btnVoiceTargetCurrent.addEventListener("click", () => setVoiceTarget("current_cell"));
btnVoiceRun.addEventListener("click", () => void runVoiceStage2Generate());
btnVoiceClose.addEventListener("click", () => closeVoicePttBar());
voicePttPrompt.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    void runVoiceStage2Generate();
  } else if (e.key === "Escape") {
    e.preventDefault();
    closeVoicePttBar();
  }
});

window.addEventListener("beforeunload", () => {
  pdfViewer?.saveCurrentPosition();
});

void initializeAppStartup();
