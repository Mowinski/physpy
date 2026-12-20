import { basicSetup } from "codemirror";
import { indentWithTab } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";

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

export class TextEditorController {
  private readonly opts: TextEditorOptions;
  private readonly pathEl: HTMLSpanElement;
  private readonly badgeEl: HTMLSpanElement;
  private readonly btnRegenAgents: HTMLButtonElement;
  private readonly cmHost: HTMLDivElement;
  private currentFilePath: string | null = null;
  private view: EditorView;
  private suppressChange = false;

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

    rightControls.append(this.btnRegenAgents, this.badgeEl);
    toolbar.append(this.pathEl, rightControls);

    this.cmHost = document.createElement("div");
    this.cmHost.className = "text-editor-cm-host";

    root.append(toolbar, this.cmHost);
    opts.container.innerHTML = "";
    opts.container.appendChild(root);

    this.view = new EditorView({
      state: this.createState(""),
      parent: this.cmHost,
    });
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
      const isAgentsMd = Boolean(
        this.currentFilePath && /(?:^|[\\/])AGENTS\.md$/i.test(this.currentFilePath.trim()),
      );
      this.btnRegenAgents.hidden = !isAgentsMd || !this.opts.onRegenerateAgentsMd;
      this.markSaved(!opts?.dirty);
    } finally {
      this.suppressChange = false;
    }
  }

  serialize(): string {
    return this.view.state.doc.toString();
  }

  markSaved(saved: boolean): void {
    this.badgeEl.textContent = saved ? "Markdown / Text" : "Markdown / Text · Unsaved";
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
