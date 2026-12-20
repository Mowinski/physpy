import * as backend from "../backend";
import type { CsvEditorController } from "../csvEditor";
import type { LatexEditorController } from "../latexEditor";
import type { TextEditorController } from "../textEditor";
import type { PdfViewerController } from "../pdfViewer";
import type { CellCollapseMode, CellState, MenuAction, NotebookOutputsFile, TabDoc, TabKind } from "../types";
import type { WorkspaceRoot } from "../workspaceRoots";
import type { SettingsTabController } from "./settingsTab";
import { formatKeybindingBadge, getKeybinding } from "../keybindingsRegistry";

export interface TabsManagerDeps {
  getTabs: () => TabDoc[];
  getActiveTabId: () => number;
  setActiveTabId: (id: number) => void;
  allocTabId: () => number;
  getCurrentPath: () => string | null;
  setCurrentPath: (path: string | null) => void;
  getDirty: () => boolean;
  setDirty: (val: boolean) => void;
  getCells: () => CellState[];
  getLastFocusedCell: () => CellState | null;
  setLastFocusedCell: (cell: CellState | null) => void;
  applyCellKindUI: (cell: CellState) => void;
  getRootDir: () => string | null;
  getWorkspaceRoots: () => WorkspaceRoot[];
  getExcludedWorkspacePaths: () => string[];
  getActiveProjectPath: () => string | null;
  getHasCustomWorkspaceState: () => boolean;
  getActiveTab: () => TabDoc | undefined;
  tabDisplayName: (t: TabDoc) => string;
  updateTitle: () => void;
  setStatus: (text: string) => void;
  serializeDocument: () => string;
  snapshotNotebookOutputs: () => NotebookOutputsFile;
  persistCollapsedStateForActiveTab: () => void;
  loadDocumentIntoCells: (
    src: string,
    collapsedModes?: CellCollapseMode[],
    savedOutputs?: NotebookOutputsFile | null,
    tabId?: number,
  ) => void;
  clearNotebookCells: () => void;
  renderSessionExports: (allExports?: Record<string, string>) => void;
  renderOutline: () => void;
  highlightActiveFileInTree: () => void;
  ensureActiveTabInterpreter: () => Promise<void>;
  openContextMenu: (x: number, y: number, items: MenuAction[]) => void;
  buildCopyPathAction: (targetPath: string | null | undefined) => MenuAction;
  getCsvEditor: () => CsvEditorController;
  getLatexEditor: () => LatexEditorController;
  getTextEditor?: () => TextEditorController;
  getPdfViewer: () => PdfViewerController;
  loadImagePreviewTab: (filePath: string | null) => Promise<void>;
  loadSettingsScope: (scope: "global" | "workspace") => Promise<void>;
  getSettingsTabCtrl: () => SettingsTabController;
  fileIcon: (name: string) => string;
  resolveTabKindForPath: (path: string | null | undefined) => TabKind;
  refreshPython: () => Promise<void>;
  getCsvEditorInstance: () => CsvEditorController | null;
  getLatexEditorInstance: () => LatexEditorController | null;
  getTextEditorInstance?: () => TextEditorController | null;
  getPdfViewerInstance: () => PdfViewerController | null;
  tabsListEl: HTMLDivElement;
  notebookEl: HTMLElement;
  settingsViewEl: HTMLDivElement;
  csvViewEl: HTMLDivElement;
  latexViewEl: HTMLDivElement;
  textViewEl?: HTMLDivElement;
  imageViewEl: HTMLDivElement;
  pdfViewEl: HTMLDivElement;
  emptyWorkspaceEl: HTMLDivElement;
  getCurrentConfig: () => backend.AppConfig | null;
  getActiveInterpreterPath: () => string | null;
  getActiveInterpreterInfo: () => backend.PythonInterpreterInfo | null;
  updateActiveInterpreterUI: (info: backend.PythonInterpreterInfo, fileBound?: boolean) => void;
  getActiveTabSerializedContent: () => string;
  triggerAutoSave: (reason: string) => Promise<void>;
  clearAutoSaveTimer: () => void;
  saveFile: () => Promise<boolean>;
  updateCollapseToolbarButtons: () => void;
  onOpenTabInSplit?: (tab: TabDoc) => void | Promise<void>;
}

export interface TabsManagerController {
  saveActiveTabSnapshot: () => void;
  saveSessionState: () => void;
  renderTabsBar: () => void;
  createNewTab: (opts?: { path?: string | null; content?: string; dirty?: boolean }) => TabDoc;
  openSettingsTab: (initialScope?: "global" | "workspace") => boolean;
  switchToTab: (tabId: number) => void;
  showEmptyWorkspace: () => void;
  closeTab: (tabId: number) => void;
  closeTabsWhere: (predicate: (t: TabDoc, idx: number) => boolean) => void;
}

export function createTabsManagerController(deps: TabsManagerDeps): TabsManagerController {
  const {
    tabsListEl,
    notebookEl,
    settingsViewEl,
    csvViewEl,
    latexViewEl,
    textViewEl,
    imageViewEl,
    pdfViewEl,
    emptyWorkspaceEl,
  } = deps;
  let untitledCounter = 1;
  let notebookRestoreToken = 0;
  let cleanupNotebookRestoreListeners: (() => void) | null = null;

  const TOOLTIP_ID = "tab-hover-tooltip";
  let tabTooltipEl: HTMLDivElement | null = null;
  let tabTooltipNameEl: HTMLDivElement | null = null;
  let tabTooltipPathEl: HTMLDivElement | null = null;
  let tooltipShowTimer: number | undefined;
  let tooltipHideTimer: number | undefined;
  let tooltipOpen = false;
  let tooltipAnchorEl: HTMLElement | null = null;
  const supportsPopover =
    typeof HTMLElement !== "undefined" &&
    "popover" in HTMLElement.prototype &&
    typeof HTMLElement.prototype.showPopover === "function";

  function ensureTabTooltip(): HTMLDivElement {
    if (tabTooltipEl && tabTooltipEl.isConnected) return tabTooltipEl;
    const existing = document.getElementById(TOOLTIP_ID) as HTMLDivElement | null;
    if (existing) existing.remove();

    const tip = document.createElement("div");
    tip.id = TOOLTIP_ID;
    tip.className = "tab-hover-tooltip";
    tip.setAttribute("role", "tooltip");
    if (supportsPopover) {
      tip.setAttribute("popover", "manual");
    } else {
      tip.hidden = true;
    }

    const nameEl = document.createElement("div");
    nameEl.className = "tab-hover-tooltip-name";
    const pathEl = document.createElement("div");
    pathEl.className = "tab-hover-tooltip-path";
    tip.append(nameEl, pathEl);

    tip.addEventListener("mouseenter", () => {
      window.clearTimeout(tooltipHideTimer);
    });
    tip.addEventListener("mouseleave", () => {
      scheduleHideTabTooltip(100);
    });

    document.body.append(tip);
    tabTooltipEl = tip;
    tabTooltipNameEl = nameEl;
    tabTooltipPathEl = pathEl;
    return tip;
  }

  function hideTabTooltip() {
    window.clearTimeout(tooltipShowTimer);
    window.clearTimeout(tooltipHideTimer);
    if (tooltipAnchorEl) {
      if (tooltipAnchorEl.getAttribute("aria-describedby") === TOOLTIP_ID) {
        tooltipAnchorEl.removeAttribute("aria-describedby");
      }
      tooltipAnchorEl = null;
    }
    if (!tabTooltipEl) {
      tooltipOpen = false;
      return;
    }
    if (supportsPopover) {
      try {
        if (tabTooltipEl.matches(":popover-open")) {
          tabTooltipEl.hidePopover();
        }
      } catch {
        tabTooltipEl.hidden = true;
      }
    } else {
      tabTooltipEl.hidden = true;
    }
    tooltipOpen = false;
  }

  function scheduleHideTabTooltip(delayMs = 120) {
    window.clearTimeout(tooltipShowTimer);
    window.clearTimeout(tooltipHideTimer);
    tooltipHideTimer = window.setTimeout(() => {
      hideTabTooltip();
    }, delayMs);
  }

  function showTabTooltipFor(anchor: HTMLElement, tab: TabDoc) {
    window.clearTimeout(tooltipShowTimer);
    window.clearTimeout(tooltipHideTimer);
    if (!anchor.isConnected) {
      hideTabTooltip();
      return;
    }

    const tip = ensureTabTooltip();
    const isSettings = tab.kind === "settings";
    const fullName = isSettings
      ? "PhysPy Configuration (Global & Local)"
      : deps.tabDisplayName(tab);
    const fullPath = !isSettings && tab.path && tab.path !== fullName ? tab.path : "";

    if (tabTooltipNameEl) tabTooltipNameEl.textContent = fullName;
    if (tabTooltipPathEl) {
      tabTooltipPathEl.textContent = fullPath;
      tabTooltipPathEl.hidden = !fullPath;
    }

    if (tooltipAnchorEl && tooltipAnchorEl !== anchor) {
      if (tooltipAnchorEl.getAttribute("aria-describedby") === TOOLTIP_ID) {
        tooltipAnchorEl.removeAttribute("aria-describedby");
      }
    }
    tooltipAnchorEl = anchor;
    anchor.setAttribute("aria-describedby", TOOLTIP_ID);

    if (supportsPopover) {
      try {
        if (!tip.matches(":popover-open")) {
          tip.showPopover();
        }
      } catch {
        tip.hidden = false;
      }
    } else {
      tip.hidden = false;
    }
    tooltipOpen = true;

    const rect = anchor.getBoundingClientRect();
    const margin = 8;
    const tipWidth = tip.offsetWidth || 200;
    const tipHeight = tip.offsetHeight || 28;
    const maxLeft = Math.max(margin, window.innerWidth - tipWidth - margin);
    const left = Math.max(margin, Math.min(Math.round(rect.left), maxLeft));
    let top = Math.round(rect.bottom + 6);
    if (top + tipHeight > window.innerHeight - margin && rect.top - tipHeight - 6 >= margin) {
      top = Math.round(rect.top - tipHeight - 6);
    }
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function scheduleShowTabTooltip(anchor: HTMLElement, tab: TabDoc) {
    window.clearTimeout(tooltipHideTimer);
    window.clearTimeout(tooltipShowTimer);
    if (tooltipOpen) {
      showTabTooltipFor(anchor, tab);
      return;
    }
    tooltipShowTimer = window.setTimeout(() => {
      showTabTooltipFor(anchor, tab);
    }, 220);
  }

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && tooltipOpen) {
      hideTabTooltip();
    }
  });
  tabsListEl.parentElement?.addEventListener("scroll", () => {
    if (tooltipOpen) hideTabTooltip();
  }, { passive: true });

  function cancelPendingNotebookRestore() {
    notebookRestoreToken++;
    if (cleanupNotebookRestoreListeners) {
      cleanupNotebookRestoreListeners();
      cleanupNotebookRestoreListeners = null;
    }
  }


  function saveActiveTabSnapshot() {
    const cur = deps.getActiveTab();
    if (cur && cur.kind !== "settings") {
      cur.content = deps.getActiveTabSerializedContent();
      if (cur.kind === "notebook" || !cur.kind) {
        const cells = deps.getCells();
        cur.collapsedCells = cells.map((c) => c.collapseMode);
        cur.savedOutputs = deps.snapshotNotebookOutputs();
        if (!notebookEl.hidden) {
          let activeIdx = cells.findIndex(
            (c) => c.view.hasFocus || c.el.contains(document.activeElement),
          );
          if (activeIdx < 0) {
            const last = deps.getLastFocusedCell();
            if (last) activeIdx = cells.indexOf(last);
          }
          const activeCell = activeIdx >= 0 ? cells[activeIdx] : cells[0];
          const mainSel = activeCell?.view.state.selection.main;
          cur.notebookViewState = {
            scrollTop: notebookEl.scrollTop,
            scrollLeft: notebookEl.scrollLeft,
            activeCellIdx: activeIdx >= 0 ? activeIdx : 0,
            cursorAnchor: mainSel?.anchor ?? 0,
            cursorHead: mainSel?.head ?? 0,
            activeCellMdEditing: activeCell?.kind === "markdown" ? activeCell.mdEditing : undefined,
          };
        }
      }
      if (cur.kind === "latex" && deps.getLatexEditorInstance() && !latexViewEl.hidden) {
        cur.latexViewState = deps.getLatexEditorInstance()!.getViewState();
      }
      if (cur.kind === "text" && deps.getTextEditorInstance?.() && !textViewEl?.hidden) {
        cur.textViewState = deps.getTextEditorInstance()!.getViewState();
      }
      if (cur.kind === "csv" && deps.getCsvEditorInstance()) {
        const csvInst = deps.getCsvEditorInstance()!;
        const s = csvInst.getState();
        cur.csvMode = s.mode;
        cur.csvDelimiter = s.delimiter;
        cur.csvHasHeader = s.hasHeader;
        if (!csvViewEl.hidden) {
          cur.csvViewState = csvInst.getViewState();
        }
      }
      if (cur.kind === "pdf" && deps.getPdfViewerInstance() && !pdfViewEl.hidden) {
        deps.getPdfViewerInstance()?.saveCurrentPosition();
      }
      cur.path = deps.getCurrentPath();
      cur.dirty = deps.getDirty();
      if (deps.getCurrentConfig()?.auto_save === "onFocusChange" || deps.getCurrentConfig()?.auto_save === "onWindowChange") {
        void deps.triggerAutoSave("onFocusChange");
      }
    }
    saveSessionState();
  }

  function saveSessionState() {
    try {
      const fileTabs = deps.getTabs()
        .filter((t) => t.kind !== "settings" && t.path)
        .map((t) => t.path!);
      const activeTabObj = deps.getActiveTab();
      const activePath = activeTabObj && activeTabObj.kind !== "settings" ? activeTabObj.path : null;
      const session = {
        rootDir: deps.getRootDir(),
        workspaceRoots: deps.getWorkspaceRoots(),
        excludedWorkspacePaths: deps.getExcludedWorkspacePaths(),
        activeProjectPath: deps.getActiveProjectPath(),
        fileTabs,
        activePath,
      };
      localStorage.setItem("physpy_session", JSON.stringify(session));
    } catch {
      // Ignore localStorage errors
    }
  }

  function renderTabsBar() {
    hideTabTooltip();
    tabsListEl.innerHTML = "";
    for (const tab of deps.getTabs()) {
      const isSelected = tab.id === deps.getActiveTabId();
      const item = document.createElement("div");
      item.className = "tab-item" + (isSelected ? " active" : "");
      item.setAttribute("role", "tab");
      item.setAttribute("aria-selected", String(isSelected));
      item.dataset.tabFullName =
        tab.kind === "settings" ? "PhysPy Configuration (Global & Local)" : deps.tabDisplayName(tab);
      if (tab.path) {
        item.dataset.tabFullPath = tab.path;
      }

      const icon = document.createElement("span");
      icon.className = "tab-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = tab.kind === "settings" ? "⚙" : deps.fileIcon(deps.tabDisplayName(tab));

      const label = document.createElement("span");
      label.className = "tab-label";
      label.textContent = deps.tabDisplayName(tab);

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "tab-close" + (tab.dirty ? " is-deps.getDirty()" : "");
      closeBtn.setAttribute("aria-label", `Close ${deps.tabDisplayName(tab)}`);
      closeBtn.textContent = tab.dirty ? "●" : "×";
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        hideTabTooltip();
        closeTab(tab.id);
      });

      item.append(icon, label, closeBtn);

      item.addEventListener("mouseenter", () => {
        scheduleShowTabTooltip(item, tab);
      });
      item.addEventListener("mouseleave", () => {
        scheduleHideTabTooltip(120);
      });
      item.addEventListener("mousedown", () => {
        hideTabTooltip();
      });

      item.addEventListener("click", (e) => {
        if (e.button !== 0 || e.ctrlKey) return;
        hideTabTooltip();
        if (tab.id !== deps.getActiveTabId()) switchToTab(tab.id);
      });
      item.addEventListener("auxclick", (e) => {
        if (e.button === 1) {
          e.preventDefault();
          hideTabTooltip();
          closeTab(tab.id);
        }
      });
      item.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideTabTooltip();
        const idx = deps.getTabs().indexOf(tab);
        deps.openContextMenu(e.clientX, e.clientY, [
          ...(deps.onOpenTabInSplit && tab.kind !== "settings"
            ? [
                {
                  label: "Open to the Right (Split)",
                  run: () => void deps.onOpenTabInSplit?.(tab),
                },
                { separator: true },
              ]
            : []),
          { label: "Close", shortcut: formatKeybindingBadge(getKeybinding("close_tab")), run: () => closeTab(tab.id) },
          {
            label: "Close Others",
            disabled: deps.getTabs().length <= 1,
            run: () => closeTabsWhere((t) => t.id !== tab.id),
          },
          {
            label: "Close to the Right",
            disabled: idx >= deps.getTabs().length - 1,
            run: () => closeTabsWhere((_, i) => i > idx),
          },
          {
            label: "Close Saved",
            run: () => closeTabsWhere((t) => !t.dirty),
          },
          { separator: true },
          {
            label: "Save",
            shortcut: formatKeybindingBadge(getKeybinding("save_file")),
            run: async () => {
              if (tab.id !== deps.getActiveTabId()) switchToTab(tab.id);
              await deps.saveFile();
            },
          },
          deps.buildCopyPathAction(tab.path),
        ]);
      });

      tabsListEl.append(item);
    }
  }

  function createNewTab(opts?: { path?: string | null; content?: string; dirty?: boolean }): TabDoc {
    saveActiveTabSnapshot();
    const kind: TabKind = deps.resolveTabKindForPath(opts?.path);
    const tab: TabDoc = {
      id: deps.allocTabId(),
      kind,
      path: opts?.path ?? null,
      untitledName: `untitled-${untitledCounter++}.${kind === "latex" ? "tex" : kind === "csv" ? "csv" : kind === "text" ? "md" : "ppy"}`,
      content: opts?.content ?? (kind === "csv" || kind === "latex" || kind === "text" ? "" : "# %% Cell 1\n"),
      dirty: opts?.dirty ?? false,
    };
    deps.getTabs().push(tab);
    switchToTab(tab.id);
    return tab;
  }

  function openSettingsTab(initialScope?: "global" | "workspace"): boolean {
    if (initialScope) {
      deps.getSettingsTabCtrl().setActiveSettingsScope(initialScope);
    }
    const existing = deps.getTabs().find((t) => t.kind === "settings");
    if (existing) {
      switchToTab(existing.id);
      void deps.loadSettingsScope(deps.getSettingsTabCtrl().getActiveSettingsScope());
      return true;
    }
    saveActiveTabSnapshot();
    const tab: TabDoc = {
      id: deps.allocTabId(),
      kind: "settings",
      path: null,
      untitledName: "Settings",
      content: "",
      dirty: false,
    };
    deps.getTabs().push(tab);
    switchToTab(tab.id);
    return true;
  }

  function switchToTab(tabId: number) {
    const target = deps.getTabs().find((t) => t.id === tabId);
    if (!target) return;
    deps.clearAutoSaveTimer();
    if (deps.getActiveTabId() && deps.getActiveTabId() !== tabId) {
      saveActiveTabSnapshot();
    }
    hideTabTooltip();
    cancelPendingNotebookRestore();
    deps.setActiveTabId(target.id);
    emptyWorkspaceEl.hidden = true;
    if (target.kind === "settings") {
      notebookEl.hidden = true;
      csvViewEl.hidden = true;
      latexViewEl.hidden = true;
      if (textViewEl) if (textViewEl) textViewEl.hidden = true;
      imageViewEl.hidden = true;
      pdfViewEl.hidden = true;
      settingsViewEl.hidden = false;
      deps.updateTitle();
      deps.renderOutline();
      void deps.loadSettingsScope(deps.getSettingsTabCtrl().getActiveSettingsScope());
      return;
    }
    if (target.kind === "csv") {
      settingsViewEl.hidden = true;
      notebookEl.hidden = true;
      latexViewEl.hidden = true;
      if (textViewEl) if (textViewEl) textViewEl.hidden = true;
      imageViewEl.hidden = true;
      pdfViewEl.hidden = true;
      csvViewEl.hidden = false;
      deps.setCurrentPath(target.path);
      deps.setDirty(target.dirty);
      deps.getCsvEditor().load(target.content, {
        path: target.path,
        mode: target.csvMode ?? "table",
        delimiter: target.csvDelimiter,
        hasHeader: target.csvHasHeader ?? true,
        dirty: target.dirty,
        viewState: target.csvViewState,
      });
      deps.updateTitle();
      deps.renderOutline();
      deps.getCsvEditor().focus(Boolean(target.csvViewState));
      saveSessionState();
      return;
    }
    if (target.kind === "latex") {
      settingsViewEl.hidden = true;
      notebookEl.hidden = true;
      csvViewEl.hidden = true;
      if (textViewEl) textViewEl.hidden = true;
      imageViewEl.hidden = true;
      pdfViewEl.hidden = true;
      latexViewEl.hidden = false;
      deps.setCurrentPath(target.path);
      deps.setDirty(target.dirty);
      deps.getLatexEditor().load(target.content, {
        path: target.path,
        dirty: target.dirty,
        viewState: target.latexViewState,
      });
      deps.updateTitle();
      deps.renderOutline();
      deps.getLatexEditor().focus(Boolean(target.latexViewState));
      saveSessionState();
      return;
    }
    if (target.kind === "text" && textViewEl && deps.getTextEditor) {
      settingsViewEl.hidden = true;
      notebookEl.hidden = true;
      csvViewEl.hidden = true;
      latexViewEl.hidden = true;
      imageViewEl.hidden = true;
      pdfViewEl.hidden = true;
      textViewEl.hidden = false;
      deps.setCurrentPath(target.path);
      deps.setDirty(target.dirty);
      deps.getTextEditor().load(target.content, {
        path: target.path,
        dirty: target.dirty,
        viewState: target.textViewState,
      });
      deps.updateTitle();
      deps.renderOutline();
      deps.getTextEditor().focus(Boolean(target.textViewState));
      saveSessionState();
      return;
    }
    if (target.kind === "image") {
      settingsViewEl.hidden = true;
      notebookEl.hidden = true;
      csvViewEl.hidden = true;
      latexViewEl.hidden = true;
      if (textViewEl) textViewEl.hidden = true;
      pdfViewEl.hidden = true;
      imageViewEl.hidden = false;
      deps.setCurrentPath(target.path);
      deps.setDirty(false);
      deps.updateTitle();
      deps.renderOutline();
      void deps.loadImagePreviewTab(target.path);
      saveSessionState();
      return;
    }
    if (target.kind === "pdf") {
      settingsViewEl.hidden = true;
      notebookEl.hidden = true;
      csvViewEl.hidden = true;
      latexViewEl.hidden = true;
      if (textViewEl) if (textViewEl) textViewEl.hidden = true;
      imageViewEl.hidden = true;
      pdfViewEl.hidden = false;
      deps.setCurrentPath(target.path);
      deps.setDirty(false);
      deps.updateTitle();
      deps.renderOutline();
      void deps.getPdfViewer().load(target.path).then(() => {
        if (deps.getActiveTabId() === target.id) {
          deps.getPdfViewer().focus();
        }
      });
      saveSessionState();
      return;
    }
    settingsViewEl.hidden = true;
    csvViewEl.hidden = true;
    latexViewEl.hidden = true;
    if (textViewEl) textViewEl.hidden = true;
    imageViewEl.hidden = true;
    pdfViewEl.hidden = true;
    notebookEl.hidden = false;
    deps.setCurrentPath(target.path);
    deps.setDirty(target.dirty);
    deps.loadDocumentIntoCells(target.content, target.collapsedCells, target.savedOutputs, target.id);
    deps.updateTitle();

    if (target.path && backend.inTauri) {
      void backend.getFileInterpreter(target.path, true).then((boundInfo) => {
        if (boundInfo) {
          target.interpreterInfo = boundInfo;
          target.fileBoundInterpreter = true;
          if (deps.getActiveTabId() === target.id) {
            deps.updateActiveInterpreterUI(boundInfo, true);
          }
        } else if (target.interpreterInfo && target.interpreterInfo.path !== deps.getActiveInterpreterPath()) {
          const info = target.interpreterInfo;
          void backend.setPythonInterpreter(info.path).then(() => {
            if (deps.getActiveTabId() === target.id) {
              deps.updateActiveInterpreterUI(info, false);
            }
          });
        } else if (deps.getActiveInterpreterInfo() && deps.getActiveTabId() === target.id) {
          deps.updateActiveInterpreterUI(deps.getActiveInterpreterInfo()!, false);
        }
      });
    } else if (target.interpreterInfo && target.interpreterInfo.path !== deps.getActiveInterpreterPath()) {
      const info = target.interpreterInfo;
      void backend.setPythonInterpreter(info.path).then(() => {
        deps.updateActiveInterpreterUI(info, Boolean(target.fileBoundInterpreter));
      });
    } else if (!target.interpreterInfo && deps.getActiveInterpreterInfo()) {
      const curInterp = deps.getActiveInterpreterInfo()!;
      target.interpreterInfo = curInterp;
      deps.updateActiveInterpreterUI(curInterp, false);
    }

    void deps.refreshPython();
    const loadedCells = deps.getCells();
    const savedVs = target.notebookViewState;
    if (savedVs) {
      const clampedIdx = Math.max(0, Math.min(loadedCells.length - 1, savedVs.activeCellIdx));
      const targetCell = loadedCells[clampedIdx];
      if (targetCell) {
        if (targetCell.kind === "markdown" && savedVs.activeCellMdEditing && !targetCell.mdEditing) {
          targetCell.mdEditing = true;
          deps.applyCellKindUI(targetCell);
        }
        const docLen = targetCell.view.state.doc.length;
        const anchor = Math.max(0, Math.min(docLen, savedVs.cursorAnchor));
        const head = Math.max(0, Math.min(docLen, savedVs.cursorHead));
        targetCell.view.dispatch({ selection: { anchor, head } });
        deps.setLastFocusedCell(targetCell);
        const canFocusEditor =
          targetCell.collapseMode === "expanded" &&
          targetCell.kind !== "media" &&
          (targetCell.kind !== "markdown" || targetCell.mdEditing);
        if (canFocusEditor) {
          targetCell.view.contentDOM.focus({ preventScroll: true });
        }
      } else {
        deps.setLastFocusedCell(null);
      }

      const token = ++notebookRestoreToken;
      let userInteracted = false;
      const onInteract = () => {
        userInteracted = true;
      };
      notebookEl.addEventListener("wheel", onInteract, { passive: true, once: true });
      notebookEl.addEventListener("pointerdown", onInteract, { passive: true, once: true });
      notebookEl.addEventListener("keydown", onInteract, { passive: true, once: true });
      cleanupNotebookRestoreListeners = () => {
        notebookEl.removeEventListener("wheel", onInteract);
        notebookEl.removeEventListener("pointerdown", onInteract);
        notebookEl.removeEventListener("keydown", onInteract);
      };

      const applyScroll = () => {
        if (token !== notebookRestoreToken || userInteracted) return;
        notebookEl.scrollTop = savedVs.scrollTop;
        notebookEl.scrollLeft = savedVs.scrollLeft;
      };
      applyScroll();
      requestAnimationFrame(() => {
        applyScroll();
        requestAnimationFrame(applyScroll);
      });
      const pendingImgs = Array.from(notebookEl.querySelectorAll<HTMLImageElement>("img")).filter(
        (img) => !img.complete,
      );
      for (const img of pendingImgs) {
        img.addEventListener("load", applyScroll, { once: true });
        img.addEventListener("error", applyScroll, { once: true });
      }
    } else {
      notebookEl.scrollTop = 0;
      notebookEl.scrollLeft = 0;
      if (loadedCells[0] && loadedCells[0].collapseMode === "expanded") {
        loadedCells[0].view.focus();
        deps.setLastFocusedCell(loadedCells[0]);
      } else {
        deps.setLastFocusedCell(loadedCells[0] ?? null);
      }
    }
    saveSessionState();
  }

  function showEmptyWorkspace() {
    deps.clearAutoSaveTimer();
    cancelPendingNotebookRestore();
    deps.setActiveTabId(0);
    deps.setCurrentPath(null);
    deps.setDirty(false);
    deps.clearNotebookCells();
    notebookEl.hidden = true;
    settingsViewEl.hidden = true;
    csvViewEl.hidden = true;
    latexViewEl.hidden = true;
    if (textViewEl) textViewEl.hidden = true;
    imageViewEl.hidden = true;
    pdfViewEl.hidden = true;
    emptyWorkspaceEl.hidden = false;
    deps.updateCollapseToolbarButtons();
    deps.renderSessionExports();
    deps.updateTitle();
    deps.renderOutline();
    saveSessionState();
  }

  function closeTab(tabId: number) {
    const idx = deps.getTabs().findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    if (tabId === deps.getActiveTabId() && deps.getTabs()[idx]?.kind === "pdf") {
      deps.getPdfViewerInstance()?.saveCurrentPosition();
    }
    const wasActive = tabId === deps.getActiveTabId();
    deps.getTabs().splice(idx, 1);
    if (deps.getTabs().length === 0) {
      showEmptyWorkspace();
      return;
    }
    if (wasActive) {
      const nextIdx = Math.min(idx, deps.getTabs().length - 1);
      deps.setActiveTabId(0);
      switchToTab(deps.getTabs()[nextIdx].id);
    } else {
      renderTabsBar();
    }
    saveSessionState();
  }

  function closeTabsWhere(predicate: (t: TabDoc, idx: number) => boolean) {
    saveActiveTabSnapshot();
    const remaining = deps.getTabs().filter((t, i) => !predicate(t, i));
    if (remaining.length === 0) {
      deps.getTabs().length = 0;
      showEmptyWorkspace();
      return;
    }
    deps.getTabs().length = 0;
    deps.getTabs().push(...remaining);
    if (!deps.getTabs().some((t) => t.id === deps.getActiveTabId())) {
      deps.setActiveTabId(0);
      switchToTab(deps.getTabs()[deps.getTabs().length - 1].id);
    } else {
      renderTabsBar();
    }
  }


  return {
    saveActiveTabSnapshot,
    saveSessionState,
    renderTabsBar,
    createNewTab,
    openSettingsTab,
    switchToTab,
    showEmptyWorkspace,
    closeTab,
    closeTabsWhere,
  };
}
