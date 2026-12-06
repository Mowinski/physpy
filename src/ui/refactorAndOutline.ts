import katex from "katex";
import type { VariableHoverInfo } from "../editor/setup";
import { replaceSymbolsInIdent, varNameToLatex } from "../editor/symbols";
import type { LatexEditorController } from "../latexEditor";
import {
  findVariableDefinition,
  findVariableOccurrences,
  getExportedNamesInCell,
  validateVariableName,
} from "../refactor";
import type { CellCollapseMode, CellState, MenuAction, ParsedCell, TabDoc } from "../types";
import { renderDescriptionWithLatexHtml } from "../markdownLatex";
import { updateVariableDescriptionInSource } from "../variableDescriptions";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface RefactorAndOutlineDeps {
  getCells: () => CellState[];
  getSessionRuntimeExports: () => Record<string, string>;
  getActiveTab: () => TabDoc | undefined;
  getLatexEditor: () => LatexEditorController | null;
  scanExportsInCells: () => Map<string, { name: string; isConst: boolean; occurrences: { cellIndex: number; line: number }[] }>;
  setStatus: (text: string) => void;
  markDirty: () => void;
  markCellAndBelowStale: (editedCell: CellState) => void;
  renderSessionExports: (allExports?: Record<string, string>) => void;
  scanVariableDescriptionsInCells: (preferCell?: CellState) => Map<string, string>;
  setCellCollapseMode: (cell: CellState, mode: CellCollapseMode, persist?: boolean) => void;
  updateCellCollapseUI: (cell: CellState) => void;
  openContextMenu: (x: number, y: number, items: MenuAction[]) => void;
  moveCell: (cell: CellState, delta: -1 | 1) => void;
  deleteCell: (cell: CellState) => void;
  createCellCard: (initial: ParsedCell, insertAt?: number) => CellState;
  renumberCells: () => void;
  runSingleCell: (cell: CellState, advanceFocus: boolean) => Promise<boolean>;
  runAllAbove: (targetCell: CellState) => Promise<boolean>;
  runAllBelow: (targetCell: CellState) => Promise<boolean>;
  applyCellKindUI: (cell: CellState) => void;
  attachDialogLightDismiss: (dialog: HTMLDialogElement) => void;
}

export interface RefactorAndOutlineController {
  openRefactorDialog: (cell: CellState, varName: string, isExported: boolean) => void;
  openVarDescriptionDialog: (varName: string, preferCell?: CellState) => void;
  getHoverInfoForVar: (varName: string, cell: CellState) => VariableHoverInfo | null;
  goToVariableDefinition: (varName: string, fromCell: CellState) => boolean;
  renderOutline: () => void;
}

export function createRefactorAndOutlineController(
  deps: RefactorAndOutlineDeps,
): RefactorAndOutlineController {

  function openRefactorDialog(cell: CellState, varName: string, isExported: boolean): void {
    const dialog = $<HTMLDialogElement>("refactor-dialog");
    const form = $<HTMLFormElement>("refactor-form");
    const scopeHint = $<HTMLParagraphElement>("refactor-scope-hint");
    const input = $<HTMLInputElement>("refactor-new-name");
    const errorEl = $<HTMLParagraphElement>("refactor-error");
    const btnCancel = $<HTMLButtonElement>("btn-cancel-refactor");

    const targetCells = isExported ? deps.getCells().filter((c) => c.kind === "code") : [cell];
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
      deps.markDirty();
      closeDialog();
      cell.view.focus();
      deps.setStatus(`Refactored "${varName}" → "${newName}" (${totalCount})`);
    };

    dialog.showModal();
    input.focus();
    input.select();
  }

  let varDescDialogBound = false;
  let activeVarDescState: { varName: string; targetCell: CellState | null } | null = null;

  function findCellDefiningVariable(varName: string, preferCell?: CellState): CellState | null {
    const candidates = preferCell
      ? [preferCell, ...deps.getCells().filter((c) => c !== preferCell && c.kind === "code")]
      : deps.getCells().filter((c) => c.kind === "code");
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
      deps.markDirty();
    }
    deps.renderSessionExports();
    deps.setStatus(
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
    const previewEl = document.getElementById("var-desc-preview") as HTMLDivElement | null;
    const errorEl = $<HTMLParagraphElement>("var-desc-error");
    const btnClear = $<HTMLButtonElement>("btn-clear-var-desc");
    const btnCancel = $<HTMLButtonElement>("btn-cancel-var-desc");

    const updatePreview = (raw: string) => {
      if (!previewEl) return;
      const trimmed = raw.trim();
      if (!trimmed || (!trimmed.includes("$") && !trimmed.includes("\\"))) {
        previewEl.hidden = true;
        previewEl.innerHTML = "";
        return;
      }
      previewEl.innerHTML = renderDescriptionWithLatexHtml(trimmed);
      previewEl.hidden = false;
    };

    if (!varDescDialogBound) {
      varDescDialogBound = true;
      deps.attachDialogLightDismiss(dialog);
      input.addEventListener("input", () => updatePreview(input.value));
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

    const descriptions = deps.scanVariableDescriptionsInCells(defCell ?? preferCell);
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
    updatePreview(currentDesc);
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
    const scanned = deps.scanExportsInCells();
    const exportMeta = scanned.get(pyName) ?? scanned.get(varName);
    const runtimeVal = deps.getSessionRuntimeExports()[pyName] ?? deps.getSessionRuntimeExports()[varName];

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

    const descriptions = deps.scanVariableDescriptionsInCells(cell);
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
    const isExported = deps.getCells().some(
      (c) => c.kind === "code" && getExportedNamesInCell(c.view.state.doc.toString()).has(varName),
    );
    const searchCells = isExported
      ? [
          ...deps.getCells().filter((c) => c.kind === "code" && getExportedNamesInCell(c.view.state.doc.toString()).has(varName)),
          ...deps.getCells().filter((c) => c.kind === "code"),
        ]
      : [fromCell];

    const seen = new Set<CellState>();
    for (const c of searchCells) {
      if (seen.has(c) || c.kind !== "code") continue;
      seen.add(c);
      const def = findVariableDefinition(c.view.state.doc.toString(), varName);
      if (def) {
        if (c.collapseMode !== "expanded") {
          deps.setCellCollapseMode(c, "expanded");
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
    deps.setStatus(`Nie znaleziono definicji dla "${varName}"`);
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

    const cur = deps.getActiveTab();
    if (!cur || cur.kind === "settings" || cur.kind === "csv" || cur.kind === "image" || cur.kind === "pdf") {
      countEl.textContent = "";
      const empty = document.createElement("div");
      empty.className = "outline-empty";
      empty.textContent = "Brak struktury dla tego typu karty";
      listEl.append(empty);
      return;
    }

    if (cur.kind === "latex") {
      const src = deps.getLatexEditor() ? deps.getLatexEditor()!.serialize() : cur.content;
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
          deps.getLatexEditor()?.scrollToOffset(item.offset);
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
    deps.getCells().forEach((cell, idx) => {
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
          deps.setCellCollapseMode(item.cell, "expanded");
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

  return {
    openRefactorDialog,
    openVarDescriptionDialog,
    getHoverInfoForVar,
    goToVariableDefinition,
    renderOutline,
  };
}
