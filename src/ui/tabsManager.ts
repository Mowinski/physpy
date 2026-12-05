import * as backend from "../backend";
import type { CsvEditorController } from "../csvEditor";
import type { LatexEditorController } from "../latexEditor";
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
  getPdfViewer: () => PdfViewerController;
  loadImagePreviewTab: (filePath: string | null) => Promise<void>;
  loadSettingsScope: (scope: "global" | "workspace") => Promise<void>;
  getSettingsTabCtrl: () => SettingsTabController;
  fileIcon: (name: string) => string;
  resolveTabKindForPath: (path: string | null | undefined) => TabKind;
  refreshPython: () => Promise<void>;
  getCsvEditorInstance: () => CsvEditorController | null;
  getLatexEditorInstance: () => LatexEditorController | null;
  getPdfViewerInstance: () => PdfViewerController | null;
  tabsListEl: HTMLDivElement;
  notebookEl: HTMLElement;
  settingsViewEl: HTMLDivElement;
  csvViewEl: HTMLDivElement;
  latexViewEl: HTMLDivElement;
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
    imageViewEl,
    pdfViewEl,
    emptyWorkspaceEl,
  } = deps;
  let untitledCounter = 1;


  function saveActiveTabSnapshot() {
    const cur = deps.getActiveTab();
    if (cur && cur.kind !== "settings") {
      cur.content = deps.getActiveTabSerializedContent();
      if (cur.kind === "notebook" || !cur.kind) {
        cur.collapsedCells = deps.getCells().map((c) => c.collapseMode);
        cur.savedOutputs = deps.snapshotNotebookOutputs();
      }
      if (cur.kind === "csv" && deps.getCsvEditorInstance()) {
        const s = deps.getCsvEditorInstance()!.getState();
        cur.csvMode = s.mode;
        cur.csvDelimiter = s.delimiter;
        cur.csvHasHeader = s.hasHeader;
      }
      if (cur.kind === "pdf" && deps.getPdfViewerInstance()) {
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
    tabsListEl.innerHTML = "";
    for (const tab of deps.getTabs()) {
      const isSelected = tab.id === deps.getActiveTabId();
      const item = document.createElement("div");
      item.className = "tab-item" + (isSelected ? " active" : "");
      item.setAttribute("role", "tab");
      item.setAttribute("aria-selected", String(isSelected));
      item.title = tab.kind === "settings" ? "PhysPy Configuration (Global & Local)" : (tab.path ?? tab.untitledName);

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
        closeTab(tab.id);
      });

      item.append(icon, label, closeBtn);

      item.addEventListener("click", (e) => {
        if (e.button !== 0 || e.ctrlKey) return;
        if (tab.id !== deps.getActiveTabId()) switchToTab(tab.id);
      });
      item.addEventListener("auxclick", (e) => {
        if (e.button === 1) {
          e.preventDefault();
          closeTab(tab.id);
        }
      });
      item.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const idx = deps.getTabs().indexOf(tab);
        deps.openContextMenu(e.clientX, e.clientY, [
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
      untitledName: `untitled-${untitledCounter++}.${kind === "latex" ? "tex" : kind === "csv" ? "csv" : "ppy"}`,
      content: opts?.content ?? (kind === "csv" || kind === "latex" ? "" : "# %% Cell 1\n"),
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
    deps.setActiveTabId(target.id);
    emptyWorkspaceEl.hidden = true;
    if (target.kind === "settings") {
      notebookEl.hidden = true;
      csvViewEl.hidden = true;
      latexViewEl.hidden = true;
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
      });
      deps.updateTitle();
      deps.renderOutline();
      deps.getCsvEditor().focus();
      saveSessionState();
      return;
    }
    if (target.kind === "latex") {
      settingsViewEl.hidden = true;
      notebookEl.hidden = true;
      csvViewEl.hidden = true;
      imageViewEl.hidden = true;
      pdfViewEl.hidden = true;
      latexViewEl.hidden = false;
      deps.setCurrentPath(target.path);
      deps.setDirty(target.dirty);
      deps.getLatexEditor().load(target.content, {
        path: target.path,
        dirty: target.dirty,
      });
      deps.updateTitle();
      deps.renderOutline();
      deps.getLatexEditor().focus();
      saveSessionState();
      return;
    }
    if (target.kind === "image") {
      settingsViewEl.hidden = true;
      notebookEl.hidden = true;
      csvViewEl.hidden = true;
      latexViewEl.hidden = true;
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
    if (deps.getCells()[0] && deps.getCells()[0].collapseMode === "expanded") {
      deps.getCells()[0].view.focus();
    }
    saveSessionState();
  }

  function showEmptyWorkspace() {
    deps.clearAutoSaveTimer();
    deps.setActiveTabId(0);
    deps.setCurrentPath(null);
    deps.setDirty(false);
    deps.clearNotebookCells();
    notebookEl.hidden = true;
    settingsViewEl.hidden = true;
    csvViewEl.hidden = true;
    latexViewEl.hidden = true;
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
