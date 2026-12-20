import * as backend from "../backend";
import { getConstantOverrides } from "../editor/symbols";
import { pathsMatch } from "../synctexUtils";
import { getBasename, getParentDir, remapPathPrefix } from "../pathUtils";
import {
  ensureProjectFileExtension,
  getProjectDisplayName,
  isProjectFilePath,
  parseProjectFile,
  serializeProjectFile,
} from "../projectFile";
import type { MenuAction, TabDoc, TabKind } from "../types";
import {
  type WorkspaceRoot,
  addExcludedPath,
  addWorkspaceRoot,
  getWorkspaceRootDisplayName,
  isPathExcluded,
  pathBasename,
  removeExcludedPath,
  removeWorkspaceRoot,
  renameWorkspaceRoot,
} from "../workspaceRoots";

export interface FileExplorerDeps {
  getRootDir: () => string | null;
  setRootDir: (dir: string | null) => void;
  getCurrentPath: () => string | null;
  setCurrentPath: (path: string | null) => void;
  getCurrentConfig: () => backend.AppConfig | null;
  getActiveInterpreterPath: () => string | null;
  getWorkspaceRoots: () => WorkspaceRoot[];
  setWorkspaceRoots: (roots: WorkspaceRoot[]) => void;
  getExcludedWorkspacePaths: () => string[];
  setExcludedWorkspacePaths: (paths: string[]) => void;
  getActiveProjectPath: () => string | null;
  setActiveProjectPath: (path: string | null) => void;
  getHasCustomWorkspaceState: () => boolean;
  setHasCustomWorkspaceState: (val: boolean) => void;
  getTabs: () => TabDoc[];
  getActiveTabId: () => number;
  setActiveTabId: (id: number) => void;
  getActiveTab: () => TabDoc | undefined;
  setStatus: (text: string) => void;
  requireTauri: () => boolean;
  openContextMenu: (x: number, y: number, items: MenuAction[]) => void;
  buildCopyPathAction: (targetPath: string | null | undefined) => MenuAction;
  syncRootDirFromWorkspace: () => void;
  saveSessionState: () => void;
  saveActiveTabSnapshot: () => void;
  renderTabsBar: () => void;
  updateTitle: () => void;
  createNewTab: (opts?: { path?: string | null; content?: string; dirty?: boolean }) => TabDoc;
  switchToTab: (tabId: number) => void;
  closeTab: (tabId: number) => void;
  closeTabsWhere: (predicate: (t: TabDoc, idx: number) => boolean) => void;
  openSettingsTab: (initialScope?: "global" | "workspace") => boolean;
  resetSession: (quiet?: boolean) => Promise<boolean>;
  refreshPython: () => Promise<void>;
  applyHierarchicalConfig: (workspaceDir: string | null, isInitialBoot?: boolean) => Promise<backend.AppConfig | null>;
  applyConstantOverridesEverywhere: (overrides: Record<string, number>, syncWorker?: boolean) => void;
  updateActiveInterpreterUI: (info: backend.PythonInterpreterInfo, fileBound?: boolean) => void;
  autoSelectWorkspacePython: (folderPath: string) => Promise<void>;
  openIpynbImportDialog: (ipynbPath: string) => Promise<void>;
  insertMediaCellWithFile: (filePath: string) => void;
  isSupportedFilePath: (path: string | null | undefined) => boolean;
  isImagePath: (path: string | null | undefined) => boolean;
  isPdfPath: (path: string | null | undefined) => boolean;
  isCsvPath: (path: string | null | undefined) => boolean;
  isLatexPath: (path: string | null | undefined) => boolean;
  resolveTabKindForPath: (path: string | null | undefined) => TabKind;
  loadOutputsSidecarForTab: (tabId: number, filePath: string) => Promise<void>;
  sidebarEl: HTMLElement;
  fileTreeEl: HTMLDivElement;
  sidebarRootNameEl: HTMLSpanElement;
  attachDialogLightDismiss: (dialog: HTMLDialogElement) => void;
  onProjectOrFolderOpened?: (info: {
    kind: "folder" | "project";
    folderPath: string;
    displayName: string;
    key: string;
  }) => void | Promise<void>;
  onOpenAgentsMdWizard?: (folderOrFilePath: string, displayName?: string) => void | Promise<void>;
  onOpenFileInSplit?: (filePath: string) => void | Promise<void>;
}

export interface FileExplorerController {
  toggleSidebar: () => boolean;
  highlightActiveFileInTree: () => void;
  fileIcon: (name: string) => string;
  clearRecentFolders: () => void;
  clearRecentProjects: () => void;
  openWorkspaceFolder: (folderPath: string) => Promise<void>;
  addFoldersToWorkspace: () => Promise<void>;
  addFilesToWorkspace: () => Promise<void>;
  buildRestoreExcludedMenuAction: () => MenuAction | null;
  createNewProject: () => Promise<void>;
  saveWorkspaceAsProject: () => Promise<void>;
  openProjectFile: (projectPath: string) => Promise<void>;
  openProjectDialog: () => Promise<void>;
  refreshFileTree: () => Promise<void>;
  changeRootFolder: () => Promise<boolean>;
  openFileByPath: (path: string, opts?: { skipUnsupportedConfirm?: boolean }) => Promise<void>;
}

export function createFileExplorerController(deps: FileExplorerDeps): FileExplorerController {
  const { sidebarEl, fileTreeEl, sidebarRootNameEl } = deps;
  const expandedDirs = new Set<string>();


  function toggleSidebar(): boolean {
    sidebarEl.hidden = !sidebarEl.hidden;
    return true;
  }

  function getActiveEditorFilePath(): string | null {
    const activeTab = deps.getActiveTab();
    if (!activeTab || activeTab.kind === "settings") return null;
    return activeTab.path ?? null;
  }

  function highlightActiveFileInTree() {
    const activePath = getActiveEditorFilePath();
    selectedTreePath = activePath;
    selectedTreeIsDir = false;
    let highlighted = false;
    for (const row of fileTreeEl.querySelectorAll<HTMLElement>(".tree-row")) {
      const p = row.dataset.path;
      const isMatch = Boolean(
        !highlighted &&
          activePath &&
          p &&
          row.classList.contains("is-file") &&
          pathsMatch(p, activePath),
      );
      if (isMatch) highlighted = true;
      row.classList.toggle("active", isMatch);
      row.classList.remove("selected");
    }
  }

  function isMediaFilename(name: string): boolean {
    return /\.(pdf|png|jpe?g|webp|svg|gif)$/i.test(name);
  }

  function fileIcon(name: string): string {
    const lower = name.toLowerCase();
    if (lower.endsWith(".ppy")) return "📘";
    if (lower.endsWith(".ipynb")) return "📓";
    if (lower.endsWith(".tex") || lower.endsWith(".bib") || lower.endsWith(".sty") || lower.endsWith(".cls")) return "𝑳";
    if (lower.endsWith(".csv") || lower.endsWith(".tsv")) return "📊";
    if (lower.endsWith(".py")) return "🐍";
    if (lower.endsWith(".pdf")) return "📕";
    if (/\.(png|jpe?g|webp|svg|gif)$/.test(lower)) return "🖼";
    if (lower.endsWith(".md") || lower.endsWith(".txt")) return "📄";
    if (lower.endsWith(".json") || lower.endsWith(".toml") || lower.endsWith(".yaml") || lower.endsWith(".yml")) return "⚙";
    if (lower.endsWith(".physpy-proj")) return "🗂";
    return "❓";
  }

  function validateEntryName(value: string): string | null {
    if (!value) return "Name cannot be empty.";
    if (value === "." || value === "..") return "Invalid name.";
    if (/[\\/]/.test(value)) return "Name cannot contain path separators (/ or \\).";
    return null;
  }

  function openTextPromptDialog(opts: {
    title: string;
    label: string;
    defaultValue?: string;
    confirmLabel?: string;
    selectStem?: boolean;
    validate?: (value: string) => string | null;
  }): Promise<string | null> {
    const dialog = document.getElementById("text-prompt-dialog") as HTMLDialogElement | null;
    const form = document.getElementById("text-prompt-form") as HTMLFormElement | null;
    const titleEl = document.getElementById("text-prompt-title") as HTMLHeadingElement | null;
    const labelEl = document.getElementById("text-prompt-label") as HTMLLabelElement | null;
    const inputEl = document.getElementById("text-prompt-input") as HTMLInputElement | null;
    const errorEl = document.getElementById("text-prompt-error") as HTMLParagraphElement | null;
    const cancelBtn = document.getElementById("btn-cancel-text-prompt") as HTMLButtonElement | null;
    const confirmBtn = document.getElementById("btn-confirm-text-prompt") as HTMLButtonElement | null;

    if (!dialog || !form || !titleEl || !labelEl || !inputEl || !errorEl || !cancelBtn || !confirmBtn) {
      return Promise.resolve(null);
    }

    titleEl.textContent = opts.title;
    labelEl.textContent = opts.label;
    confirmBtn.textContent = opts.confirmLabel ?? "OK";
    inputEl.value = opts.defaultValue ?? "";
    errorEl.textContent = "";
    dialog.returnValue = "";

    return new Promise((resolve) => {
      const onSubmit = (e: SubmitEvent) => {
        const trimmed = inputEl.value.trim();
        const err = opts.validate ? opts.validate(trimmed) : null;
        if (err) {
          e.preventDefault();
          errorEl.textContent = err;
          inputEl.focus();
        }
      };

      const onCancelClick = () => {
        dialog.close("");
      };

      const onInput = () => {
        if (errorEl.textContent) errorEl.textContent = "";
      };

      const onClose = () => {
        form.removeEventListener("submit", onSubmit);
        cancelBtn.removeEventListener("click", onCancelClick);
        inputEl.removeEventListener("input", onInput);
        dialog.removeEventListener("close", onClose);
        const result = dialog.returnValue === "confirm" ? inputEl.value.trim() : null;
        dialog.returnValue = "";
        resolve(result);
      };

      form.addEventListener("submit", onSubmit);
      cancelBtn.addEventListener("click", onCancelClick);
      inputEl.addEventListener("input", onInput);
      dialog.addEventListener("close", onClose);

      if (!dialog.open) dialog.showModal();
      inputEl.focus();
      if (opts.selectStem) {
        const dotIdx = inputEl.value.lastIndexOf(".");
        if (dotIdx > 0) {
          inputEl.setSelectionRange(0, dotIdx);
        } else {
          inputEl.select();
        }
      } else {
        inputEl.select();
      }
    });
  }

  function openConfirmDialog(opts: {
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
  }): Promise<boolean> {
    const dialog = document.getElementById("confirm-dialog") as HTMLDialogElement | null;
    const titleEl = document.getElementById("confirm-dialog-title") as HTMLHeadingElement | null;
    const msgEl = document.getElementById("confirm-dialog-message") as HTMLParagraphElement | null;
    const cancelBtn = document.getElementById("btn-confirm-cancel") as HTMLButtonElement | null;
    const okBtn = document.getElementById("btn-confirm-ok") as HTMLButtonElement | null;

    if (!dialog || !titleEl || !msgEl || !cancelBtn || !okBtn) {
      return Promise.resolve(false);
    }

    titleEl.textContent = opts.title;
    msgEl.textContent = opts.message;
    cancelBtn.textContent = opts.cancelLabel ?? "Cancel";
    okBtn.textContent = opts.confirmLabel ?? "OK";
    dialog.returnValue = "";

    return new Promise((resolve) => {
      const onClose = () => {
        dialog.removeEventListener("close", onClose);
        const confirmed = dialog.returnValue === "confirm";
        dialog.returnValue = "";
        resolve(confirmed);
      };
      dialog.addEventListener("close", onClose);
      if (!dialog.open) dialog.showModal();
    });
  }

  async function promptNewFileIn(dirPath: string) {
    const name = await openTextPromptDialog({
      title: "New File",
      label: "File name:",
      defaultValue: "notebook.ppy",
      confirmLabel: "Create",
      selectStem: true,
      validate: validateEntryName,
    });
    if (!name) return;
    const fullPath = `${dirPath.replace(/\/+$/, "")}/${name}`;
    const initialContent = deps.isCsvPath(name)
      ? ""
      : deps.isLatexPath(name)
        ? "\\documentclass[11pt,a4paper]{article}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amsmath,amssymb,graphicx}\n\n\\title{Report}\n\\author{}\n\\date{\\today}\n\n\\begin{document}\n\\maketitle\n\n\\section{Introduction}\n\n\\end{document}\n"
        : "# %% Cell 1\n";
    try {
      await backend.writeFileByPath(fullPath, initialContent);
      expandedDirs.add(dirPath);
      await refreshFileTree();
      await openFileByPath(fullPath);
    } catch (e) {
      deps.setStatus(`Error creating file: ${String(e)}`);
    }
  }

  async function promptNewFolderIn(dirPath: string) {
    const name = await openTextPromptDialog({
      title: "New Folder",
      label: "Folder name:",
      defaultValue: "new-folder",
      confirmLabel: "Create",
      validate: validateEntryName,
    });
    if (!name) return;
    const fullPath = `${dirPath.replace(/\/+$/, "")}/${name}`;
    try {
      await backend.createDir(fullPath);
      expandedDirs.add(dirPath);
      await refreshFileTree();
      deps.setStatus(`Created folder ${fullPath}`);
    } catch (e) {
      deps.setStatus(`Error creating folder: ${String(e)}`);
    }
  }

  const IS_MAC =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const IS_WINDOWS =
    typeof navigator !== "undefined" && /Win/i.test(navigator.platform || navigator.userAgent);
  const MOD_SYMBOL = IS_MAC ? "⌘" : "Ctrl+";
  const REVEAL_IN_FOLDER_LABEL = IS_MAC
    ? "Reveal in Finder"
    : IS_WINDOWS
      ? "Show in Explorer"
      : "Open Containing Folder";

  interface FileClipboardItem {
    path: string;
    isDir: boolean;
    mode: "copy" | "cut";
  }

  let fileClipboard: FileClipboardItem | null = null;
  let selectedTreePath: string | null = null;
  let selectedTreeIsDir = false;

  fileTreeEl.tabIndex = 0;

  function syncTreeSelectionAndCutClasses() {
    for (const row of fileTreeEl.querySelectorAll<HTMLElement>(".tree-row")) {
      const p = row.dataset.path;
      row.classList.toggle("is-cut", Boolean(p && fileClipboard?.mode === "cut" && fileClipboard.path === p));
    }
  }

  function selectTreeEntry(path: string, isDir: boolean, _isRoot = false) {
    selectedTreePath = path;
    selectedTreeIsDir = isDir;
    syncTreeSelectionAndCutClasses();
  }

  function remapMovedOrRenamedPath(oldPath: string, newPath: string, isDir: boolean) {
    for (const t of deps.getTabs()) {
      if (t.path) {
        t.path = remapPathPrefix(t.path, oldPath, newPath, isDir);
      }
    }
    if (deps.getCurrentPath()) {
      deps.setCurrentPath(remapPathPrefix(deps.getCurrentPath()!, oldPath, newPath, isDir));
    }
    if (selectedTreePath) {
      selectedTreePath = remapPathPrefix(selectedTreePath, oldPath, newPath, isDir);
    }
    if (isDir) {
      const updatedExpanded = new Set<string>();
      for (const dir of expandedDirs) {
        updatedExpanded.add(remapPathPrefix(dir, oldPath, newPath, true));
      }
      expandedDirs.clear();
      for (const dir of updatedExpanded) {
        expandedDirs.add(dir);
      }
    }
    let rootsChanged = false;
    deps.setWorkspaceRoots(deps.getWorkspaceRoots().map((r) => {
      const mapped = remapPathPrefix(r.path, oldPath, newPath, isDir);
      if (mapped !== r.path) {
        rootsChanged = true;
        return { ...r, path: mapped };
      }
      return r;
    }));
    if (rootsChanged) {
      deps.syncRootDirFromWorkspace();
    }
  }

  function copyTreeEntry(path: string, isDir: boolean) {
    fileClipboard = { path, isDir, mode: "copy" };
    syncTreeSelectionAndCutClasses();
    deps.setStatus(`Copied ${getBasename(path)}`);
  }

  function cutTreeEntry(path: string, isDir: boolean) {
    fileClipboard = { path, isDir, mode: "cut" };
    syncTreeSelectionAndCutClasses();
    deps.setStatus(`Cut ${getBasename(path)}`);
  }

  async function pasteIntoDir(targetDir: string) {
    if (!fileClipboard) return;
    const clip = fileClipboard;
    try {
      if (clip.mode === "copy") {
        const destPath = await backend.copyPath(clip.path, targetDir);
        expandedDirs.add(targetDir);
        selectedTreePath = destPath;
        selectedTreeIsDir = clip.isDir;
        await refreshFileTree();
        deps.setStatus(`Pasted ${getBasename(destPath)}`);
      } else {
        const destPath = await backend.movePath(clip.path, targetDir);
        fileClipboard = null;
        remapMovedOrRenamedPath(clip.path, destPath, clip.isDir);
        expandedDirs.add(targetDir);
        selectedTreePath = destPath;
        selectedTreeIsDir = clip.isDir;
        deps.renderTabsBar();
        deps.updateTitle();
        deps.saveSessionState();
        await refreshFileTree();
        deps.setStatus(`Moved ${getBasename(destPath)}`);
      }
    } catch (e) {
      deps.setStatus(`Paste failed: ${String(e)}`);
    }
  }

  async function duplicateTreeEntry(path: string, isDir: boolean) {
    const parentDir = getParentDir(path);
    if (!parentDir) return;
    try {
      const destPath = await backend.copyPath(path, parentDir);
      const wasFileRoot = !isDir && deps.getWorkspaceRoots().some((r) => r.kind === "file" && r.path === path);
      if (wasFileRoot) {
        const res = addWorkspaceRoot(deps.getWorkspaceRoots(), { path: destPath, kind: "file" });
        deps.setWorkspaceRoots(res.roots);
        deps.syncRootDirFromWorkspace();
        deps.saveSessionState();
      }
      selectedTreePath = destPath;
      selectedTreeIsDir = isDir;
      await refreshFileTree();
      deps.setStatus(`Duplicated to ${getBasename(destPath)}`);
    } catch (e) {
      deps.setStatus(`Duplicate failed: ${String(e)}`);
    }
  }

  async function revealPathInFolder(path: string) {
    try {
      await backend.revealInFolder(path);
    } catch (e) {
      deps.setStatus(`Reveal failed: ${String(e)}`);
    }
  }

  function buildFileOpsMenuActions(
    targetPath: string,
    isDir: boolean,
    targetPasteDir: string,
  ): MenuAction[] {
    return [
      {
        label: "Copy",
        shortcut: `${MOD_SYMBOL}C`,
        run: () => copyTreeEntry(targetPath, isDir),
      },
      {
        label: "Cut",
        shortcut: `${MOD_SYMBOL}X`,
        run: () => cutTreeEntry(targetPath, isDir),
      },
      {
        label: "Paste",
        shortcut: `${MOD_SYMBOL}V`,
        disabled: !fileClipboard,
        run: () => void pasteIntoDir(targetPasteDir),
      },
      {
        label: "Duplicate",
        run: () => void duplicateTreeEntry(targetPath, isDir),
      },
      { separator: true },
      {
        label: REVEAL_IN_FOLDER_LABEL,
        run: () => void revealPathInFolder(targetPath),
      },
    ];
  }

  async function promptRenameEntry(entry: backend.DirEntryItem) {
    const newName = await openTextPromptDialog({
      title: entry.is_dir ? "Rename Folder" : "Rename File",
      label: "New name:",
      defaultValue: entry.name,
      confirmLabel: "Rename",
      selectStem: !entry.is_dir,
      validate: validateEntryName,
    });
    if (!newName || newName === entry.name) return;
    const sepMatch = entry.path.match(/([\\/])[^\\/]+$/);
    const sep = sepMatch ? sepMatch[1] : "/";
    const parentDir = sepMatch ? entry.path.slice(0, entry.path.length - sepMatch[0].length) : "";
    const newPath = parentDir ? `${parentDir}${sep}${newName}` : newName;
    try {
      await backend.renamePath(entry.path, newPath);
      remapMovedOrRenamedPath(entry.path, newPath, entry.is_dir);
      deps.renderTabsBar();
      deps.updateTitle();
      deps.saveSessionState();
      await refreshFileTree();
      deps.setStatus(`Renamed to ${newName}`);
    } catch (e) {
      deps.setStatus(`Rename failed: ${String(e)}`);
    }
  }

  async function confirmDeleteEntry(entry: backend.DirEntryItem) {
    if (!window.confirm(`Delete "${entry.name}"?`)) return;
    try {
      await backend.deletePath(entry.path);
      const openTab = deps.getTabs().find((t) => t.path === entry.path);
      if (openTab) deps.closeTab(openTab.id);
      if (!entry.is_dir && deps.getWorkspaceRoots().some((r) => r.kind === "file" && r.path === entry.path)) {
        deps.setWorkspaceRoots(removeWorkspaceRoot(deps.getWorkspaceRoots(), entry.path, "file"));
        deps.syncRootDirFromWorkspace();
        deps.saveSessionState();
      }
      await refreshFileTree();
      deps.setStatus(`Deleted ${entry.name}`);
    } catch (e) {
      deps.setStatus(`Delete failed: ${String(e)}`);
    }
  }

  function formatHiddenUnsupportedCount(count: number): string {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (count === 1) return "1 ukryty nieobsługiwany plik";
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
      return `${count} ukryte nieobsługiwane pliki`;
    }
    return `${count} ukrytych nieobsługiwanych plików`;
  }

  function appendFileRow(
    container: HTMLElement,
    entry: backend.DirEntryItem,
    depth: number,
    workspaceRoot?: WorkspaceRoot,
  ) {
    const itemWrap = document.createElement("div");
    itemWrap.className = "tree-item";

    const row = document.createElement("div");
    row.className = `tree-row is-file${workspaceRoot ? " is-workspace-root" : ""}`;
    row.style.paddingLeft = `${10 + depth * 14}px`;
    row.dataset.path = entry.path;
    row.title = workspaceRoot?.name ? `${workspaceRoot.name} (${entry.path})` : entry.path;
    const activePath = getActiveEditorFilePath();
    if (
      activePath &&
      pathsMatch(entry.path, activePath) &&
      !fileTreeEl.querySelector(".tree-row.active")
    ) {
      row.classList.add("active");
    }
    if (fileClipboard?.mode === "cut" && fileClipboard.path === entry.path) row.classList.add("is-cut");

    const icon = document.createElement("span");
    icon.className = "tree-icon";

    const label = document.createElement("span");
    label.className = "tree-label";
    label.textContent = workspaceRoot ? getWorkspaceRootDisplayName(workspaceRoot) : entry.name;

    row.append(icon, label);
    if (workspaceRoot) {
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "tree-root-remove-btn";
      removeBtn.title = "Remove from Workspace";
      removeBtn.setAttribute("aria-label", `Remove ${getWorkspaceRootDisplayName(workspaceRoot)} from Workspace`);
      removeBtn.textContent = "✕";
      removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void removeRootFromWorkspace(workspaceRoot);
      });
      row.append(removeBtn);
    }
    itemWrap.append(row);

    const isIpynb = entry.name.toLowerCase().endsWith(".ipynb");
    const isImage = deps.isImagePath(entry.name);
    const isPdf = deps.isPdfPath(entry.name);
    const isMedia = isMediaFilename(entry.name);
    const isSupported = deps.isSupportedFilePath(entry.name);
    icon.textContent = fileIcon(entry.name);
    if (!isSupported) {
      row.classList.add("is-unsupported");
      row.title = `${row.title} (nieobsługiwany typ pliku)`;
    }
    row.addEventListener("click", () => {
      selectTreeEntry(entry.path, false, Boolean(workspaceRoot));
      if (isIpynb) {
        void deps.openIpynbImportDialog(entry.path);
      } else if (isImage || isPdf) {
        void openFileByPath(entry.path);
      } else if (isMedia) {
        deps.insertMediaCellWithFile(entry.path);
      } else {
        void openFileByPath(entry.path);
      }
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      selectTreeEntry(entry.path, false, Boolean(workspaceRoot));
      fileTreeEl.focus({ preventScroll: true });
      const parentDir = getParentDir(entry.path);
      const actions: MenuAction[] = [];
      if (isIpynb) {
        actions.push(
          {
            label: "✨ Import to PhysPy (.ppy)…",
            run: () => deps.openIpynbImportDialog(entry.path),
          },
          { separator: true },
        );
      }
      if (isImage) {
        actions.push({
          label: "🖼 Open Image Preview in Tab",
          run: () => openFileByPath(entry.path),
        });
      }
      if (isPdf) {
        actions.push({
          label: "📕 Open PDF in Tab",
          run: () => openFileByPath(entry.path),
        });
      }
      if (isMedia) {
        actions.push(
          {
            label: "📄 Embed in Notebook as Media Cell",
            run: () => deps.insertMediaCellWithFile(entry.path),
          },
          { separator: true },
        );
      }
      if (!isMedia) {
        actions.push({
          label: isIpynb
            ? "Open Raw JSON in Tab"
            : isSupported
              ? "Open in Tab"
              : "❓ Open as Text in Tab",
          run: () => openFileByPath(entry.path),
        });
      }
      if (workspaceRoot) {
        actions.push(
          { label: "New File…", run: () => promptNewFileIn(parentDir) },
          { label: "New Folder…", run: () => promptNewFolderIn(parentDir) },
          ...(deps.onOpenFileInSplit && deps.isSupportedFilePath(entry.path)
            ? [
                { separator: true },
                {
                  label: "Open to the Right (Split)",
                  run: () => void deps.onOpenFileInSplit?.(entry.path),
                },
              ]
            : []),
          { separator: true },
          ...buildFileOpsMenuActions(entry.path, false, parentDir),
          { separator: true },
          { label: "Rename…", run: () => promptRenameEntry(entry) },
          { label: "Delete File", danger: true, run: () => confirmDeleteEntry(entry) },
          { separator: true },
          { label: "Rename Workspace Label…", run: () => void promptRenameWorkspaceRoot(workspaceRoot) },
          { label: "Remove from Workspace", run: () => void removeRootFromWorkspace(workspaceRoot) },
        );
      } else {
        actions.push(
          { label: "New File…", run: () => promptNewFileIn(parentDir) },
          { label: "New Folder…", run: () => promptNewFolderIn(parentDir) },
          ...(deps.onOpenFileInSplit && deps.isSupportedFilePath(entry.path)
            ? [
                { separator: true },
                {
                  label: "Open to the Right (Split)",
                  run: () => void deps.onOpenFileInSplit?.(entry.path),
                },
              ]
            : []),
          { separator: true },
          ...buildFileOpsMenuActions(entry.path, false, parentDir),
          { separator: true },
          { label: "Hide from Workspace", run: () => void excludePathFromWorkspace(entry.path) },
          { label: "Rename…", run: () => promptRenameEntry(entry) },
          { label: "Delete File", danger: true, run: () => confirmDeleteEntry(entry) },
        );
      }
      if (/(?:^|[\\/])AGENTS\.md$/i.test(entry.path) && deps.onOpenAgentsMdWizard) {
        actions.push(
          { separator: true },
          {
            label: "✨ Przegeneruj AGENTS.md z AI…",
            run: () => void deps.onOpenAgentsMdWizard?.(entry.path),
          },
        );
      }
      actions.push(
        { separator: true },
        deps.buildCopyPathAction(entry.path),
      );
      deps.openContextMenu(e.clientX, e.clientY, actions);
    });

    container.append(itemWrap);
  }

  function appendFolderRootNode(root: WorkspaceRoot) {
    const itemWrap = document.createElement("div");
    itemWrap.className = "tree-item";

    const row = document.createElement("div");
    row.className = "tree-row is-dir is-workspace-root";
    row.style.paddingLeft = "10px";
    row.dataset.path = root.path;
    row.title = root.name ? `${root.name} (${root.path})` : root.path;

    const icon = document.createElement("span");
    icon.className = "tree-icon";

    const label = document.createElement("span");
    label.className = "tree-label";
    label.textContent = getWorkspaceRootDisplayName(root);

    row.append(icon, label);
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "tree-root-remove-btn";
    removeBtn.title = "Remove from Workspace";
    removeBtn.setAttribute("aria-label", `Remove ${getWorkspaceRootDisplayName(root)} from Workspace`);
    removeBtn.textContent = "✕";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void removeRootFromWorkspace(root);
    });
    row.append(removeBtn);
    itemWrap.append(row);

    const childrenWrap = document.createElement("div");
    childrenWrap.className = "tree-children";
    const isOpen = expandedDirs.has(root.path);
    childrenWrap.hidden = !isOpen;
    icon.textContent = isOpen ? "▾ 📁" : "▸ 📁";
    itemWrap.append(childrenWrap);

    if (isOpen) {
      void renderTreeBranch(childrenWrap, root.path, 1);
    }

    const toggleDir = async () => {
      if (expandedDirs.has(root.path)) {
        expandedDirs.delete(root.path);
        childrenWrap.hidden = true;
        icon.textContent = "▸ 📁";
      } else {
        expandedDirs.add(root.path);
        childrenWrap.hidden = false;
        icon.textContent = "▾ 📁";
        await renderTreeBranch(childrenWrap, root.path, 1);
      }
    };

    row.addEventListener("click", () => {
      selectTreeEntry(root.path, true, true);
      fileTreeEl.focus({ preventScroll: true });
      void toggleDir();
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      selectTreeEntry(root.path, true, true);
      fileTreeEl.focus({ preventScroll: true });
      deps.openContextMenu(e.clientX, e.clientY, [
        {
          label: expandedDirs.has(root.path) ? "Collapse Folder" : "Expand Folder",
          run: toggleDir,
        },
        { label: "New File…", run: () => promptNewFileIn(root.path) },
        { label: "New Folder…", run: () => promptNewFolderIn(root.path) },
        ...(deps.onOpenAgentsMdWizard
          ? [
              {
                label: "✨ Wygeneruj / Przegeneruj AGENTS.md…",
                run: () => void deps.onOpenAgentsMdWizard?.(root.path, getWorkspaceRootDisplayName(root)),
              },
            ]
          : []),
        { separator: true },
        ...buildFileOpsMenuActions(root.path, true, root.path),
        { separator: true },
        { label: "Rename Workspace Label…", run: () => void promptRenameWorkspaceRoot(root) },
        { label: "Remove from Workspace", run: () => void removeRootFromWorkspace(root) },
        { separator: true },
        deps.buildCopyPathAction(root.path),
      ]);
    });

    fileTreeEl.append(itemWrap);
  }

  async function renderTreeBranch(container: HTMLElement, dirPath: string, depth: number) {
    const seq = Number(container.dataset.renderSeq || "0") + 1;
    container.dataset.renderSeq = String(seq);

    let entries: backend.DirEntryItem[];
    try {
      entries = await backend.listDir(dirPath);
    } catch (e) {
      if (container.dataset.renderSeq !== String(seq)) return;
      container.innerHTML = "";
      const errEl = document.createElement("div");
      errEl.className = "tree-empty";
      errEl.textContent = String(e);
      container.append(errEl);
      return;
    }

    if (container.dataset.renderSeq !== String(seq)) return;
    container.innerHTML = "";

    const nonExcludedEntries = entries.filter(
      (entry) => !isPathExcluded(deps.getExcludedWorkspacePaths(), entry.path),
    );
    const visibleEntries = deps.getCurrentConfig()?.hide_unsupported_files
      ? nonExcludedEntries.filter((entry) => entry.is_dir || deps.isSupportedFilePath(entry.name))
      : nonExcludedEntries;
    const hiddenCount = nonExcludedEntries.length - visibleEntries.length;

    if (visibleEntries.length === 0 && depth === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "tree-empty";
      emptyEl.textContent =
        hiddenCount > 0
          ? `Brak obsługiwanych plików (${formatHiddenUnsupportedCount(hiddenCount)})`
          : "Empty folder";
      container.append(emptyEl);
      return;
    }

    for (const entry of visibleEntries) {
      if (entry.is_dir) {
        const itemWrap = document.createElement("div");
        itemWrap.className = "tree-item";

        const row = document.createElement("div");
        row.className = "tree-row is-dir";
        row.style.paddingLeft = `${10 + depth * 14}px`;
        row.dataset.path = entry.path;
        row.title = entry.path;
        if (fileClipboard?.mode === "cut" && fileClipboard.path === entry.path) row.classList.add("is-cut");

        const icon = document.createElement("span");
        icon.className = "tree-icon";

        const label = document.createElement("span");
        label.className = "tree-label";
        label.textContent = entry.name;

        row.append(icon, label);
        itemWrap.append(row);

        const childrenWrap = document.createElement("div");
        childrenWrap.className = "tree-children";
        const isOpen = expandedDirs.has(entry.path);
        childrenWrap.hidden = !isOpen;
        icon.textContent = isOpen ? "▾ 📁" : "▸ 📁";
        itemWrap.append(childrenWrap);

        if (isOpen) {
          void renderTreeBranch(childrenWrap, entry.path, depth + 1);
        }

        const toggleDir = async () => {
          if (expandedDirs.has(entry.path)) {
            expandedDirs.delete(entry.path);
            childrenWrap.hidden = true;
            icon.textContent = "▸ 📁";
          } else {
            expandedDirs.add(entry.path);
            childrenWrap.hidden = false;
            icon.textContent = "▾ 📁";
            await renderTreeBranch(childrenWrap, entry.path, depth + 1);
          }
        };

        row.addEventListener("click", () => {
          selectTreeEntry(entry.path, true, false);
          fileTreeEl.focus({ preventScroll: true });
          void toggleDir();
        });
        row.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          selectTreeEntry(entry.path, true, false);
          fileTreeEl.focus({ preventScroll: true });
          deps.openContextMenu(e.clientX, e.clientY, [
            {
              label: expandedDirs.has(entry.path) ? "Collapse Folder" : "Expand Folder",
              run: toggleDir,
            },
            { label: "New File…", run: () => promptNewFileIn(entry.path) },
            { label: "New Folder…", run: () => promptNewFolderIn(entry.path) },
            { separator: true },
            ...buildFileOpsMenuActions(entry.path, true, entry.path),
            { separator: true },
            { label: "Hide from Workspace", run: () => void excludePathFromWorkspace(entry.path) },
            { label: "Rename…", run: () => promptRenameEntry(entry) },
            { label: "Delete Folder", danger: true, run: () => confirmDeleteEntry(entry) },
            { separator: true },
            deps.buildCopyPathAction(entry.path),
          ]);
        });

        container.append(itemWrap);
      } else {
        appendFileRow(container, entry, depth);
      }
    }

    if (hiddenCount > 0) {
      const hiddenInfo = document.createElement("div");
      hiddenInfo.className = "tree-hidden-info";
      hiddenInfo.style.paddingLeft = `${10 + depth * 14}px`;
      hiddenInfo.textContent = formatHiddenUnsupportedCount(hiddenCount);
      container.append(hiddenInfo);
    }
  }

  fileTreeEl.addEventListener("contextmenu", (e) => {
    if (e.target !== fileTreeEl) return;
    e.preventDefault();
    fileTreeEl.focus({ preventScroll: true });
    const actions: MenuAction[] = [];
    if (deps.getRootDir()) {
      actions.push(
        { label: "New File…", run: () => promptNewFileIn(deps.getRootDir()!) },
        { label: "New Folder…", run: () => promptNewFolderIn(deps.getRootDir()!) },
        {
          label: "Paste",
          shortcut: `${MOD_SYMBOL}V`,
          disabled: !fileClipboard,
          run: () => void pasteIntoDir(deps.getRootDir()!),
        },
        {
          label: REVEAL_IN_FOLDER_LABEL,
          run: () => void revealPathInFolder(deps.getRootDir()!),
        },
        { separator: true },
      );
    }
    actions.push(
      { label: "Add Folder to Workspace…", run: () => void addFoldersToWorkspace() },
      { label: "Add File to Workspace…", run: () => void addFilesToWorkspace() },
      { separator: true },
      { label: "New Project…", run: () => void createNewProject() },
    );
    const restoreAction = buildRestoreExcludedMenuAction();
    if (restoreAction) {
      actions.push(restoreAction);
    }
    actions.push(
      { separator: true },
      { label: "Refresh Explorer", run: () => refreshFileTree() },
    );
    deps.openContextMenu(e.clientX, e.clientY, actions);
  });

  fileTreeEl.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "c") {
      if (selectedTreePath) {
        e.preventDefault();
        e.stopPropagation();
        copyTreeEntry(selectedTreePath, selectedTreeIsDir);
      }
    } else if (key === "x") {
      if (selectedTreePath) {
        e.preventDefault();
        e.stopPropagation();
        cutTreeEntry(selectedTreePath, selectedTreeIsDir);
      }
    } else if (key === "v") {
      if (fileClipboard) {
        const targetDir = selectedTreePath
          ? selectedTreeIsDir
            ? selectedTreePath
            : getParentDir(selectedTreePath)
          : deps.getRootDir();
        if (targetDir) {
          e.preventDefault();
          e.stopPropagation();
          void pasteIntoDir(targetDir);
        }
      }
    } else if (key === "d") {
      if (selectedTreePath) {
        e.preventDefault();
        e.stopPropagation();
        void duplicateTreeEntry(selectedTreePath, selectedTreeIsDir);
      }
    }
  });

  const RECENT_FOLDERS_KEY = "physpy.recentFolders.v1";
  const MAX_RECENT_FOLDERS = 10;

  function loadRecentFolders(): string[] {
    try {
      const raw = localStorage.getItem(RECENT_FOLDERS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
    } catch {
      return [];
    }
  }

  function saveRecentFolders(folders: string[]): void {
    try {
      localStorage.setItem(RECENT_FOLDERS_KEY, JSON.stringify(folders));
    } catch {
      // ignore storage errors
    }
    void backend.setRecentFolders(folders);
  }

  function recordRecentFolder(folderPath: string): void {
    const trimmed = folderPath.trim();
    if (!trimmed || trimmed === ".") return;
    const existing = loadRecentFolders().filter((f) => f !== trimmed);
    const next = [trimmed, ...existing].slice(0, MAX_RECENT_FOLDERS);
    saveRecentFolders(next);
  }

  function clearRecentFolders(): void {
    saveRecentFolders([]);
  }

  const RECENT_PROJECTS_KEY = "physpy.recentProjects.v1";
  const MAX_RECENT_PROJECTS = 10;

  function loadRecentProjects(): string[] {
    try {
      const raw = localStorage.getItem(RECENT_PROJECTS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
    } catch {
      return [];
    }
  }

  function saveRecentProjects(projects: string[]): void {
    try {
      localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(projects));
    } catch {
      // ignore storage errors
    }
    void backend.setRecentProjects(projects);
  }

  function recordRecentProject(projectPath: string): void {
    const trimmed = projectPath.trim();
    if (!trimmed) return;
    const existing = loadRecentProjects().filter((p) => p !== trimmed);
    const next = [trimmed, ...existing].slice(0, MAX_RECENT_PROJECTS);
    saveRecentProjects(next);
  }

  function clearRecentProjects(): void {
    saveRecentProjects([]);
  }

  async function openWorkspaceFolder(folderPath: string): Promise<void> {
    if (deps.getTabs().length > 0 && folderPath !== deps.getRootDir()) {
      const folderName = folderPath.split(/[\\/]/).filter(Boolean).pop() ?? folderPath;
      const hasDirty = deps.getTabs().some((t) => t.dirty);
      const shouldCloseTabs = await openConfirmDialog({
        title: "Open Folder",
        message: hasDirty
          ? `Close currently open deps.getTabs() before opening "${folderName}"? Unsaved changes will be lost.`
          : `Close currently open deps.getTabs() before opening "${folderName}"?`,
        confirmLabel: "Close Tabs",
        cancelLabel: "Keep Tabs",
      });
      if (shouldCloseTabs) {
        deps.closeTabsWhere(() => true);
      }
    }
    deps.setWorkspaceRoots([{ path: folderPath, kind: "folder" }]);
    deps.setExcludedWorkspacePaths([]);
    deps.setActiveProjectPath(null);
    deps.setHasCustomWorkspaceState(true);
    deps.syncRootDirFromWorkspace();
    expandedDirs.clear();
    sidebarEl.hidden = false;
    recordRecentFolder(folderPath);
    deps.saveSessionState();
    await refreshFileTree();
    deps.setStatus(`Opened folder ${folderPath}`);
    const cfg = await deps.applyHierarchicalConfig(folderPath);
    if (!cfg?.python_path) {
      await deps.autoSelectWorkspacePython(folderPath);
    }
    await deps.onProjectOrFolderOpened?.({
      kind: "folder",
      folderPath,
      displayName: pathBasename(folderPath),
      key: folderPath,
    });
  }

  async function addFoldersToWorkspace(): Promise<void> {
    if (!deps.requireTauri()) return;
    const picked = await backend.pickWorkspaceFolders(deps.getRootDir());
    if (picked.length === 0) return;

    const wasEmpty = deps.getWorkspaceRoots().length === 0;
    let addedCount = 0;
    for (const folderPath of picked) {
      const res = addWorkspaceRoot(deps.getWorkspaceRoots(), { path: folderPath, kind: "folder" });
      deps.setWorkspaceRoots(res.roots);
      if (res.added) {
        addedCount++;
        expandedDirs.add(folderPath);
        recordRecentFolder(folderPath);
      }
    }
    if (addedCount === 0) {
      deps.setStatus("Selected folder(s) already in workspace");
      return;
    }

    deps.setHasCustomWorkspaceState(true);
    deps.syncRootDirFromWorkspace();
    sidebarEl.hidden = false;
    deps.saveSessionState();
    await refreshFileTree();
    deps.setStatus(
      addedCount === 1
        ? `Added folder ${pathBasename(picked[0])} to workspace`
        : `Added ${addedCount} folders to workspace`,
    );

    if (wasEmpty && deps.getRootDir()) {
      const cfg = await deps.applyHierarchicalConfig(deps.getRootDir());
      if (!cfg?.python_path) {
        await deps.autoSelectWorkspacePython(deps.getRootDir()!);
      }
      await deps.onProjectOrFolderOpened?.({
        kind: "folder",
        folderPath: deps.getRootDir()!,
        displayName: pathBasename(deps.getRootDir()!),
        key: deps.getRootDir()!,
      });
    }
  }

  async function addFilesToWorkspace(): Promise<void> {
    if (!deps.requireTauri()) return;
    const picked = await backend.pickWorkspaceFiles(deps.getRootDir());
    if (picked.length === 0) return;

    let addedCount = 0;
    for (const filePath of picked) {
      const res = addWorkspaceRoot(deps.getWorkspaceRoots(), { path: filePath, kind: "file" });
      deps.setWorkspaceRoots(res.roots);
      if (res.added) addedCount++;
    }
    if (addedCount === 0) {
      deps.setStatus("Selected file(s) already in workspace");
      return;
    }

    deps.setHasCustomWorkspaceState(true);
    deps.syncRootDirFromWorkspace();
    sidebarEl.hidden = false;
    deps.saveSessionState();
    await refreshFileTree();
    deps.setStatus(
      addedCount === 1
        ? `Added file ${pathBasename(picked[0])} to workspace`
        : `Added ${addedCount} files to workspace`,
    );
  }

  async function removeRootFromWorkspace(root: WorkspaceRoot): Promise<void> {
    deps.setWorkspaceRoots(removeWorkspaceRoot(deps.getWorkspaceRoots(), root.path, root.kind));
    if (root.kind === "folder") {
      expandedDirs.delete(root.path);
    }
    deps.setHasCustomWorkspaceState(true);
    deps.syncRootDirFromWorkspace();
    deps.saveSessionState();
    await refreshFileTree();
    deps.setStatus(`Removed "${getWorkspaceRootDisplayName(root)}" from workspace`);
  }

  async function excludePathFromWorkspace(targetPath: string): Promise<void> {
    deps.setExcludedWorkspacePaths(addExcludedPath(deps.getExcludedWorkspacePaths(), targetPath));
    deps.saveSessionState();
    await refreshFileTree();
    deps.setStatus(`Hidden "${pathBasename(targetPath)}" from workspace`);
  }

  async function restoreExcludedPathFromWorkspace(targetPath: string): Promise<void> {
    deps.setExcludedWorkspacePaths(removeExcludedPath(deps.getExcludedWorkspacePaths(), targetPath));
    deps.saveSessionState();
    await refreshFileTree();
    deps.setStatus(`Restored "${pathBasename(targetPath)}" to workspace`);
  }

  async function restoreAllExcludedPathsFromWorkspace(): Promise<void> {
    deps.setExcludedWorkspacePaths([]);
    deps.saveSessionState();
    await refreshFileTree();
    deps.setStatus("Restored all hidden items to workspace");
  }

  function buildRestoreExcludedMenuAction(): MenuAction | null {
    if (deps.getExcludedWorkspacePaths().length === 0) return null;
    const children: MenuAction[] = deps.getExcludedWorkspacePaths().map((p) => ({
      label: `Restore ${pathBasename(p)}`,
      run: () => void restoreExcludedPathFromWorkspace(p),
    }));
    children.push(
      { separator: true },
      { label: "Restore All Hidden", run: () => void restoreAllExcludedPathsFromWorkspace() },
    );
    return {
      label: `Hidden in Workspace (${deps.getExcludedWorkspacePaths().length})`,
      children,
    };
  }

  async function promptRenameWorkspaceRoot(root: WorkspaceRoot): Promise<void> {
    const nextName = await openTextPromptDialog({
      title: "Rename Workspace Label",
      label: "Display name (leave empty to reset):",
      defaultValue: root.name ?? "",
      confirmLabel: "Save",
    });
    if (nextName === null) return;
    deps.setWorkspaceRoots(renameWorkspaceRoot(deps.getWorkspaceRoots(), root.path, nextName, root.kind));
    deps.setHasCustomWorkspaceState(true);
    deps.saveSessionState();
    await refreshFileTree();
  }

  async function createNewProject(): Promise<void> {
    if (deps.getTabs().length > 0) {
      const hasDirty = deps.getTabs().some((t) => t.dirty);
      const shouldCloseTabs = await openConfirmDialog({
        title: "New Project",
        message: hasDirty
          ? "Close currently open tabs before starting a new project? Unsaved changes will be lost."
          : "Close currently open tabs before starting a new project?",
        confirmLabel: "Close Tabs",
        cancelLabel: "Keep Tabs",
      });
      if (shouldCloseTabs) {
        deps.closeTabsWhere(() => true);
      }
    }

    deps.setWorkspaceRoots([]);
    deps.setExcludedWorkspacePaths([]);
    deps.setActiveProjectPath(null);
    deps.setHasCustomWorkspaceState(true);
    deps.syncRootDirFromWorkspace();
    expandedDirs.clear();
    sidebarEl.hidden = false;
    deps.saveSessionState();
    await refreshFileTree();
    deps.setStatus("Started new project — add files or folders to the workspace");
  }

  async function saveWorkspaceAsProject(): Promise<void> {
    if (!deps.requireTauri()) return;
    deps.saveActiveTabSnapshot();
    const defaultName = deps.getActiveProjectPath() ? pathBasename(deps.getActiveProjectPath()!) : "workspace.physpy-proj";
    const picked = await backend.pickProjectSavePath(deps.getRootDir(), defaultName);
    if (!picked) return;
    const targetPath = ensureProjectFileExtension(picked);
    const fileTabs = deps.getTabs()
      .filter((t) => t.kind !== "settings" && t.path)
      .map((t) => t.path!);
    const active = deps.getActiveTab();
    const activeTabPath = active && active.kind !== "settings" ? active.path : null;

    const content = serializeProjectFile({
      roots: deps.getWorkspaceRoots(),
      excludedPaths: deps.getExcludedWorkspacePaths(),
      pythonPath: deps.getActiveInterpreterPath(),
      constants: getConstantOverrides(),
      tabs: fileTabs,
      activeTabPath,
    });

    try {
      await backend.writeFileByPath(targetPath, content);
      deps.setActiveProjectPath(targetPath);
      recordRecentProject(targetPath);
      deps.saveSessionState();
      await refreshFileTree();
      deps.setStatus(`Saved project ${targetPath}`);
    } catch (e) {
      deps.setStatus(`Failed to save project: ${String(e)}`);
    }
  }

  async function openProjectFile(projectPath: string): Promise<void> {
    if (!deps.requireTauri()) return;
    let project;
    try {
      const raw = await backend.readFileByPath(projectPath);
      project = parseProjectFile(raw);
    } catch (e) {
      deps.setStatus(`Failed to open project ${projectPath}: ${String(e)}`);
      return;
    }

    const projectLabel = getProjectDisplayName(projectPath, project);
    if (deps.getTabs().length > 0) {
      const hasDirty = deps.getTabs().some((t) => t.dirty);
      const shouldCloseTabs = await openConfirmDialog({
        title: "Open Project",
        message: hasDirty
          ? `Close currently open deps.getTabs() before opening project "${projectLabel}"? Unsaved changes will be lost.`
          : `Close currently open deps.getTabs() before opening project "${projectLabel}"?`,
        confirmLabel: "Close Tabs",
        cancelLabel: "Keep Tabs",
      });
      if (shouldCloseTabs) {
        deps.closeTabsWhere(() => true);
      }
    }

    deps.setWorkspaceRoots(project.roots);
    deps.setExcludedWorkspacePaths(project.excludedPaths ?? []);
    deps.setActiveProjectPath(projectPath);
    deps.setHasCustomWorkspaceState(true);
    deps.syncRootDirFromWorkspace();
    expandedDirs.clear();
    for (const r of deps.getWorkspaceRoots()) {
      if (r.kind === "folder") {
        expandedDirs.add(r.path);
      }
    }
    sidebarEl.hidden = false;
    recordRecentProject(projectPath);
    deps.saveSessionState();
    await refreshFileTree();

    await deps.applyHierarchicalConfig(deps.getRootDir());
    if (project.constants) {
      deps.applyConstantOverridesEverywhere(project.constants, true);
    }

    if (project.pythonPath) {
      try {
        const info = await backend.setPythonInterpreter(project.pythonPath);
        deps.updateActiveInterpreterUI(info);
      } catch {
        deps.setStatus(`Opened project "${projectLabel}" (interpreter not found: ${project.pythonPath})`);
      }
    } else if (deps.getRootDir()) {
      await deps.autoSelectWorkspacePython(deps.getRootDir()!);
    }

    for (const tabPath of project.tabs) {
      try {
        await openFileByPath(tabPath, { skipUnsupportedConfirm: true });
      } catch {
        // Ignore missing files from project
      }
    }
    if (project.activeTabPath) {
      const targetTab = deps.getTabs().find((t) => t.path === project.activeTabPath);
      if (targetTab) {
        deps.switchToTab(targetTab.id);
      }
    }

    deps.saveSessionState();
    deps.setStatus(`Opened project "${projectLabel}"`);
    const primaryProjectFolder = project.roots.find((r) => r.kind === "folder")?.path;
    if (primaryProjectFolder) {
      await deps.onProjectOrFolderOpened?.({
        kind: "project",
        folderPath: primaryProjectFolder,
        displayName: projectLabel,
        key: projectPath,
      });
    }
  }

  async function openProjectDialog(): Promise<void> {
    if (!deps.requireTauri()) return;
    const picked = await backend.pickProjectFile(deps.getRootDir());
    if (picked) {
      await openProjectFile(picked);
    }
  }

  async function refreshFileTree() {
    if (!backend.inTauri) {
      fileTreeEl.innerHTML = `<div class="tree-empty">Browser mode</div>`;
      return;
    }
    if (deps.getWorkspaceRoots().length === 0 && !deps.getHasCustomWorkspaceState()) {
      let initialDir = deps.getRootDir();
      if (!initialDir) {
        try {
          initialDir = await backend.initialRootDir();
        } catch {
          initialDir = ".";
        }
      }
      deps.setWorkspaceRoots([{ path: initialDir, kind: "folder" }]);
    }
    deps.syncRootDirFromWorkspace();
    if (deps.getRootDir() && deps.getRootDir() !== ".") {
      recordRecentFolder(deps.getRootDir()!);
    } else {
      void backend.setRecentFolders(loadRecentFolders());
    }
    void backend.setRecentProjects(loadRecentProjects());

    if (deps.getWorkspaceRoots().length === 0) {
      sidebarRootNameEl.textContent = "Workspace";
      sidebarRootNameEl.title = "Empty workspace";
      fileTreeEl.innerHTML = "";
      const emptyWrap = document.createElement("div");
      emptyWrap.className = "tree-empty-actions";
      const msg = document.createElement("div");
      msg.textContent = "No folders or files in workspace.";
      const btnAddFolder = document.createElement("button");
      btnAddFolder.type = "button";
      btnAddFolder.textContent = "+ Add Folder to Workspace…";
      btnAddFolder.addEventListener("click", () => void addFoldersToWorkspace());
      const btnAddFile = document.createElement("button");
      btnAddFile.type = "button";
      btnAddFile.textContent = "+ Add File to Workspace…";
      btnAddFile.addEventListener("click", () => void addFilesToWorkspace());
      emptyWrap.append(msg, btnAddFolder, btnAddFile);
      fileTreeEl.append(emptyWrap);
      return;
    }

    const isSingleFolder =
      deps.getWorkspaceRoots().length === 1 && deps.getWorkspaceRoots()[0].kind === "folder";

    if (isSingleFolder) {
      const onlyRoot = deps.getWorkspaceRoots()[0];
      sidebarRootNameEl.textContent = deps.getActiveProjectPath()
        ? `🗂 ${getProjectDisplayName(deps.getActiveProjectPath()!)}`
        : getWorkspaceRootDisplayName(onlyRoot);
      sidebarRootNameEl.title = deps.getActiveProjectPath()
        ? `${deps.getActiveProjectPath()}\n${onlyRoot.path}`
        : onlyRoot.path;
      await renderTreeBranch(fileTreeEl, onlyRoot.path, 0);
      return;
    }

    sidebarRootNameEl.textContent = deps.getActiveProjectPath()
      ? `🗂 ${getProjectDisplayName(deps.getActiveProjectPath()!)}`
      : `Workspace (${deps.getWorkspaceRoots().length})`;
    sidebarRootNameEl.title = deps.getActiveProjectPath()
      ? `${deps.getActiveProjectPath()}\n${deps.getWorkspaceRoots().map((r) => r.path).join("\n")}`
      : deps.getWorkspaceRoots().map((r) => r.path).join("\n");
    fileTreeEl.innerHTML = "";

    for (const root of deps.getWorkspaceRoots()) {
      if (root.kind === "folder") {
        appendFolderRootNode(root);
      } else {
        appendFileRow(
          fileTreeEl,
          {
            name: pathBasename(root.path),
            path: root.path,
            is_dir: false,
          },
          0,
          root,
        );
      }
    }
  }

  async function changeRootFolder(): Promise<boolean> {
    if (!deps.requireTauri()) return true;
    const picked = await backend.pickFolder();
    if (picked) {
      await openWorkspaceFolder(picked);
    }
    return true;
  }

  async function openFileByPath(
    path: string,
    opts?: { skipUnsupportedConfirm?: boolean },
  ) {
    if (!deps.requireTauri()) return;
    if (/\.physpy-config\.ya?ml$/i.test(path)) {
      deps.openSettingsTab("workspace");
      return;
    }
    if (/\.physpy[\\/]config\.ya?ml$/i.test(path)) {
      deps.openSettingsTab("global");
      return;
    }
    if (isProjectFilePath(path)) {
      await openProjectFile(path);
      return;
    }
    const existing = deps.getTabs().find((t) => pathsMatch(t.path, path));
    if (existing) {
      deps.switchToTab(existing.id);
      deps.setStatus(`Switched to ${path}`);
      return;
    }
    if (!opts?.skipUnsupportedConfirm && !deps.isSupportedFilePath(path)) {
      const fileName = path.split(/[\\/]/).pop() ?? path;
      const confirmed = window.confirm(
        `Plik "${fileName}" nie jest obsługiwany przez PhysPy.\n\nCzy na pewno chcesz otworzyć go jako plik tekstowy?`,
      );
      if (!confirmed) return;
    }
    try {
      const contents = deps.isImagePath(path) || deps.isPdfPath(path) ? "" : await backend.readFileByPath(path);
      // Replace current tab if it is an untouched untitled tab
      const cur = deps.getActiveTab();
      if (cur && !cur.path && !cur.dirty && deps.getTabs().length === 1) {
        await deps.resetSession(true);
        cur.kind = deps.resolveTabKindForPath(path);
        cur.path = path;
        cur.content = contents;
        cur.dirty = false;
        cur.csvMode = undefined;
        cur.csvDelimiter = undefined;
        cur.csvHasHeader = undefined;
        deps.setActiveTabId(0);
        deps.switchToTab(cur.id);
      } else {
        deps.createNewTab({ path, content: contents, dirty: false });
      }
      deps.setStatus(`Opened ${path}`);
      void deps.refreshPython();
    } catch (e) {
      deps.setStatus(`Cannot open file: ${String(e)}`);
    }
  }


  return {
    toggleSidebar,
    highlightActiveFileInTree,
    fileIcon,
    clearRecentFolders,
    clearRecentProjects,
    openWorkspaceFolder,
    addFoldersToWorkspace,
    addFilesToWorkspace,
    buildRestoreExcludedMenuAction,
    createNewProject,
    saveWorkspaceAsProject,
    openProjectFile,
    openProjectDialog,
    refreshFileTree,
    changeRootFolder,
    openFileByPath,
  };
}
