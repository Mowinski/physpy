// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCellLifecycleController } from "../src/notebook/cellLifecycle";
import { createOutputsManagerController } from "../src/notebook/outputsManager";
import { generateStaticNotebookHtml } from "../src/htmlExport";
import { createEditor } from "../src/editor/setup";
import type { CellState } from "../src/types";

function setupNotebookHarness() {
  const notebookEl = document.createElement("div");
  const variablesDrawerEl = document.createElement("div");
  document.body.appendChild(notebookEl);

  const cells: CellState[] = [];
  let nextId = 1;
  let execCounter = 0;
  let lastStatus = "";

  const lifecycle = createCellLifecycleController({
    notebookEl,
    variablesDrawerEl,
    getCells: () => cells,
    allocCellId: () => nextId++,
    getCurrentPath: () => "/tmp/symbolic.ppy",
    getRootDir: () => "/tmp",
    getCurrentConfig: () => null,
    getActiveAiProvider: () => "cloud",
    getActiveAiSystemPrompt: () => "",
    getDirty: () => false,
    setDirty: vi.fn(),
    getAutoSaveTimer: () => undefined,
    setAutoSaveTimer: vi.fn(),
    getLastFocusedCell: () => null,
    setLastFocusedCell: vi.fn(),
    getExecCounter: () => execCounter,
    setExecCounter: (v) => {
      execCounter = v;
    },
    getSessionRuntimeExports: () => ({}),
    setSessionRuntimeExports: vi.fn(),
    getActiveDebugSession: () => null,
    getActiveTab: () => undefined,
    getActiveTabId: () => 1,
    getActiveInterpreterPath: () => null,
    getActiveDrawerTab: () => "variables",
    setStatus: (text) => {
      lastStatus = text;
    },
    requireTauri: () => false,
    updateTitle: vi.fn(),
    renderTabsBar: vi.fn(),
    saveSessionState: vi.fn(),
    triggerAutoSave: vi.fn().mockResolvedValue(undefined),
    handleEditorBlur: vi.fn(),
    openContextMenu: vi.fn(),
    openMatrixDialog: vi.fn(),
    openRefactorDialog: vi.fn(),
    openVarDescriptionDialog: vi.fn(),
    getHoverInfoForVar: () => null,
    goToVariableDefinition: () => false,
    renderOutline: vi.fn(),
    renderSessionExports: vi.fn(),
    markCellAndBelowStale: vi.fn(),
    openGlobalFindBar: vi.fn(),
    scheduleWriteOutputsSidecar: vi.fn(),
    loadOutputsSidecarForTab: vi.fn().mockResolvedValue(undefined),
    restoreNotebookOutputs: vi.fn(),
    updateActiveInterpreterUI: vi.fn(),
    runSingleCell: vi.fn().mockResolvedValue(true),
    runAllCells: vi.fn().mockResolvedValue(true),
    runAllAbove: vi.fn().mockResolvedValue(true),
    runAllBelow: vi.fn().mockResolvedValue(true),
    startCellDebugging: vi.fn().mockResolvedValue(undefined),
    handleDebugAction: vi.fn().mockResolvedValue(undefined),
    endDebugSession: vi.fn(),
    runDepsCell: vi.fn().mockResolvedValue(true),
    resetSession: vi.fn().mockResolvedValue(true),
    refreshPython: vi.fn().mockResolvedValue(undefined),
    saveFile: vi.fn().mockResolvedValue(true),
    openFile: vi.fn().mockResolvedValue(true),
    formatNotebookCells: vi.fn().mockResolvedValue(true),
    openSettingsTab: () => false,
    changeRootFolder: vi.fn().mockResolvedValue(true),
    openPythonDialog: vi.fn().mockResolvedValue(true),
    createNewTab: () => ({}) as never,
    closeTab: vi.fn(),
    toggleSidebar: () => false,
    toggleVariablesDrawer: () => false,
    toggleWarningsDrawer: () => false,
    openExportHtmlDialog: vi.fn(),
    toggleAiChatPane: () => false,
    togglePython: () => false,
    serializeDocument: () => "",
    scanVariableDescriptionsInCells: () => new Map(),
    getVoiceSttModeSummary: () => ({ mode: "cloud", label: "Cloud", detail: "" }),
    transcribePromptDictation: vi.fn().mockResolvedValue({ text: "" }),
  });

  const outputsCtrl = createOutputsManagerController({
    getCells: () => cells,
    getCurrentPath: () => "/tmp/symbolic.ppy",
    getTabs: () => [],
    getActiveTabId: () => 1,
    getExecCounter: () => execCounter,
    setExecCounter: (v) => {
      execCounter = v;
    },
    getSessionRuntimeExports: () => ({}),
    setSessionRuntimeExports: vi.fn(),
    setStatus: (text) => {
      lastStatus = text;
    },
    requireTauri: () => false,
    openContextMenu: vi.fn(),
    openPlotLightbox: vi.fn(),
    pinPlotItem: vi.fn(),
    rememberPlotDir: vi.fn(),
    getPlotDefaultPath: () => "/tmp/plot.png",
    renderSessionExports: vi.fn(),
    updateCellCollapseUI: vi.fn(),
    updateCollapseToolbarButtons: vi.fn(),
    renderOutline: vi.fn(),
    renumberCells: vi.fn(),
    refreshFileTree: vi.fn().mockResolvedValue(undefined),
    isCsvPath: () => false,
    isLatexPath: () => false,
  });

  return {
    notebookEl,
    cells,
    lifecycle,
    outputsCtrl,
    getLastStatus: () => lastStatus,
    cleanup: () => {
      for (const c of cells) c.view.destroy();
      notebookEl.remove();
    },
  };
}

describe("AP-33 symbolic KaTeX output and Copy LaTeX button", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders symbolic LaTeX with KaTeX and copies raw LaTeX on one click", async () => {
    const harness = setupNotebookHarness();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    try {
      const cell = harness.lifecycle.createCellCard({
        kind: "code",
        title: "Kinetic Energy",
        source: String.raw`sym"\frac{1}{2} m v^2" |> diff(v)`,
      });

      const hasOut = harness.outputsCtrl.applySavedCellOutput(
        cell,
        {
          runCount: 1,
          exported: {},
          stdout: "",
          nonTableStdout: "",
          stderr: "",
          tables: [],
          plots: [],
          latex: String.raw`m v`,
          tableViewMode: "table",
        },
        0,
      );

      expect(hasOut).toBe(true);
      expect(cell.outputWrap.hidden).toBe(false);
      expect(cell.latexWrap.hidden).toBe(false);
      expect(cell.latexWrap.querySelector(".katex")).not.toBeNull();
      expect(cell.copyLatexWrap.hidden).toBe(false);
      expect(cell.btnCopyOutput.hidden).toBe(true);
      expect(cell.btnCopyLatex.textContent).toContain("Copy LaTeX");

      cell.btnCopyLatex.click();
      await Promise.resolve();

      expect(writeText).toHaveBeenCalledWith("m v");
      expect(cell.btnCopyLatex.hasAttribute("data-copied")).toBe(true);
      expect(cell.btnCopyLatex.disabled).toBe(false);
      expect(cell.btnCopyLatex.textContent).toContain("Copied!");
      expect(harness.getLastStatus()).toBe("Copied LaTeX to clipboard");
    } finally {
      harness.cleanup();
    }
  });

  it("shows failure feedback when clipboard write rejects", async () => {
    const harness = setupNotebookHarness();
    const writeText = vi.fn().mockRejectedValue(new Error("permission denied"));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    try {
      const cell = harness.lifecycle.createCellCard({
        kind: "code",
        title: "",
        source: String.raw`sym"x^2" |> integrate(x)`,
      });

      harness.outputsCtrl.applySavedCellOutput(
        cell,
        {
          runCount: 1,
          exported: {},
          stdout: "",
          nonTableStdout: "",
          stderr: "",
          tables: [],
          plots: [],
          latex: String.raw`\frac{x^{3}}{3}`,
          tableViewMode: "table",
        },
        0,
      );

      cell.btnCopyLatex.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(writeText).toHaveBeenCalledWith(String.raw`\frac{x^{3}}{3}`);
      expect(cell.btnCopyLatex.hasAttribute("data-failed")).toBe(true);
      expect(cell.btnCopyLatex.textContent).toContain("Copy failed");
    } finally {
      harness.cleanup();
    }
  });

  it("keeps Copy LaTeX and Copy output independent when stdout and LaTeX coexist, and does not leak button into HTML export", async () => {
    const harness = setupNotebookHarness();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    try {
      const cell = harness.lifecycle.createCellCard({
        kind: "code",
        title: "Mixed",
        source: String.raw`print("done")` + "\n" + String.raw`sym"\rho_0 \omega_0^2 \Delta x" |> diff(\omega_0)`,
      });

      const expectedLatex = String.raw`2 \Delta x \omega_{0} \rho_{0}`;
      harness.outputsCtrl.applySavedCellOutput(
        cell,
        {
          runCount: 1,
          exported: {},
          stdout: "done\n",
          nonTableStdout: "done\n",
          stderr: "",
          tables: [],
          plots: [],
          latex: expectedLatex,
          tableViewMode: "table",
        },
        0,
      );

      expect(cell.copyLatexWrap.hidden).toBe(false);
      expect(cell.btnCopyOutput.hidden).toBe(false);

      cell.btnCopyLatex.click();
      await Promise.resolve();
      expect(writeText).toHaveBeenLastCalledWith(expectedLatex);

      cell.btnCopyOutput.click();
      await Promise.resolve();
      expect(writeText).toHaveBeenLastCalledWith("done\n");

      const html = generateStaticNotebookHtml([cell], {
        title: "Symbolic Export",
        notebookName: "symbolic.ppy",
        documentPath: "/tmp/symbolic.ppy",
        codeVisibility: "expanded",
        selectedCellIds: new Set([cell.id]),
      });
      expect(html).toContain('class="nb-latex"');
      expect(html).not.toContain("cell-copy-latex-btn");
      expect(html).not.toContain("Copy LaTeX");
    } finally {
      harness.cleanup();
    }
  });

  it("does not conceal symbols inside sym\"...\" string literals in the editor", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = createEditor({
      parent: host,
      doc: String.raw`sym"\frac{1}{2} \rho_0 v^2" |> diff(v)`,
      isCode: true,
    });
    try {
      // Raw LaTeX inside the sym"..." string must remain intact in document text
      expect(view.state.doc.toString()).toBe(String.raw`sym"\frac{1}{2} \rho_0 v^2" |> diff(v)`);
      // No math conceal widget should replace tokens inside the string literal
      expect(host.querySelectorAll(".cm-math-symbol").length).toBe(0);
    } finally {
      view.destroy();
      host.remove();
    }
  });
});
