import type { EditorView } from "@codemirror/view";
import { clearFindHighlights, setFindHighlights } from "../editor/setup";
import type { LatexEditorController } from "../latexEditor";
import type { TextEditorController } from "../textEditor";
import type { CellCollapseMode, CellState, TabDoc } from "../types";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface GlobalFindBarDeps {
  getCells: () => CellState[];
  getActiveTab: () => TabDoc | undefined;
  getLatexEditor: () => LatexEditorController | null;
  getTextEditor?: () => TextEditorController | null;
  applyCellKindUI: (cell: CellState) => void;
  setCellCollapseMode: (cell: CellState, mode: CellCollapseMode, persist?: boolean) => void;
  markDirty: () => void;
  setStatus: (text: string) => void;
}

export interface GlobalFindBarController {
  open: (showReplace: boolean, fromCell?: CellState) => void;
}

export function createGlobalFindBarController(deps: GlobalFindBarDeps): GlobalFindBarController {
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
    for (const c of deps.getCells()) {
      if (c.kind !== "media") allViews.add(c.view);
    }
    const latexEd = deps.getLatexEditor();
    if (latexEd) {
      allViews.add(latexEd.getEditorView());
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
    const curTab = deps.getActiveTab();
    const latexEd = deps.getLatexEditor();
    const textEd = deps.getTextEditor?.();
    if (curTab?.kind === "latex" && latexEd) {
      collectMatchesInView(latexEd.getEditorView(), needle);
    } else if (curTab?.kind === "text" && textEd) {
      collectMatchesInView(textEd.getEditorView(), needle);
    } else {
      for (const c of deps.getCells()) {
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
        deps.setCellCollapseMode(match.cell, "expanded");
      }
      if (match.cell.kind === "markdown" && !match.cell.mdEditing) {
        match.cell.mdEditing = true;
        deps.applyCellKindUI(match.cell);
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
      deps.markDirty();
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
      deps.markDirty();
      computeGlobalFindMatches();
      deps.setStatus(`Replaced ${count} occurrence(s)`);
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


  return {
    open: openGlobalFindBar,
  };
}
