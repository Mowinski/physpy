import type { EditorView } from "@codemirror/view";
import type * as backend from "./backend";
import type { CsvDelimiter, CsvViewMode } from "./csvEditor";
import type { TextViewState } from "./textEditor";

export type CellKind = "code" | "markdown" | "media" | "deps";
export type CellCollapseMode = "expanded" | "output-only" | "collapsed";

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
  btnProofread: HTMLButtonElement;
  aiWrap: HTMLDivElement;
  aiPromptInput: HTMLTextAreaElement;
  aiOpen: boolean;
  outputWrap: HTMLDivElement;
  staleBadgeEl: HTMLSpanElement;
  copyLatexWrap: HTMLSpanElement;
  btnCopyLatex: HTMLButtonElement;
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

export interface SavedCellOutput {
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

export interface NotebookOutputsFile {
  version: 1;
  execCounter: number;
  allExports: Record<string, string>;
  cells: (SavedCellOutput | null)[];
}

export type TabKind = "notebook" | "settings" | "csv" | "latex" | "text" | "image" | "pdf";

export interface NotebookViewState {
  scrollTop: number;
  scrollLeft: number;
  activeCellIdx: number;
  cursorAnchor: number;
  cursorHead: number;
  activeCellMdEditing?: boolean;
}

export interface LatexViewState {
  scrollTop: number;
  scrollLeft: number;
  cursorAnchor: number;
  cursorHead: number;
  pdfScrollTop: number;
  pdfScrollLeft: number;
}

export interface CsvViewState {
  tableScrollTop: number;
  tableScrollLeft: number;
  textScrollTop: number;
  textScrollLeft: number;
  textCursorAnchor: number;
  textCursorHead: number;
  activeRow?: number | null;
  activeCol?: number | null;
}

export interface TabDoc {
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
  notebookViewState?: NotebookViewState;
  latexViewState?: LatexViewState;
  textViewState?: TextViewState;
  csvViewState?: CsvViewState;
  csvMode?: CsvViewMode;
  csvDelimiter?: CsvDelimiter;
  csvHasHeader?: boolean;
}

export interface ParsedCell {
  kind: CellKind;
  title: string;
  source: string;
  venv?: string;
}

export interface MenuAction {
  label?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  children?: MenuAction[];
  run?: () => void | Promise<void>;
}

export interface ScannedExport {
  name: string;
  isConst: boolean;
  occurrences: { cellIndex: number; line: number }[];
}

export type DrawerTab = "variables" | "warnings" | "constants";

export interface NotebookWarning {
  id: string;
  type: string;
  symbol: string;
  message: string;
  locations: { cellIndex: number; line: number }[];
}

export interface PinnedPlotItem {
  id: number;
  b64: string;
  meta?: backend.PlotMeta;
  title: string;
  timeLabel: string;
}
