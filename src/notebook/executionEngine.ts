import { EditorView } from "@codemirror/view";
import * as backend from "../backend";
import { setDebugLine, setDoc } from "../editor/setup";
import { looksLikeCommentedMarkdownCell, uncommentMarkdownBlock } from "./parser";
import type { CellCollapseMode, CellState, ParsedCell, SavedCellOutput, TabDoc } from "../types";
import { parseStdoutPipeTables } from "./tableRenderer";

export interface ExecutionEngineDeps {
  getCells: () => CellState[];
  getCurrentPath: () => string | null;
  getRootDir: () => string | null;
  getActiveTab: () => TabDoc | undefined;
  getExecCounter: () => number;
  setExecCounter: (val: number) => void;
  incrementExecCounter: () => number;
  getSessionRuntimeExports: () => Record<string, string>;
  setSessionRuntimeExports: (val: Record<string, string>) => void;
  getLastFocusedCell: () => CellState | null;
  setStatus: (text: string) => void;
  requireTauri: () => boolean;
  serializeDocument: () => string;
  applySavedCellOutput: (cell: CellState, out: SavedCellOutput, cellIdx: number, fromDisk?: boolean) => boolean;
  renderSessionExports: (allExports?: Record<string, string>) => void;
  scheduleWriteOutputsSidecar: (immediate?: boolean) => void;
  saveActiveTabSnapshot: () => void;
  updateCellCollapseUI: (cell: CellState) => void;
  updateCollapseToolbarButtons: () => void;
  renderOutline: () => void;
  updateActiveInterpreterUI: (info: backend.PythonInterpreterInfo, fileBound?: boolean) => void;
  markDirty: () => void;
  refreshFileTree: () => Promise<void>;
  clearPlotReplStates: () => void;
  renumberCells: () => void;
  getActiveInterpreterPath: () => string | null;
  setCellCollapseMode: (cell: CellState, mode: CellCollapseMode, persist?: boolean) => void;
  ensureActiveTabInterpreter: () => Promise<void>;
  applyCellKindUI: (cell: CellState) => void;
  renderMediaCellViewer: (cell: CellState) => Promise<void>;
  createCellCard: (initial: ParsedCell, insertAt?: number) => CellState;
  persistCollapsedStateForActiveTab: () => void;
}

export interface ExecutionEngineController {
  runDepsCell: (cell: CellState) => Promise<boolean>;
  endDebugSession: () => void;
  startCellDebugging: (cell: CellState) => Promise<void>;
  handleDebugAction: (action: backend.DebugAction) => Promise<void>;
  getFocusedOrActiveCell: () => CellState | undefined;
  debugActiveCell: () => void;
  runSingleCell: (cell: CellState, advanceFocus: boolean) => Promise<boolean>;
  resetSession: (quiet?: boolean) => Promise<boolean>;
  runAllCells: () => Promise<boolean>;
  runAllAbove: (targetCell: CellState) => Promise<boolean>;
  runAllBelow: (targetCell: CellState) => Promise<boolean>;
  getActiveDebugSession: () => { targetCell: CellState } | null;
}

export function createExecutionEngineController(
  deps: ExecutionEngineDeps,
): ExecutionEngineController {

  async function runDepsCell(cell: CellState): Promise<boolean> {
    if (!deps.requireTauri()) return true;
    const reqs = cell.view.state.doc.toString().trim();
    if (!reqs) {
      deps.setStatus("No packages specified in dependencies cell");
      return true;
    }
    const baseDir = deps.getCurrentPath()
      ? deps.getCurrentPath()!.replace(/[\\/][^\\/]+$/, "")
      : (deps.getRootDir() ?? "");
    cell.depsLogPre.hidden = false;
    cell.depsLogPre.className = "cell-deps-log";
    cell.depsLogPre.textContent = "Installing dependencies…";
    deps.setStatus("Installing dependencies into virtual environment…");

    try {
      if (!cell.venvPath) {
        cell.venvPath = ".venv";
        cell.depsVenvBadge.textContent = ".venv";
      }
      let info = await backend.resolveVenv(baseDir, cell.venvPath);
      if (!info) {
        cell.depsLogPre.textContent = `Virtual environment '${cell.venvPath}' not found. Creating it now…\n`;
        info = await backend.createVenv(baseDir, cell.venvPath);
        deps.updateActiveInterpreterUI(info);
      } else if (info.path !== deps.getActiveInterpreterPath()) {
        await backend.setPythonInterpreter(info.path);
        deps.updateActiveInterpreterUI(info);
      }

      const res = await backend.installRequirements(info.path, reqs, baseDir, true);
      cell.depsLogPre.textContent = res.log;
      if (res.success) {
        cell.depsLogPre.className = "cell-deps-log success";
        deps.setStatus("✓ Packages installed and synced to requirements.txt");
        return true;
      } else {
        cell.depsLogPre.className = "cell-deps-log error";
        deps.setStatus("✕ Package installation failed (see log in cell)");
        return false;
      }
    } catch (err) {
      cell.depsLogPre.textContent = `✕ Error: ${String(err)}`;
      cell.depsLogPre.className = "cell-deps-log error";
      deps.setStatus("✕ Error installing dependencies");
      return false;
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
    for (const c of deps.getCells()) {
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
      if (typeof ev.cell_index === "number" && ev.cell_index >= 1 && ev.cell_index <= deps.getCells().length) {
        targetCell = deps.getCells()[ev.cell_index - 1];
      }

      if (activeDebugSession.currentHighlightedCell !== targetCell) {
        activeDebugSession.currentHighlightedCell.view.dispatch({ effects: setDebugLine.of(null) });
        activeDebugSession.currentHighlightedCell = targetCell;
      }

      if (targetCell.collapseMode !== "expanded") {
        deps.setCellCollapseMode(targetCell, "expanded");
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
        const idx = deps.getCells().indexOf(targetCell);
        initiatingCell.debugFilenameEl.textContent = `(in Cell ${idx + 1})`;
      } else {
        initiatingCell.debugFilenameEl.textContent = "";
      }

      renderDebugLocals(initiatingCell.debugLocalsEl, ev.locals);
      deps.setStatus(`Paused at line ${clampedLine}`);
    } else if (ev.event === "finished") {
      const cell = activeDebugSession.targetCell;
      const idx = deps.getCells().indexOf(cell);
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

        deps.applySavedCellOutput(
          cell,
          {
            runCount: deps.incrementExecCounter(),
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
        deps.renumberCells();
        deps.renderSessionExports(res.all_exports);
        deps.scheduleWriteOutputsSidecar();
      }
      deps.setStatus(`Debugging cell ${idx + 1} completed.`);
    } else if (ev.event === "error") {
      deps.setStatus(`Debugger error: ${ev.error || "Unknown error"}`);
      endDebugSession();
    }
  }

  async function startCellDebugging(cell: CellState) {
    if (cell.kind !== "code") return;
    if (!deps.requireTauri()) return;

    if (activeDebugSession) {
      await handleDebugAction("stop");
    }
    await deps.ensureActiveTabInterpreter();

    const idx = deps.getCells().indexOf(cell);
    deps.setStatus(`Starting debugger on cell ${idx + 1}…`);
    if (cell.collapseMode !== "expanded") {
      deps.setCellCollapseMode(cell, "expanded");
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
        deps.getCurrentPath(),
        deps.getRootDir(),
        idx + 1,
        deps.serializeDocument(),
      );
      handleDebugEvent(ev);
    } catch (err) {
      deps.setStatus(`Failed to start debugger: ${String(err)}`);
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
      deps.setStatus(`Debug error: ${String(err)}`);
      endDebugSession();
    }
  }

  function getFocusedOrActiveCell(): CellState | undefined {
    const focused = deps.getCells().find((c) => c.view.hasFocus);
    if (focused) return focused;
    const inDom = deps.getCells().find((c) => c.el.contains(document.activeElement));
    if (inDom) return inDom;
    return deps.getCells().find((c) => c.kind === "code") ?? deps.getCells()[0];
  }

  function debugActiveCell() {
    const target = getFocusedOrActiveCell();
    if (target && target.kind === "code") {
      void startCellDebugging(target);
    } else {
      deps.setStatus("Select a Python code cell to debug.");
    }
  }

  async function runSingleCell(cell: CellState, advanceFocus: boolean): Promise<boolean> {
    const idx = deps.getCells().indexOf(cell);

    if (cell.kind === "deps") {
      const ok = await runDepsCell(cell);
      if (advanceFocus && idx + 1 < deps.getCells().length) {
        if (deps.getCells()[idx + 1].collapseMode !== "expanded") deps.setCellCollapseMode(deps.getCells()[idx + 1], "expanded");
        deps.getCells()[idx + 1].view.focus();
      }
      return ok;
    }

    if (cell.kind === "markdown") {
      const curDoc = cell.view.state.doc.toString();
      if (looksLikeCommentedMarkdownCell(curDoc)) {
        setDoc(cell.view, uncommentMarkdownBlock(curDoc));
      }
      cell.mdEditing = false;
      deps.applyCellKindUI(cell);
      deps.setStatus(`Rendered Markdown cell ${idx + 1}`);
      if (advanceFocus && idx + 1 < deps.getCells().length) {
        if (deps.getCells()[idx + 1].collapseMode !== "expanded") deps.setCellCollapseMode(deps.getCells()[idx + 1], "expanded");
        deps.getCells()[idx + 1].view.focus();
      }
      return true;
    }

    if (cell.kind === "media") {
      await deps.renderMediaCellViewer(cell);
      return true;
    }

    if (!deps.requireTauri()) return true;
    await deps.ensureActiveTabInterpreter();
    deps.setStatus(`Running cell ${idx + 1}…`);
    cell.el.classList.add("running");

    try {
      const res = await backend.runCell(
        cell.view.state.doc.toString(),
        deps.getCurrentPath(),
        deps.getRootDir(),
        idx + 1,
        deps.serializeDocument(),
      );
      const structuredTables = res.tables ?? [];
      const tables =
        structuredTables.length > 0
          ? structuredTables
          : !res.stderr && res.stdout
            ? parseStdoutPipeTables(res.stdout)
            : [];
      const pipeFallbackUsed = structuredTables.length === 0 && tables.length > 0;

      const hasOut = deps.applySavedCellOutput(
        cell,
        {
          runCount: deps.incrementExecCounter(),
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
      deps.renumberCells();
      deps.renderSessionExports(res.all_exports);
      deps.scheduleWriteOutputsSidecar();
      deps.setStatus(`Cell ${idx + 1} finished (exit code ${res.code})`);
      if (res.code !== 0 && cell.collapseMode !== "expanded") {
        deps.setCellCollapseMode(cell, "expanded");
      } else if (cell.collapseMode === "output-only" && !hasOut) {
        deps.setCellCollapseMode(cell, "collapsed");
      } else {
        deps.updateCellCollapseUI(cell);
      }

      if (advanceFocus) {
        if (idx + 1 < deps.getCells().length) {
          if (deps.getCells()[idx + 1].collapseMode !== "expanded") deps.setCellCollapseMode(deps.getCells()[idx + 1], "expanded");
          deps.getCells()[idx + 1].view.focus();
        } else {
          const next = deps.createCellCard({ kind: "code", title: "", source: "" });
          deps.markDirty();
          next.view.focus();
        }
      }
      return res.code === 0;
    } catch (e) {
      if (cell.collapseMode !== "expanded") deps.setCellCollapseMode(cell, "expanded");
      cell.outputStale = false;
      cell.outputWrap.classList.remove("is-stale");
      cell.staleBadgeEl.hidden = true;
      cell.lastStderr = String(e);
      cell.lastLatex = null;
      cell.copyLatexWrap.hidden = true;
      cell.latexWrap.hidden = true;
      delete cell.latexWrap.dataset.latex;
      cell.latexWrap.innerHTML = "";
      cell.outputWrap.hidden = false;
      cell.outputPre.hidden = false;
      cell.outputPre.textContent = String(e);
      cell.btnCopyOutput.hidden = false;
      deps.scheduleWriteOutputsSidecar();
      deps.setStatus("Error");
      return false;
    } finally {
      cell.el.classList.remove("running");
    }
  }

  async function resetSession(quiet = false): Promise<boolean> {
    endDebugSession();
    deps.clearPlotReplStates();
    if (!deps.requireTauri()) return true;
    await backend.resetSession();
    deps.setExecCounter(0);
    for (const c of deps.getCells()) {
      c.runCount = null;
      c.outputStale = false;
      c.outputWrap.hidden = true;
      c.outputWrap.classList.remove("has-table-toggle", "is-stale");
      c.staleBadgeEl.hidden = true;
      c.tableModeGroup.hidden = true;
      c.copyLatexWrap.hidden = true;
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
      deps.updateCellCollapseUI(c);
    }
    deps.renumberCells();
    deps.updateCollapseToolbarButtons();
    if (!quiet) deps.persistCollapsedStateForActiveTab();
    deps.renderSessionExports({});
    if (!quiet) deps.scheduleWriteOutputsSidecar(true);
    if (!quiet) deps.setStatus("Session reset (all exported variables cleared)");
    return true;
  }

  async function runCellsRange(startIdx: number, endIdx: number, resetBefore: boolean): Promise<boolean> {
    if (!deps.requireTauri()) return true;
    const curKind = deps.getActiveTab()?.kind;
    if (curKind === "csv" || curKind === "settings" || curKind === "latex") return true;
    if (resetBefore) {
      await resetSession(true);
    }
    const from = Math.max(0, startIdx);
    const to = Math.min(deps.getCells().length - 1, endIdx);
    for (let i = from; i <= to; i++) {
      const c = deps.getCells()[i];
      if (c.kind === "deps") {
        const ok = await runDepsCell(c);
        if (!ok) break;
        continue;
      }
      if (c.kind === "markdown") {
        c.mdEditing = false;
        deps.applyCellKindUI(c);
        continue;
      }
      if (c.kind === "media") {
        await deps.renderMediaCellViewer(c);
        continue;
      }
      const ok = await runSingleCell(c, false);
      if (!ok) break;
    }
    return true;
  }

  async function runAllCells(): Promise<boolean> {
    return runCellsRange(0, deps.getCells().length - 1, true);
  }

  async function runAllAbove(targetCell: CellState): Promise<boolean> {
    const idx = deps.getCells().indexOf(targetCell);
    if (idx <= 0) return true;
    return runCellsRange(0, idx - 1, true);
  }

  async function runAllBelow(targetCell: CellState): Promise<boolean> {
    const idx = deps.getCells().indexOf(targetCell);
    if (idx === -1) return true;
    return runCellsRange(idx, deps.getCells().length - 1, false);
  }


  return {
    runDepsCell,
    endDebugSession,
    startCellDebugging,
    handleDebugAction,
    getFocusedOrActiveCell,
    debugActiveCell,
    runSingleCell,
    resetSession,
    runAllCells,
    runAllAbove,
    runAllBelow,
    getActiveDebugSession: () => activeDebugSession,
  };
}
