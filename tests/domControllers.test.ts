// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(),
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "mock-worker.js",
}));

import { CsvEditorController } from "../src/csvEditor";
import { LatexEditorController } from "../src/latexEditor";
import { createFileExplorerController } from "../src/ui/fileExplorer";
import { createTabsManagerController } from "../src/ui/tabsManager";
import type { TabDoc } from "../src/types";
import { generateStaticNotebookHtml } from "../src/htmlExport";
import {
  createEditor,
  createViewer,
  reconfigureEditorCodeMode,
  reconfigureEditorIndent,
  setDebugLine,
  setDoc,
  setGlobalIndentConfig,
} from "../src/editor/setup";
import { setNotebookExportedConsts } from "../src/editor/constLint";
import type { CellState } from "../src/main";

beforeAll(() => {
  if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => {} }) as DOMRect;
  }
});

describe("DOM & Editor Controllers (jsdom)", () => {
  describe("CsvEditorController", () => {
    it("loads CSV data, renders spreadsheet table, adds rows/cols, sorts, and switches between table & text mode", () => {
      const container = document.createElement("div");
      document.body.append(container);
      const onChange = vi.fn();
      const onSave = vi.fn();
      const states: any[] = [];

      const ctrl = new CsvEditorController({
        container,
        onChange,
        onSave,
        onStateChange: (s) => states.push(s),
        openContextMenu: () => {},
      });

      ctrl.load("Name,Score\nAlice,20\nBob,5\nCharlie,100\n", {
        path: "scores.csv",
      });

      expect(ctrl.getState()).toEqual({
        mode: "table",
        delimiter: ",",
        hasHeader: true,
      });
      expect(container.querySelector(".csv-stats")?.textContent).toBe("3 rows × 2 cols");

      // Sort by Score ascending (numeric sort: 5, 20, 100)
      const sortBtns = container.querySelectorAll<HTMLButtonElement>(".csv-sort-btn");
      expect(sortBtns.length).toBe(2);
      sortBtns[1].click();
      expect(onChange).toHaveBeenCalled();

      const serializedSorted = ctrl.getText();
      expect(serializedSorted).toBe("Name,Score\nBob,5\nAlice,20\nCharlie,100\n");

      // Switch to text mode and back
      ctrl.switchMode("text");
      expect(ctrl.getState().mode).toBe("text");
      expect(ctrl.getText()).toContain("Charlie,100");

      ctrl.switchMode("table");
      expect(ctrl.getState().mode).toBe("table");

      // Add row and column via toolbar buttons
      const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>(".csv-btn"));
      const btnAddRow = buttons.find((b) => b.textContent === "+ Row")!;
      const btnAddCol = buttons.find((b) => b.textContent === "+ Col")!;
      btnAddRow.click();
      btnAddCol.click();

      expect(container.querySelector(".csv-stats")?.textContent).toBe("4 rows × 3 cols");
      expect(ctrl.getText()).toContain("Name,Score,Column 3");

      container.remove();
    });
  });

  describe("CodeMirror 6 Setup, Math Conceal, Matrix Conceal, Const Linter & Debugger Line", () => {
    it("creates a PhysPy code editor with live math symbols, matrix widgets, const lint, and debug line highlighting", () => {
      const host = document.createElement("div");
      document.body.append(host);

      setGlobalIndentConfig(false, 4);
      const view = createEditor({
        parent: host,
        doc: [
          "export const \\rho_0 = 1000 [kg/m^3]",
          "\\rho_0 = 500",
          "M = [1, 2; 3, 4]",
          "y = sqrt(x^2 + 1)",
        ].join("\n"),
        isCode: true,
      });

      // Move cursor to end so widgets on earlier lines are concealed/rendered
      view.dispatch({ selection: { anchor: view.state.doc.length } });

      // Check that const reassignment error widget is rendered
      expect(host.querySelector(".cm-const-error")).not.toBeNull();
      expect(host.querySelector(".cm-const-error-msg")?.textContent).toContain(
        "cannot reassign constant 'ρ_0'",
      );

      // Check unit literal highlight
      expect(host.querySelector(".cm-unit-literal")).not.toBeNull();

      // Check matrix KaTeX widget
      expect(host.querySelector(".cm-math-matrix")).not.toBeNull();

      // Set debugger active line
      view.dispatch({ effects: setDebugLine.of(1) });
      expect(host.querySelector(".cm-debug-active-line")).not.toBeNull();
      view.dispatch({ effects: setDebugLine.of(null) });
      expect(host.querySelector(".cm-debug-active-line")).toBeNull();

      // Test notebook-wide exported const conflict detection
      setNotebookExportedConsts(new Map([["g", [{ cellIndex: 1, line: 1 }]]]), [view]);
      setDoc(view, "g = 10\n");
      expect(host.querySelector(".cm-const-error-msg")?.textContent).toContain(
        "cannot reassign constant 'g'",
      );
      setNotebookExportedConsts(new Map(), [view]);

      // Test indent and code mode reconfiguration
      reconfigureEditorIndent(view, true, 2);
      reconfigureEditorCodeMode(view, false);

      const viewerHost = document.createElement("div");
      const roViewer = createViewer(viewerHost);
      setDoc(roViewer, "x = 42");
      expect(roViewer.state.doc.toString()).toBe("x = 42");

      view.destroy();
      roViewer.destroy();
      host.remove();
    });
  });

  describe("htmlExport (generateStaticNotebookHtml)", () => {
    it("exports markdown, code, deps, and media cells with tables, plots, LaTeX, and stdout", () => {
      const host1 = document.createElement("div");
      const host2 = document.createElement("div");
      const host3 = document.createElement("div");
      const host4 = document.createElement("div");
      const latexWrap = document.createElement("div");
      latexWrap.innerHTML = "<span class='katex-mock'>[1 2; 3 4]</span>";

      const mdView = createEditor({ parent: host1, doc: "# Lab Report\nFormula $E = mc^2$", isCode: false });
      const codeView = createEditor({ parent: host2, doc: "export const g = 9.81 [m/s^2]\nprint(g)", isCode: true });
      const depsView = createEditor({ parent: host3, doc: "numpy\npint\n", isCode: false });
      const mediaView = createEditor({ parent: host4, doc: "", isCode: false });

      const fakeCells = [
        {
          id: 1,
          kind: "markdown",
          title: "Intro",
          view: mdView,
        },
        {
          id: 2,
          kind: "code",
          title: "Gravity Calculation",
          view: codeView,
          lastExported: { g: "9.81 m/s²" },
          lastLatex: "\\begin{pmatrix}1 & 2\\end{pmatrix}",
          latexWrap,
          lastPlots: ["iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="],
          lastTables: [
            {
              index_name: "#",
              columns: [{ name: "U", unit: "mV", is_numeric: true }],
              rows: [{ index: "0", cells: ["1.25"] }],
              total_rows: 1,
              truncated: false,
              raw_text: "0  1.25",
            },
          ],
          tableViewMode: "table",
          lastNonTableStdout: "Result: $g = 9.81$\n",
          lastFullStdout: "Result: $g = 9.81$\n",
          lastStderr: "Warning: check calibration",
        },
        {
          id: 3,
          kind: "deps",
          title: "Environment",
          view: depsView,
          venvPath: ".venv",
        },
        {
          id: 4,
          kind: "media",
          title: "Setup Diagram",
          view: mediaView,
          mediaPath: "diagram.png",
        },
      ] as unknown as CellState[];

      const html = generateStaticNotebookHtml(fakeCells, {
        title: "Physics Experiment #1",
        notebookName: "experiment.ppy",
        documentPath: "/tmp/experiment.ppy",
        codeVisibility: "folded",
        selectedCellIds: new Set([1, 2, 3, 4]),
      });

      expect(html).toContain("<!DOCTYPE html>");
      expect(html).toContain("<title>Physics Experiment #1</title>");
      expect(html).toContain("Gravity Calculation");
      expect(html).not.toContain("↳ exported:");
      expect(html).toContain("katex-mock");
      expect(html).toContain("data:image/png;base64,");
      expect(html).toContain('<span class="nb-unit">[mV]</span>');
      expect(html).toContain("Warning: check calibration");
      expect(html).toContain("2 packages");
      expect(html).toContain('src="diagram.png"');

      // Test hidden codeVisibility mode
      const htmlHidden = generateStaticNotebookHtml(fakeCells, {
        title: "Results Only",
        notebookName: "experiment.ppy",
        documentPath: null,
        codeVisibility: "hidden",
        selectedCellIds: new Set([2, 3]),
      });
      expect(htmlHidden).not.toContain('<details class="nb-code-details"');
      expect(htmlHidden).not.toContain("↳ exported:");

      mdView.destroy();
      codeView.destroy();
      depsView.destroy();
      mediaView.destroy();
    });
  });

  describe("LatexEditorController", () => {
    it("loads LaTeX documents, tracks dirty state, resolves custom build targets, and toggles panes", () => {
      const container = document.createElement("div");
      document.body.append(container);
      const onChange = vi.fn();
      const onSave = vi.fn();
      const setStatus = vi.fn();

      const ctrl = new LatexEditorController({
        container,
        getWorkspaceDir: () => "/workspace",
        onChange,
        onSave,
        setStatus,
      });

      const texSrc = "\\documentclass{article}\n\\begin{document}\n$E = mc^2$\n\\end{document}\n";
      ctrl.load(texSrc, { path: "/workspace/report.tex", dirty: false });

      expect(ctrl.serialize()).toBe(texSrc);
      expect(ctrl.shouldBuildOnSave()).toBe(true);
      expect(ctrl.resolveTargetPath()).toBe("/workspace/report.tex");

      // Custom target override
      const targetInput = container.querySelector<HTMLInputElement>(".latex-target-input")!;
      targetInput.value = "main.tex";
      expect(ctrl.resolveTargetPath()).toBe("main.tex");

      // Mark dirty / saved
      ctrl.markSaved(false);
      expect(container.textContent).toContain("💾 Save*");
      ctrl.markSaved(true);
      expect(container.textContent).toContain("💾 Saved");

      // Scroll to offset
      ctrl.scrollToOffset(10);

      // View state persistence across tab loads
      const vsBefore = ctrl.getViewState();
      expect(vsBefore.cursorAnchor).toBe(10);
      expect(vsBefore.cursorHead).toBe(10);

      ctrl.load("\\section{Other}\n", { path: "/workspace/other.tex", dirty: false });
      expect(ctrl.getViewState().cursorAnchor).toBe(0);

      ctrl.load(texSrc, {
        path: "/workspace/report.tex",
        dirty: false,
        viewState: { ...vsBefore, scrollTop: 240, scrollLeft: 12 },
      });
      const vsAfter = ctrl.getViewState();
      expect(vsAfter.cursorAnchor).toBe(10);
      expect(vsAfter.cursorHead).toBe(10);
      expect(vsAfter.scrollTop).toBe(240);
      expect(vsAfter.scrollLeft).toBe(12);

      container.remove();
    });
  });

  describe("TabsManagerController view-state preservation", () => {
    it("saves and restores notebook scroll position, active cell, and cursor selection across tab switches", () => {
      const tabsListEl = document.createElement("div");
      const notebookEl = document.createElement("div");
      const settingsViewEl = document.createElement("div");
      const csvViewEl = document.createElement("div");
      const latexViewEl = document.createElement("div");
      const imageViewEl = document.createElement("div");
      const pdfViewEl = document.createElement("div");
      const emptyWorkspaceEl = document.createElement("div");
      document.body.append(notebookEl);

      const tabs: TabDoc[] = [];
      let activeTabId = 0;
      let nextTabId = 1;
      let currentPath: string | null = null;
      let dirty = false;
      let cells: CellState[] = [];
      let lastFocusedCell: CellState | null = null;

      const loadDocumentIntoCells = (src: string) => {
        for (const c of cells) c.view.destroy();
        cells = [];
        notebookEl.innerHTML = "";
        const blocks = src.split(/\n---\n/);
        for (const block of blocks) {
          const card = document.createElement("div");
          const editorHost = document.createElement("div");
          card.append(editorHost);
          notebookEl.append(card);
          const view = createEditor({ parent: editorHost, doc: block, isCode: true });
          cells.push({
            id: cells.length + 1,
            kind: "code",
            title: "",
            el: card,
            view,
            collapseMode: "expanded",
            mdEditing: false,
          } as unknown as CellState);
        }
      };

      const tabsCtrl = createTabsManagerController({
        getTabs: () => tabs,
        getActiveTabId: () => activeTabId,
        setActiveTabId: (id) => { activeTabId = id; },
        allocTabId: () => nextTabId++,
        getCurrentPath: () => currentPath,
        setCurrentPath: (p) => { currentPath = p; },
        getDirty: () => dirty,
        setDirty: (v) => { dirty = v; },
        getCells: () => cells,
        getLastFocusedCell: () => lastFocusedCell,
        setLastFocusedCell: (c) => { lastFocusedCell = c; },
        applyCellKindUI: () => {},
        getRootDir: () => null,
        getWorkspaceRoots: () => [],
        getExcludedWorkspacePaths: () => [],
        getActiveProjectPath: () => null,
        getHasCustomWorkspaceState: () => false,
        getActiveTab: () => tabs.find((t) => t.id === activeTabId),
        tabDisplayName: (t) => t.path ?? t.untitledName,
        updateTitle: () => {},
        setStatus: () => {},
        serializeDocument: () => cells.map((c) => c.view.state.doc.toString()).join("\n---\n"),
        snapshotNotebookOutputs: () => ({ version: 1, execCounter: 0, allExports: {}, cells: [] }),
        persistCollapsedStateForActiveTab: () => {},
        loadDocumentIntoCells,
        clearNotebookCells: () => {
          for (const c of cells) c.view.destroy();
          cells = [];
        },
        renderSessionExports: () => {},
        renderOutline: () => {},
        highlightActiveFileInTree: () => {},
        ensureActiveTabInterpreter: async () => {},
        openContextMenu: () => {},
        buildCopyPathAction: () => ({ label: "Copy Path" }),
        getCsvEditor: () => ({} as any),
        getLatexEditor: () => ({} as any),
        getPdfViewer: () => ({} as any),
        loadImagePreviewTab: async () => {},
        loadSettingsScope: async () => {},
        getSettingsTabCtrl: () => ({} as any),
        fileIcon: () => "⚛",
        resolveTabKindForPath: () => "notebook",
        refreshPython: async () => {},
        getCsvEditorInstance: () => null,
        getLatexEditorInstance: () => null,
        getPdfViewerInstance: () => null,
        tabsListEl,
        notebookEl,
        settingsViewEl,
        csvViewEl,
        latexViewEl,
        imageViewEl,
        pdfViewEl,
        emptyWorkspaceEl,
        getCurrentConfig: () => null,
        getActiveInterpreterPath: () => null,
        getActiveInterpreterInfo: () => null,
        updateActiveInterpreterUI: () => {},
        getActiveTabSerializedContent: () => cells.map((c) => c.view.state.doc.toString()).join("\n---\n"),
        triggerAutoSave: async () => {},
        clearAutoSaveTimer: () => {},
        saveFile: async () => true,
        updateCollapseToolbarButtons: () => {},
      });

      const tabA = tabsCtrl.createNewTab({ path: "/tmp/a.ppy", content: "x = 1\n---\ny = 234567\nz = 89" });
      // Focus cell 1, set selection & scroll position in Tab A, then blur (simulating tab click)
      cells[1].view.focus();
      cells[1].view.dispatch({ selection: { anchor: 4, head: 9 } });
      lastFocusedCell = cells[1];
      cells[1].view.contentDOM.blur();
      notebookEl.scrollTop = 420;
      notebookEl.scrollLeft = 15;

      // Switch to Tab B
      const tabB = tabsCtrl.createNewTab({ path: "/tmp/b.ppy", content: "alpha = 10\nbeta = 20" });
      expect(notebookEl.scrollTop).toBe(0);
      cells[0].view.focus();
      cells[0].view.dispatch({ selection: { anchor: 6, head: 6 } });
      lastFocusedCell = cells[0];
      cells[0].view.contentDOM.blur();
      notebookEl.scrollTop = 180;

      // Switch back to Tab A
      tabsCtrl.switchToTab(tabA.id);
      expect(notebookEl.scrollTop).toBe(420);
      expect(notebookEl.scrollLeft).toBe(15);
      expect(lastFocusedCell).toBe(cells[1]);
      expect(cells[1].view.state.selection.main.anchor).toBe(4);
      expect(cells[1].view.state.selection.main.head).toBe(9);

      // Switch back to Tab B
      tabsCtrl.switchToTab(tabB.id);
      expect(notebookEl.scrollTop).toBe(180);
      expect(lastFocusedCell).toBe(cells[0]);
      expect(cells[0].view.state.selection.main.anchor).toBe(6);

      // Verify custom hover tooltip displays full filename and path on tab hover
      vi.useFakeTimers();
      try {
        document.body.append(tabsListEl);
        tabsCtrl.renderTabsBar();
        const tabEls = tabsListEl.querySelectorAll<HTMLElement>(".tab-item");
        expect(tabEls.length).toBe(2);
        tabEls[0].dispatchEvent(new MouseEvent("mouseenter"));
        vi.advanceTimersByTime(250);
        const tooltip = document.getElementById("tab-hover-tooltip");
        expect(tooltip).not.toBeNull();
        expect(tooltip?.hidden).toBe(false);
        expect(tooltip?.querySelector(".tab-hover-tooltip-name")?.textContent).toBe("/tmp/a.ppy");
        expect(tabEls[0].getAttribute("aria-describedby")).toBe("tab-hover-tooltip");

        // Escape dismisses tooltip
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        expect(tooltip?.hidden).toBe(true);
        expect(tabEls[0].getAttribute("aria-describedby")).toBeNull();
      } finally {
        vi.useRealTimers();
        tabsListEl.remove();
        document.getElementById("tab-hover-tooltip")?.remove();
      }

      for (const c of cells) c.view.destroy();
      notebookEl.remove();
    });
  });

  describe("FileExplorerController active file highlight", () => {
    it("highlights strictly the single currently open editor file and never leaves stale selection highlights", () => {
      const sidebarEl = document.createElement("aside");
      const fileTreeEl = document.createElement("div");
      const sidebarRootNameEl = document.createElement("span");
      sidebarEl.append(sidebarRootNameEl, fileTreeEl);
      document.body.append(sidebarEl);

      const rowA = document.createElement("div");
      rowA.className = "tree-row is-file selected active";
      rowA.dataset.path = "/workspace/a.ppy";
      const rowB = document.createElement("div");
      rowB.className = "tree-row is-file selected";
      rowB.dataset.path = "/workspace/b.ppy";
      const rowDir = document.createElement("div");
      rowDir.className = "tree-row is-dir selected";
      rowDir.dataset.path = "/workspace/sub";
      fileTreeEl.append(rowA, rowB, rowDir);

      let activeTab: TabDoc | undefined = {
        id: 1,
        kind: "notebook",
        path: "/workspace/a.ppy",
        untitledName: "untitled-1.ppy",
        content: "",
        dirty: false,
      };

      const explorer = createFileExplorerController({
        getRootDir: () => "/workspace",
        setRootDir: () => {},
        getCurrentPath: () => activeTab?.path ?? null,
        setCurrentPath: () => {},
        getCurrentConfig: () => null,
        getActiveInterpreterPath: () => null,
        getWorkspaceRoots: () => [],
        setWorkspaceRoots: () => {},
        getExcludedWorkspacePaths: () => [],
        setExcludedWorkspacePaths: () => {},
        getActiveProjectPath: () => null,
        setActiveProjectPath: () => {},
        getHasCustomWorkspaceState: () => false,
        setHasCustomWorkspaceState: () => {},
        getTabs: () => (activeTab ? [activeTab] : []),
        getActiveTabId: () => activeTab?.id ?? 0,
        setActiveTabId: () => {},
        getActiveTab: () => activeTab,
        setStatus: () => {},
        requireTauri: () => false,
        openContextMenu: () => {},
        buildCopyPathAction: () => ({ label: "Copy Path" }),
        syncRootDirFromWorkspace: () => {},
        saveSessionState: () => {},
        saveActiveTabSnapshot: () => {},
        renderTabsBar: () => {},
        updateTitle: () => {},
        createNewTab: () => activeTab!,
        switchToTab: () => {},
        closeTab: () => {},
        closeTabsWhere: () => {},
        openSettingsTab: () => false,
        resetSession: async () => true,
        refreshPython: async () => {},
        applyHierarchicalConfig: async () => null,
        applyConstantOverridesEverywhere: () => {},
        updateActiveInterpreterUI: () => {},
        autoSelectWorkspacePython: async () => {},
        openIpynbImportDialog: async () => {},
        insertMediaCellWithFile: () => {},
        isSupportedFilePath: () => true,
        isImagePath: () => false,
        isPdfPath: () => false,
        isCsvPath: () => false,
        isLatexPath: () => false,
        resolveTabKindForPath: () => "notebook",
        loadOutputsSidecarForTab: async () => {},
        sidebarEl,
        fileTreeEl,
        sidebarRootNameEl,
        attachDialogLightDismiss: () => {},
      });

      explorer.highlightActiveFileInTree();
      expect(fileTreeEl.querySelectorAll(".tree-row.active").length).toBe(1);
      expect(fileTreeEl.querySelectorAll(".tree-row.selected").length).toBe(0);
      expect(rowA.classList.contains("active")).toBe(true);
      expect(rowB.classList.contains("active")).toBe(false);

      // Switch to tab B -> only B is highlighted
      activeTab = { ...activeTab, id: 2, path: "/workspace/b.ppy" };
      explorer.highlightActiveFileInTree();
      expect(fileTreeEl.querySelectorAll(".tree-row.active").length).toBe(1);
      expect(rowA.classList.contains("active")).toBe(false);
      expect(rowB.classList.contains("active")).toBe(true);

      // Switch to Settings tab -> no file is highlighted
      activeTab = { ...activeTab, id: 3, kind: "settings", path: null };
      explorer.highlightActiveFileInTree();
      expect(fileTreeEl.querySelectorAll(".tree-row.active").length).toBe(0);

      sidebarEl.remove();
    });
  });
});
