import katex from "katex";
import * as backend from "../backend";
import type { CellState, MenuAction, NotebookOutputsFile, SavedCellOutput, TabDoc } from "../types";
import { applyCellOutputView, renderCellTables } from "./tableRenderer";

export interface OutputsManagerDeps {
  getCells: () => CellState[];
  getCurrentPath: () => string | null;
  getTabs: () => TabDoc[];
  getActiveTabId: () => number;
  getExecCounter: () => number;
  setExecCounter: (val: number) => void;
  getSessionRuntimeExports: () => Record<string, string>;
  setSessionRuntimeExports: (val: Record<string, string>) => void;
  setStatus: (text: string) => void;
  requireTauri: () => boolean;
  openContextMenu: (x: number, y: number, items: MenuAction[]) => void;
  openPlotLightbox: (
    b64: string,
    meta: backend.PlotMeta | undefined,
    title: string,
    cell?: CellState,
    cellIdx?: number,
    plotIdx?: number,
    totalPlots?: number,
  ) => void;
  pinPlotItem: (b64: string, meta: backend.PlotMeta | undefined, title: string) => void;
  rememberPlotDir: (savedPath: string) => void;
  getPlotDefaultPath: (cell: CellState, cellIdx: number, plotIdx: number, totalPlots: number, ext: string) => string;
  renderSessionExports: (allExports?: Record<string, string>) => void;
  updateCellCollapseUI: (cell: CellState) => void;
  updateCollapseToolbarButtons: () => void;
  renderOutline: () => void;
  renumberCells: () => void;
  refreshFileTree: () => Promise<void>;
  isCsvPath: (path: string | null | undefined) => boolean;
  isLatexPath: (path: string | null | undefined) => boolean;
}

export interface OutputsManagerController {
  snapshotNotebookOutputs: (includePlotMeta?: boolean) => NotebookOutputsFile;
  renderExportedBar: (bar: HTMLDivElement, exported: Record<string, string>) => void;
  applySavedCellOutput: (
    cell: CellState,
    out: SavedCellOutput,
    cellIdx: number,
    fromDisk?: boolean,
  ) => boolean;
  restoreNotebookOutputs: (snapshot: NotebookOutputsFile, fromDisk?: boolean) => void;
  writeOutputsSidecarNow: (notebookPath?: string | null) => Promise<void>;
  scheduleWriteOutputsSidecar: (immediate?: boolean) => void;
  loadOutputsSidecarForTab: (tabId: number, filePath: string) => Promise<void>;
}

export function createOutputsManagerController(
  deps: OutputsManagerDeps,
): OutputsManagerController {
  function getOutputsSidecarPath(notebookPath: string): string {
    const sepIdx = Math.max(notebookPath.lastIndexOf("/"), notebookPath.lastIndexOf("\\"));
    const dir = sepIdx >= 0 ? notebookPath.slice(0, sepIdx + 1) : "";
    const file = sepIdx >= 0 ? notebookPath.slice(sepIdx + 1) : notebookPath;
    const dotIdx = file.lastIndexOf(".");
    const stem = dotIdx > 0 ? file.slice(0, dotIdx) : file;
    return `${dir}.${stem}.ppyout`;
  }

  function serializeCellOutput(cell: CellState, includePlotMeta = true): SavedCellOutput | null {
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
      ...(includePlotMeta && cell.lastPlotMeta && cell.lastPlotMeta.length > 0
        ? { plotMeta: [...cell.lastPlotMeta] }
        : {}),
      latex: cell.lastLatex,
      tableViewMode: cell.tableViewMode,
    };
  }

  function snapshotNotebookOutputs(includePlotMeta = true): NotebookOutputsFile {
    return {
      version: 1,
      execCounter: deps.getExecCounter(),
      allExports: { ...deps.getSessionRuntimeExports() },
      cells: deps.getCells().map((c) => serializeCellOutput(c, includePlotMeta)),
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
        deps.openPlotLightbox(b64, meta, plotTitle, cell, cellIdx, plotIdx, plots.length);
      });
      img.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const defaultPng = deps.getPlotDefaultPath(cell, cellIdx, plotIdx, plots.length, "png");
        const defaultSvg = deps.getPlotDefaultPath(cell, cellIdx, plotIdx, plots.length, "svg");
        const defaultPdf = deps.getPlotDefaultPath(cell, cellIdx, plotIdx, plots.length, "pdf");

        deps.openContextMenu(e.clientX, e.clientY, [
          {
            label: "🔍 Inspect / Zoom Plot",
            run: () => deps.openPlotLightbox(b64, meta, plotTitle, cell, cellIdx, plotIdx, plots.length),
          },
          {
            label: "📌 Pin Plot for Comparison",
            run: () => deps.pinPlotItem(b64, meta, plotTitle),
          },
          { separator: true },
          {
            label: "💾 Save Plot as PNG…",
            run: async () => {
              try {
                const saved = await backend.savePlotPng(b64, defaultPng);
                if (saved) {
                  deps.rememberPlotDir(saved);
                  deps.setStatus(`Saved plot to ${saved}`);
                  await deps.refreshFileTree();
                }
              } catch (err) {
                deps.setStatus(`Failed to save plot: ${String(err)}`);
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
                        deps.rememberPlotDir(saved);
                        deps.setStatus(`Saved vector plot to ${saved}`);
                        await deps.refreshFileTree();
                      }
                    } catch (err) {
                      deps.setStatus(`Failed to save SVG: ${String(err)}`);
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
                        deps.rememberPlotDir(saved);
                        deps.setStatus(`Saved PDF plot to ${saved}`);
                        await deps.refreshFileTree();
                      }
                    } catch (err) {
                      deps.setStatus(`Failed to save PDF: ${String(err)}`);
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
                deps.setStatus("Copied plot image to clipboard");
              } catch (err) {
                deps.setStatus(`Could not copy image: ${String(err)}`);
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
    cell.copyLatexWrap.hidden = !cell.lastLatex;

    const hasNonLatexCopyableText = Boolean(
      cell.lastFullStdout ||
        cell.lastStderr ||
        Object.keys(cell.lastExported).length > 0 ||
        cell.lastTables.length > 0,
    );
    const hasOut = Boolean(hasNonLatexCopyableText || cell.lastLatex || plots.length > 0);
    cell.outputWrap.hidden = !hasOut;
    cell.outputWrap.classList.toggle("is-stale", hasOut && cell.outputStale);
    cell.staleBadgeEl.hidden = !(hasOut && cell.outputStale);
    cell.btnCopyOutput.hidden = !hasNonLatexCopyableText;
    return hasOut;
  }

  function restoreNotebookOutputs(snapshot: NotebookOutputsFile, fromDisk = false) {
    if (!fromDisk && typeof snapshot.execCounter === "number" && snapshot.execCounter > deps.getExecCounter()) {
      deps.setExecCounter(snapshot.execCounter);
    }
    const count = Math.min(deps.getCells().length, snapshot.cells?.length ?? 0);
    for (let i = 0; i < count; i++) {
      const out = snapshot.cells[i];
      if (out) {
        applySavedCellOutput(deps.getCells()[i], out, i, fromDisk);
        deps.updateCellCollapseUI(deps.getCells()[i]);
      }
    }
    deps.renumberCells();
    deps.updateCollapseToolbarButtons();
    if (!fromDisk && snapshot.allExports && Object.keys(snapshot.allExports).length > 0) {
      deps.renderSessionExports(snapshot.allExports);
    }
  }

  let outputsSaveTimer: number | undefined;

  async function writeOutputsSidecarNow(notebookPath: string | null = deps.getCurrentPath()): Promise<void> {
    if (!backend.inTauri || !notebookPath || deps.isCsvPath(notebookPath) || deps.isLatexPath(notebookPath)) return;
    const sidecarPath = getOutputsSidecarPath(notebookPath);
    const snapshot = snapshotNotebookOutputs(false);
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
    if (!backend.inTauri || !deps.getCurrentPath() || deps.isCsvPath(deps.getCurrentPath()) || deps.isLatexPath(deps.getCurrentPath())) return;
    const targetPath = deps.getCurrentPath();
    if (immediate) {
      void writeOutputsSidecarNow(targetPath);
      return;
    }
    outputsSaveTimer = window.setTimeout(() => {
      void writeOutputsSidecarNow(targetPath);
    }, 200);
  }

  async function loadOutputsSidecarForTab(tabId: number, filePath: string): Promise<void> {
    if (!backend.inTauri || deps.isCsvPath(filePath) || deps.isLatexPath(filePath)) return;
    try {
      const raw = await backend.readFileByPath(getOutputsSidecarPath(filePath));
      const parsed = JSON.parse(raw) as NotebookOutputsFile;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.cells)) return;
      const tab = deps.getTabs().find((t) => t.id === tabId);
      if (tab) {
        tab.savedOutputs = {
          ...parsed,
          cells: parsed.cells.map((c) => (c ? { ...c, outputStale: true } : null)),
        };
      }
      if (deps.getActiveTabId() === tabId && deps.getCurrentPath() === filePath) {
        restoreNotebookOutputs(parsed, true);
      }
    } catch {
      // Missing or unreadable sidecar is normal for new/clean notebooks
    }
  }


  return {
    snapshotNotebookOutputs,
    renderExportedBar,
    applySavedCellOutput,
    restoreNotebookOutputs,
    writeOutputsSidecarNow,
    scheduleWriteOutputsSidecar,
    loadOutputsSidecarForTab,
  };
}
