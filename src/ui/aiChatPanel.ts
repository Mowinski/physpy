import { sanitizeAiChatMarkdown, sanitizePhyspySubscripts } from "../aiCodeSanitizer";
import * as backend from "../backend";
import {
  type AiChatSession,
  formatSessionRelativeTime,
  getSessionPreview,
  groupAndSortSessions,
} from "../aiChatSessions";
import {
  type AiChatContextFile,
  type AttachedFileDescriptor,
  type PpyCellSummary,
  buildPpyContextContent,
  collectWorkspaceTextFiles,
  computeLineDiffSummary,
  formatAttachedFileLabel,
  isAttachableTextPath,
  isPpyPath,
  parsePpyCellsForContext,
  resolveAttachedFileTarget,
  splitAiChatSegments,
} from "../aiChatContext";
import type { CsvEditorController } from "../csvEditor";
import { callCloudAiChat } from "../firebaseCloud";
import type { LatexEditorController } from "../latexEditor";
import type { TextEditorController } from "../textEditor";
import { renderMarkdownWithLatex } from "../markdownLatex";
import { toRelativePath } from "../pathUtils";
import type { CellCollapseMode, CellState, NotebookOutputsFile, ParsedCell, TabDoc } from "../types";
import {
  PushToTalkRecorder,
  type RecordedAudio,
  type VoiceDictateResult,
  type VoiceSttModeSummary,
} from "../voicePtt";
import { isPathExcluded, pathBasename, type WorkspaceRoot } from "../workspaceRoots";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface AiChatPanelDeps {
  getCells: () => CellState[];
  getTabs: () => TabDoc[];
  getActiveTabId: () => number;
  getRootDir: () => string | null;
  getWorkspaceRoots: () => WorkspaceRoot[];
  getExcludedWorkspacePaths: () => string[];
  getActiveConfig: () => backend.AppConfig | null;
  getSessionRuntimeExports: () => Record<string, string>;
  getActiveAiProvider: () => string;
  getActiveAiSystemPrompt: () => string | Promise<string>;
  getActiveTabSerializedContent: () => string;
  getCsvEditor: () => CsvEditorController;
  getLatexEditor: () => LatexEditorController;
  getTextEditor?: () => TextEditorController;
  loadDocumentIntoCells: (
    src: string,
    collapsedModes?: CellCollapseMode[],
    savedOutputs?: NotebookOutputsFile | null,
    tabId?: number,
  ) => void;
  createCellCard: (initial: ParsedCell, insertAt?: number) => CellState;
  renderTabsBar: () => void;
  isSupportedFilePath: (path: string | null | undefined) => boolean;
  requireTauri: () => boolean;
  setDirty: (val: boolean) => void;
  updateTitle: () => void;
  markDirty: () => void;
  setStatus: (text: string) => void;
  refreshFileTree: () => Promise<void>;
  transcribePromptDictation: (
    audio: RecordedAudio,
    hasActiveCell: boolean,
    activeCellPreview?: string,
  ) => Promise<VoiceDictateResult>;
  getVoiceSttModeSummary: () => VoiceSttModeSummary;
}

export interface AiChatPanelController {
  toggle: () => boolean;
  clearAttachedFiles: () => void;
}

export function createAiChatPanelController(deps: AiChatPanelDeps): AiChatPanelController {
  const AI_CHAT_STORAGE_KEY = "physpy_ai_chat_sessions_v1";
  const AI_CHAT_WIDTH_STORAGE_KEY = "physpy_ai_chat_width_v1";
  const AI_CHAT_DEFAULT_WIDTH = 390;
  const AI_CHAT_MIN_WIDTH = 280;
  let aiChatSessions: AiChatSession[] = [];
  let activeAiChatSessionId = "";
  let aiChatBusy = false;
  let aiChatBusySessionId: string | null = null;
  let historyOpen = false;
  let historySearchQuery = "";
  let renamingSessionId: string | null = null;
  let pendingDeleteSessionId: string | null = null;
  const aiChatFileLenCache = new Map<string, number>();
  const aiChatRawContentCache = new Map<string, string>();
  const aiChatPpyCellsCache = new Map<string, PpyCellSummary[]>();
  let aiChatWorkspaceFilesCache: backend.DirEntryItem[] = [];
  let expandedPpyPickerKey: string | null = null;

  function loadAiChatSessions(): void {
    try {
      const raw = localStorage.getItem(AI_CHAT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.sessions) && parsed.sessions.length > 0) {
          aiChatSessions = parsed.sessions;
          activeAiChatSessionId =
            typeof parsed.activeId === "string" &&
            aiChatSessions.some((s) => s.id === parsed.activeId)
              ? parsed.activeId
              : aiChatSessions[0].id;
          return;
        }
      }
    } catch {
      // Ignore storage read errors
    }
    createNewAiChatSession(false);
  }

  function saveAiChatSessions(): void {
    try {
      localStorage.setItem(
        AI_CHAT_STORAGE_KEY,
        JSON.stringify({
          activeId: activeAiChatSessionId,
          sessions: aiChatSessions,
        }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }

  function getActiveAiChatSession(): AiChatSession {
    let found = aiChatSessions.find((s) => s.id === activeAiChatSessionId);
    if (!found) {
      if (aiChatSessions.length === 0) {
        createNewAiChatSession(false);
      }
      found = aiChatSessions[0];
      activeAiChatSessionId = found.id;
    }
    return found;
  }

  function closeAndResetFilePicker(): void {
    const picker = document.getElementById("ai-chat-file-picker");
    if (picker) picker.hidden = true;
    const filter = document.getElementById("ai-chat-file-filter") as HTMLInputElement | null;
    if (filter) filter.value = "";
    expandedPpyPickerKey = null;
  }

  function clearAttachedFiles(): void {
    const session = getActiveAiChatSession();
    const hadAttachments =
      (session.attachedFiles && session.attachedFiles.length > 0) ||
      Boolean(session.attachedFileCells && Object.keys(session.attachedFileCells).length > 0);
    if (hadAttachments) {
      delete session.attachedFiles;
      delete session.attachedFileCells;
      saveAiChatSessions();
    }
    closeAndResetFilePicker();
    renderAiChatAttachments();
    updateAiChatTokenEstimate();
  }

  function createNewAiChatSession(render = true): AiChatSession {
    const nextNum = aiChatSessions.length + 1;
    const now = Date.now();
    const session: AiChatSession = {
      id: `chat_${now}_${Math.random().toString(36).slice(2, 7)}`,
      title: `Session ${nextNum}`,
      messages: [],
      createdAt: now,
      updatedAt: now,
      pinned: false,
    };
    aiChatSessions.push(session);
    activeAiChatSessionId = session.id;
    historyOpen = false;
    renamingSessionId = null;
    closeAndResetFilePicker();
    saveAiChatSessions();
    if (render) {
      renderAiChatPane();
      $<HTMLTextAreaElement>("ai-chat-input").focus();
    }
    return session;
  }

  function deleteAiChatSession(sessionId: string): void {
    const idx = aiChatSessions.findIndex((s) => s.id === sessionId);
    if (idx === -1) return;
    aiChatSessions.splice(idx, 1);
    if (renamingSessionId === sessionId) renamingSessionId = null;
    closeAndResetFilePicker();
    if (aiChatSessions.length === 0) {
      createNewAiChatSession(false);
    } else if (activeAiChatSessionId === sessionId) {
      const nextIdx = Math.min(idx, aiChatSessions.length - 1);
      activeAiChatSessionId = aiChatSessions[nextIdx].id;
    }
    saveAiChatSessions();
    renderAiChatPane();
  }

  function togglePinSession(sessionId: string): void {
    const sess = aiChatSessions.find((s) => s.id === sessionId);
    if (!sess) return;
    sess.pinned = !sess.pinned;
    saveAiChatSessions();
    renderAiChatPane();
  }

  function renameSession(sessionId: string, newTitle: string): void {
    const sess = aiChatSessions.find((s) => s.id === sessionId);
    if (!sess) return;
    const trimmed = newTitle.trim();
    if (trimmed) {
      sess.title = trimmed;
      saveAiChatSessions();
    }
  }

  function requestDeleteSession(sessionId: string): void {
    if (aiChatBusy) return;
    const sess = aiChatSessions.find((s) => s.id === sessionId);
    if (!sess) return;
    if (sess.messages.length === 0) {
      deleteAiChatSession(sessionId);
      return;
    }
    pendingDeleteSessionId = sessionId;
    const dialog = $<HTMLDialogElement>("ai-delete-session-dialog");
    const descEl = $("ai-delete-session-desc");
    const msgCount = sess.messages.length;
    descEl.textContent = `Delete "${sess.title}" (${msgCount} ${msgCount === 1 ? "message" : "messages"})? This action cannot be undone.`;
    dialog.showModal();
  }

  function toggleHistoryPanel(force?: boolean): void {
    historyOpen = force ?? !historyOpen;
    if (!historyOpen) {
      renamingSessionId = null;
    }
    renderAiChatPane();
    if (historyOpen) {
      const searchInput = $<HTMLInputElement>("ai-chat-session-search");
      searchInput.value = historySearchQuery;
      searchInput.focus();
      searchInput.select();
    }
  }

  function getAiChatFileDisplayPath(filePath: string): string {
    const rootDirVal = deps.getRootDir();
    if (rootDirVal) {
      const rel = toRelativePath(rootDirVal, filePath);
      if (rel && !rel.startsWith("..")) return rel;
    }
    return filePath.split(/[\\/]/).pop() || filePath;
  }

  function getAttachableOpenTabs(): TabDoc[] {
    return deps.getTabs().filter(
      (t) =>
        t.kind !== "settings" &&
        t.kind !== "image" &&
        t.kind !== "pdf" &&
        (!t.path || isAttachableTextPath(t.path)),
    );
  }

  function getTabLiveContent(tab: TabDoc): string {
    if (tab.id === deps.getActiveTabId()) {
      return deps.getActiveTabSerializedContent();
    }
    return tab.content;
  }

  function getSessionAttachedDescriptors(session: AiChatSession): AttachedFileDescriptor[] {
    const keys = session.attachedFiles ?? [];
    const out: AttachedFileDescriptor[] = [];
    for (const key of keys) {
      if (key.startsWith("tab:")) {
        const tabId = Number(key.slice(4));
        const tab = deps.getTabs().find((t) => t.id === tabId);
        if (!tab) continue;
        out.push({
          key,
          path: tab.path,
          displayPath: tab.path ? getAiChatFileDisplayPath(tab.path) : tab.untitledName,
        });
      } else {
        out.push({
          key,
          path: key,
          displayPath: getAiChatFileDisplayPath(key),
        });
      }
    }
    return out;
  }

  function isPpyKey(key: string): boolean {
    if (key.startsWith("tab:")) {
      const tab = deps.getTabs().find((t) => t.id === Number(key.slice(4)));
      return Boolean(tab && (tab.kind === "notebook" || isPpyPath(tab.path)));
    }
    return isPpyPath(key);
  }

  function findOpenTabForKey(key: string): TabDoc | undefined {
    if (key.startsWith("tab:")) {
      return deps.getTabs().find((t) => t.id === Number(key.slice(4)));
    }
    return deps.getTabs().find((t) => t.path === key);
  }

  function getCachedOrLiveRawContent(key: string): string | null {
    const openTab = findOpenTabForKey(key);
    if (openTab) {
      return getTabLiveContent(openTab);
    }
    return aiChatRawContentCache.has(key) ? aiChatRawContentCache.get(key)! : null;
  }

  function getEffectiveContentLengthForKey(key: string, rawContent: string, session: AiChatSession): number {
    if (isPpyKey(key)) {
      const built = buildPpyContextContent(rawContent, session.attachedFileCells?.[key]);
      return Math.min(built.content.length, 20000);
    }
    return Math.min(rawContent.length, 20000);
  }

  function getPpyCellsSync(key: string): PpyCellSummary[] | null {
    const openTab = findOpenTabForKey(key);
    if (openTab) {
      const cells = parsePpyCellsForContext(getTabLiveContent(openTab));
      aiChatPpyCellsCache.set(key, cells);
      return cells;
    }
    return aiChatPpyCellsCache.get(key) ?? null;
  }

  async function readAttachedDescriptorContent(desc: AttachedFileDescriptor): Promise<string> {
    const session = getActiveAiChatSession();
    const openTab = findOpenTabForKey(desc.key);
    if (openTab) {
      const content = getTabLiveContent(openTab);
      aiChatRawContentCache.set(desc.key, content);
      if (isPpyKey(desc.key)) {
        aiChatPpyCellsCache.set(desc.key, parsePpyCellsForContext(content));
      }
      aiChatFileLenCache.set(desc.key, getEffectiveContentLengthForKey(desc.key, content, session));
      return content;
    }
    if (desc.path && backend.inTauri) {
      const content = await backend.readFileByPath(desc.path);
      aiChatRawContentCache.set(desc.key, content);
      if (isPpyKey(desc.key)) {
        aiChatPpyCellsCache.set(desc.key, parsePpyCellsForContext(content));
      }
      aiChatFileLenCache.set(desc.key, getEffectiveContentLengthForKey(desc.key, content, session));
      return content;
    }
    return "";
  }

  async function applyContentToAttachedTarget(
    target: AttachedFileDescriptor,
    newContent: string,
  ): Promise<string> {
    const previousContent = await readAttachedDescriptorContent(target);
    const openTab = target.key.startsWith("tab:")
      ? deps.getTabs().find((t) => t.id === Number(target.key.slice(4)))
      : target.path
        ? deps.getTabs().find((t) => t.path === target.path)
        : undefined;

    if (openTab) {
      openTab.content = newContent;
      if (openTab.id === deps.getActiveTabId()) {
        if (openTab.kind === "csv") {
          deps.getCsvEditor().load(newContent, {
            path: openTab.path,
            delimiter: openTab.csvDelimiter,
            hasHeader: openTab.csvHasHeader ?? true,
            dirty: !openTab.path,
          });
        } else if (openTab.kind === "latex") {
          deps.getLatexEditor().load(newContent, {
            path: openTab.path,
            dirty: !openTab.path,
          });
        } else if (openTab.kind === "text" && deps.getTextEditor) {
          deps.getTextEditor().load(newContent, {
            path: openTab.path,
            dirty: !openTab.path,
          });
        } else {
          deps.loadDocumentIntoCells(newContent, openTab.collapsedCells, openTab.savedOutputs, openTab.id);
        }
      }
      if (openTab.path && backend.inTauri) {
        await backend.writeFileByPath(openTab.path, newContent);
        openTab.dirty = false;
        if (openTab.id === deps.getActiveTabId()) {
          deps.setDirty(false);
          deps.updateTitle();
        }
      } else {
        openTab.dirty = true;
        if (openTab.id === deps.getActiveTabId()) {
          deps.markDirty();
        }
      }
      deps.renderTabsBar();
    } else if (target.path && backend.inTauri) {
      await backend.writeFileByPath(target.path, newContent);
      void deps.refreshFileTree();
    } else {
      throw new Error(`Cannot write to "${target.displayPath}" outside Tauri desktop runtime.`);
    }

    const session = getActiveAiChatSession();
    aiChatRawContentCache.set(target.key, newContent);
    if (isPpyKey(target.key)) {
      aiChatPpyCellsCache.set(target.key, parsePpyCellsForContext(newContent));
    }
    aiChatFileLenCache.set(target.key, getEffectiveContentLengthForKey(target.key, newContent, session));
    updateAiChatTokenEstimate();
    return previousContent;
  }

  function setSessionFileCells(key: string, nextIndices: number[] | undefined): void {
    const session = getActiveAiChatSession();
    if (nextIndices === undefined) {
      if (session.attachedFileCells) {
        delete session.attachedFileCells[key];
        if (Object.keys(session.attachedFileCells).length === 0) {
          delete session.attachedFileCells;
        }
      }
    } else {
      if (!session.attachedFileCells) session.attachedFileCells = {};
      session.attachedFileCells[key] = [...new Set(nextIndices)].sort((a, b) => a - b);
    }
    const raw = getCachedOrLiveRawContent(key);
    if (raw !== null) {
      aiChatFileLenCache.set(key, getEffectiveContentLengthForKey(key, raw, session));
    }
    saveAiChatSessions();
    renderAiChatAttachments();
    if (!$("ai-chat-file-picker").hidden) {
      renderAiChatFilePickerList();
    }
    updateAiChatTokenEstimate();
  }

  function getCellSelectionButtonMeta(
    key: string,
    session: AiChatSession,
  ): { pickerLabel: string; chipLabel: string; variant: "all" | "filtered" | "empty" } {
    const cells = getPpyCellsSync(key);
    const total = cells?.length;
    const selected = session.attachedFileCells?.[key];
    if (selected === undefined) {
      return {
        pickerLabel: total !== undefined ? `All (${total})` : "All",
        chipLabel: "All cells",
        variant: "all",
      };
    }
    const validCount =
      total !== undefined
        ? selected.filter((idx) => idx >= 0 && idx < total).length
        : selected.length;
    if (total !== undefined && validCount === total) {
      return {
        pickerLabel: `All (${total})`,
        chipLabel: "All cells",
        variant: "all",
      };
    }
    if (validCount === 0) {
      return {
        pickerLabel: total !== undefined ? `0/${total}` : "0",
        chipLabel: total !== undefined ? `0/${total} cells` : "0 cells",
        variant: "empty",
      };
    }
    return {
      pickerLabel: total !== undefined ? `${validCount}/${total}` : `${validCount}`,
      chipLabel: total !== undefined ? `${validCount}/${total} cells` : `${validCount} cells`,
      variant: "filtered",
    };
  }

  function toggleSessionAttachedFile(key: string): void {
    const session = getActiveAiChatSession();
    const list = session.attachedFiles ? [...session.attachedFiles] : [];
    const idx = list.indexOf(key);
    if (idx >= 0) {
      list.splice(idx, 1);
      if (session.attachedFileCells) {
        delete session.attachedFileCells[key];
        if (Object.keys(session.attachedFileCells).length === 0) {
          delete session.attachedFileCells;
        }
      }
      if (expandedPpyPickerKey === key) {
        expandedPpyPickerKey = null;
      }
    } else {
      list.push(key);
    }
    session.attachedFiles = list;
    saveAiChatSessions();
    renderAiChatAttachments();
    if (!$("ai-chat-file-picker").hidden) {
      renderAiChatFilePickerList();
    }
    const desc = getSessionAttachedDescriptors(session).find((d) => d.key === key);
    if (desc) {
      void readAttachedDescriptorContent(desc).then(() => {
        renderAiChatAttachments();
        if (!$("ai-chat-file-picker").hidden) {
          renderAiChatFilePickerList();
        }
        updateAiChatTokenEstimate();
      });
    } else {
      updateAiChatTokenEstimate();
    }
  }

  async function openCellPickerForKey(key: string): Promise<void> {
    expandedPpyPickerKey = key;
    const picker = $("ai-chat-file-picker");
    if (picker.hidden) {
      await openAiChatFilePicker();
    } else {
      renderAiChatFilePickerList();
    }
    const desc = getSessionAttachedDescriptors(getActiveAiChatSession()).find((d) => d.key === key);
    if (desc && !getPpyCellsSync(key)) {
      await readAttachedDescriptorContent(desc);
      renderAiChatAttachments();
      if (!picker.hidden) {
        renderAiChatFilePickerList();
      }
      updateAiChatTokenEstimate();
    }
  }

  function renderAiChatAttachments(): void {
    const container = $("ai-chat-attachments");
    const attachBtn = $("btn-ai-chat-attach");
    const session = getActiveAiChatSession();
    const descriptors = getSessionAttachedDescriptors(session);

    attachBtn.textContent =
      descriptors.length > 0 ? `📎 Files (${descriptors.length})` : "📎 Files";

    container.innerHTML = "";
    if (descriptors.length === 0) {
      container.hidden = true;
      return;
    }
    container.hidden = false;
    for (const desc of descriptors) {
      const chip = document.createElement("span");
      chip.className = "ai-chat-file-chip";
      chip.title = desc.path ?? desc.displayPath;

      const nameSpan = document.createElement("span");
      nameSpan.className = "ai-chat-file-chip-name";
      nameSpan.textContent = desc.displayPath;
      chip.append(nameSpan);

      if (isPpyKey(desc.key)) {
        const meta = getCellSelectionButtonMeta(desc.key, session);
        const cellsBtn = document.createElement("button");
        cellsBtn.type = "button";
        cellsBtn.className = `ai-chat-file-chip-cells-btn${
          meta.variant === "filtered" ? " filtered" : meta.variant === "empty" ? " empty" : ""
        }`;
        cellsBtn.textContent = `${meta.chipLabel} ▾`;
        cellsBtn.title = "Choose specific cells from this .ppy notebook (default: entire file)";
        cellsBtn.addEventListener("click", () => {
          void openCellPickerForKey(desc.key);
        });
        chip.append(cellsBtn);
      }

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "ai-chat-file-chip-remove";
      removeBtn.textContent = "✕";
      removeBtn.title = `Remove ${desc.displayPath} from AI context`;
      removeBtn.addEventListener("click", () => {
        toggleSessionAttachedFile(desc.key);
      });
      chip.append(removeBtn);
      container.append(chip);
    }
  }

  function renderAiChatFilePickerList(): void {
    const listEl = $("ai-chat-file-picker-list");
    const filterVal = $<HTMLInputElement>("ai-chat-file-filter").value.trim().toLowerCase();
    const session = getActiveAiChatSession();
    const attachedSet = new Set(session.attachedFiles ?? []);

    const items: { key: string; label: string; badge: string; title: string }[] = [];
    const seenPaths = new Set<string>();

    for (const tab of getAttachableOpenTabs()) {
      const key = tab.path ?? `tab:${tab.id}`;
      if (tab.path) seenPaths.add(tab.path);
      const label = tab.path ? getAiChatFileDisplayPath(tab.path) : tab.untitledName;
      items.push({
        key,
        label,
        badge: tab.id === deps.getActiveTabId() ? "active tab" : "open tab",
        title: tab.path ?? tab.untitledName,
      });
    }

    for (const entry of aiChatWorkspaceFilesCache) {
      if (seenPaths.has(entry.path)) continue;
      seenPaths.add(entry.path);
      const label = getAiChatFileDisplayPath(entry.path);
      items.push({
        key: entry.path,
        label,
        badge: "workspace",
        title: entry.path,
      });
    }

    for (const desc of getSessionAttachedDescriptors(session)) {
      if (desc.key.startsWith("tab:") || (desc.path && seenPaths.has(desc.path))) continue;
      items.push({
        key: desc.key,
        label: desc.displayPath,
        badge: "attached",
        title: desc.path ?? desc.displayPath,
      });
    }

    const filtered = filterVal
      ? items.filter(
          (it) =>
            it.label.toLowerCase().includes(filterVal) ||
            it.title.toLowerCase().includes(filterVal),
        )
      : items;

    listEl.innerHTML = "";
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ai-chat-file-picker-empty";
      empty.textContent = items.length === 0 ? "No open tabs or workspace files found." : "No matching files.";
      listEl.append(empty);
      return;
    }

    for (const item of filtered) {
      const isAttached = attachedSet.has(item.key);
      const isPpy = isPpyKey(item.key);
      const isExpanded = isAttached && isPpy && expandedPpyPickerKey === item.key;

      const group = document.createElement("div");
      group.className = "ai-chat-file-picker-group";

      const rowWrap = document.createElement("div");
      rowWrap.className = "ai-chat-file-picker-row";

      const row = document.createElement("label");
      row.className = "ai-chat-file-picker-item";
      row.title = item.title;

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = isAttached;
      cb.addEventListener("change", () => {
        toggleSessionAttachedFile(item.key);
      });

      const pathSpan = document.createElement("span");
      pathSpan.className = "ai-chat-file-picker-path";
      pathSpan.textContent = item.label;

      const badgeSpan = document.createElement("span");
      badgeSpan.className = "ai-chat-file-picker-badge";
      badgeSpan.textContent = item.badge;

      row.append(cb, pathSpan, badgeSpan);
      rowWrap.append(row);

      if (isAttached && isPpy) {
        const meta = getCellSelectionButtonMeta(item.key, session);
        const cellsBtn = document.createElement("button");
        cellsBtn.type = "button";
        cellsBtn.className = `ai-chat-file-picker-cells-btn${
          meta.variant === "filtered" ? " filtered" : meta.variant === "empty" ? " empty" : ""
        }`;
        cellsBtn.textContent = `${meta.pickerLabel} ${isExpanded ? "▴" : "▾"}`;
        cellsBtn.title = "Select specific cells from this .ppy file (default: entire file)";
        cellsBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (expandedPpyPickerKey === item.key) {
            expandedPpyPickerKey = null;
            renderAiChatFilePickerList();
          } else {
            expandedPpyPickerKey = item.key;
            renderAiChatFilePickerList();
            const desc = getSessionAttachedDescriptors(session).find((d) => d.key === item.key);
            if (desc && !getPpyCellsSync(item.key)) {
              void readAttachedDescriptorContent(desc).then(() => {
                renderAiChatAttachments();
                if (!$("ai-chat-file-picker").hidden) {
                  renderAiChatFilePickerList();
                }
                updateAiChatTokenEstimate();
              });
            }
          }
        });
        rowWrap.append(cellsBtn);
      }

      group.append(rowWrap);

      if (isExpanded) {
        const cellPanel = document.createElement("div");
        cellPanel.className = "ai-chat-cell-picker";
        const cells = getPpyCellsSync(item.key);

        if (!cells) {
          const loading = document.createElement("div");
          loading.className = "ai-chat-file-picker-empty";
          loading.textContent = "Loading cells…";
          cellPanel.append(loading);
        } else {
          const selectedRaw = session.attachedFileCells?.[item.key];
          const selectedSet =
            selectedRaw === undefined
              ? new Set(cells.map((c) => c.index))
              : new Set(selectedRaw.filter((idx) => idx >= 0 && idx < cells.length));

          const head = document.createElement("div");
          head.className = "ai-chat-cell-picker-head";
          const summary = document.createElement("span");
          summary.textContent =
            selectedSet.size === cells.length
              ? `All ${cells.length} ${cells.length === 1 ? "cell" : "cells"} (full file)`
              : `${selectedSet.size} of ${cells.length} cells selected`;

          const actions = document.createElement("div");
          actions.className = "ai-chat-cell-picker-actions";

          const btnAll = document.createElement("button");
          btnAll.type = "button";
          btnAll.className = "ai-chat-cell-picker-action";
          btnAll.textContent = "All";
          btnAll.title = "Include the entire .ppy file";
          btnAll.addEventListener("click", () => {
            setSessionFileCells(item.key, undefined);
          });

          const btnClear = document.createElement("button");
          btnClear.type = "button";
          btnClear.className = "ai-chat-cell-picker-action";
          btnClear.textContent = "Clear";
          btnClear.title = "Uncheck all cells so you can pick specific ones";
          btnClear.addEventListener("click", () => {
            setSessionFileCells(item.key, []);
          });

          actions.append(btnAll, btnClear);
          head.append(summary, actions);
          cellPanel.append(head);

          const cellList = document.createElement("div");
          cellList.className = "ai-chat-cell-picker-list";
          for (const cell of cells) {
            const cellRow = document.createElement("label");
            cellRow.className = "ai-chat-cell-picker-item";
            cellRow.title = cell.title ? `#${cell.number} ${cell.title} — ${cell.preview}` : `#${cell.number} ${cell.preview}`;

            const cellCb = document.createElement("input");
            cellCb.type = "checkbox";
            cellCb.checked = selectedSet.has(cell.index);
            cellCb.addEventListener("change", () => {
              const next = new Set(selectedSet);
              if (cellCb.checked) {
                next.add(cell.index);
              } else {
                next.delete(cell.index);
              }
              if (next.size === cells.length) {
                setSessionFileCells(item.key, undefined);
              } else {
                setSessionFileCells(item.key, [...next]);
              }
            });

            const numSpan = document.createElement("span");
            numSpan.className = "ai-chat-cell-picker-num";
            numSpan.textContent = `#${cell.number}`;

            const lblSpan = document.createElement("span");
            lblSpan.className = "ai-chat-cell-picker-label";
            lblSpan.textContent = cell.title || cell.preview;

            cellRow.append(cellCb, numSpan, lblSpan);
            if (cell.kind !== "code") {
              const kindSpan = document.createElement("span");
              kindSpan.className = "ai-chat-cell-picker-kind";
              kindSpan.textContent = cell.kind === "markdown" ? "md" : cell.kind;
              cellRow.append(kindSpan);
            }
            cellList.append(cellRow);
          }
          cellPanel.append(cellList);
        }
        group.append(cellPanel);
      }

      listEl.append(group);
    }
  }

  async function openAiChatFilePicker(): Promise<void> {
    const picker = $("ai-chat-file-picker");
    picker.hidden = false;
    if (backend.inTauri && (deps.getWorkspaceRoots().length > 0 || deps.getRootDir())) {
      const shouldExclude = (entryPath: string) => isPathExcluded(deps.getExcludedWorkspacePaths(), entryPath);
      const fileFilter = (entryName: string) =>
        !deps.getActiveConfig()?.hide_unsupported_files || deps.isSupportedFilePath(entryName);

      const rootDirVal = deps.getRootDir();
      const rootsToScan: WorkspaceRoot[] =
        deps.getWorkspaceRoots().length > 0
          ? deps.getWorkspaceRoots()
          : rootDirVal
            ? [{ path: rootDirVal, kind: "folder" }]
            : [];

      const collected: backend.DirEntryItem[] = [];
      const seen = new Set<string>();

      for (const root of rootsToScan) {
        if (shouldExclude(root.path)) continue;
        if (root.kind === "folder") {
          const items = (await collectWorkspaceTextFiles(root.path, backend.listDir, {
            shouldExclude,
            fileFilter,
          })) as backend.DirEntryItem[];
          for (const item of items) {
            if (!seen.has(item.path)) {
              seen.add(item.path);
              collected.push(item);
            }
          }
        } else {
          const name = pathBasename(root.path);
          if (isAttachableTextPath(name) && fileFilter(name) && !seen.has(root.path)) {
            seen.add(root.path);
            collected.push({ name, path: root.path, is_dir: false });
          }
        }
      }
      aiChatWorkspaceFilesCache = collected;
    } else {
      aiChatWorkspaceFilesCache = [];
    }
    renderAiChatFilePickerList();
    $<HTMLInputElement>("ai-chat-file-filter").focus();
  }

  function isActiveNotebookAttached(session: AiChatSession, descriptors: AttachedFileDescriptor[]): boolean {
    const activeTab = deps.getTabs().find((t) => t.id === deps.getActiveTabId());
    if (!activeTab || activeTab.kind !== "notebook") return false;
    const activeKey = activeTab.path ?? `tab:${activeTab.id}`;
    const desc = descriptors.find((d) => d.key === activeKey);
    if (!desc) return false;
    const sel = session.attachedFileCells?.[desc.key];
    return sel === undefined || sel.length > 0;
  }

  function updateAiChatTokenEstimate(): void {
    const estEl = $("ai-chat-token-est");
    const inputEl = $<HTMLTextAreaElement>("ai-chat-input");
    const session = getActiveAiChatSession();
    const descriptors = getSessionAttachedDescriptors(session);

    let chars = 950 + inputEl.value.length;
    for (const m of session.messages) {
      chars += m.content.length;
    }
    if (isActiveNotebookAttached(session, descriptors)) {
      for (const [k, v] of Object.entries(deps.getSessionRuntimeExports())) {
        chars += k.length + v.length + 4;
      }
    }
    for (const desc of descriptors) {
      const liveRaw = getCachedOrLiveRawContent(desc.key);
      if (liveRaw !== null) {
        chars += getEffectiveContentLengthForKey(desc.key, liveRaw, session);
      } else {
        chars += aiChatFileLenCache.get(desc.key) ?? 0;
      }
    }
    const approxTokens = Math.max(1, Math.round(chars / 4));
    estEl.textContent = `~${approxTokens.toLocaleString()} tok`;
  }

  function appendHighlightedText(container: HTMLElement, text: string, query: string): void {
    const q = query.trim();
    if (!q) {
      container.textContent = text;
      return;
    }
    const lowerText = text.toLowerCase();
    const lowerQ = q.toLowerCase();
    let cursor = 0;
    while (cursor < text.length) {
      const idx = lowerText.indexOf(lowerQ, cursor);
      if (idx === -1) {
        container.append(document.createTextNode(text.slice(cursor)));
        break;
      }
      if (idx > cursor) {
        container.append(document.createTextNode(text.slice(cursor, idx)));
      }
      const mark = document.createElement("mark");
      mark.className = "ai-chat-search-mark";
      mark.textContent = text.slice(idx, idx + q.length);
      container.append(mark);
      cursor = idx + q.length;
    }
  }

  function renderHistoryList(): void {
    const listEl = $("ai-chat-history-list");
    listEl.innerHTML = "";
    const groups = groupAndSortSessions(aiChatSessions, historySearchQuery);

    if (groups.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ai-chat-history-empty";
      empty.textContent = historySearchQuery.trim()
        ? `No conversations matching "${historySearchQuery.trim()}".`
        : "No conversations yet.";
      listEl.append(empty);
      return;
    }

    for (const group of groups) {
      const groupWrap = document.createElement("div");
      groupWrap.className = "ai-chat-history-group";

      const groupLabel = document.createElement("div");
      groupLabel.className = "ai-chat-history-group-label";
      groupLabel.textContent = `${group.label} (${group.sessions.length})`;
      groupWrap.append(groupLabel);

      for (const sess of group.sessions) {
        const isActive = sess.id === activeAiChatSessionId;
        const item = document.createElement("div");
        item.className = `ai-chat-history-item${isActive ? " active" : ""}${sess.pinned ? " pinned" : ""}`;
        item.setAttribute("role", "listitem");

        const mainBtn = document.createElement("div");
        mainBtn.className = "ai-chat-history-item-main";
        if (renamingSessionId !== sess.id) {
          mainBtn.tabIndex = 0;
          mainBtn.setAttribute("role", "button");
          mainBtn.setAttribute("aria-label", `Open chat ${sess.title}`);
          const activateSession = () => {
            if (aiChatBusy || renamingSessionId === sess.id) return;
            activeAiChatSessionId = sess.id;
            historyOpen = false;
            renamingSessionId = null;
            closeAndResetFilePicker();
            saveAiChatSessions();
            renderAiChatPane();
            $<HTMLTextAreaElement>("ai-chat-input").focus();
          };
          mainBtn.addEventListener("click", activateSession);
          mainBtn.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              activateSession();
            }
          });
        }

        const topRow = document.createElement("div");
        topRow.className = "ai-chat-history-item-top";

        if (renamingSessionId === sess.id) {
          const renameInput = document.createElement("input");
          renameInput.type = "text";
          renameInput.className = "ai-chat-row-rename-input";
          renameInput.value = sess.title;
          renameInput.setAttribute("aria-label", `Rename ${sess.title}`);
          let finished = false;
          const finishRename = (commit: boolean) => {
            if (finished) return;
            finished = true;
            if (commit) {
              renameSession(sess.id, renameInput.value);
            }
            renamingSessionId = null;
            renderAiChatPane();
          };
          renameInput.addEventListener("click", (e) => e.stopPropagation());
          renameInput.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              finishRename(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              finishRename(false);
            }
          });
          renameInput.addEventListener("blur", () => finishRename(true));
          topRow.append(renameInput);
          queueMicrotask(() => {
            renameInput.focus();
            renameInput.select();
          });
        } else {
          const titleSpan = document.createElement("span");
          titleSpan.className = "ai-chat-history-item-title";
          appendHighlightedText(titleSpan, sess.title, historySearchQuery);
          topRow.append(titleSpan);
        }

        const timeSpan = document.createElement("span");
        timeSpan.className = "ai-chat-history-item-time";
        const relTime = formatSessionRelativeTime(sess.updatedAt ?? sess.createdAt);
        const msgCount = sess.messages.length;
        timeSpan.textContent = msgCount > 0 ? `${relTime} · ${msgCount}` : relTime;
        topRow.append(timeSpan);
        mainBtn.append(topRow);

        const preview = getSessionPreview(sess, historySearchQuery);
        const previewEl = document.createElement("div");
        previewEl.className = "ai-chat-history-item-preview";
        if (historySearchQuery.trim() && preview.matchedInMessage) {
          appendHighlightedText(previewEl, preview.text, historySearchQuery);
        } else {
          previewEl.textContent = preview.text;
        }
        mainBtn.append(previewEl);
        item.append(mainBtn);

        const actions = document.createElement("div");
        actions.className = "ai-chat-history-item-actions";

        const btnPin = document.createElement("button");
        btnPin.type = "button";
        btnPin.className = `sidebar-icon-btn ai-chat-row-btn${sess.pinned ? " pinned" : ""}`;
        btnPin.textContent = "📌";
        btnPin.title = sess.pinned ? "Unpin session" : "Pin session to top";
        btnPin.setAttribute("aria-label", sess.pinned ? `Unpin ${sess.title}` : `Pin ${sess.title}`);
        btnPin.setAttribute("aria-pressed", String(Boolean(sess.pinned)));
        btnPin.addEventListener("click", (e) => {
          e.stopPropagation();
          if (aiChatBusy) return;
          togglePinSession(sess.id);
        });
        actions.append(btnPin);

        const btnRename = document.createElement("button");
        btnRename.type = "button";
        btnRename.className = "sidebar-icon-btn ai-chat-row-btn";
        btnRename.textContent = "✏️";
        btnRename.title = "Rename session";
        btnRename.setAttribute("aria-label", `Rename ${sess.title}`);
        btnRename.addEventListener("click", (e) => {
          e.stopPropagation();
          if (aiChatBusy) return;
          renamingSessionId = sess.id;
          renderHistoryList();
        });
        actions.append(btnRename);

        const btnDel = document.createElement("button");
        btnDel.type = "button";
        btnDel.className = "sidebar-icon-btn ai-chat-row-btn ai-chat-row-danger-btn";
        btnDel.textContent = "🗑";
        btnDel.title = "Delete session";
        btnDel.setAttribute("aria-label", `Delete ${sess.title}`);
        btnDel.addEventListener("click", (e) => {
          e.stopPropagation();
          requestDeleteSession(sess.id);
        });
        actions.append(btnDel);

        item.append(actions);
        groupWrap.append(item);
      }

      listEl.append(groupWrap);
    }
  }

  function renderAiChatPane(): void {
    const historyToggleBtn = $<HTMLButtonElement>("btn-ai-history-toggle");
    const activeTitleEl = $("ai-chat-active-title");
    const sessionCountEl = $("ai-chat-session-count");
    const btnPinActive = $<HTMLButtonElement>("btn-ai-pin-active");
    const btnRenameActive = $<HTMLButtonElement>("btn-ai-rename-active");
    const historyPanel = $("ai-chat-history-panel");
    const messagesEl = $("ai-chat-messages");
    const btnSend = $<HTMLButtonElement>("btn-ai-chat-send");
    const btnNew = $<HTMLButtonElement>("btn-ai-new-session");
    const btnDelete = $<HTMLButtonElement>("btn-ai-delete-session");

    const active = getActiveAiChatSession();
    btnSend.disabled = aiChatBusy;
    btnNew.disabled = aiChatBusy;
    btnDelete.disabled = aiChatBusy;
    btnPinActive.disabled = aiChatBusy;
    btnRenameActive.disabled = aiChatBusy;

    activeTitleEl.textContent = active.title;
    historyToggleBtn.title = `Active: ${active.title} — Click to browse all ${aiChatSessions.length} sessions`;
    historyToggleBtn.setAttribute("aria-expanded", String(historyOpen));
    historyToggleBtn.classList.toggle("active", historyOpen);
    sessionCountEl.textContent = String(aiChatSessions.length);

    const isPinned = Boolean(active.pinned);
    btnPinActive.setAttribute("aria-pressed", String(isPinned));
    btnPinActive.classList.toggle("pinned", isPinned);
    btnPinActive.title = isPinned ? "Unpin active session" : "Pin active session";

    historyPanel.hidden = !historyOpen;

    if (historyOpen) {
      renderHistoryList();
    }

    messagesEl.innerHTML = "";
    const attachedDescriptors = getSessionAttachedDescriptors(active);
    if (active.messages.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ai-chat-empty";
      empty.innerHTML =
        "<strong>New AI Chat Session</strong><br/>" +
        "Ask questions about physics, formulas, units, plots, or attach files via <strong>📎 Files</strong>.<br/>" +
        "AI can read and propose edits to your attached files.";
      messagesEl.append(empty);
    } else {
      active.messages.forEach((msg, msgIdx) => {
        const card = document.createElement("div");
        card.className = `ai-chat-msg ${msg.role === "user" ? "ai-chat-msg-user" : "ai-chat-msg-assistant"}`;

        const meta = document.createElement("div");
        meta.className = "ai-chat-msg-meta";
        const roleSpan = document.createElement("span");
        roleSpan.className = "ai-chat-msg-role";
        roleSpan.textContent = msg.role === "user" ? "You" : `AI (${msg.model || "Gemini"})`;
        meta.append(roleSpan);

        if (msg.role === "assistant" && (msg.input_tokens != null || msg.output_tokens != null)) {
          const tokSpan = document.createElement("span");
          const parts: string[] = [];
          if (msg.input_tokens != null) parts.push(`↑ ${msg.input_tokens.toLocaleString()}`);
          if (msg.output_tokens != null) parts.push(`↓ ${msg.output_tokens.toLocaleString()} tok`);
          tokSpan.textContent = parts.join(" · ");
          meta.append(tokSpan);
        }
        card.append(meta);

        if (msg.role === "user" && msg.attachedFiles && msg.attachedFiles.length > 0) {
          const msgFilesEl = document.createElement("div");
          msgFilesEl.className = "ai-chat-msg-attachments";
          for (const fileLabel of msg.attachedFiles) {
            const badge = document.createElement("span");
            badge.className = "ai-chat-msg-file-badge";
            badge.textContent = `📎 ${fileLabel}`;
            badge.title = fileLabel;
            msgFilesEl.append(badge);
          }
          card.append(msgFilesEl);
        }

        const body = document.createElement("div");
        body.className = "ai-chat-msg-body";
        if (msg.role === "user") {
          body.textContent = msg.content;
        } else {
          const segments = splitAiChatSegments(msg.content);
          for (const seg of segments) {
            if (seg.kind === "markdown") {
              const mdWrap = document.createElement("div");
              mdWrap.innerHTML = renderMarkdownWithLatex(seg.text);
              mdWrap.querySelectorAll("pre").forEach((preEl) => {
                const codeText = (preEl.textContent ?? "").trim();
                if (!codeText) return;
                const bar = document.createElement("div");
                bar.className = "ai-chat-code-toolbar";

                const btnCopy = document.createElement("button");
                btnCopy.type = "button";
                btnCopy.className = "ai-chat-code-btn";
                btnCopy.textContent = "📋 Copy";
                btnCopy.addEventListener("click", async () => {
                  try {
                    await navigator.clipboard.writeText(codeText);
                    btnCopy.textContent = "✓ Copied";
                    setTimeout(() => {
                      btnCopy.textContent = "📋 Copy";
                    }, 1100);
                  } catch {
                    // Ignore clipboard errors
                  }
                });

                const btnInsert = document.createElement("button");
                btnInsert.type = "button";
                btnInsert.className = "ai-chat-code-btn";
                btnInsert.textContent = "+ Cell";
                btnInsert.title = "Insert as a new code cell in the notebook";
                btnInsert.addEventListener("click", () => {
                  const newCell = deps.createCellCard({
                    kind: "code",
                    title: "AI Snippet",
                    source: sanitizePhyspySubscripts(codeText) + "\n",
                  });
                  deps.markDirty();
                  newCell.view.focus();
                  deps.setStatus("Inserted AI code block as a new cell");
                });

                bar.append(btnCopy, btnInsert);
                preEl.parentElement?.insertBefore(bar, preEl);
              });
              body.append(mdWrap);
            } else {
              const { edit } = seg;
              const editKey = `${msgIdx}:${edit.id}`;
              const target = resolveAttachedFileTarget(edit.path, attachedDescriptors);
              const isApplied = Boolean(active.appliedEdits && editKey in active.appliedEdits);

              const editCard = document.createElement("div");
              editCard.className = "ai-chat-edit-card";

              const editHead = document.createElement("div");
              editHead.className = "ai-chat-edit-header";

              const titleSpan = document.createElement("span");
              titleSpan.className = "ai-chat-edit-title";
              titleSpan.textContent = `📝 ${target ? target.displayPath : edit.path}`;
              titleSpan.title = target?.path ?? edit.path;

              const statsSpan = document.createElement("span");
              statsSpan.className = "ai-chat-edit-stats";
              statsSpan.textContent = target ? `${edit.content.split("\n").length} lines` : "Not attached";

              const actions = document.createElement("div");
              actions.className = "ai-chat-edit-actions";

              const btnApply = document.createElement("button");
              btnApply.type = "button";
              btnApply.className = `ai-chat-edit-apply-btn${isApplied ? " applied" : ""}`;
              btnApply.textContent = isApplied ? "✓ Applied" : "Apply";
              btnApply.disabled = !target || isApplied;
              btnApply.title = target
                ? `Apply proposed changes to ${target.displayPath}`
                : "Attach this file to AI Chat context to allow applying edits";

              btnApply.addEventListener("click", async () => {
                if (!target) return;
                btnApply.disabled = true;
                try {
                  const prev = await applyContentToAttachedTarget(target, edit.content);
                  if (!active.appliedEdits) active.appliedEdits = {};
                  active.appliedEdits[editKey] = prev;
                  saveAiChatSessions();
                  deps.setStatus(`Applied AI edit to ${target.displayPath}`);
                  renderAiChatPane();
                } catch (err) {
                  deps.setStatus(`Failed to apply edit: ${String(err)}`);
                  btnApply.disabled = false;
                }
              });

              actions.append(btnApply);

              if (isApplied && target) {
                const btnRevert = document.createElement("button");
                btnRevert.type = "button";
                btnRevert.className = "ai-chat-edit-revert-btn";
                btnRevert.textContent = "↩ Revert";
                btnRevert.title = `Restore ${target.displayPath} to its previous content`;
                btnRevert.addEventListener("click", async () => {
                  const prev = active.appliedEdits?.[editKey];
                  if (prev === undefined) return;
                  btnRevert.disabled = true;
                  try {
                    await applyContentToAttachedTarget(target, prev);
                    delete active.appliedEdits![editKey];
                    saveAiChatSessions();
                    deps.setStatus(`Reverted AI edit on ${target.displayPath}`);
                    renderAiChatPane();
                  } catch (err) {
                    deps.setStatus(`Failed to revert edit: ${String(err)}`);
                    btnRevert.disabled = false;
                  }
                });
                actions.append(btnRevert);
              }

              if (target) {
                void readAttachedDescriptorContent(target).then((currentContent) => {
                  const diff = computeLineDiffSummary(currentContent, edit.content);
                  if (!diff.changed) {
                    statsSpan.textContent = isApplied ? "applied" : "no changes";
                  } else {
                    statsSpan.textContent = `+${diff.added} / -${diff.removed}`;
                  }
                });
              }

              editHead.append(titleSpan, statsSpan, actions);

              const previewPre = document.createElement("pre");
              previewPre.className = "ai-chat-edit-preview";
              const previewCode = document.createElement("code");
              previewCode.textContent = edit.content;
              previewPre.append(previewCode);

              editCard.append(editHead, previewPre);
              body.append(editCard);
            }
          }
        }
        card.append(body);
        messagesEl.append(card);
      });
    }

    if (aiChatBusy && aiChatBusySessionId === active.id) {
      const thinkingCard = document.createElement("div");
      thinkingCard.className = "ai-chat-msg ai-chat-msg-assistant ai-chat-msg-thinking";
      thinkingCard.setAttribute("role", "status");
      thinkingCard.setAttribute("aria-live", "polite");

      const meta = document.createElement("div");
      meta.className = "ai-chat-msg-meta";
      const roleSpan = document.createElement("span");
      roleSpan.className = "ai-chat-msg-role";
      roleSpan.textContent = "✨ AI";
      meta.append(roleSpan);

      const thinkingBody = document.createElement("div");
      thinkingBody.className = "ai-chat-thinking-body";

      const spinner = document.createElement("span");
      spinner.className = "ai-chat-spinner";
      spinner.setAttribute("aria-hidden", "true");

      const label = document.createElement("span");
      label.className = "ai-chat-thinking-label";
      label.textContent = "Thinking…";

      thinkingBody.append(spinner, label);
      thinkingCard.append(meta, thinkingBody);
      messagesEl.append(thinkingCard);
    }

    if (active.messages.length > 0 || (aiChatBusy && aiChatBusySessionId === active.id)) {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    renderAiChatAttachments();
    if (!$("ai-chat-file-picker").hidden) {
      renderAiChatFilePickerList();
    }
    updateAiChatTokenEstimate();
  }

  async function sendAiChatMessage(): Promise<void> {
    if (aiChatBusy) return;
    if (!deps.requireTauri()) return;
    const inputEl = $<HTMLTextAreaElement>("ai-chat-input");
    const statusEl = $("ai-chat-status");
    const text = inputEl.value.trim();
    if (!text) return;

    const session = getActiveAiChatSession();
    if (session.messages.length === 0 && /^Session \d+$/.test(session.title)) {
      session.title = text.length > 26 ? text.slice(0, 25) + "…" : text;
    }

    const attachedDescriptors = getSessionAttachedDescriptors(session);
    const contextFiles: AiChatContextFile[] = [];
    const attachedBadges: string[] = [];

    for (const desc of attachedDescriptors) {
      try {
        const rawContent = await readAttachedDescriptorContent(desc);
        if (isPpyKey(desc.key)) {
          const selectedCells = session.attachedFileCells?.[desc.key];
          const built = buildPpyContextContent(rawContent, selectedCells);
          if (built.selectedNumbers.length === 0) {
            continue;
          }
          const badge = formatAttachedFileLabel(desc.displayPath, selectedCells, built.totalCount);
          attachedBadges.push(badge);
          contextFiles.push({
            path: built.isPartial ? badge : desc.displayPath,
            content: built.content,
            editable: !built.isPartial,
          });
        } else {
          attachedBadges.push(desc.displayPath);
          contextFiles.push({
            path: desc.displayPath,
            content: rawContent,
            editable: true,
          });
        }
      } catch {
        // Skip unreadable files
      }
    }

    session.updatedAt = Date.now();
    session.messages.push({
      role: "user",
      content: text,
      attachedFiles: attachedBadges.length > 0 ? attachedBadges : undefined,
    });
    inputEl.value = "";
    aiChatBusy = true;
    aiChatBusySessionId = session.id;
    statusEl.textContent = "";
    saveAiChatSessions();
    renderAiChatPane();

    try {
      const exportsPayload = isActiveNotebookAttached(session, attachedDescriptors)
        ? { ...deps.getSessionRuntimeExports() }
        : {};

      const activeProvider = deps.getActiveAiProvider();
      const extraSystemPrompt = await deps.getActiveAiSystemPrompt();
      const res =
        activeProvider === "physpy_cloud"
          ? await callCloudAiChat({
              messages: session.messages.map((m) => ({ role: m.role, content: m.content })),
              notebookSource: "",
              exports: exportsPayload,
              contextFiles,
              extraSystemPrompt,
            })
          : await backend.aiChat({
              messages: session.messages.map((m) => ({ role: m.role, content: m.content })),
              notebookSource: "",
              exports: exportsPayload,
              contextFiles,
              workspaceDir: deps.getRootDir(),
              extraSystemPrompt,
            });

      session.updatedAt = Date.now();
      session.messages.push({
        role: "assistant",
        content: sanitizeAiChatMarkdown(res.reply),
        model: res.model,
        input_tokens: res.input_tokens,
        output_tokens: res.output_tokens,
      });
      statusEl.textContent = "";
      saveAiChatSessions();
    } catch (err) {
      session.messages.push({
        role: "assistant",
        content: `**Error:** ${String(err)}`,
      });
      statusEl.textContent = "Request failed";
      saveAiChatSessions();
    } finally {
      aiChatBusy = false;
      aiChatBusySessionId = null;
      renderAiChatPane();
      inputEl.focus();
    }
  }

  function toggleAiChatPane(): boolean {
    const pane = $("ai-chat-pane");
    const btn = $("btn-ai-chat");
    pane.hidden = !pane.hidden;
    btn.setAttribute("aria-expanded", String(!pane.hidden));
    if (!pane.hidden) {
      renderAiChatPane();
      $<HTMLTextAreaElement>("ai-chat-input").focus();
    }
    return true;
  }

  function clampAiChatWidth(raw: number): number {
    const viewportW = window.innerWidth || 1280;
    const maxW = Math.max(360, Math.floor(viewportW * 0.72));
    return Math.round(Math.max(AI_CHAT_MIN_WIDTH, Math.min(maxW, raw)));
  }

  function applyAiChatWidth(width: number, persist = false): number {
    const pane = document.getElementById("ai-chat-pane");
    const clamped = clampAiChatWidth(width);
    if (pane) {
      pane.style.width = `${clamped}px`;
    }
    if (persist) {
      try {
        localStorage.setItem(AI_CHAT_WIDTH_STORAGE_KEY, String(clamped));
      } catch {
        // Ignore storage errors
      }
    }
    return clamped;
  }

  function initAiChatResizer(): void {
    const pane = document.getElementById("ai-chat-pane");
    const resizer = document.getElementById("ai-chat-resizer");
    if (!pane || !resizer) return;

    try {
      const savedRaw = localStorage.getItem(AI_CHAT_WIDTH_STORAGE_KEY);
      if (savedRaw) {
        const parsed = Number(savedRaw);
        if (Number.isFinite(parsed) && parsed > 0) {
          applyAiChatWidth(parsed, false);
        }
      }
    } catch {
      // Ignore storage errors
    }

    let resizing = false;
    let startX = 0;
    let startWidth = AI_CHAT_DEFAULT_WIDTH;
    let lastWidth = AI_CHAT_DEFAULT_WIDTH;

    resizer.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      resizing = true;
      startX = e.clientX;
      const rectW = pane.getBoundingClientRect().width;
      const styleW = parseFloat(pane.style.width);
      startWidth = rectW > 0 ? rectW : Number.isFinite(styleW) && styleW > 0 ? styleW : AI_CHAT_DEFAULT_WIDTH;
      lastWidth = startWidth;
      resizer.classList.add("is-resizing");
      document.body.classList.add("is-resizing-ai-chat");
    });

    window.addEventListener("mousemove", (e) => {
      if (!resizing) return;
      const delta = startX - e.clientX;
      lastWidth = applyAiChatWidth(startWidth + delta, false);
    });

    window.addEventListener("mouseup", () => {
      if (!resizing) return;
      resizing = false;
      resizer.classList.remove("is-resizing");
      document.body.classList.remove("is-resizing-ai-chat");
      applyAiChatWidth(lastWidth, true);
      window.dispatchEvent(new Event("resize"));
    });

    resizer.addEventListener("dblclick", () => {
      applyAiChatWidth(AI_CHAT_DEFAULT_WIDTH, true);
      window.dispatchEvent(new Event("resize"));
    });

    window.addEventListener("resize", () => {
      if (pane.hidden) return;
      const styleW = parseFloat(pane.style.width);
      if (Number.isFinite(styleW) && styleW > 0) {
        applyAiChatWidth(styleW, false);
      }
    });
  }

  function initAiChatSidebar(): void {
    loadAiChatSessions();
    initAiChatResizer();

    $("btn-close-ai-chat").addEventListener("click", () => {
      toggleAiChatPane();
    });

    $("btn-ai-new-session").addEventListener("click", () => {
      if (aiChatBusy) return;
      createNewAiChatSession(true);
    });

    $("btn-ai-delete-session").addEventListener("click", () => {
      if (aiChatBusy) return;
      requestDeleteSession(activeAiChatSessionId);
    });

    const deleteDialog = $<HTMLDialogElement>("ai-delete-session-dialog");
    deleteDialog.addEventListener("close", () => {
      const choice = deleteDialog.returnValue;
      deleteDialog.returnValue = "";
      const targetId = pendingDeleteSessionId;
      pendingDeleteSessionId = null;
      if (choice === "delete" && targetId) {
        deleteAiChatSession(targetId);
      }
    });

    $("btn-ai-history-toggle").addEventListener("click", () => {
      if (aiChatBusy) return;
      toggleHistoryPanel();
    });

    $("btn-ai-history-close").addEventListener("click", () => {
      toggleHistoryPanel(false);
      $<HTMLButtonElement>("btn-ai-history-toggle").focus();
    });

    $("ai-chat-session-search").addEventListener("input", (e) => {
      historySearchQuery = (e.target as HTMLInputElement).value;
      renderHistoryList();
    });

    $("ai-chat-history-panel").addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !renamingSessionId) {
        e.preventDefault();
        toggleHistoryPanel(false);
        $<HTMLButtonElement>("btn-ai-history-toggle").focus();
      }
    });

    $("btn-ai-pin-active").addEventListener("click", () => {
      if (aiChatBusy) return;
      togglePinSession(activeAiChatSessionId);
    });

    const activeRenameInput = $<HTMLInputElement>("ai-chat-active-rename-input");
    const historyToggleBtn = $<HTMLButtonElement>("btn-ai-history-toggle");
    const historyPanelEl = $("ai-chat-history-panel");
    document.addEventListener("pointerdown", (e) => {
      if (!historyOpen) return;
      const target = e.target as Node | null;
      if (!target) return;
      if (historyPanelEl.contains(target) || historyToggleBtn.contains(target)) return;
      const deleteDialogEl = document.getElementById("ai-delete-session-dialog");
      if (deleteDialogEl && deleteDialogEl.contains(target)) return;
      toggleHistoryPanel(false);
    });
    let activeRenameFinished = false;
    const finishActiveRename = (commit: boolean) => {
      if (activeRenameFinished) return;
      activeRenameFinished = true;
      if (commit) {
        renameSession(activeAiChatSessionId, activeRenameInput.value);
      }
      activeRenameInput.hidden = true;
      historyToggleBtn.hidden = false;
      renderAiChatPane();
      historyToggleBtn.focus();
    };

    $("btn-ai-rename-active").addEventListener("click", () => {
      if (aiChatBusy) return;
      const active = getActiveAiChatSession();
      activeRenameFinished = false;
      activeRenameInput.value = active.title;
      historyToggleBtn.hidden = true;
      activeRenameInput.hidden = false;
      activeRenameInput.focus();
      activeRenameInput.select();
    });

    activeRenameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        finishActiveRename(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finishActiveRename(false);
      }
    });
    activeRenameInput.addEventListener("blur", () => finishActiveRename(true));

    $("btn-ai-chat-send").addEventListener("click", () => {
      void sendAiChatMessage();
    });

    $("btn-ai-chat-attach").addEventListener("click", () => {
      const picker = $("ai-chat-file-picker");
      if (picker.hidden) {
        void openAiChatFilePicker();
      } else {
        picker.hidden = true;
      }
    });

    $("btn-ai-chat-close-picker").addEventListener("click", () => {
      $("ai-chat-file-picker").hidden = true;
    });

    $("ai-chat-file-filter").addEventListener("input", () => {
      renderAiChatFilePickerList();
    });

    $("btn-ai-chat-browse").addEventListener("click", async () => {
      const picked = await backend.pickContextFiles();
      if (picked.length === 0) return;
      const session = getActiveAiChatSession();
      const list = session.attachedFiles ? [...session.attachedFiles] : [];
      for (const p of picked) {
        if (!list.includes(p)) list.push(p);
      }
      session.attachedFiles = list;
      saveAiChatSessions();
      renderAiChatAttachments();
      if (!$("ai-chat-file-picker").hidden) {
        renderAiChatFilePickerList();
      }
      for (const desc of getSessionAttachedDescriptors(session)) {
        if (picked.includes(desc.key)) {
          void readAttachedDescriptorContent(desc).then(() => {
            renderAiChatAttachments();
            if (!$("ai-chat-file-picker").hidden) {
              renderAiChatFilePickerList();
            }
            updateAiChatTokenEstimate();
          });
        }
      }
    });

    const btnAiChatVoice = $<HTMLButtonElement>("btn-ai-chat-voice");
    const aiChatStatusEl = $("ai-chat-status");
    const aiChatVoiceRecorder = new PushToTalkRecorder();
    let aiChatVoiceBusy = false;

    const stopAiChatVoice = async () => {
      btnAiChatVoice.classList.remove("recording");
      if (!aiChatVoiceRecorder.isRecording) return;
      aiChatVoiceBusy = true;
      btnAiChatVoice.disabled = true;
      aiChatStatusEl.textContent = "Transcribing voice…";
      try {
        const audio = await aiChatVoiceRecorder.stop();
        if (audio.blob.size < 128) {
          aiChatStatusEl.textContent = "Recording too short. Hold 🎙️ while speaking.";
          return;
        }
        const res = await deps.transcribePromptDictation(audio, false);
        const chatInput = $<HTMLTextAreaElement>("ai-chat-input");
        const existing = chatInput.value.trim();
        chatInput.value = existing ? `${existing} ${res.transcript}` : res.transcript;
        updateAiChatTokenEstimate();
        aiChatStatusEl.textContent = `Dictated (${res.sttEngineUsed}) — press Enter to send.`;
        chatInput.focus();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== "RECORDING_CANCELLED") {
          aiChatStatusEl.textContent = msg;
        }
      } finally {
        aiChatVoiceBusy = false;
        btnAiChatVoice.disabled = false;
      }
    };

    btnAiChatVoice.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || aiChatVoiceBusy || aiChatBusy || aiChatVoiceRecorder.isRecording) return;
      e.preventDefault();
      btnAiChatVoice.classList.add("recording");
      const sttSummary = deps.getVoiceSttModeSummary();
      aiChatStatusEl.textContent = `Listening… (${sttSummary.shortBadge})`;
      void aiChatVoiceRecorder
        .start(() => {
          void stopAiChatVoice();
        })
        .catch((err) => {
          btnAiChatVoice.classList.remove("recording");
          aiChatStatusEl.textContent = err instanceof Error ? err.message : String(err);
        });
    });

    const releaseAiChatVoice = () => {
      if (aiChatVoiceRecorder.isRecording) {
        void stopAiChatVoice();
      }
    };
    btnAiChatVoice.addEventListener("pointerup", releaseAiChatVoice);
    btnAiChatVoice.addEventListener("pointercancel", releaseAiChatVoice);

    const inputEl = $<HTMLTextAreaElement>("ai-chat-input");
    inputEl.addEventListener("input", () => {
      updateAiChatTokenEstimate();
    });
    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void sendAiChatMessage();
      }
    });
  }
  initAiChatSidebar();


  return {
    toggle: toggleAiChatPane,
    clearAttachedFiles,
  };
}
