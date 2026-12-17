import type { EditorView } from "@codemirror/view";
import * as backend from "../backend";
import { createEditor, setDoc } from "../editor/setup";
import { replaceSymbolsInIdent } from "../editor/symbols";
import type { CellState, PinnedPlotItem } from "../types";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface PlotGalleryDeps {
  getCells: () => CellState[];
  setStatus: (text: string) => void;
  requireTauri: () => boolean;
  rememberPlotDir: (savedPath: string) => void;
  getPlotDefaultPath: (cell: CellState, cellIdx: number, plotIdx: number, totalPlots: number, ext: string) => string;
  serializeDocument: () => string;
  scheduleWriteOutputsSidecar: (immediate?: boolean) => void;
  saveActiveTabSnapshot: () => void;
  scanVariableDescriptionsInCells: () => Map<string, string>;
}

export interface PlotGalleryController {
  pinPlotItem: (b64: string, meta: backend.PlotMeta | undefined, title: string) => void;
  openPlotLightbox: (
    b64: string,
    meta: backend.PlotMeta | undefined,
    title: string,
    cell?: CellState,
    cellIdx?: number,
    plotIdx?: number,
    totalPlots?: number,
  ) => void;
  clearPlotReplStates: () => void;
}

export interface BoxZoomTransform {
  scale: number;
  tx: number;
  ty: number;
}

export interface BoxZoomAxesTarget {
  axIdx: number;
  xlim: [number, number];
  ylim: [number, number];
  snippet: string;
}

export function formatPyLimit(value: number, peerValue: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return "0";
  const span = Math.abs(peerValue - value);
  const maxAbs = Math.max(Math.abs(value), Math.abs(peerValue));
  let sigFigs = 6;
  if (span > 0 && maxAbs > 0) {
    const needed = Math.ceil(Math.log10(maxAbs / span)) + 3;
    sigFigs = Math.max(6, Math.min(12, needed));
  }
  const rounded = Number(value.toPrecision(sigFigs));
  if (rounded === 0) return "0";
  const abs = Math.abs(rounded);
  if (abs < 1e-4 || abs >= 1e6) {
    return rounded.toExponential(Math.max(2, sigFigs - 1)).replace(/\.?0+e/, "e");
  }
  return String(rounded);
}

export function buildSetLimitsSnippet(
  axIdx: number,
  xlim: [number, number],
  ylim: [number, number],
): string {
  const target = axIdx === 0 ? "ax" : `axes[${axIdx}]`;
  const x0 = formatPyLimit(xlim[0], xlim[1]);
  const x1 = formatPyLimit(xlim[1], xlim[0]);
  const y0 = formatPyLimit(ylim[0], ylim[1]);
  const y1 = formatPyLimit(ylim[1], ylim[0]);
  return `${target}.set_xlim(${x0}, ${x1}); ${target}.set_ylim(${y0}, ${y1})`;
}

export function computeBoxZoomAxesTarget(params: {
  normLeft: number;
  normRight: number;
  normTop: number;
  normBottom: number;
  axes: backend.PlotAxesMeta[];
}): BoxZoomAxesTarget | null {
  const { normLeft, normRight, normTop, normBottom, axes } = params;
  if (!axes.length) return null;
  const rLeft = Math.min(normLeft, normRight);
  const rRight = Math.max(normLeft, normRight);
  const rTop = Math.min(normTop, normBottom);
  const rBottom = Math.max(normTop, normBottom);

  let bestIdx = -1;
  let bestArea = 0;
  let bestOv = { left: 0, right: 0, top: 0, bottom: 0 };

  for (let i = 0; i < axes.length; i++) {
    const ax = axes[i];
    const ovLeft = Math.max(rLeft, ax.left);
    const ovRight = Math.min(rRight, ax.right);
    const ovTop = Math.max(rTop, ax.top);
    const ovBottom = Math.min(rBottom, ax.bottom);
    if (ovRight > ovLeft && ovBottom > ovTop) {
      const area = (ovRight - ovLeft) * (ovBottom - ovTop);
      if (area > bestArea) {
        bestArea = area;
        bestIdx = i;
        bestOv = { left: ovLeft, right: ovRight, top: ovTop, bottom: ovBottom };
      }
    }
  }

  if (bestIdx < 0) return null;
  const ax = axes[bestIdx];
  const w = ax.right - ax.left;
  const h = ax.bottom - ax.top;
  if (w <= 0 || h <= 0) return null;

  const mapX = (nx: number): number => {
    const u = (nx - ax.left) / w;
    if (ax.xscale === "log" && ax.xlim[0] > 0 && ax.xlim[1] > 0) {
      const l0 = Math.log10(ax.xlim[0]);
      const l1 = Math.log10(ax.xlim[1]);
      return 10 ** (l0 + u * (l1 - l0));
    }
    return ax.xlim[0] + u * (ax.xlim[1] - ax.xlim[0]);
  };

  const mapY = (ny: number): number => {
    const v = (ax.bottom - ny) / h;
    if (ax.yscale === "log" && ax.ylim[0] > 0 && ax.ylim[1] > 0) {
      const l0 = Math.log10(ax.ylim[0]);
      const l1 = Math.log10(ax.ylim[1]);
      return 10 ** (l0 + v * (l1 - l0));
    }
    return ax.ylim[0] + v * (ax.ylim[1] - ax.ylim[0]);
  };

  const x0 = mapX(bestOv.left);
  const x1 = mapX(bestOv.right);
  const y0 = mapY(bestOv.bottom);
  const y1 = mapY(bestOv.top);

  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(y1) ||
    x0 === x1 ||
    y0 === y1
  ) {
    return null;
  }

  const xlim: [number, number] = [x0, x1];
  const ylim: [number, number] = [y0, y1];
  return {
    axIdx: bestIdx,
    xlim,
    ylim,
    snippet: buildSetLimitsSnippet(bestIdx, xlim, ylim),
  };
}

/**
 * Computes new Matplotlib axis limits for a cursor-anchored mouse wheel zoom
 * (factor < 1 zooms in, factor > 1 zooms out). Always updates xlim/ylim cleanly
 * instead of CSS-scaling the image bitmap.
 */
export function computeWheelZoomAxesTarget(params: {
  normX: number;
  normY: number;
  factor: number;
  axes: backend.PlotAxesMeta[];
}): BoxZoomAxesTarget | null {
  const { normX, normY, factor, axes } = params;
  if (!axes.length || !Number.isFinite(factor) || factor <= 0 || factor === 1) return null;

  let axIdx = axes.findIndex(
    (ax) => normX >= ax.left && normX <= ax.right && normY >= ax.top && normY <= ax.bottom,
  );
  const insideAxes = axIdx >= 0;
  if (axIdx < 0) axIdx = 0;

  const ax = axes[axIdx];
  const w = ax.right - ax.left;
  const h = ax.bottom - ax.top;
  if (w <= 0 || h <= 0) return null;

  const u = insideAxes ? Math.max(0, Math.min(1, (normX - ax.left) / w)) : 0.5;
  const v = insideAxes ? Math.max(0, Math.min(1, (ax.bottom - normY) / h)) : 0.5;

  const scaleAxis = (lim: [number, number], frac: number, isLog: boolean): [number, number] | null => {
    const [a0, a1] = lim;
    if (!Number.isFinite(a0) || !Number.isFinite(a1) || a0 === a1) return null;
    if (isLog && a0 > 0 && a1 > 0) {
      const l0 = Math.log10(a0);
      const l1 = Math.log10(a1);
      const lc = l0 + frac * (l1 - l0);
      const n0 = 10 ** (lc - (lc - l0) * factor);
      const n1 = 10 ** (lc + (l1 - lc) * factor);
      return Number.isFinite(n0) && Number.isFinite(n1) && n0 !== n1 ? [n0, n1] : null;
    }
    const c = a0 + frac * (a1 - a0);
    const n0 = c - (c - a0) * factor;
    const n1 = c + (a1 - c) * factor;
    return Number.isFinite(n0) && Number.isFinite(n1) && n0 !== n1 ? [n0, n1] : null;
  };

  const nextX = scaleAxis(ax.xlim, u, ax.xscale === "log");
  const nextY = scaleAxis(ax.ylim, v, ax.yscale === "log");
  if (!nextX || !nextY) return null;

  return {
    axIdx,
    xlim: nextX,
    ylim: nextY,
    snippet: buildSetLimitsSnippet(axIdx, nextX, nextY),
  };
}

/**
 * Computes new Matplotlib axis limits after dragging in Pan mode.
 */
export function computePanAxesTarget(params: {
  startNormX: number;
  startNormY: number;
  curNormX: number;
  curNormY: number;
  axes: backend.PlotAxesMeta[];
}): BoxZoomAxesTarget | null {
  const { startNormX, startNormY, curNormX, curNormY, axes } = params;
  if (!axes.length) return null;

  let axIdx = axes.findIndex(
    (ax) =>
      startNormX >= ax.left &&
      startNormX <= ax.right &&
      startNormY >= ax.top &&
      startNormY <= ax.bottom,
  );
  if (axIdx < 0) axIdx = 0;

  const ax = axes[axIdx];
  const w = ax.right - ax.left;
  const h = ax.bottom - ax.top;
  if (w <= 0 || h <= 0) return null;

  const du = (curNormX - startNormX) / w;
  const dv = (startNormY - curNormY) / h; // normalized Y goes top->bottom, data Y goes bottom->top
  if (Math.abs(du) < 1e-4 && Math.abs(dv) < 1e-4) return null;

  const shiftAxis = (lim: [number, number], deltaFrac: number, isLog: boolean): [number, number] | null => {
    const [a0, a1] = lim;
    if (!Number.isFinite(a0) || !Number.isFinite(a1) || a0 === a1) return null;
    if (isLog && a0 > 0 && a1 > 0) {
      const l0 = Math.log10(a0);
      const l1 = Math.log10(a1);
      const shift = deltaFrac * (l1 - l0);
      const n0 = 10 ** (l0 - shift);
      const n1 = 10 ** (l1 - shift);
      return Number.isFinite(n0) && Number.isFinite(n1) && n0 !== n1 ? [n0, n1] : null;
    }
    const shift = deltaFrac * (a1 - a0);
    const n0 = a0 - shift;
    const n1 = a1 - shift;
    return Number.isFinite(n0) && Number.isFinite(n1) && n0 !== n1 ? [n0, n1] : null;
  };

  const nextX = shiftAxis(ax.xlim, du, ax.xscale === "log");
  const nextY = shiftAxis(ax.ylim, dv, ax.yscale === "log");
  if (!nextX || !nextY) return null;

  return {
    axIdx,
    xlim: nextX,
    ylim: nextY,
    snippet: buildSetLimitsSnippet(axIdx, nextX, nextY),
  };
}

export function computeBoxZoomTransform(params: {
  currentScale: number;
  currentTx: number;
  currentTy: number;
  stageWidth: number;
  stageHeight: number;
  selLeft: number;
  selTop: number;
  selWidth: number;
  selHeight: number;
  minScale?: number;
  maxScale?: number;
  fillRatio?: number;
}): BoxZoomTransform | null {
  const {
    currentScale,
    currentTx,
    currentTy,
    stageWidth,
    stageHeight,
    selLeft,
    selTop,
    selWidth,
    selHeight,
    minScale = 0.5,
    maxScale = 32,
    fillRatio = 0.92,
  } = params;
  if (selWidth < 8 || selHeight < 8 || stageWidth <= 0 || stageHeight <= 0 || currentScale <= 0) {
    return null;
  }
  const factor = Math.min((stageWidth * fillRatio) / selWidth, (stageHeight * fillRatio) / selHeight);
  const nextScale = Math.max(minScale, Math.min(maxScale, currentScale * factor));
  const actualRatio = nextScale / currentScale;
  const selCx = selLeft + selWidth / 2 - stageWidth / 2;
  const selCy = selTop + selHeight / 2 - stageHeight / 2;
  return {
    scale: nextScale,
    tx: (currentTx - selCx) * actualRatio,
    ty: (currentTy - selCy) * actualRatio,
  };
}

export function createPlotGalleryController(deps: PlotGalleryDeps): PlotGalleryController {
  let nextPinnedId = 1;
  const pinnedPlots: PinnedPlotItem[] = [];

  function pinPlotItem(b64: string, meta: backend.PlotMeta | undefined, title: string): void {
    const now = new Date();
    const timeLabel = now.toTimeString().slice(0, 8);
    pinnedPlots.push({ id: nextPinnedId++, b64, meta, title, timeLabel });
    renderPinnedPlots();
    deps.setStatus(`Pinned plot from "${title}"`);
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

  interface AxesZoomStep {
    axIdx: number;
    xlim: [number, number];
    ylim: [number, number];
  }

  interface PlotReplClientState {
    b64: string;
    meta: backend.PlotMeta;
    history: string[];
    logs: PlotReplLogEntry[];
    axesZoomStack: AxesZoomStep[];
    initialAxesLimits: Map<number, { xlim: [number, number]; ylim: [number, number] }>;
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
    visualZoomStack: BoxZoomTransform[];
    lastCoordText: string;
  }

  let lbState: LightboxState | null = null;
  let boxZoomMode = true;

  function defaultLightboxHint(meta?: backend.PlotMeta): string {
    const canAxesZoom = Boolean(lbState?.isEditable && meta?.plot_id && meta?.axes?.length);
    const dragHint = boxZoomMode
      ? canAxesZoom
        ? "Drag box to zoom axes (set_xlim/ylim)"
        : "Drag box to zoom"
      : "Drag to pan · Alt+Drag box zoom";
    return meta && meta.axes.length > 0
      ? `Hover over axes for (x, y) · ${dragHint} · Wheel to zoom · Shift+Drag to measure Δ`
      : `${dragHint} · Wheel to zoom`;
  }

  function syncReplToggleButton(): void {
    const btnRepl = document.getElementById("btn-lb-toggle-repl") as HTMLButtonElement | null;
    const replAside = document.getElementById("plot-lightbox-repl");
    if (!btnRepl || !replAside) return;
    const isOpen = !replAside.hidden;
    btnRepl.classList.toggle("is-active", isOpen);
    btnRepl.setAttribute("aria-pressed", String(isOpen));
  }

  function syncZoomBackButton(): void {
    const btnBack = document.getElementById("btn-lb-zoom-back") as HTMLButtonElement | null;
    if (!btnBack) return;
    const plotId = lbState?.meta?.plot_id;
    const st = plotId ? plotReplStates.get(plotId) : undefined;
    const hasAxesUndo = Boolean(lbState?.isEditable && st && st.axesZoomStack.length > 0);
    const hasVisualUndo = Boolean(lbState && lbState.visualZoomStack.length > 0);
    btnBack.disabled = plotReplBusy || (!hasAxesUndo && !hasVisualUndo);
  }

  function renderPlotLightboxImage(): void {
    if (!lbState) return;
    const img = $<HTMLImageElement>("plot-lightbox-img");
    const coordsEl = $("plot-lightbox-coords");
    const btnSvg = $<HTMLButtonElement>("btn-lb-save-svg");
    const btnPdf = $<HTMLButtonElement>("btn-lb-save-pdf");
    const meta = lbState.meta;

    coordsEl.textContent = defaultLightboxHint(meta);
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
    const xminIn = document.getElementById("plot-qc-xmin") as HTMLInputElement | null;
    const xmaxIn = document.getElementById("plot-qc-xmax") as HTMLInputElement | null;
    const yminIn = document.getElementById("plot-qc-ymin") as HTMLInputElement | null;
    const ymaxIn = document.getElementById("plot-qc-ymax") as HTMLInputElement | null;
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
    if (xminIn) xminIn.disabled = disabled;
    if (xmaxIn) xmaxIn.disabled = disabled;
    if (yminIn) yminIn.disabled = disabled;
    if (ymaxIn) ymaxIn.disabled = disabled;
    btnGrid.disabled = disabled;
    btnXScale.disabled = disabled;
    btnYScale.disabled = disabled;
    selLegend.disabled = disabled;
    selFont.disabled = disabled;

    if (!ax) {
      if (xminIn) xminIn.value = "";
      if (xmaxIn) xmaxIn.value = "";
      if (yminIn) yminIn.value = "";
      if (ymaxIn) ymaxIn.value = "";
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
    if (xminIn && document.activeElement !== xminIn) {
      xminIn.value = formatPyLimit(ax.xlim[0], ax.xlim[1]);
    }
    if (xmaxIn && document.activeElement !== xmaxIn) {
      xmaxIn.value = formatPyLimit(ax.xlim[1], ax.xlim[0]);
    }
    if (yminIn && document.activeElement !== yminIn) {
      yminIn.value = formatPyLimit(ax.ylim[0], ax.ylim[1]);
    }
    if (ymaxIn && document.activeElement !== ymaxIn) {
      ymaxIn.value = formatPyLimit(ax.ylim[1], ax.ylim[0]);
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
    syncZoomBackButton();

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
        axesZoomStack: [],
        initialAxesLimits: new Map(),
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
    if (!deps.requireTauri()) return;
    const source = rawSource.trim();
    if (!source) return;

    const plotId = lbState.meta.plot_id;
    plotReplBusy = true;
    renderPlotReplPanel();

    try {
      const docSource = deps.getCells()
        .filter((c) => c.kind === "code")
        .map((c) => c.view.state.doc.toString())
        .join("\n\n");
      const res = await backend.evalPlotCode(plotId, source, docSource);
      let st = plotReplStates.get(plotId);
      if (!st) {
        st = {
          b64: lbState.b64,
          meta: lbState.meta,
          history: [],
          logs: [],
          axesZoomStack: [],
          initialAxesLimits: new Map(),
        };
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
    if (!deps.requireTauri()) return;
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
          axesZoomStack: [],
          initialAxesLimits: new Map(),
        });
        renderPlotLightboxImage();
        deps.setStatus("Reset figure copy to initial plot state");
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
      deps.setStatus(`Failed to reset plot: ${String(err)}`);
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
          axesZoomStack: [],
          initialAxesLimits: new Map(),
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
      visualZoomStack: [],
      lastCoordText: "",
    };

    titleEl.textContent = title;
    renderPlotLightboxImage();
    canvas.style.transform = "translate(0px, 0px) scale(1)";
    $("plot-lb-crosshair-x").hidden = true;
    $("plot-lb-crosshair-y").hidden = true;
    $("plot-lb-measure-box").hidden = true;
    $("plot-lb-zoom-box").hidden = true;

    renderPlotReplPanel();
    syncReplToggleButton();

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
    const zoomBox = $("plot-lb-zoom-box");
    const btnBoxZoom = $<HTMLButtonElement>("btn-lb-box-zoom");
    const btnZoomBack = $<HTMLButtonElement>("btn-lb-zoom-back");

    const applyTransform = () => {
      if (!lbState) return;
      canvas.style.transform = `translate(${lbState.tx}px, ${lbState.ty}px) scale(${lbState.scale})`;
    };

    const resetVisualTransform = () => {
      if (!lbState) return;
      lbState.scale = 1;
      lbState.tx = 0;
      lbState.ty = 0;
      lbState.visualZoomStack = [];
      measureBox.hidden = true;
      zoomBox.hidden = true;
      applyTransform();
      syncZoomBackButton();
    };

    const resetLightboxZoom = () => {
      if (!lbState) return;
      resetVisualTransform();
      const plotId = lbState.meta?.plot_id;
      const st = plotId ? plotReplStates.get(plotId) : undefined;
      if (lbState.isEditable && plotId && st && st.initialAxesLimits.size > 0 && !plotReplBusy) {
        const snippets: string[] = [];
        for (const [axIdx, lims] of st.initialAxesLimits.entries()) {
          snippets.push(buildSetLimitsSnippet(axIdx, lims.xlim, lims.ylim));
        }
        st.axesZoomStack = [];
        st.initialAxesLimits.clear();
        syncZoomBackButton();
        void runPlotReplSnippet(snippets.join("; "));
      } else {
        coordsEl.textContent = defaultLightboxHint(lbState.meta);
      }
    };

    const stepBackZoom = () => {
      if (!lbState || plotReplBusy) return;
      if (lbState.visualZoomStack.length > 0) {
        const prev = lbState.visualZoomStack.pop()!;
        lbState.scale = prev.scale;
        lbState.tx = prev.tx;
        lbState.ty = prev.ty;
        applyTransform();
        syncZoomBackButton();
        return;
      }
      const plotId = lbState.meta?.plot_id;
      const st = plotId ? plotReplStates.get(plotId) : undefined;
      if (lbState.isEditable && plotId && st && st.axesZoomStack.length > 0) {
        const prev = st.axesZoomStack.pop()!;
        if (st.axesZoomStack.length === 0) {
          st.initialAxesLimits.clear();
        }
        syncZoomBackButton();
        void runPlotReplSnippet(buildSetLimitsSnippet(prev.axIdx, prev.xlim, prev.ylim));
      }
    };

    btnZoomBack.addEventListener("click", () => {
      stepBackZoom();
    });

    const syncBoxZoomModeUI = () => {
      btnBoxZoom.classList.toggle("is-active", boxZoomMode);
      btnBoxZoom.setAttribute("aria-pressed", String(boxZoomMode));
      btnBoxZoom.textContent = boxZoomMode ? "⬚ Box Zoom" : "✋ Pan";
      btnBoxZoom.title = boxZoomMode
        ? "Box Zoom active: drag a rectangle to zoom in (click to switch to Pan; Space+Drag or middle-drag also pans)"
        : "Pan mode active: drag to pan (click to switch to Box Zoom; Alt+Drag also box-zooms)";
      stage.classList.toggle("is-box-zoom", boxZoomMode);
      if (lbState) {
        coordsEl.textContent = defaultLightboxHint(lbState.meta);
      }
    };
    syncBoxZoomModeUI();

    btnBoxZoom.addEventListener("click", () => {
      boxZoomMode = !boxZoomMode;
      syncBoxZoomModeUI();
    });

    const recordAxesUndoSnapshot = (axIdx: number): void => {
      const plotId = lbState?.meta?.plot_id;
      const prevAx = lbState?.meta?.axes?.[axIdx];
      if (!plotId || !prevAx || !lbState?.meta) return;
      let st = plotReplStates.get(plotId);
      if (!st) {
        st = {
          b64: lbState.b64,
          meta: lbState.meta,
          history: [],
          logs: [],
          axesZoomStack: [],
          initialAxesLimits: new Map(),
        };
        plotReplStates.set(plotId, st);
      }
      if (!st.initialAxesLimits.has(axIdx)) {
        st.initialAxesLimits.set(axIdx, {
          xlim: [prevAx.xlim[0], prevAx.xlim[1]],
          ylim: [prevAx.ylim[0], prevAx.ylim[1]],
        });
      }
      st.axesZoomStack.push({
        axIdx,
        xlim: [prevAx.xlim[0], prevAx.xlim[1]],
        ylim: [prevAx.ylim[0], prevAx.ylim[1]],
      });
    };

    const showLockedZoomHint = () => {
      const msg = "Uruchom komórkę (▶ Run), aby przybliżać osie (set_xlim / set_ylim).";
      coordsEl.textContent = msg;
      deps.setStatus(msg);
    };

    let dragging = false;
    let measuring = false;
    let boxZooming = false;
    let spaceHeld = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let panStartNormX = 0;
    let panStartNormY = 0;
    let panCurNormX = 0;
    let panCurNormY = 0;
    let measureStartNormX = 0;
    let measureStartNormY = 0;
    let measureStartPxX = 0;
    let measureStartPxY = 0;
    let zoomStartStageX = 0;
    let zoomStartStageY = 0;
    let zoomCurStageX = 0;
    let zoomCurStageY = 0;
    let zoomStartNormX = 0;
    let zoomStartNormY = 0;
    let zoomCurNormX = 0;
    let zoomCurNormY = 0;
    let wheelPendingFactor = 1;
    let wheelNormX = 0.5;
    let wheelNormY = 0.5;
    let wheelTimer: number | undefined;

    dialog.addEventListener("cancel", (e) => {
      if (boxZooming) {
        e.preventDefault();
        boxZooming = false;
        zoomBox.hidden = true;
        if (lbState) coordsEl.textContent = defaultLightboxHint(lbState.meta);
      }
    });

    window.addEventListener("keydown", (e) => {
      if (!dialog.open) return;
      if (e.code === "Space" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) && !(e.target as HTMLElement | null)?.closest(".cm-editor")) {
        spaceHeld = true;
      }
      if (e.key === "Escape" && boxZooming) {
        e.preventDefault();
        boxZooming = false;
        zoomBox.hidden = true;
        if (lbState) coordsEl.textContent = defaultLightboxHint(lbState.meta);
      }
    });

    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") spaceHeld = false;
    });

    stage.addEventListener(
      "wheel",
      (e) => {
        if (!lbState) return;
        e.preventDefault();
        const plotId = lbState.meta?.plot_id;
        if (!lbState.isEditable || !plotId || !backend.inTauri || !lbState.meta?.axes?.length) {
          showLockedZoomHint();
          return;
        }
        if (plotReplBusy) return;

        const imgRect = img.getBoundingClientRect();
        if (imgRect.width <= 0 || imgRect.height <= 0) return;
        wheelNormX = (e.clientX - imgRect.left) / imgRect.width;
        wheelNormY = (e.clientY - imgRect.top) / imgRect.height;
        const stepFactor = e.deltaY < 0 ? 1 / 1.2 : 1.2;
        wheelPendingFactor = Math.max(0.05, Math.min(20, wheelPendingFactor * stepFactor));

        const preview = computeWheelZoomAxesTarget({
          normX: wheelNormX,
          normY: wheelNormY,
          factor: wheelPendingFactor,
          axes: lbState.meta.axes,
        });
        if (preview) {
          const xMin = Math.min(preview.xlim[0], preview.xlim[1]);
          const xMax = Math.max(preview.xlim[0], preview.xlim[1]);
          const yMin = Math.min(preview.ylim[0], preview.ylim[1]);
          const yMax = Math.max(preview.ylim[0], preview.ylim[1]);
          coordsEl.textContent = `Zoom: x ∈ [${formatCoordVal(xMin)}, ${formatCoordVal(xMax)}], y ∈ [${formatCoordVal(yMin)}, ${formatCoordVal(yMax)}]`;
        }

        clearTimeout(wheelTimer);
        wheelTimer = window.setTimeout(() => {
          const factorToApply = wheelPendingFactor;
          wheelPendingFactor = 1;
          if (!lbState || !lbState.isEditable || !lbState.meta?.axes?.length || plotReplBusy) return;
          const target = computeWheelZoomAxesTarget({
            normX: wheelNormX,
            normY: wheelNormY,
            factor: factorToApply,
            axes: lbState.meta.axes,
          });
          if (!target) return;
          recordAxesUndoSnapshot(target.axIdx);
          resetVisualTransform();
          void runPlotReplSnippet(target.snippet);
        }, 110);
      },
      { passive: false },
    );

    stage.addEventListener("dblclick", () => {
      resetLightboxZoom();
    });

    stage.addEventListener("mousedown", (e) => {
      if (!lbState) return;
      const imgRect = img.getBoundingClientRect();
      if (e.button === 1 || (e.button === 0 && spaceHeld)) {
        e.preventDefault();
        if (!lbState.isEditable || !lbState.meta?.plot_id || !lbState.meta?.axes?.length) {
          showLockedZoomHint();
          return;
        }
        dragging = true;
        stage.classList.add("is-panning");
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        if (imgRect.width > 0 && imgRect.height > 0) {
          panStartNormX = (e.clientX - imgRect.left) / imgRect.width;
          panStartNormY = (e.clientY - imgRect.top) / imgRect.height;
          panCurNormX = panStartNormX;
          panCurNormY = panStartNormY;
        }
        return;
      }
      if (e.button !== 0) return;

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
      } else if (boxZoomMode || e.altKey) {
        const stageRect = stage.getBoundingClientRect();
        boxZooming = true;
        zoomStartStageX = Math.max(0, Math.min(stageRect.width, e.clientX - stageRect.left));
        zoomStartStageY = Math.max(0, Math.min(stageRect.height, e.clientY - stageRect.top));
        zoomCurStageX = zoomStartStageX;
        zoomCurStageY = zoomStartStageY;
        if (imgRect.width > 0 && imgRect.height > 0) {
          zoomStartNormX = (e.clientX - imgRect.left) / imgRect.width;
          zoomStartNormY = (e.clientY - imgRect.top) / imgRect.height;
          zoomCurNormX = zoomStartNormX;
          zoomCurNormY = zoomStartNormY;
        }
        zoomBox.hidden = false;
        zoomBox.style.left = `${zoomStartStageX}px`;
        zoomBox.style.top = `${zoomStartStageY}px`;
        zoomBox.style.width = "0px";
        zoomBox.style.height = "0px";
      } else {
        if (!lbState.isEditable || !lbState.meta?.plot_id || !lbState.meta?.axes?.length) {
          showLockedZoomHint();
          return;
        }
        dragging = true;
        stage.classList.add("is-panning");
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        if (imgRect.width > 0 && imgRect.height > 0) {
          panStartNormX = (e.clientX - imgRect.left) / imgRect.width;
          panStartNormY = (e.clientY - imgRect.top) / imgRect.height;
          panCurNormX = panStartNormX;
          panCurNormY = panStartNormY;
        }
      }
    });

    window.addEventListener("mousemove", (e) => {
      if (!lbState || !dialog.open) return;
      if (dragging) {
        const imgRect = img.getBoundingClientRect();
        if (imgRect.width > 0 && imgRect.height > 0 && lbState.meta?.axes?.length) {
          panCurNormX = panStartNormX + (e.clientX - dragStartX) / imgRect.width;
          panCurNormY = panStartNormY + (e.clientY - dragStartY) / imgRect.height;
          const panPreview = computePanAxesTarget({
            startNormX: panStartNormX,
            startNormY: panStartNormY,
            curNormX: panCurNormX,
            curNormY: panCurNormY,
            axes: lbState.meta.axes,
          });
          if (panPreview) {
            const xMin = Math.min(panPreview.xlim[0], panPreview.xlim[1]);
            const xMax = Math.max(panPreview.xlim[0], panPreview.xlim[1]);
            const yMin = Math.min(panPreview.ylim[0], panPreview.ylim[1]);
            const yMax = Math.max(panPreview.ylim[0], panPreview.ylim[1]);
            coordsEl.textContent = `Pan: x ∈ [${formatCoordVal(xMin)}, ${formatCoordVal(xMax)}], y ∈ [${formatCoordVal(yMin)}, ${formatCoordVal(yMax)}]`;
          }
        }
        return;
      }

      if (boxZooming) {
        const stageRect = stage.getBoundingClientRect();
        zoomCurStageX = Math.max(0, Math.min(stageRect.width, e.clientX - stageRect.left));
        zoomCurStageY = Math.max(0, Math.min(stageRect.height, e.clientY - stageRect.top));
        const left = Math.min(zoomStartStageX, zoomCurStageX);
        const top = Math.min(zoomStartStageY, zoomCurStageY);
        const width = Math.abs(zoomCurStageX - zoomStartStageX);
        const height = Math.abs(zoomCurStageY - zoomStartStageY);
        zoomBox.style.left = `${left}px`;
        zoomBox.style.top = `${top}px`;
        zoomBox.style.width = `${width}px`;
        zoomBox.style.height = `${height}px`;

        const imgRect = img.getBoundingClientRect();
        if (imgRect.width > 0 && imgRect.height > 0) {
          zoomCurNormX = (e.clientX - imgRect.left) / imgRect.width;
          zoomCurNormY = (e.clientY - imgRect.top) / imgRect.height;
          if (lbState.meta && lbState.meta.axes.length > 0) {
            const axesTarget = computeBoxZoomAxesTarget({
              normLeft: zoomStartNormX,
              normRight: zoomCurNormX,
              normTop: zoomStartNormY,
              normBottom: zoomCurNormY,
              axes: lbState.meta.axes,
            });
            if (axesTarget) {
              const xMin = Math.min(axesTarget.xlim[0], axesTarget.xlim[1]);
              const xMax = Math.max(axesTarget.xlim[0], axesTarget.xlim[1]);
              const yMin = Math.min(axesTarget.ylim[0], axesTarget.ylim[1]);
              const yMax = Math.max(axesTarget.ylim[0], axesTarget.ylim[1]);
              coordsEl.textContent = `Zoom box: x ∈ [${formatCoordVal(xMin)}, ${formatCoordVal(xMax)}], y ∈ [${formatCoordVal(yMin)}, ${formatCoordVal(yMax)}]`;
            }
          }
        }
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
      if (boxZooming && lbState) {
        boxZooming = false;
        zoomBox.hidden = true;
        const selWidth = Math.abs(zoomCurStageX - zoomStartStageX);
        const selHeight = Math.abs(zoomCurStageY - zoomStartStageY);

        if (selWidth >= 8 && selHeight >= 8) {
          const plotId = lbState.meta?.plot_id;
          if (!lbState.isEditable || !plotId || !backend.inTauri || !lbState.meta?.axes?.length) {
            showLockedZoomHint();
          } else if (!plotReplBusy) {
            const axesTarget = computeBoxZoomAxesTarget({
              normLeft: zoomStartNormX,
              normRight: zoomCurNormX,
              normTop: zoomStartNormY,
              normBottom: zoomCurNormY,
              axes: lbState.meta.axes,
            });
            if (axesTarget) {
              recordAxesUndoSnapshot(axesTarget.axIdx);
              resetVisualTransform();
              void runPlotReplSnippet(axesTarget.snippet);
            } else {
              coordsEl.textContent = defaultLightboxHint(lbState.meta);
            }
          }
        }
      }
      if (dragging && lbState) {
        dragging = false;
        stage.classList.remove("is-panning");
        if (
          lbState.isEditable &&
          lbState.meta?.plot_id &&
          backend.inTauri &&
          !plotReplBusy &&
          lbState.meta?.axes?.length
        ) {
          const panTarget = computePanAxesTarget({
            startNormX: panStartNormX,
            startNormY: panStartNormY,
            curNormX: panCurNormX,
            curNormY: panCurNormY,
            axes: lbState.meta.axes,
          });
          if (panTarget) {
            recordAxesUndoSnapshot(panTarget.axIdx);
            resetVisualTransform();
            void runPlotReplSnippet(panTarget.snippet);
          } else {
            coordsEl.textContent = defaultLightboxHint(lbState.meta);
          }
        }
      }
      measuring = false;
    });

    $("btn-lb-reset-zoom").addEventListener("click", () => {
      resetLightboxZoom();
    });

    $("btn-lb-copy-coords").addEventListener("click", async () => {
      if (!lbState?.lastCoordText) return;
      try {
        await navigator.clipboard.writeText(lbState.lastCoordText);
        deps.setStatus(`Copied ${lbState.lastCoordText}`);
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
        ? deps.getPlotDefaultPath(lbState.cell, lbState.cellIdx, lbState.plotIdx, lbState.totalPlots, "png")
        : "plot.png";
      const saved = await backend.savePlotPng(lbState.b64, def);
      if (saved) {
        deps.rememberPlotDir(saved);
        deps.setStatus(`Saved plot to ${saved}`);
      }
    });

    $("btn-lb-save-svg").addEventListener("click", async () => {
      if (!lbState?.meta?.svg) return;
      const def = lbState.cell
        ? deps.getPlotDefaultPath(lbState.cell, lbState.cellIdx, lbState.plotIdx, lbState.totalPlots, "svg")
        : "plot.svg";
      const saved = await backend.savePlotSvg(lbState.meta.svg, def);
      if (saved) {
        deps.rememberPlotDir(saved);
        deps.setStatus(`Saved vector plot to ${saved}`);
      }
    });

    $("btn-lb-save-pdf").addEventListener("click", async () => {
      if (!lbState?.meta?.pdf) return;
      const def = lbState.cell
        ? deps.getPlotDefaultPath(lbState.cell, lbState.cellIdx, lbState.plotIdx, lbState.totalPlots, "pdf")
        : "plot.pdf";
      const saved = await backend.savePlotPdf(lbState.meta.pdf, def);
      if (saved) {
        deps.rememberPlotDir(saved);
        deps.setStatus(`Saved PDF plot to ${saved}`);
      }
    });

    $("btn-lb-toggle-repl").addEventListener("click", () => {
      const replAside = $("plot-lightbox-repl");
      replAside.hidden = !replAside.hidden;
      syncReplToggleButton();
      if (!replAside.hidden) {
        plotReplEditorView?.focus();
      }
    });

    const replEditorHost = $("plot-repl-editor");
    plotReplEditorView = createEditor({
      parent: replEditorHost,
      doc: "",
      keys: [
        { actionId: "run_cell", run: () => (void runPlotReplCommand(), true) },
        { actionId: "run_cell_and_advance", run: () => (void runPlotReplCommand(), true) },
      ],
      pythonAssist: {
        isEnabled: () => dialog.open,
        getDocSource: () =>
          deps.getCells()
            .filter((c) => c.kind === "code")
            .map((c) => c.view.state.doc.toString())
            .join("\n\n"),
        getVariableDescription: (varName) => {
          const map = deps.scanVariableDescriptionsInCells();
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
    const qcXMin = document.getElementById("plot-qc-xmin") as HTMLInputElement | null;
    const qcXMax = document.getElementById("plot-qc-xmax") as HTMLInputElement | null;
    const qcYMin = document.getElementById("plot-qc-ymin") as HTMLInputElement | null;
    const qcYMax = document.getElementById("plot-qc-ymax") as HTMLInputElement | null;

    const parseAxisLimitInput = (raw: string): number | null => {
      const normalized = raw.trim().replace(",", ".");
      if (!normalized) return null;
      const num = Number(normalized);
      return Number.isFinite(num) ? num : null;
    };

    const applyXLimits = () => {
      const ax = lbState?.meta?.axes?.[0];
      if (!ax || !qcXMin || !qcXMax) return;
      const minRaw = qcXMin.value.trim();
      const maxRaw = qcXMax.value.trim();
      if (!minRaw && !maxRaw) {
        recordAxesUndoSnapshot(0);
        void runPlotReplSnippet("ax.autoscale(axis='x')");
        return;
      }
      const nextMin = parseAxisLimitInput(minRaw) ?? ax.xlim[0];
      const nextMax = parseAxisLimitInput(maxRaw) ?? ax.xlim[1];
      if (nextMin === nextMax) {
        syncPlotQuickControls();
        return;
      }
      const curMinStr = formatPyLimit(ax.xlim[0], ax.xlim[1]);
      const curMaxStr = formatPyLimit(ax.xlim[1], ax.xlim[0]);
      const nextMinStr = formatPyLimit(nextMin, nextMax);
      const nextMaxStr = formatPyLimit(nextMax, nextMin);
      if (nextMinStr === curMinStr && nextMaxStr === curMaxStr) return;
      recordAxesUndoSnapshot(0);
      void runPlotReplSnippet(`ax.set_xlim(${nextMinStr}, ${nextMaxStr})`);
    };

    const applyYLimits = () => {
      const ax = lbState?.meta?.axes?.[0];
      if (!ax || !qcYMin || !qcYMax) return;
      const minRaw = qcYMin.value.trim();
      const maxRaw = qcYMax.value.trim();
      if (!minRaw && !maxRaw) {
        recordAxesUndoSnapshot(0);
        void runPlotReplSnippet("ax.autoscale(axis='y')");
        return;
      }
      const nextMin = parseAxisLimitInput(minRaw) ?? ax.ylim[0];
      const nextMax = parseAxisLimitInput(maxRaw) ?? ax.ylim[1];
      if (nextMin === nextMax) {
        syncPlotQuickControls();
        return;
      }
      const curMinStr = formatPyLimit(ax.ylim[0], ax.ylim[1]);
      const curMaxStr = formatPyLimit(ax.ylim[1], ax.ylim[0]);
      const nextMinStr = formatPyLimit(nextMin, nextMax);
      const nextMaxStr = formatPyLimit(nextMax, nextMin);
      if (nextMinStr === curMinStr && nextMaxStr === curMaxStr) return;
      recordAxesUndoSnapshot(0);
      void runPlotReplSnippet(`ax.set_ylim(${nextMinStr}, ${nextMaxStr})`);
    };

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

    const qcBindings: Array<[HTMLInputElement | null, () => void]> = [
      [qcTitle, applyTitle],
      [qcXLabel, applyXLabel],
      [qcYLabel, applyYLabel],
      [qcXMin, applyXLimits],
      [qcXMax, applyXLimits],
      [qcYMin, applyYLimits],
      [qcYMax, applyYLimits],
    ];
    for (const [inputEl, applyFn] of qcBindings) {
      if (!inputEl) continue;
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
        deps.setStatus("Copied figure edit code to clipboard");
      } catch {
        // Ignore clipboard errors
      }
    });

    $("btn-lb-close").addEventListener("click", () => dialog.close());
  }
  initPlotLightbox();


  return {
    pinPlotItem,
    openPlotLightbox,
    clearPlotReplStates: () => plotReplStates.clear(),
  };
}
