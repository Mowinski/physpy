import { type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { indentWithTab } from "@codemirror/commands";
import { StreamLanguage, indentUnit } from "@codemirror/language";
import { Compartment, EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { findHighlightField } from "./editor/findHighlight";
import { Decoration, EditorView, keymap, type DecorationSet } from "@codemirror/view";
import { basicSetup } from "codemirror";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import * as backend from "./backend";
import type { LatexViewState } from "./types";
import { SYMBOLS } from "./editor/symbols";
import { parseLatexLog, type LatexLogEntry } from "./latexLogParser";
import {
  formatProofreadTokenSuffix,
  renderProofreadDiffElement,
  requestCloudProofread,
} from "./proofreadDiff";
import {
  extractPdfClickCoordinates,
  pathsMatch,
  scrollToAndHighlightSynctexTarget,
} from "./synctexUtils";
import type { MenuAction } from "./types";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface LatexStreamState {
  inMath: "$" | "$$" | "\\[" | "\\(" | null;
  expectEnvName: boolean;
}

const STRUCTURE_COMMANDS = new Set([
  "documentclass",
  "usepackage",
  "input",
  "include",
  "bibliography",
  "bibliographystyle",
  "addbibresource",
  "part",
  "chapter",
  "section",
  "subsection",
  "subsubsection",
  "paragraph",
  "subparagraph",
  "title",
  "author",
  "date",
  "maketitle",
  "tableofcontents",
  "label",
  "ref",
  "eqref",
  "pageref",
  "cite",
  "parencite",
  "textcite",
  "caption",
  "includegraphics",
  "newcommand",
  "renewcommand",
  "DeclareMathOperator",
]);

const latexStreamLanguage = StreamLanguage.define<LatexStreamState>({
  name: "latex",
  startState(): LatexStreamState {
    return { inMath: null, expectEnvName: false };
  },
  token(stream, state): string | null {
    if (stream.eatSpace()) return null;

    // Comment to end of line
    if (stream.peek() === "%") {
      stream.skipToEnd();
      return "comment";
    }

    // Environment name inside {env} after \begin or \end
    if (state.expectEnvName && stream.peek() === "{") {
      stream.next();
      state.expectEnvName = false;
      stream.eatWhile(/[A-Za-z0-9*_-]/);
      if (stream.peek() === "}") stream.next();
      return "typeName";
    }
    state.expectEnvName = false;

    // Handle $ and $$ math delimiters
    if (stream.match("$$")) {
      if (state.inMath === "$$") {
        state.inMath = null;
      } else if (state.inMath === null) {
        state.inMath = "$$";
      }
      return "keyword";
    }
    if (stream.peek() === "$") {
      stream.next();
      if (state.inMath === "$") {
        state.inMath = null;
      } else if (state.inMath === null) {
        state.inMath = "$";
      }
      return "keyword";
    }

    // Backslash commands
    if (stream.peek() === "\\") {
      stream.next();
      if (stream.match("[")) {
        state.inMath = "\\[";
        return "keyword";
      }
      if (stream.match("]")) {
        if (state.inMath === "\\[") state.inMath = null;
        return "keyword";
      }
      if (stream.match("(")) {
        state.inMath = "\\(";
        return "keyword";
      }
      if (stream.match(")")) {
        if (state.inMath === "\\(") state.inMath = null;
        return "keyword";
      }

      if (stream.eatWhile(/[A-Za-z@]+/)) {
        const cmd = stream.current().slice(1);
        if (cmd === "begin" || cmd === "end") {
          state.expectEnvName = true;
          return "keyword";
        }
        if (STRUCTURE_COMMANDS.has(cmd)) {
          return "keyword";
        }
        return state.inMath ? "atom" : "macroName";
      }
      // Single escaped special char like \{, \}, \%, \&, \\
      stream.next();
      return "operator";
    }

    // Numbers
    if (stream.match(/^\d+(?:\.\d+)?/)) {
      return "number";
    }

    // Brackets and alignment operators
    const ch = stream.next();
    if (ch === "{" || ch === "}" || ch === "[" || ch === "]") {
      return "bracket";
    }
    if (ch === "&" || ch === "~" || ch === "^" || ch === "_") {
      return "operator";
    }

    return state.inMath ? "string" : null;
  },
});

interface LatexSnippetSpec {
  label: string;
  detail: string;
  insert: string;
  cursorOffset?: number;
  type?: string;
}

const LATEX_SNIPPETS: LatexSnippetSpec[] = [
  {
    label: "\\begin{equation}",
    detail: "Numbered equation environment",
    insert: "\\begin{equation}\n\t\n\\end{equation}",
    cursorOffset: 17,
    type: "keyword",
  },
  {
    label: "\\begin{equation*}",
    detail: "Unnumbered equation environment",
    insert: "\\begin{equation*}\n\t\n\\end{equation*}",
    cursorOffset: 18,
    type: "keyword",
  },
  {
    label: "\\begin{align}",
    detail: "Multi-line aligned equations",
    insert: "\\begin{align}\n\t\n\\end{align}",
    cursorOffset: 14,
    type: "keyword",
  },
  {
    label: "\\begin{align*}",
    detail: "Unnumbered aligned equations",
    insert: "\\begin{align*}\n\t\n\\end{align*}",
    cursorOffset: 15,
    type: "keyword",
  },
  {
    label: "\\begin{figure}",
    detail: "Figure with centering, caption & label",
    insert:
      "\\begin{figure}[htbp]\n\t\\centering\n\t\\includegraphics[width=0.8\\textwidth]{}\n\t\\caption{}\n\t\\label{fig:}\n\\end{figure}",
    cursorOffset: 72,
    type: "keyword",
  },
  {
    label: "\\begin{table}",
    detail: "Table with tabular, caption & label",
    insert:
      "\\begin{table}[htbp]\n\t\\centering\n\t\\caption{}\n\t\\label{tab:}\n\t\\begin{tabular}{cc}\n\t\t\\hline\n\t\tA & B \\\\\n\t\t\\hline\n\t\t1 & 2 \\\\\n\t\t\\hline\n\t\\end{tabular}\n\\end{table}",
    cursorOffset: 42,
    type: "keyword",
  },
  {
    label: "\\begin{itemize}",
    detail: "Bulleted list",
    insert: "\\begin{itemize}\n\t\\item \n\\end{itemize}",
    cursorOffset: 23,
    type: "keyword",
  },
  {
    label: "\\begin{enumerate}",
    detail: "Numbered list",
    insert: "\\begin{enumerate}\n\t\\item \n\\end{enumerate}",
    cursorOffset: 25,
    type: "keyword",
  },
  {
    label: "\\begin{bmatrix}",
    detail: "Bracketed matrix [ ... ]",
    insert: "\\begin{bmatrix}\n\ta & b \\\\\n\tc & d\n\\end{bmatrix}",
    cursorOffset: 17,
    type: "keyword",
  },
  {
    label: "\\begin{pmatrix}",
    detail: "Parenthesized matrix ( ... )",
    insert: "\\begin{pmatrix}\n\ta & b \\\\\n\tc & d\n\\end{pmatrix}",
    cursorOffset: 17,
    type: "keyword",
  },
  { label: "\\section{}", detail: "Section heading", insert: "\\section{}", cursorOffset: 9, type: "keyword" },
  { label: "\\subsection{}", detail: "Subsection heading", insert: "\\subsection{}", cursorOffset: 12, type: "keyword" },
  { label: "\\subsubsection{}", detail: "Subsubsection heading", insert: "\\subsubsection{}", cursorOffset: 15, type: "keyword" },
  { label: "\\usepackage{}", detail: "Load LaTeX package", insert: "\\usepackage{}", cursorOffset: 12, type: "keyword" },
  { label: "\\input{}", detail: "Include sub-file .tex", insert: "\\input{}", cursorOffset: 7, type: "keyword" },
  { label: "\\include{}", detail: "Include chapter .tex", insert: "\\include{}", cursorOffset: 9, type: "keyword" },
  { label: "\\includegraphics{}", detail: "Insert image/plot", insert: "\\includegraphics[width=0.8\\textwidth]{}", cursorOffset: 38, type: "keyword" },
  { label: "\\frac{}{}", detail: "Fraction a/b", insert: "\\frac{}{}", cursorOffset: 6, type: "function" },
  { label: "\\sqrt{}", detail: "Square root", insert: "\\sqrt{}", cursorOffset: 6, type: "function" },
  { label: "\\textbf{}", detail: "Bold text", insert: "\\textbf{}", cursorOffset: 8, type: "function" },
  { label: "\\textit{}", detail: "Italic text", insert: "\\textit{}", cursorOffset: 8, type: "function" },
  { label: "\\emph{}", detail: "Emphasized text", insert: "\\emph{}", cursorOffset: 6, type: "function" },
  { label: "\\mathrm{}", detail: "Roman upright math font (units)", insert: "\\mathrm{}", cursorOffset: 8, type: "function" },
  { label: "\\vec{}", detail: "Vector arrow above", insert: "\\vec{}", cursorOffset: 5, type: "function" },
  { label: "\\hat{}", detail: "Hat accent above", insert: "\\hat{}", cursorOffset: 5, type: "function" },
  { label: "\\bar{}", detail: "Bar accent above", insert: "\\bar{}", cursorOffset: 5, type: "function" },
  { label: "\\dot{}", detail: "Time derivative dot", insert: "\\dot{}", cursorOffset: 5, type: "function" },
  { label: "\\ddot{}", detail: "Second time derivative double dot", insert: "\\ddot{}", cursorOffset: 6, type: "function" },
  { label: "\\label{}", detail: "Cross-reference label", insert: "\\label{}", cursorOffset: 7, type: "keyword" },
  { label: "\\ref{}", detail: "Reference to label", insert: "\\ref{}", cursorOffset: 5, type: "keyword" },
  { label: "\\eqref{}", detail: "Equation reference (1)", insert: "\\eqref{}", cursorOffset: 7, type: "keyword" },
  { label: "\\cite{}", detail: "Bibliography citation", insert: "\\cite{}", cursorOffset: 6, type: "keyword" },
  { label: "\\sum_{}^{}", detail: "Summation with limits", insert: "\\sum_{}^{}", cursorOffset: 6, type: "function" },
  { label: "\\int_{}^{}", detail: "Integral with limits", insert: "\\int_{}^{}", cursorOffset: 6, type: "function" },
  { label: "\\left( \\right)", detail: "Auto-sized parentheses", insert: "\\left(  \\right)", cursorOffset: 7, type: "function" },
  { label: "\\left[ \\right]", detail: "Auto-sized brackets", insert: "\\left[  \\right]", cursorOffset: 7, type: "function" },
  { label: "\\partial", detail: "Partial derivative ∂", insert: "\\partial", type: "variable" },
  { label: "\\nabla", detail: "Nabla / del ∇", insert: "\\nabla", type: "variable" },
  { label: "\\infty", detail: "Infinity ∞", insert: "\\infty", type: "variable" },
  { label: "\\pm", detail: "Plus-minus ±", insert: "\\pm", type: "variable" },
  { label: "\\times", detail: "Multiplication ×", insert: "\\times", type: "variable" },
  { label: "\\cdot", detail: "Centered dot ·", insert: "\\cdot", type: "variable" },
  { label: "\\approx", detail: "Approximately equal ≈", insert: "\\approx", type: "variable" },
];

const LATEX_SNIPPET_LABELS = new Set(LATEX_SNIPPETS.map((s) => s.label));

const LATEX_COMPLETIONS: Completion[] = [
  ...LATEX_SNIPPETS.map((s): Completion => ({
    label: s.label,
    detail: s.detail,
    type: s.type ?? "keyword",
    apply: (view: EditorView, _completion: Completion, from: number, to: number) => {
      const cursor = from + (s.cursorOffset ?? s.insert.length);
      view.dispatch({
        changes: { from, to, insert: s.insert },
        selection: { anchor: cursor },
      });
    },
  })),
  ...Object.entries(SYMBOLS)
    .filter(([name]) => !LATEX_SNIPPET_LABELS.has(`\\${name}`))
    .map(([name, char]): Completion => ({
      label: `\\${name}`,
      detail: char,
      type: "variable",
    })),
];

function latexCompletionSource(ctx: CompletionContext): CompletionResult | null {
  const word = ctx.matchBefore(/\\[A-Za-z{]*$/);
  if (!word) return null;
  return {
    from: word.from,
    options: LATEX_COMPLETIONS,
    validFor: /^\\[A-Za-z]*$/,
  };
}

export type LatexEngine = "pdflatex" | "xelatex" | "lualatex" | "latexmk";

export interface LatexEditorOptions {
  container: HTMLElement;
  getWorkspaceDir: () => string | null;
  onChange: () => void;
  onSave: () => Promise<void> | void;
  onBlur?: () => void;
  setStatus: (msg: string) => void;
  onOpenTexLocation?: (texFile: string, line: number, column?: number) => void | Promise<void>;
  openContextMenu?: (x: number, y: number, items: MenuAction[]) => void;
  getExtraSystemPrompt?: () => string;
}

const setSynctexHighlightLine = StateEffect.define<number | null>();

const synctexHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setSynctexHighlightLine)) {
        const lineNum = eff.value;
        if (lineNum === null || lineNum < 1 || lineNum > tr.state.doc.lines) {
          return Decoration.none;
        }
        const line = tr.state.doc.line(lineNum);
        return Decoration.set([
          Decoration.line({ class: "cm-synctex-highlight" }).range(line.from),
        ]);
      }
    }
    return tr.docChanged ? decos.map(tr.changes) : decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});

interface StoredLatexConfig {
  buildOnSave: boolean;
  targetFile: string;
  outputName: string;
  engine: LatexEngine;
  showPdf: boolean;
  wordWrap: boolean;
  spellcheck?: boolean;
}

const LATEX_CFG_STORAGE_KEY = "physpy_latex_build_config_v1";

export class LatexEditorController {
  private readonly root: HTMLElement;
  private readonly opts: LatexEditorOptions;
  private readonly indentCompartment = new Compartment();
  private readonly wrapCompartment = new Compartment();
  private readonly spellcheckCompartment = new Compartment();

  private readonly buildOnSaveCheck: HTMLInputElement;
  private readonly btnConfig: HTMLButtonElement;
  private readonly configDialog: HTMLDialogElement;
  private readonly targetInput: HTMLInputElement;
  private readonly outputNameInput: HTMLInputElement;
  private readonly btnBrowseTarget: HTMLButtonElement;
  private readonly btnUseCurrent: HTMLButtonElement;
  private readonly btnClearTarget: HTMLButtonElement;
  private readonly btnConfigSave: HTMLButtonElement;
  private readonly btnConfigCancel: HTMLButtonElement;
  private readonly btnConfigClose: HTMLButtonElement;
  private readonly engineSelect: HTMLSelectElement;
  private readonly btnBuild: HTMLButtonElement;
  private readonly btnClean: HTMLButtonElement;
  private readonly btnToggleWrap: HTMLButtonElement;
  private readonly btnToggleSpellcheck: HTMLButtonElement;
  private readonly btnJumpToPdf: HTMLButtonElement;
  private readonly btnTogglePdf: HTMLButtonElement;
  private readonly btnToggleLog: HTMLButtonElement;
  private readonly btnProofread: HTMLButtonElement;
  private readonly btnSave: HTMLButtonElement;
  private readonly buildBadgeEl: HTMLSpanElement;
  private readonly proofreadWrap: HTMLDivElement;
  private readonly proofreadStatusBar: HTMLDivElement;
  private readonly proofreadProposal: HTMLDivElement;
  private readonly proofreadExplanation: HTMLSpanElement;
  private readonly proofreadDiffHost: HTMLDivElement;
  private readonly btnProofreadAccept: HTMLButtonElement;
  private readonly btnProofreadReject: HTMLButtonElement;
  private pendingProofread: { from: number; to: number; text: string } | null = null;
  private wordWrapEnabled = true;
  private spellcheckEnabled = true;

  private readonly editorHost: HTMLDivElement;
  private readonly editorView: EditorView;
  private readonly pdfPane: HTMLDivElement;
  private readonly pdfHeaderLabel: HTMLSpanElement;
  private readonly pdfZoomLabel: HTMLButtonElement;
  private readonly pdfScrollEl: HTMLDivElement;
  private readonly pdfEmptyEl: HTMLDivElement;
  private readonly logDrawer: HTMLDivElement;
  private readonly logSummaryEl: HTMLSpanElement;
  private readonly btnLogViewMode: HTMLButtonElement;
  private readonly logTableWrap: HTMLDivElement;
  private readonly logPre: HTMLPreElement;
  private showRawLog = false;

  private currentFilePath: string | null = null;
  private suppressChange = false;
  private isBuilding = false;
  private pdfScale = 1.15;
  private lastPdfBytes: Uint8Array | null = null;
  private lastPdfLabel = "";
  private lastRenderedTarget = "";
  private pdfRenderSeq = 0;
  private synctexHighlightTimer: number | undefined;
  private restoreSeq = 0;
  private pendingPdfScroll: { top: number; left: number } | null = null;

  constructor(opts: LatexEditorOptions) {
    this.opts = opts;
    this.root = opts.container;
    this.root.innerHTML = "";
    this.root.className = "latex-editor-root";

    const savedCfg = this.loadStoredConfig();
    this.wordWrapEnabled = savedCfg.wordWrap !== false;
    this.spellcheckEnabled = savedCfg.spellcheck !== false;

    const toolbar = document.createElement("div");
    toolbar.className = "csv-toolbar latex-toolbar";

    const buildOnSaveLabel = document.createElement("label");
    buildOnSaveLabel.className = "csv-toolbar-checkbox";
    buildOnSaveLabel.title = "Automatically compile the target .tex file every time you save (Cmd+S)";
    this.buildOnSaveCheck = document.createElement("input");
    this.buildOnSaveCheck.type = "checkbox";
    this.buildOnSaveCheck.checked = savedCfg.buildOnSave;
    const bosSpan = document.createElement("span");
    bosSpan.textContent = "Rebuild on Save";
    buildOnSaveLabel.append(this.buildOnSaveCheck, bosSpan);

    this.btnConfig = document.createElement("button");
    this.btnConfig.type = "button";
    this.btnConfig.className = "latex-small-btn";
    this.btnConfig.title = "Configure target .tex file and output PDF name";

    this.configDialog = document.createElement("dialog");
    this.configDialog.className = "matrix-modal latex-config-modal";

    const modalHeader = document.createElement("div");
    modalHeader.className = "matrix-modal-header";
    const modalTitle = document.createElement("div");
    modalTitle.className = "matrix-modal-title";
    modalTitle.textContent = "⚙️ LaTeX Build Configuration";
    this.btnConfigClose = document.createElement("button");
    this.btnConfigClose.type = "button";
    this.btnConfigClose.className = "latex-small-btn";
    this.btnConfigClose.textContent = "✕";
    this.btnConfigClose.title = "Close";
    modalHeader.append(modalTitle, this.btnConfigClose);

    const modalBody = document.createElement("div");
    modalBody.className = "latex-config-body";

    const targetField = document.createElement("div");
    targetField.className = "latex-config-field";
    const targetLabel = document.createElement("label");
    targetLabel.className = "latex-config-label";
    targetLabel.textContent = "Target .tex file";
    const targetHint = document.createElement("div");
    targetHint.className = "latex-config-hint";
    targetHint.textContent =
      "Which .tex file to compile. Leave empty to compile the currently open .tex file.";
    const targetRow = document.createElement("div");
    targetRow.className = "latex-config-row";
    this.targetInput = document.createElement("input");
    this.targetInput.type = "text";
    this.targetInput.className = "latex-target-input latex-config-input";
    this.targetInput.placeholder = "Current file (or e.g. main.tex)";
    this.targetInput.value = savedCfg.targetFile;
    this.targetInput.spellcheck = false;

    this.btnUseCurrent = document.createElement("button");
    this.btnUseCurrent.type = "button";
    this.btnUseCurrent.className = "latex-small-btn";
    this.btnUseCurrent.textContent = "📌 Pin Current";
    this.btnUseCurrent.title = "Set the currently open .tex file as the fixed build target";

    this.btnBrowseTarget = document.createElement("button");
    this.btnBrowseTarget.type = "button";
    this.btnBrowseTarget.className = "latex-small-btn";
    this.btnBrowseTarget.textContent = "📂 Browse…";
    this.btnBrowseTarget.title = "Choose which .tex file is compiled on every save";

    this.btnClearTarget = document.createElement("button");
    this.btnClearTarget.type = "button";
    this.btnClearTarget.className = "latex-small-btn";
    this.btnClearTarget.textContent = "Reset";
    this.btnClearTarget.title = "Use the currently open .tex file";

    targetRow.append(
      this.targetInput,
      this.btnUseCurrent,
      this.btnBrowseTarget,
      this.btnClearTarget,
    );
    targetField.append(targetLabel, targetHint, targetRow);

    const outputField = document.createElement("div");
    outputField.className = "latex-config-field";
    const outputLabel = document.createElement("label");
    outputLabel.className = "latex-config-label";
    outputLabel.textContent = "Output PDF name";
    const outputHint = document.createElement("div");
    outputHint.className = "latex-config-hint";
    outputHint.textContent =
      "Optional output filename (without .pdf). Leave empty to use the target file's name.";
    this.outputNameInput = document.createElement("input");
    this.outputNameInput.type = "text";
    this.outputNameInput.className = "latex-target-input latex-config-input";
    this.outputNameInput.placeholder = "Same as target (e.g. report)";
    this.outputNameInput.value = savedCfg.outputName;
    this.outputNameInput.spellcheck = false;
    outputField.append(outputLabel, outputHint, this.outputNameInput);

    modalBody.append(targetField, outputField);

    const modalActions = document.createElement("div");
    modalActions.className = "matrix-modal-actions";
    this.btnConfigCancel = document.createElement("button");
    this.btnConfigCancel.type = "button";
    this.btnConfigCancel.textContent = "Cancel";
    this.btnConfigSave = document.createElement("button");
    this.btnConfigSave.type = "button";
    this.btnConfigSave.className = "primary";
    this.btnConfigSave.textContent = "Save";
    modalActions.append(this.btnConfigCancel, this.btnConfigSave);

    this.configDialog.append(modalHeader, modalBody, modalActions);
    this.updateConfigButtonLabel();

    const engineGroup = document.createElement("label");
    engineGroup.className = "csv-toolbar-field";
    engineGroup.textContent = "Engine:";
    this.engineSelect = document.createElement("select");
    this.engineSelect.className = "csv-select";
    this.engineSelect.innerHTML = `
      <option value="pdflatex">pdflatex</option>
      <option value="xelatex">xelatex</option>
      <option value="lualatex">lualatex</option>
      <option value="latexmk">latexmk -pdf</option>
    `;
    this.engineSelect.value = savedCfg.engine;
    engineGroup.append(this.engineSelect);

    this.btnBuild = document.createElement("button");
    this.btnBuild.type = "button";
    this.btnBuild.className = "primary";
    this.btnBuild.textContent = "▶ Build PDF";
    this.btnBuild.title = "Save and compile the target .tex file now (Cmd+Enter)";

    this.btnClean = document.createElement("button");
    this.btnClean.type = "button";
    this.btnClean.className = "latex-small-btn";
    this.btnClean.textContent = "🧹 Clean";
    this.btnClean.title =
      "Remove LaTeX auxiliary/cache files (.aux, .fdb_latexmk, .bbl, *-SAVE-ERROR) without deleting PDF or sources";

    this.buildBadgeEl = document.createElement("span");
    this.buildBadgeEl.className = "latex-build-badge";
    this.buildBadgeEl.hidden = true;

    const spacer = document.createElement("div");
    spacer.className = "csv-toolbar-spacer";

    this.wordWrapEnabled = savedCfg.wordWrap;
    this.btnToggleWrap = document.createElement("button");
    this.btnToggleWrap.type = "button";
    this.btnToggleWrap.className = `latex-small-btn${this.wordWrapEnabled ? " is-active" : ""}`;
    this.btnToggleWrap.textContent = "↩ Wrap";
    this.btnToggleWrap.title = "Toggle line wrapping so long paragraphs fit inside the editor window";

    this.btnToggleSpellcheck = document.createElement("button");
    this.btnToggleSpellcheck.type = "button";
    this.btnToggleSpellcheck.className = `latex-small-btn${this.spellcheckEnabled ? " is-active" : ""}`;
    this.btnToggleSpellcheck.textContent = "🔤 Spell";
    this.btnToggleSpellcheck.title = "Włącz/wyłącz sprawdzanie pisowni na żywo (lokalny słownik systemu)";

    this.btnTogglePdf = document.createElement("button");
    this.btnTogglePdf.type = "button";
    this.btnTogglePdf.className = `latex-small-btn${savedCfg.showPdf ? " is-active" : ""}`;
    this.btnTogglePdf.textContent = "📄 PDF Preview";
    this.btnTogglePdf.title = "Toggle live PDF preview pane";

    this.btnJumpToPdf = document.createElement("button");
    this.btnJumpToPdf.type = "button";
    this.btnJumpToPdf.className = "latex-small-btn";
    this.btnJumpToPdf.textContent = "↗ Jump to PDF";
    this.btnJumpToPdf.title = "Jump from cursor line to PDF (SyncTeX Forward Search, Cmd+Shift+J)";

    this.btnToggleLog = document.createElement("button");
    this.btnToggleLog.type = "button";
    this.btnToggleLog.className = "latex-small-btn";
    this.btnToggleLog.textContent = "📋 Log";
    this.btnToggleLog.title = "Toggle LaTeX compiler output log";

    this.btnProofread = document.createElement("button");
    this.btnProofread.type = "button";
    this.btnProofread.className = "latex-small-btn";
    this.btnProofread.textContent = "✨ Pisownia i styl";
    this.btnProofread.title = "Sprawdź pisownię i styl (AI) — plan Pro";

    this.btnSave = document.createElement("button");
    this.btnSave.type = "button";
    this.btnSave.textContent = "💾 Save";
    this.btnSave.title = "Save file (Cmd+S)";

    toolbar.append(
      buildOnSaveLabel,
      this.btnConfig,
      engineGroup,
      this.btnBuild,
      this.btnClean,
      this.buildBadgeEl,
      spacer,
      this.btnToggleWrap,
      this.btnToggleSpellcheck,
      this.btnJumpToPdf,
      this.btnTogglePdf,
      this.btnToggleLog,
      this.btnProofread,
      this.btnSave,
    );

    this.proofreadWrap = document.createElement("div");
    this.proofreadWrap.className = "cell-ai-wrap latex-proofread-wrap";
    this.proofreadWrap.hidden = true;

    this.proofreadStatusBar = document.createElement("div");
    this.proofreadStatusBar.className = "cell-ai-status";
    this.proofreadStatusBar.hidden = true;

    this.proofreadProposal = document.createElement("div");
    this.proofreadProposal.className = "cell-ai-proposal";
    this.proofreadProposal.hidden = true;

    const proofreadHeader = document.createElement("div");
    proofreadHeader.className = "cell-ai-proposal-header";

    this.proofreadExplanation = document.createElement("span");
    this.proofreadExplanation.className = "cell-ai-explanation";

    const proofreadActions = document.createElement("div");
    proofreadActions.className = "cell-ai-proposal-actions";

    this.btnProofreadAccept = document.createElement("button");
    this.btnProofreadAccept.type = "button";
    this.btnProofreadAccept.className = "cell-btn run";
    this.btnProofreadAccept.textContent = "✓ Akceptuj";

    this.btnProofreadReject = document.createElement("button");
    this.btnProofreadReject.type = "button";
    this.btnProofreadReject.className = "cell-btn";
    this.btnProofreadReject.textContent = "✕ Odrzuć";

    proofreadActions.append(this.btnProofreadAccept, this.btnProofreadReject);
    proofreadHeader.append(this.proofreadExplanation, proofreadActions);

    this.proofreadDiffHost = document.createElement("div");
    this.proofreadDiffHost.className = "proofread-diff-host";

    this.proofreadProposal.append(proofreadHeader, this.proofreadDiffHost);
    this.proofreadWrap.append(this.proofreadStatusBar, this.proofreadProposal);

    const splitWrap = document.createElement("div");
    splitWrap.className = "latex-split-wrap";

    this.editorHost = document.createElement("div");
    this.editorHost.className = "latex-editor-pane";

    this.pdfPane = document.createElement("div");
    this.pdfPane.className = "latex-pdf-pane";
    this.pdfPane.hidden = !savedCfg.showPdf;

    const pdfHeader = document.createElement("div");
    pdfHeader.className = "latex-pdf-header";
    this.pdfHeaderLabel = document.createElement("span");
    this.pdfHeaderLabel.textContent = "PDF Preview";

    const zoomGroup = document.createElement("div");
    zoomGroup.className = "latex-pdf-zoom-group";
    const btnZoomOut = document.createElement("button");
    btnZoomOut.type = "button";
    btnZoomOut.className = "latex-pdf-zoom-btn";
    btnZoomOut.textContent = "−";
    btnZoomOut.title = "Zoom out";
    btnZoomOut.addEventListener("click", () => {
      this.setPdfZoom(Math.max(0.5, Math.round((this.pdfScale - 0.15) * 100) / 100));
    });

    this.pdfZoomLabel = document.createElement("button");
    this.pdfZoomLabel.type = "button";
    this.pdfZoomLabel.className = "latex-pdf-zoom-btn";
    this.pdfZoomLabel.textContent = "100%";
    this.pdfZoomLabel.title = "Reset zoom";
    this.pdfZoomLabel.addEventListener("click", () => {
      this.setPdfZoom(1.15);
    });

    const btnZoomIn = document.createElement("button");
    btnZoomIn.type = "button";
    btnZoomIn.className = "latex-pdf-zoom-btn";
    btnZoomIn.textContent = "+";
    btnZoomIn.title = "Zoom in";
    btnZoomIn.addEventListener("click", () => {
      this.setPdfZoom(Math.min(3.0, Math.round((this.pdfScale + 0.15) * 100) / 100));
    });

    zoomGroup.append(btnZoomOut, this.pdfZoomLabel, btnZoomIn);
    pdfHeader.append(this.pdfHeaderLabel, zoomGroup);

    this.pdfScrollEl = document.createElement("div");
    this.pdfScrollEl.className = "latex-pdf-scroll";
    this.pdfScrollEl.hidden = true;

    this.pdfEmptyEl = document.createElement("div");
    this.pdfEmptyEl.className = "latex-pdf-empty";
    this.pdfEmptyEl.textContent =
      "Save (⌘S) or click ▶ Build PDF to compile the target .tex file and preview the PDF here.";

    this.pdfPane.append(pdfHeader, this.pdfScrollEl, this.pdfEmptyEl);
    splitWrap.append(this.editorHost, this.pdfPane);

    this.logDrawer = document.createElement("div");
    this.logDrawer.className = "latex-log-drawer";
    this.logDrawer.hidden = true;

    const logHeader = document.createElement("div");
    logHeader.className = "latex-log-header";
    const logTitleGroup = document.createElement("div");
    logTitleGroup.className = "latex-log-title-group";
    const logTitle = document.createElement("span");
    logTitle.textContent = "LaTeX Build Log";
    this.logSummaryEl = document.createElement("span");
    this.logSummaryEl.className = "latex-log-summary";
    logTitleGroup.append(logTitle, this.logSummaryEl);

    const logActions = document.createElement("div");
    logActions.className = "latex-log-actions";
    this.btnLogViewMode = document.createElement("button");
    this.btnLogViewMode.type = "button";
    this.btnLogViewMode.className = "latex-small-btn";
    this.btnLogViewMode.textContent = "Raw Log";
    this.btnLogViewMode.title = "Switch between parsed error table and raw compiler log";
    this.btnLogViewMode.addEventListener("click", () => {
      this.showRawLog = !this.showRawLog;
      this.syncLogViewMode();
    });

    const btnCloseLog = document.createElement("button");
    btnCloseLog.type = "button";
    btnCloseLog.className = "sidebar-icon-btn";
    btnCloseLog.textContent = "✕";
    btnCloseLog.addEventListener("click", () => {
      this.logDrawer.hidden = true;
      this.btnToggleLog.classList.remove("is-active");
    });
    logActions.append(this.btnLogViewMode, btnCloseLog);
    logHeader.append(logTitleGroup, logActions);

    this.logTableWrap = document.createElement("div");
    this.logTableWrap.className = "latex-log-table-wrap";
    const emptyLogMsg = document.createElement("div");
    emptyLogMsg.className = "latex-log-empty";
    emptyLogMsg.textContent = "No build log yet.";
    this.logTableWrap.append(emptyLogMsg);

    this.logPre = document.createElement("pre");
    this.logPre.className = "latex-log-pre";
    this.logPre.textContent = "No build log yet.";
    this.logPre.hidden = true;
    this.logDrawer.append(logHeader, this.logTableWrap, this.logPre);

    this.root.append(toolbar, this.proofreadWrap, splitWrap, this.logDrawer, this.configDialog);

    const extensions: Extension[] = [
      keymap.of([
        {
          key: "Mod-s",
          run: () => {
            void this.opts.onSave();
            return true;
          },
          preventDefault: true,
        },
        {
          key: "Mod-Enter",
          run: () => {
            void this.saveAndBuildNow();
            return true;
          },
          preventDefault: true,
        },
        {
          key: "Shift-Enter",
          run: () => {
            void this.saveAndBuildNow();
            return true;
          },
          preventDefault: true,
        },
        {
          key: "Mod-Shift-j",
          run: () => {
            void this.jumpToPdfFromCursor();
            return true;
          },
          preventDefault: true,
        },
      ]),
      basicSetup,
      keymap.of([indentWithTab]),
      this.indentCompartment.of([indentUnit.of("  "), EditorState.tabSize.of(2)]),
      this.wrapCompartment.of(this.wordWrapEnabled ? [EditorView.lineWrapping] : []),
      this.spellcheckCompartment.of(this.buildSpellcheckExtension()),
      latexStreamLanguage,
      EditorState.languageData.of(() => [{ autocomplete: latexCompletionSource }]),
      findHighlightField,
      synctexHighlightField,
      oneDark,
      EditorView.domEventHandlers({
        blur: () => {
          this.opts.onBlur?.();
          return false;
        },
        contextmenu: (e) => {
          if (!this.opts.openContextMenu) return false;
          e.preventDefault();
          e.stopPropagation();
          this.opts.openContextMenu(e.clientX, e.clientY, [
            {
              label: "✨ Sprawdź pisownię i styl (AI)",
              run: () => void this.runProofread(),
            },
          ]);
          return true;
        },
      }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !this.suppressChange) {
          this.opts.onChange();
        }
      }),
    ];

    this.editorView = new EditorView({
      parent: this.editorHost,
      state: EditorState.create({ doc: "", extensions }),
    });

    this.bindEvents();
  }

  getEditorView(): EditorView {
    return this.editorView;
  }

  private bindEvents(): void {
    this.buildOnSaveCheck.addEventListener("change", () => {
      this.saveStoredConfig();
    });

    this.engineSelect.addEventListener("change", () => {
      this.saveStoredConfig();
    });

    let prevTarget = "";
    let prevOutput = "";
    const openConfigModal = () => {
      prevTarget = this.targetInput.value;
      prevOutput = this.outputNameInput.value;
      this.configDialog.showModal();
      this.targetInput.focus();
    };
    const cancelConfigModal = () => {
      this.targetInput.value = prevTarget;
      this.outputNameInput.value = prevOutput;
      if (this.configDialog.open) {
        this.configDialog.close();
      }
    };
    const saveConfigModal = () => {
      const nextTarget = this.targetInput.value.trim();
      const nextOutput = this.outputNameInput.value.trim();
      this.targetInput.value = nextTarget;
      this.outputNameInput.value = nextOutput;
      this.saveStoredConfig();
      this.updateConfigButtonLabel();
      if (this.configDialog.open) {
        this.configDialog.close();
      }
      if (nextTarget !== prevTarget.trim() || nextOutput !== prevOutput.trim()) {
        void this.tryLoadExistingPdfPreview();
      }
      const summary = nextOutput
        ? `${nextTarget || "current .tex"} → ${this.normalizePdfName(nextOutput)}`
        : nextTarget || "current .tex";
      this.opts.setStatus(`LaTeX build config saved: ${summary}`);
    };

    this.btnConfig.addEventListener("click", openConfigModal);
    this.btnConfigCancel.addEventListener("click", cancelConfigModal);
    this.btnConfigClose.addEventListener("click", cancelConfigModal);
    this.configDialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      cancelConfigModal();
    });
    this.btnConfigSave.addEventListener("click", saveConfigModal);
    for (const input of [this.targetInput, this.outputNameInput]) {
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          saveConfigModal();
        }
      });
    }

    this.btnClearTarget.addEventListener("click", () => {
      this.targetInput.value = "";
    });

    this.btnUseCurrent.addEventListener("click", async () => {
      if (!this.currentFilePath) return;
      const ws = this.opts.getWorkspaceDir();
      if (ws && backend.inTauri) {
        try {
          const rel = await backend.computeRelativePath(ws, this.currentFilePath);
          this.targetInput.value = rel;
        } catch {
          this.targetInput.value = this.currentFilePath;
        }
      } else {
        this.targetInput.value = this.currentFilePath;
      }
    });

    this.btnBrowseTarget.addEventListener("click", async () => {
      if (!backend.inTauri) return;
      const picked = await backend.pickLatexTargetFile(
        this.opts.getWorkspaceDir() ?? this.currentFilePath,
      );
      if (!picked) return;
      const ws = this.opts.getWorkspaceDir();
      if (ws) {
        try {
          const rel = await backend.computeRelativePath(ws, picked);
          this.targetInput.value = rel.startsWith("..") ? picked : rel;
        } catch {
          this.targetInput.value = picked;
        }
      } else {
        this.targetInput.value = picked;
      }
    });

    this.btnBuild.addEventListener("click", () => {
      void this.saveAndBuildNow();
    });

    this.btnClean.addEventListener("click", () => {
      void this.cleanAuxFiles();
    });

    this.btnToggleWrap.addEventListener("click", () => {
      this.wordWrapEnabled = !this.wordWrapEnabled;
      this.btnToggleWrap.classList.toggle("is-active", this.wordWrapEnabled);
      this.editorView.dispatch({
        effects: this.wrapCompartment.reconfigure(
          this.wordWrapEnabled ? [EditorView.lineWrapping] : [],
        ),
      });
      this.saveStoredConfig();
    });

    this.btnToggleSpellcheck.addEventListener("click", () => {
      this.spellcheckEnabled = !this.spellcheckEnabled;
      this.btnToggleSpellcheck.classList.toggle("is-active", this.spellcheckEnabled);
      this.editorView.dispatch({
        effects: this.spellcheckCompartment.reconfigure(this.buildSpellcheckExtension()),
      });
      this.saveStoredConfig();
    });

    this.btnTogglePdf.addEventListener("click", () => {
      this.pdfPane.hidden = !this.pdfPane.hidden;
      this.btnTogglePdf.classList.toggle("is-active", !this.pdfPane.hidden);
      this.saveStoredConfig();
    });

    this.btnJumpToPdf.addEventListener("click", () => {
      void this.jumpToPdfFromCursor();
    });

    this.pdfScrollEl.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        void this.handlePdfSynctexClick(e);
      }
    });
    this.pdfScrollEl.addEventListener("dblclick", (e) => {
      e.preventDefault();
      void this.handlePdfSynctexClick(e);
    });

    this.btnToggleLog.addEventListener("click", () => {
      this.logDrawer.hidden = !this.logDrawer.hidden;
      this.btnToggleLog.classList.toggle("is-active", !this.logDrawer.hidden);
    });

    this.btnProofread.addEventListener("click", () => {
      void this.runProofread();
    });

    this.btnProofreadAccept.addEventListener("click", () => {
      if (!this.pendingProofread) return;
      const { from, to, text } = this.pendingProofread;
      this.editorView.dispatch({
        changes: { from, to, insert: text },
      });
      this.pendingProofread = null;
      this.proofreadWrap.hidden = true;
      this.editorView.focus();
    });

    this.btnProofreadReject.addEventListener("click", () => {
      this.pendingProofread = null;
      this.proofreadWrap.hidden = true;
      this.editorView.focus();
    });

    this.btnSave.addEventListener("click", () => {
      void this.opts.onSave();
    });
  }

  private loadStoredConfig(): StoredLatexConfig {
    try {
      const raw = localStorage.getItem(LATEX_CFG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          buildOnSave: parsed.buildOnSave !== false,
          targetFile: typeof parsed.targetFile === "string" ? parsed.targetFile : "",
          outputName: typeof parsed.outputName === "string" ? parsed.outputName : "",
          engine:
            parsed.engine === "xelatex" ||
            parsed.engine === "lualatex" ||
            parsed.engine === "latexmk"
              ? parsed.engine
              : "pdflatex",
          showPdf: parsed.showPdf !== false,
          wordWrap: parsed.wordWrap !== false,
          spellcheck: parsed.spellcheck !== false,
        };
      }
    } catch {
      // Ignore storage errors
    }
    return {
      buildOnSave: true,
      targetFile: "",
      outputName: "",
      engine: "pdflatex",
      showPdf: true,
      wordWrap: true,
      spellcheck: true,
    };
  }

  private buildSpellcheckExtension(): Extension {
    return EditorView.contentAttributes.of(
      this.spellcheckEnabled
        ? { spellcheck: "true", autocorrect: "on", autocapitalize: "sentences" }
        : { spellcheck: "false", autocorrect: "off", autocapitalize: "off" },
    );
  }

  private saveStoredConfig(): void {
    try {
      const cfg: StoredLatexConfig = {
        buildOnSave: this.buildOnSaveCheck.checked,
        targetFile: this.targetInput.value.trim(),
        outputName: this.outputNameInput.value.trim(),
        engine: (this.engineSelect.value as LatexEngine) || "pdflatex",
        showPdf: !this.pdfPane.hidden,
        wordWrap: this.wordWrapEnabled,
        spellcheck: this.spellcheckEnabled,
      };
      localStorage.setItem(LATEX_CFG_STORAGE_KEY, JSON.stringify(cfg));
    } catch {
      // Ignore storage errors
    }
  }

  private normalizePdfName(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    return /\.pdf$/i.test(trimmed) ? trimmed : `${trimmed}.pdf`;
  }

  private updateConfigButtonLabel(): void {
    const target = this.targetInput.value.trim();
    const output = this.outputNameInput.value.trim();
    const targetLabel = target ? target.split(/[\\/]/).pop() || target : "Current .tex";
    const outputLabel = output ? ` → ${this.normalizePdfName(output)}` : "";
    this.btnConfig.textContent = `⚙️ ${targetLabel}${outputLabel}`;
  }

  public getViewState(): LatexViewState {
    const sel = this.editorView.state.selection.main;
    return {
      scrollTop: this.editorView.scrollDOM.scrollTop,
      scrollLeft: this.editorView.scrollDOM.scrollLeft,
      cursorAnchor: sel.anchor,
      cursorHead: sel.head,
      pdfScrollTop: this.pdfScrollEl.scrollTop,
      pdfScrollLeft: this.pdfScrollEl.scrollLeft,
    };
  }

  public load(
    content: string,
    opts: { path: string | null; dirty: boolean; viewState?: LatexViewState },
  ): void {
    const seq = ++this.restoreSeq;
    const prevTarget = this.resolveTargetPath(this.currentFilePath) ?? "";
    this.currentFilePath = opts.path;
    const vs = opts.viewState;
    const anchor = vs ? Math.max(0, Math.min(content.length, vs.cursorAnchor)) : 0;
    const head = vs ? Math.max(0, Math.min(content.length, vs.cursorHead)) : 0;
    this.suppressChange = true;
    this.editorView.dispatch({
      changes: { from: 0, to: this.editorView.state.doc.length, insert: content },
      selection: { anchor, head },
    });
    this.suppressChange = false;
    this.markSaved(!opts.dirty);

    const applyEditorScroll = () => {
      if (this.restoreSeq !== seq) return;
      this.editorView.scrollDOM.scrollTop = vs ? vs.scrollTop : 0;
      this.editorView.scrollDOM.scrollLeft = vs ? vs.scrollLeft : 0;
    };
    applyEditorScroll();
    this.editorView.requestMeasure({ read() {}, write: applyEditorScroll });
    requestAnimationFrame(applyEditorScroll);

    this.pendingPdfScroll = vs ? { top: vs.pdfScrollTop, left: vs.pdfScrollLeft } : null;

    const nextTarget = this.resolveTargetPath(this.currentFilePath) ?? "";
    // Load existing compiled PDF preview if target changed or no PDF rendered yet
    if (nextTarget !== prevTarget || !this.lastPdfBytes) {
      void this.tryLoadExistingPdfPreview();
    } else if (vs) {
      const pdfTop = vs.pdfScrollTop;
      const pdfLeft = vs.pdfScrollLeft;
      const applyPdfScroll = () => {
        if (this.restoreSeq !== seq) return;
        this.pdfScrollEl.scrollTop = pdfTop;
        this.pdfScrollEl.scrollLeft = pdfLeft;
      };
      applyPdfScroll();
      requestAnimationFrame(applyPdfScroll);
      this.pendingPdfScroll = null;
    }
  }

  public serialize(): string {
    return this.editorView.state.doc.toString();
  }

  public focus(preventScroll = false): void {
    if (preventScroll) {
      this.editorView.contentDOM.focus({ preventScroll: true });
    } else {
      this.editorView.focus();
    }
  }

  public scrollToOffset(offset: number): void {
    this.restoreSeq++;
    const safePos = Math.max(0, Math.min(this.editorView.state.doc.length, offset));
    this.editorView.dispatch({
      selection: { anchor: safePos },
      scrollIntoView: true,
    });
    this.editorView.focus();
  }

  public markSaved(saved = true): void {
    this.btnSave.textContent = saved ? "💾 Saved" : "💾 Save*";
  }

  public shouldBuildOnSave(): boolean {
    return this.buildOnSaveCheck.checked;
  }

  public resolveTargetPath(fallbackPath?: string | null): string | null {
    const customTarget = this.targetInput.value.trim();
    if (customTarget) {
      return customTarget;
    }
    return fallbackPath ?? this.currentFilePath;
  }

  private resolveBaseDir(fallbackFilePath?: string | null): string | null {
    const filePath = fallbackFilePath ?? this.currentFilePath;
    return (
      this.opts.getWorkspaceDir() ??
      (filePath ? filePath.replace(/[\\/][^\\/]+$/, "") : null)
    );
  }

  private resolveOutputPdfPath(target: string): string {
    const output = this.outputNameInput.value.trim();
    if (!output) {
      return target.replace(/\.tex$/i, ".pdf");
    }
    const pdfName = this.normalizePdfName(output);
    const sepIdx = Math.max(target.lastIndexOf("/"), target.lastIndexOf("\\"));
    return sepIdx >= 0 ? `${target.slice(0, sepIdx + 1)}${pdfName}` : pdfName;
  }

  private async tryLoadExistingPdfPreview(): Promise<void> {
    if (!backend.inTauri) return;
    const target = this.resolveTargetPath(this.currentFilePath);
    if (!target || !/\.tex$/i.test(target)) return;
    const pdfCandidate = this.resolveOutputPdfPath(target);
    const baseDir = this.resolveBaseDir();
    try {
      const bytes = await backend.readBinaryFile(pdfCandidate, baseDir);
      this.showPdfBytes(bytes, pdfCandidate.split(/[\\/]/).pop() || "output.pdf");
    } catch {
      // PDF does not exist yet
    }
  }

  private setPdfZoom(nextScale: number): void {
    this.pdfScale = nextScale;
    const pct = Math.round((this.pdfScale / 1.15) * 100);
    this.pdfZoomLabel.textContent = `${pct}%`;
    if (this.lastPdfBytes) {
      void this.renderPdfDocument(this.lastPdfBytes, this.lastPdfLabel, true);
    }
  }

  private showPdfBytes(bytes: number[] | Uint8Array, label: string): void {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const currentTarget = this.resolveTargetPath(this.currentFilePath) ?? label;
    const preserveScroll = this.lastRenderedTarget === currentTarget;
    this.lastRenderedTarget = currentTarget;
    this.lastPdfBytes = u8;
    this.lastPdfLabel = label;
    void this.renderPdfDocument(u8, label, preserveScroll);
  }

  private async renderPdfDocument(
    bytes: Uint8Array,
    label: string,
    preserveScroll: boolean,
  ): Promise<void> {
    const seq = ++this.pdfRenderSeq;
    const prevScrollTop = preserveScroll ? this.pdfScrollEl.scrollTop : 0;
    const prevScrollLeft = preserveScroll ? this.pdfScrollEl.scrollLeft : 0;

    try {
      // Pass a copy of bytes because pdf.js worker transfers the ArrayBuffer
      const dataCopy = bytes.slice();
      const loadingTask = pdfjsLib.getDocument({ data: dataCopy });
      const pdfDoc = await loadingTask.promise;
      if (seq !== this.pdfRenderSeq) {
        void loadingTask.destroy();
        return;
      }

      const numPages = pdfDoc.numPages;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const existingWraps = Array.from(
        this.pdfScrollEl.querySelectorAll<HTMLDivElement>(".latex-pdf-page-wrap"),
      );

      for (let pageNum = 1; pageNum <= numPages; pageNum++) {
        const page = await pdfDoc.getPage(pageNum);
        if (seq !== this.pdfRenderSeq) {
          void loadingTask.destroy();
          return;
        }
        const viewport = page.getViewport({ scale: this.pdfScale });
        const cssWidth = Math.floor(viewport.width);
        const cssHeight = Math.floor(viewport.height);

        const offCanvas = document.createElement("canvas");
        offCanvas.className = "latex-pdf-canvas";
        offCanvas.width = Math.floor(cssWidth * dpr);
        offCanvas.height = Math.floor(cssHeight * dpr);
        offCanvas.style.width = `${cssWidth}px`;
        offCanvas.style.height = `${cssHeight}px`;

        const ctx = offCanvas.getContext("2d");
        if (ctx) {
          ctx.scale(dpr, dpr);
          await page.render({
            canvasContext: ctx,
            canvas: offCanvas,
            viewport,
          }).promise;
        }

        if (seq !== this.pdfRenderSeq) {
          void loadingTask.destroy();
          return;
        }

        const existingWrap = existingWraps[pageNum - 1];
        if (existingWrap) {
          existingWrap.dataset.page = String(pageNum);
          existingWrap.style.width = `${cssWidth}px`;
          existingWrap.style.height = `${cssHeight}px`;
          const oldCanvas = existingWrap.querySelector("canvas");
          if (oldCanvas) {
            existingWrap.replaceChild(offCanvas, oldCanvas);
          } else {
            existingWrap.append(offCanvas);
          }
        } else {
          const wrap = document.createElement("div");
          wrap.className = "latex-pdf-page-wrap";
          wrap.dataset.page = String(pageNum);
          wrap.style.width = `${cssWidth}px`;
          wrap.style.height = `${cssHeight}px`;
          wrap.append(offCanvas);
          this.pdfScrollEl.append(wrap);
        }
      }

      // Remove extra pages if the new document has fewer pages
      while (this.pdfScrollEl.children.length > numPages) {
        this.pdfScrollEl.lastElementChild?.remove();
      }

      this.pdfScrollEl.hidden = false;
      this.pdfEmptyEl.hidden = true;

      if (this.pendingPdfScroll) {
        const { top, left } = this.pendingPdfScroll;
        this.pendingPdfScroll = null;
        this.pdfScrollEl.scrollTop = top;
        this.pdfScrollEl.scrollLeft = left;
      } else if (preserveScroll) {
        this.pdfScrollEl.scrollTop = prevScrollTop;
        this.pdfScrollEl.scrollLeft = prevScrollLeft;
      } else {
        this.pdfScrollEl.scrollTop = 0;
      }

      const now = new Date().toLocaleTimeString();
      this.pdfHeaderLabel.textContent = `📄 ${label} · ${numPages} ${numPages === 1 ? "page" : "pages"} (${now})`;
      void loadingTask.destroy();
    } catch (err) {
      console.warn("PDF render error:", err);
    }
  }

  public async saveAndBuildNow(): Promise<void> {
    await this.opts.onSave();
    // If buildOnSave is off, trigger the build explicitly after saving
    if (!this.buildOnSaveCheck.checked) {
      await this.triggerBuild(this.currentFilePath);
    }
  }

  public async cleanAuxFiles(): Promise<void> {
    if (!backend.inTauri || this.isBuilding) return;
    const target = this.resolveTargetPath(this.currentFilePath);
    if (!target) {
      this.opts.setStatus("Open or specify a target .tex file first.");
      return;
    }

    const baseDir = this.resolveBaseDir();
    const outputName = this.outputNameInput.value.trim() || null;
    this.btnClean.disabled = true;
    try {
      const res = await backend.cleanLatex(target, baseDir, outputName);
      const shortTarget = res.resolved_target.split(/[\\/]/).pop() || target;
      if (res.removed.length > 0) {
        this.opts.setStatus(
          `Cleaned ${res.removed.length} LaTeX auxiliary file(s) for ${shortTarget}`,
        );
      } else {
        this.opts.setStatus(`No LaTeX auxiliary files to clean for ${shortTarget}`);
      }
    } catch (err) {
      this.opts.setStatus(`LaTeX clean failed: ${String(err)}`);
    } finally {
      this.btnClean.disabled = false;
    }
  }

  public async triggerBuild(savedFilePath?: string | null): Promise<void> {
    if (!backend.inTauri || this.isBuilding) return;
    const target = this.resolveTargetPath(savedFilePath ?? this.currentFilePath);
    if (!target) {
      this.opts.setStatus("Save the .tex file or specify a target .tex file first.");
      return;
    }

    const baseDir = this.resolveBaseDir(savedFilePath);
    const engine = (this.engineSelect.value as LatexEngine) || "pdflatex";
    const outputName = this.outputNameInput.value.trim() || null;

    this.isBuilding = true;
    this.btnBuild.disabled = true;
    this.btnBuild.textContent = "⏳ Building…";
    this.buildBadgeEl.hidden = false;
    this.buildBadgeEl.className = "latex-build-badge is-building";
    this.buildBadgeEl.textContent = `Building ${target.split(/[\\/]/).pop()}…`;

    try {
      const res = await backend.buildLatex(target, baseDir, engine, outputName);
      this.renderBuildLog(res.log || "", !res.success);
      if (res.success) {
        this.buildBadgeEl.className = "latex-build-badge is-ok";
        const shortTarget = res.resolved_target.split(/[\\/]/).pop() || target;
        this.buildBadgeEl.textContent = `✓ Built ${shortTarget}`;
        this.opts.setStatus(`LaTeX build succeeded (${engine}): ${shortTarget}`);
        if (res.pdf_path) {
          try {
            const bytes = await backend.readBinaryFile(res.pdf_path, null);
            this.showPdfBytes(bytes, res.pdf_path.split(/[\\/]/).pop() || "output.pdf");
          } catch (readErr) {
            console.warn("Could not read compiled PDF:", readErr);
          }
        }
      } else {
        this.buildBadgeEl.className = "latex-build-badge is-err";
        this.buildBadgeEl.textContent = "✕ Build failed";
        this.logDrawer.hidden = false;
        this.btnToggleLog.classList.add("is-active");
        this.opts.setStatus(`LaTeX build failed (${engine}) — see Build Log`);
      }
    } catch (err) {
      this.renderBuildLog(String(err), true);
      this.buildBadgeEl.className = "latex-build-badge is-err";
      this.buildBadgeEl.textContent = "✕ Build error";
      this.logDrawer.hidden = false;
      this.btnToggleLog.classList.add("is-active");
      this.opts.setStatus(`LaTeX build error: ${String(err)}`);
    } finally {
      this.isBuilding = false;
      this.btnBuild.disabled = false;
      this.btnBuild.textContent = "▶ Build PDF";
    }
  }

  private syncLogViewMode(): void {
    this.logTableWrap.hidden = this.showRawLog;
    this.logPre.hidden = !this.showRawLog;
    this.btnLogViewMode.textContent = this.showRawLog ? "Errors Table" : "Raw Log";
    this.btnLogViewMode.classList.toggle("is-active", this.showRawLog);
  }

  private jumpToLine(lineNum: number): void {
    this.restoreSeq++;
    const doc = this.editorView.state.doc;
    if (lineNum < 1 || lineNum > doc.lines) return;
    const lineInfo = doc.line(lineNum);
    this.editorView.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
    this.editorView.focus();
  }

  public jumpToLineAndHighlight(lineNum: number): void {
    this.restoreSeq++;
    const doc = this.editorView.state.doc;
    if (lineNum < 1 || lineNum > doc.lines) return;
    const lineInfo = doc.line(lineNum);
    window.clearTimeout(this.synctexHighlightTimer);
    this.editorView.dispatch({
      selection: { anchor: lineInfo.from },
      effects: [
        EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
        setSynctexHighlightLine.of(lineNum),
      ],
    });
    this.editorView.focus();
    this.synctexHighlightTimer = window.setTimeout(() => {
      this.editorView.dispatch({ effects: setSynctexHighlightLine.of(null) });
    }, 1600);
  }

  private async handlePdfSynctexClick(event: MouseEvent): Promise<void> {
    if (!backend.inTauri) return;
    const target = this.resolveTargetPath(this.currentFilePath);
    if (!target) return;
    const pdfPath = this.resolveOutputPdfPath(target);
    const baseDir = this.resolveBaseDir();
    const hit = extractPdfClickCoordinates(event, ".latex-pdf-page-wrap", this.pdfScale);
    if (!hit) return;

    try {
      const res = await backend.synctexInverseSearch(pdfPath, hit.page, hit.x, hit.y, baseDir);
      if (!res) {
        this.opts.setStatus("SyncTeX: no source location found at this position.");
        return;
      }
      const name = res.texFile.split(/[\\/]/).pop() ?? res.texFile;
      this.opts.setStatus(`SyncTeX → ${name}:${res.line}`);
      if (pathsMatch(res.texFile, this.currentFilePath)) {
        this.jumpToLineAndHighlight(res.line);
      } else if (this.opts.onOpenTexLocation) {
        await this.opts.onOpenTexLocation(res.texFile, res.line, res.column);
      }
    } catch (err) {
      this.opts.setStatus(`SyncTeX: ${String(err)}`);
    }
  }

  public async jumpToPdfFromCursor(): Promise<void> {
    if (!backend.inTauri) return;
    const target = this.resolveTargetPath(this.currentFilePath);
    const texFile = this.currentFilePath ?? target;
    if (!target || !texFile) {
      this.opts.setStatus("Open or save a .tex file first.");
      return;
    }

    const pdfPath = this.resolveOutputPdfPath(target);
    const baseDir = this.resolveBaseDir();
    const head = this.editorView.state.selection.main.head;
    const lineInfo = this.editorView.state.doc.lineAt(head);
    const col = head - lineInfo.from + 1;

    try {
      const res = await backend.synctexForwardSearch(
        pdfPath,
        texFile,
        lineInfo.number,
        col,
        undefined,
        baseDir,
      );
      if (!res) {
        this.opts.setStatus("SyncTeX: no PDF location found for this line.");
        return;
      }

      if (this.pdfPane.hidden) {
        this.pdfPane.hidden = false;
        this.btnTogglePdf.classList.add("is-active");
        this.saveStoredConfig();
      }
      if (!this.lastPdfBytes) {
        await this.tryLoadExistingPdfPreview();
      }

      const ok = scrollToAndHighlightSynctexTarget(
        this.pdfScrollEl,
        ".latex-pdf-page-wrap",
        res,
        this.pdfScale,
      );
      if (ok) {
        this.opts.setStatus(`SyncTeX → page ${res.page}`);
      } else {
        this.opts.setStatus(`SyncTeX → page ${res.page} (PDF not yet rendered)`);
      }
    } catch (err) {
      this.opts.setStatus(`SyncTeX forward search error: ${String(err)}`);
    }
  }

  private renderBuildLog(rawLog: string, failed: boolean): void {
    this.logPre.textContent = rawLog || "(no compiler output)";
    const parsed = parseLatexLog(rawLog);
    const entries: LatexLogEntry[] = [...parsed.entries];

    if (failed && entries.length === 0 && rawLog.trim()) {
      const firstLine =
        rawLog
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean) || "LaTeX build failed";
      entries.push({
        severity: "error",
        file: null,
        line: null,
        message: firstLine,
      });
    }

    const errCount = entries.filter((e) => e.severity === "error").length;
    const warnCount = entries.filter((e) => e.severity === "warning").length;
    const infoCount = entries.filter((e) => e.severity === "info").length;

    const summaryParts: string[] = [];
    if (errCount > 0) summaryParts.push(`${errCount} error${errCount === 1 ? "" : "s"}`);
    if (warnCount > 0) summaryParts.push(`${warnCount} warning${warnCount === 1 ? "" : "s"}`);
    if (infoCount > 0) summaryParts.push(`${infoCount} box`);
    this.logSummaryEl.textContent = summaryParts.length > 0 ? `(${summaryParts.join(", ")})` : "(No issues)";
    this.logSummaryEl.className = `latex-log-summary${errCount > 0 ? " has-errors" : warnCount > 0 ? " has-warnings" : ""}`;

    this.logTableWrap.innerHTML = "";
    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "latex-log-empty";
      empty.textContent = rawLog.trim()
        ? "No errors or warnings detected in build log."
        : "(no compiler output)";
      this.logTableWrap.append(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "latex-log-table";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const col of ["Type", "Line", "File", "Message"]) {
      const th = document.createElement("th");
      th.textContent = col;
      headRow.append(th);
    }
    thead.append(headRow);
    table.append(thead);

    const tbody = document.createElement("tbody");
    for (const entry of entries) {
      const tr = document.createElement("tr");
      tr.className = `is-${entry.severity}${entry.line !== null ? " is-clickable" : ""}`;
      if (entry.line !== null) {
        tr.title = `Jump to line ${entry.line}`;
        tr.addEventListener("click", () => this.jumpToLine(entry.line!));
      }

      const tdType = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `latex-log-badge is-${entry.severity}`;
      badge.textContent =
        entry.severity === "error" ? "Error" : entry.severity === "warning" ? "Warning" : "Info";
      tdType.append(badge);

      const tdLine = document.createElement("td");
      tdLine.className = "latex-log-line";
      tdLine.textContent = entry.line !== null ? String(entry.line) : "—";

      const tdFile = document.createElement("td");
      tdFile.className = "latex-log-file";
      if (entry.file) {
        tdFile.textContent = entry.file.split(/[\\/]/).pop() || entry.file;
        tdFile.title = entry.file;
      } else {
        tdFile.textContent = "—";
      }

      const tdMsg = document.createElement("td");
      tdMsg.className = "latex-log-msg";
      const msgMain = document.createElement("div");
      msgMain.textContent = entry.message;
      tdMsg.append(msgMain);
      if (entry.context) {
        const msgCtx = document.createElement("code");
        msgCtx.className = "latex-log-ctx";
        msgCtx.textContent = entry.context;
        tdMsg.append(msgCtx);
      }

      tr.append(tdType, tdLine, tdFile, tdMsg);
      tbody.append(tr);
    }
    table.append(tbody);
    this.logTableWrap.append(table);
  }

  async runProofread(): Promise<void> {
    const sel = this.editorView.state.selection.main;
    const hasSelection = sel.from !== sel.to;
    const from = hasSelection ? sel.from : 0;
    const to = hasSelection ? sel.to : this.editorView.state.doc.length;
    const originalText = this.editorView.state.doc.sliceString(from, to);

    this.proofreadWrap.hidden = false;
    this.proofreadProposal.hidden = true;
    this.proofreadStatusBar.hidden = false;
    this.proofreadStatusBar.className = "cell-ai-status loading";
    this.proofreadStatusBar.textContent = "Sprawdzanie pisowni i stylu (AI)…";
    this.btnProofread.disabled = true;

    try {
      const res = await requestCloudProofread({
        text: originalText,
        format: "latex",
        extraSystemPrompt: this.opts.getExtraSystemPrompt?.(),
      });
      this.pendingProofread = { from, to, text: res.code };
      this.proofreadStatusBar.hidden = true;
      this.proofreadExplanation.textContent =
        (res.explanation || "Propozycja korekty językowej i stylistycznej") +
        formatProofreadTokenSuffix(res);
      this.proofreadDiffHost.innerHTML = "";
      this.proofreadDiffHost.append(renderProofreadDiffElement(originalText, res.code));
      this.btnProofreadAccept.disabled = res.code === originalText;
      this.proofreadProposal.hidden = false;
    } catch (err) {
      this.proofreadStatusBar.hidden = false;
      this.proofreadStatusBar.className = "cell-ai-status error";
      this.proofreadStatusBar.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      this.btnProofread.disabled = false;
    }
  }
}
