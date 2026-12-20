import { basicSetup } from "codemirror";
import { indentWithTab } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { renderMarkdownWithLatex } from "./markdownLatex";

export interface TextViewState {
  scrollTop: number;
  cursor: number;
}

export interface TextEditorOptions {
  container: HTMLElement;
  onChange: () => void;
  onSave: () => Promise<void> | void;
  onBlur?: () => void;
  onRegenerateAgentsMd?: (filePath: string) => void | Promise<void>;
}

/**
 * Computes proportional target scrollTop for synchronized scrolling between two panes.
 */
export function computeProportionalScrollTop(
  sourceScrollTop: number,
  sourceScrollHeight: number,
  sourceClientHeight: number,
  targetScrollHeight: number,
  targetClientHeight: number,
): number {
  const sourceMax = sourceScrollHeight - sourceClientHeight;
  const targetMax = targetScrollHeight - targetClientHeight;
  if (sourceMax <= 0 || targetMax <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, sourceScrollTop / sourceMax));
  return Math.round(ratio * targetMax);
}

export function isMarkdownFilePath(path: string | null | undefined): boolean {
  return Boolean(path && /\.md$/i.test(path.trim()));
}

export class TextEditorController {
  private readonly opts: TextEditorOptions;
  private readonly pathEl: HTMLSpanElement;
  private readonly badgeEl: HTMLSpanElement;
  private readonly btnTogglePreview: HTMLButtonElement;
  private readonly btnRegenAgents: HTMLButtonElement;
  private readonly splitEl: HTMLDivElement;
  private readonly cmHost: HTMLDivElement;
  private readonly previewPane: HTMLDivElement;
  private readonly previewContent: HTMLDivElement;
  private currentFilePath: string | null = null;
  private isMarkdown = false;
  private previewVisible = true;
  private view: EditorView;
  private suppressChange = false;
  private syncingScrollFrom: "editor" | "preview" | null = null;
  private scrollSyncTimer: number | undefined;

  constructor(opts: TextEditorOptions) {
    this.opts = opts;

    const root = document.createElement("div");
    root.className = "text-editor-root";

    const toolbar = document.createElement("div");
    toolbar.className = "text-editor-toolbar";

    this.pathEl = document.createElement("span");
    this.pathEl.className = "text-editor-path";

    const rightControls = document.createElement("div");
    rightControls.className = "text-editor-toolbar-right";

    this.btnTogglePreview = document.createElement("button");
    this.btnTogglePreview.type = "button";
    this.btnTogglePreview.className = "text-editor-toggle-btn is-active";
    this.btnTogglePreview.textContent = "◫ Podgląd MD";
    this.btnTogglePreview.title = "Pokaż/ukryj wyrenderowany podgląd Markdown obok";
    this.btnTogglePreview.hidden = true;
    this.btnTogglePreview.addEventListener("click", () => {
      this.previewVisible = !this.previewVisible;
      this.updatePreviewVisibility();
    });

    this.btnRegenAgents = document.createElement("button");
    this.btnRegenAgents.type = "button";
    this.btnRegenAgents.className = "text-editor-action-btn";
    this.btnRegenAgents.textContent = "✨ Przegeneruj z AI";
    this.btnRegenAgents.hidden = true;
    this.btnRegenAgents.addEventListener("click", () => {
      if (this.currentFilePath) {
        void this.opts.onRegenerateAgentsMd?.(this.currentFilePath);
      }
    });

    this.badgeEl = document.createElement("span");
    this.badgeEl.className = "text-editor-badge";
    this.badgeEl.textContent = "Markdown / Text";

    rightControls.append(this.btnTogglePreview, this.btnRegenAgents, this.badgeEl);
    toolbar.append(this.pathEl, rightControls);

    this.splitEl = document.createElement("div");
    this.splitEl.className = "text-editor-split";

    this.cmHost = document.createElement("div");
    this.cmHost.className = "text-editor-cm-host";

    this.previewPane = document.createElement("div");
    this.previewPane.className = "text-editor-preview-pane";
    this.previewPane.hidden = true;

    this.previewContent = document.createElement("div");
    this.previewContent.className = "text-editor-preview-content md-preview";
    this.previewPane.append(this.previewContent);

    this.splitEl.append(this.cmHost, this.previewPane);
    root.append(toolbar, this.splitEl);
    opts.container.innerHTML = "";
    opts.container.appendChild(root);

    this.view = new EditorView({
      state: this.createState(""),
      parent: this.cmHost,
    });

    this.attachSyncScroll();
  }

  private attachSyncScroll(): void {
    const editorScroller = this.view.scrollDOM;
    editorScroller.addEventListener("scroll", () => {
      if (!this.isMarkdown || !this.previewVisible) return;
      if (this.syncingScrollFrom === "preview") return;
      this.syncingScrollFrom = "editor";
      this.previewPane.scrollTop = computeProportionalScrollTop(
        editorScroller.scrollTop,
        editorScroller.scrollHeight,
        editorScroller.clientHeight,
        this.previewPane.scrollHeight,
        this.previewPane.clientHeight,
      );
      window.clearTimeout(this.scrollSyncTimer);
      this.scrollSyncTimer = window.setTimeout(() => {
        this.syncingScrollFrom = null;
      }, 30);
    });

    this.previewPane.addEventListener("scroll", () => {
      if (!this.isMarkdown || !this.previewVisible) return;
      if (this.syncingScrollFrom === "editor") return;
      this.syncingScrollFrom = "preview";
      editorScroller.scrollTop = computeProportionalScrollTop(
        this.previewPane.scrollTop,
        this.previewPane.scrollHeight,
        this.previewPane.clientHeight,
        editorScroller.scrollHeight,
        editorScroller.clientHeight,
      );
      window.clearTimeout(this.scrollSyncTimer);
      this.scrollSyncTimer = window.setTimeout(() => {
        this.syncingScrollFrom = null;
      }, 30);
    });
  }

  private renderMarkdownPreview(): void {
    if (!this.isMarkdown || !this.previewVisible) return;
    this.previewContent.innerHTML = renderMarkdownWithLatex(this.view.state.doc.toString());
  }

  private updatePreviewVisibility(): void {
    const show = this.isMarkdown && this.previewVisible;
    this.previewPane.hidden = !show;
    this.splitEl.classList.toggle("has-preview", show);
    this.btnTogglePreview.hidden = !this.isMarkdown;
    this.btnTogglePreview.classList.toggle("is-active", this.previewVisible);
    this.btnTogglePreview.setAttribute("aria-pressed", String(this.previewVisible));
    if (show) {
      this.renderMarkdownPreview();
    }
  }

  private createState(doc: string, cursor = 0): EditorState {
    const safeCursor = Math.max(0, Math.min(cursor, doc.length));
    return EditorState.create({
      doc,
      selection: { anchor: safeCursor },
      extensions: [
        basicSetup,
        oneDark,
        EditorView.lineWrapping,
        keymap.of([
          indentWithTab,
          {
            key: "Mod-s",
            run: () => {
              void this.opts.onSave();
              return true;
            },
          },
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !this.suppressChange) {
            this.renderMarkdownPreview();
            this.opts.onChange();
          }
        }),
        EditorView.domEventHandlers({
          blur: () => {
            this.opts.onBlur?.();
          },
        }),
      ],
    });
  }

  load(
    content: string,
    opts?: { path?: string | null; dirty?: boolean; viewState?: TextViewState },
  ): void {
    this.suppressChange = true;
    try {
      const cursor = opts?.viewState?.cursor ?? 0;
      this.view.setState(this.createState(content, cursor));
      if (opts?.viewState?.scrollTop !== undefined) {
        this.view.scrollDOM.scrollTop = opts.viewState.scrollTop;
      }
      this.currentFilePath = opts?.path ?? null;
      this.pathEl.textContent = this.currentFilePath || "Untitled";
      this.isMarkdown = isMarkdownFilePath(this.currentFilePath);
      if (this.isMarkdown) {
        this.previewVisible = true;
      }
      const isAgentsMd = Boolean(
        this.currentFilePath && /(?:^|[\\/])AGENTS\.md$/i.test(this.currentFilePath.trim()),
      );
      this.btnRegenAgents.hidden = !isAgentsMd || !this.opts.onRegenerateAgentsMd;
      this.updatePreviewVisibility();
      this.markSaved(!opts?.dirty);
    } finally {
      this.suppressChange = false;
    }
  }

  serialize(): string {
    return this.view.state.doc.toString();
  }

  markSaved(saved: boolean): void {
    const label = this.isMarkdown ? "Markdown" : "Text";
    this.badgeEl.textContent = saved ? label : `${label} · Unsaved`;
  }

  getViewState(): TextViewState {
    return {
      scrollTop: this.view.scrollDOM.scrollTop,
      cursor: this.view.state.selection.main.head,
    };
  }

  getEditorView(): EditorView {
    return this.view;
  }

  focus(preserveCursor = false): void {
    if (!preserveCursor) {
      this.view.dispatch({ selection: { anchor: 0 } });
    }
    this.view.focus();
  }
}
