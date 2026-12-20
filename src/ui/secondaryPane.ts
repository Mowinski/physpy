import * as backend from "../backend";
import { getBasename } from "../pathUtils";
import { PdfViewerController } from "../pdfViewer";
import { TextEditorController } from "../textEditor";
import type { TabDoc } from "../types";

const SPLIT_WIDTH_STORAGE_KEY = "physpy_secondary_pane_width_v1";

export interface SecondaryPaneDeps {
  paneEl: HTMLElement;
  resizerEl: HTMLElement;
  isImagePath: (path: string | null | undefined) => boolean;
  isPdfPath: (path: string | null | undefined) => boolean;
  fileIcon: (name: string) => string;
  mimeForPath: (path: string) => string;
  onSaveFile?: (path: string, content: string) => Promise<void>;
  onOpenInPrimary?: (path: string) => Promise<void>;
  onRegenerateAgentsMd?: (path: string) => Promise<void>;
  setStatus: (text: string) => void;
}

export interface SecondaryPaneController {
  openPath: (filePath: string, opts?: { content?: string }) => Promise<void>;
  openTab: (tab: TabDoc, serializedContent?: string) => Promise<void>;
  close: () => void;
  isOpen: () => boolean;
  getCurrentPath: () => string | null;
}

export function createSecondaryPaneController(deps: SecondaryPaneDeps): SecondaryPaneController {
  const { paneEl, resizerEl } = deps;

  paneEl.innerHTML = "";

  const header = document.createElement("div");
  header.className = "secondary-pane-header";

  const titleEl = document.createElement("span");
  titleEl.className = "secondary-pane-title";

  const actions = document.createElement("div");
  actions.className = "secondary-pane-actions";

  const btnPromote = document.createElement("button");
  btnPromote.type = "button";
  btnPromote.className = "secondary-pane-btn";
  btnPromote.textContent = "⇄";
  btnPromote.title = "Open in primary tabs";

  const btnClose = document.createElement("button");
  btnClose.type = "button";
  btnClose.className = "secondary-pane-btn";
  btnClose.textContent = "✕";
  btnClose.title = "Close split pane";

  actions.append(btnPromote, btnClose);
  header.append(titleEl, actions);

  const body = document.createElement("div");
  body.className = "secondary-pane-body";

  const textHost = document.createElement("div");
  textHost.className = "secondary-pane-host";
  textHost.hidden = true;

  const pdfHost = document.createElement("div");
  pdfHost.className = "secondary-pane-host";
  pdfHost.hidden = true;

  const imageHost = document.createElement("div");
  imageHost.className = "secondary-pane-host secondary-pane-image-host";
  imageHost.hidden = true;

  body.append(textHost, pdfHost, imageHost);
  paneEl.append(header, body);

  let currentPath: string | null = null;
  let textEditor: TextEditorController | null = null;
  let pdfViewer: PdfViewerController | null = null;
  let activeImageUrl: string | null = null;

  function applySavedWidth(): void {
    try {
      const saved = Number(localStorage.getItem(SPLIT_WIDTH_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= 260 && saved <= 1200) {
        paneEl.style.width = `${saved}px`;
      }
    } catch {
      // Ignore storage errors
    }
  }

  function getTextEditor(): TextEditorController {
    if (!textEditor) {
      textEditor = new TextEditorController({
        container: textHost,
        onChange: () => {
          textEditor?.markSaved(false);
        },
        onSave: async () => {
          if (!currentPath) return;
          const content = textEditor?.serialize() ?? "";
          try {
            if (deps.onSaveFile) {
              await deps.onSaveFile(currentPath, content);
            } else {
              await backend.writeFileByPath(currentPath, content);
            }
            textEditor?.markSaved(true);
            deps.setStatus(`Saved ${currentPath}`);
          } catch (err) {
            deps.setStatus(`Failed to save ${currentPath}: ${String(err)}`);
          }
        },
        onRegenerateAgentsMd: (p) => deps.onRegenerateAgentsMd?.(p),
      });
    }
    return textEditor;
  }

  function getPdfViewer(): PdfViewerController {
    if (!pdfViewer) {
      pdfViewer = new PdfViewerController({
        container: pdfHost,
        readBinaryFile: (path) => backend.readBinaryFile(path, null),
        setStatus: deps.setStatus,
      });
    }
    return pdfViewer;
  }

  function releaseImageUrl(): void {
    if (activeImageUrl) {
      URL.revokeObjectURL(activeImageUrl);
      activeImageUrl = null;
    }
  }

  function showHost(kind: "text" | "pdf" | "image"): void {
    textHost.hidden = kind !== "text";
    pdfHost.hidden = kind !== "pdf";
    imageHost.hidden = kind !== "image";
  }

  async function openPath(filePath: string, opts?: { content?: string }): Promise<void> {
    const trimmed = filePath.trim();
    if (!trimmed) return;
    currentPath = trimmed;

    const name = getBasename(trimmed);
    titleEl.textContent = `${deps.fileIcon(name)} ${name}`;
    titleEl.title = trimmed;
    btnPromote.disabled = false;

    applySavedWidth();
    paneEl.hidden = false;
    resizerEl.hidden = false;

    if (deps.isPdfPath(trimmed)) {
      releaseImageUrl();
      showHost("pdf");
      await getPdfViewer().load(trimmed);
      return;
    }

    if (deps.isImagePath(trimmed)) {
      releaseImageUrl();
      showHost("image");
      imageHost.innerHTML = `<div class="secondary-pane-loading">Loading image…</div>`;
      try {
        const bytes = await backend.readBinaryFile(trimmed, null);
        const blob = new Blob([new Uint8Array(bytes)], { type: deps.mimeForPath(trimmed) });
        activeImageUrl = URL.createObjectURL(blob);
        const img = document.createElement("img");
        img.src = activeImageUrl;
        img.alt = name;
        img.className = "secondary-pane-img";
        imageHost.innerHTML = "";
        imageHost.append(img);
      } catch (err) {
        imageHost.innerHTML = `<div class="secondary-pane-error">Could not load image: ${String(err)}</div>`;
      }
      return;
    }

    releaseImageUrl();
    showHost("text");
    let content = opts?.content;
    if (content === undefined) {
      try {
        content = await backend.readFileByPath(trimmed);
      } catch (err) {
        deps.setStatus(`Could not open ${trimmed} in split pane: ${String(err)}`);
        return;
      }
    }
    getTextEditor().load(content, { path: trimmed, dirty: false });
  }

  async function openTab(tab: TabDoc, serializedContent?: string): Promise<void> {
    if (!tab.path) {
      currentPath = null;
      titleEl.textContent = `${deps.fileIcon(tab.untitledName)} ${tab.untitledName}`;
      titleEl.title = tab.untitledName;
      btnPromote.disabled = true;
      applySavedWidth();
      paneEl.hidden = false;
      resizerEl.hidden = false;
      releaseImageUrl();
      showHost("text");
      getTextEditor().load(serializedContent ?? tab.content, {
        path: tab.untitledName,
        dirty: tab.dirty,
      });
      return;
    }
    await openPath(tab.path, { content: serializedContent ?? tab.content });
  }

  function close(): void {
    releaseImageUrl();
    paneEl.hidden = true;
    resizerEl.hidden = true;
    currentPath = null;
  }

  btnClose.addEventListener("click", close);
  btnPromote.addEventListener("click", () => {
    if (currentPath) {
      void deps.onOpenInPrimary?.(currentPath);
    }
  });

  // Resizer drag logic
  resizerEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = paneEl.getBoundingClientRect().width || 460;
    resizerEl.classList.add("is-dragging");

    const onMove = (ev: PointerEvent) => {
      const delta = startX - ev.clientX;
      const nextWidth = Math.max(260, Math.min(window.innerWidth * 0.7, Math.round(startWidth + delta)));
      paneEl.style.width = `${nextWidth}px`;
    };

    const onUp = () => {
      resizerEl.classList.remove("is-dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      try {
        localStorage.setItem(
          SPLIT_WIDTH_STORAGE_KEY,
          String(Math.round(paneEl.getBoundingClientRect().width)),
        );
      } catch {
        // Ignore storage errors
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });

  return {
    openPath,
    openTab,
    close,
    isOpen: () => !paneEl.hidden,
    getCurrentPath: () => currentPath,
  };
}
