import * as backend from "../backend";
import { type ConstLocation, setNotebookExportedConsts } from "../editor/constLint";
import {
  PHYSICAL_CONSTANTS,
  PHYSPY_IDENT_RE,
  getConstantOverrides,
  getEffectiveConstant,
  replaceSymbolsInIdent,
} from "../editor/symbols";
import type { CellCollapseMode, CellState, DrawerTab, NotebookWarning, ScannedExport } from "../types";
import { renderDescriptionWithLatexHtml } from "../markdownLatex";
import { extractVariableDescriptions } from "../variableDescriptions";
import { formatWarningLocationLabel } from "../warningUtils";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface VariablesDrawerDeps {
  getCells: () => CellState[];
  getSessionRuntimeExports: () => Record<string, string>;
  setSessionRuntimeExports: (next: Record<string, string>) => void;
  getCurrentConfig: () => backend.AppConfig | null;
  setStatus: (text: string) => void;
  parseFiniteConstantValue: (raw: string) => number | null;
  applyConstantOverridesEverywhere: (
    overrides: Record<string, number>,
    syncWorker?: boolean,
  ) => void;
  openVarDescriptionDialog: (varName: string, preferCell?: CellState) => void;
  openRefactorDialog: (cell: CellState, varName: string, isExported: boolean) => void;
  setCellCollapseMode: (cell: CellState, mode: CellCollapseMode, persist?: boolean) => void;
  updateCellCollapseUI: (cell: CellState) => void;
  attachDialogLightDismiss: (dialog: HTMLDialogElement) => void;
}

export interface VariablesDrawerController {
  scanVariableDescriptionsInCells: (preferCell?: CellState) => Map<string, string>;
  scanExportsInCells: () => Map<string, ScannedExport>;
  renderDrawerConstantsTable: () => void;
  setDrawerTab: (tab: DrawerTab) => void;
  openDrawerTab: (tab: DrawerTab) => void;
  closeDrawer: () => boolean;
  toggleVariablesDrawer: () => boolean;
  toggleWarningsDrawer: () => boolean;
  renderSessionExports: (allExports?: Record<string, string>) => void;
  getActiveDrawerTab: () => DrawerTab;
  setConstantsCountBadge: (count: number) => void;
}

export function createVariablesDrawerController(
  deps: VariablesDrawerDeps,
): VariablesDrawerController {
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
  deps.attachDialogLightDismiss(varInspectDialog);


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
    for (const cell of deps.getCells()) {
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

    deps.getCells().forEach((cell, idx) => {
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

        // 1. `export def foo(...):`, `export async def foo(...):`, `export class Bar...:`, `export struct Baz:`
        const defMatch = rest.match(/^(?:async\s+def|def|class|struct)\s+((?:\\[A-Za-z]+\w*|[A-Za-z_]\w*))/);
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
          if (PHYSPY_IDENT_RE.test(tok)) {
            record(tok, cellIndex, lineNo, isConst);
          }
        }
      });
    });

    setNotebookExportedConsts(
      exportedConstsMap,
      deps.getCells().map((c) => c.view),
    );
    return map;
  }

  let activeDrawerTab: DrawerTab = "variables";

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
            deps.applyConstantOverridesEverywhere(next, true);
            deps.setStatus(`Reset \\const{${name}} to default (${info.value} ${info.unit})`);
          } else {
            input.classList.remove("is-invalid");
          }
          return;
        }
        const parsed = deps.parseFiniteConstantValue(raw);
        if (parsed === null) {
          input.classList.add("is-invalid");
          return;
        }
        input.classList.remove("is-invalid");
        if (next[name] !== parsed) {
          next[name] = parsed;
          deps.applyConstantOverridesEverywhere(next, true);
          deps.setStatus(`Updated \\const{${name}} = ${parsed} ${info.unit}`);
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
        deps.applyConstantOverridesEverywhere(next, true);
        deps.setStatus(`Reset \\const{${name}} to default (${info.value} ${info.unit})`);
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
    const cell = deps.getCells()[cellIndex - 1];
    if (!cell) return;
    if (cell.collapseMode !== "expanded") {
      deps.setCellCollapseMode(cell, "expanded");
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
      const cell = deps.getCells()[loc.cellIndex - 1];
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
      deps.setSessionRuntimeExports(allExports);
    }
    const scanned = scanExportsInCells();
    const descriptions = scanVariableDescriptionsInCells();
    // Also include any runtime exports that might still be in session
    for (const k of Object.keys(deps.getSessionRuntimeExports())) {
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
        const hasValue = Object.prototype.hasOwnProperty.call(deps.getSessionRuntimeExports(), item.name);
        const val = deps.getSessionRuntimeExports()[item.name];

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
          descSpan.className = "var-desc-content";
          descSpan.innerHTML = renderDescriptionWithLatexHtml(descText);
          tdDesc.append(descSpan);
        } else {
          const emptyDesc = document.createElement("span");
          emptyDesc.className = "var-desc-empty";
          emptyDesc.textContent = "+ dodaj opis";
          tdDesc.append(emptyDesc);
        }
        tdDesc.addEventListener("click", (e) => {
          e.stopPropagation();
          deps.openVarDescriptionDialog(item.name);
        });

        const tdCells = document.createElement("td");
        tdCells.className = "var-deps.getCells()";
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
            ? `Constant '${item.name}' is exported ${item.occurrences.length} times across deps.getCells(). Constants should only be defined once.`
            : `Variable '${item.name}' is exported ${item.occurrences.length} times. The later export will overwrite earlier values.`,
          locations: item.occurrences,
        });
      }
    }

    renderNotebookWarnings(notebookWarnings);
  }


  drawerConstantsFilterInput?.addEventListener("input", () => renderDrawerConstantsTable());

  return {
    scanVariableDescriptionsInCells,
    scanExportsInCells,
    renderDrawerConstantsTable,
    setDrawerTab,
    openDrawerTab,
    closeDrawer,
    toggleVariablesDrawer,
    toggleWarningsDrawer,
    renderSessionExports,
    getActiveDrawerTab: () => activeDrawerTab,
    setConstantsCountBadge: (count: number) => {
      drawerConstCountEl.textContent = String(count);
      drawerConstCountEl.hidden = count === 0;
    },
  };
}
