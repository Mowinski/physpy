import { basicSetup } from "codemirror";
import { indentWithTab } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { python } from "@codemirror/lang-python";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, tooltips } from "@codemirror/view";
import { oneDark } from "@codemirror/theme-one-dark";
import { mathSymbols } from "./mathSymbols";
import { matrixConcealField } from "./matrixConceal";
import { symbolCompletions } from "./completion";
import { constLinter } from "./constLint";
import { createPythonAssistExtension, type PythonAssistProvider } from "./pythonAssist";
import {
  createCodeIntelligenceExtension,
  type CodeIntelligenceProvider,
  type VariableHoverInfo,
} from "./codeIntelligence";
import { debugLineField, setDebugLine } from "./debuggerExtension";
import { clearFindHighlights, findHighlightField, setFindHighlights } from "./findHighlight";
import { physpyIndentService } from "./pythonIndent";
import { getKeybinding, type KeybindingActionId } from "../keybindingsRegistry";

export {
  clearFindHighlights,
  setDebugLine,
  setFindHighlights,
  type CodeIntelligenceProvider,
  type VariableHoverInfo,
};

const indentConfigCompartment = new Compartment();
const codeModeCompartment = new Compartment();
const keymapCompartment = new Compartment();
const viewKeySpecs = new WeakMap<EditorView, EditorKeySpec[]>();
let defaultUseTabs = false;
let defaultTabSize = 4;

export interface EditorKeySpec {
  key?: string;
  actionId?: KeybindingActionId;
  run: () => boolean;
}

function buildKeymapExtension(specs: EditorKeySpec[]): Extension {
  const bindings = specs
    .map((k) => ({
      key: k.actionId ? getKeybinding(k.actionId) : (k.key ?? ""),
      run: k.run,
      preventDefault: true,
    }))
    .filter((b) => Boolean(b.key));
  return keymap.of(bindings);
}

export function reconfigureEditorKeybindings(view: EditorView): void {
  const specs = viewKeySpecs.get(view);
  if (!specs) return;
  view.dispatch({
    effects: keymapCompartment.reconfigure(buildKeymapExtension(specs)),
  });
}

function buildCodeModeExtensions(isCode: boolean): Extension[] {
  if (!isCode) {
    return [
      EditorView.contentAttributes.of({
        spellcheck: "true",
        autocorrect: "on",
        autocapitalize: "sentences",
      }),
    ];
  }
  return [
    EditorView.contentAttributes.of({
      spellcheck: "false",
      autocorrect: "off",
      autocapitalize: "off",
    }),
    physpyIndentService,
    python(),
    symbolCompletions,
    mathSymbols,
    matrixConcealField,
    constLinter,
  ];
}

export function reconfigureEditorCodeMode(view: EditorView, isCode: boolean): void {
  view.dispatch({
    effects: codeModeCompartment.reconfigure(buildCodeModeExtensions(isCode)),
  });
}

function buildIndentExtensions(useTabs: boolean, tabSize: number): Extension[] {
  const safeSize = Math.max(1, Math.min(16, Math.round(tabSize || 4)));
  const unit = useTabs ? "\t" : " ".repeat(safeSize);
  return [indentUnit.of(unit), EditorState.tabSize.of(safeSize)];
}

export function setGlobalIndentConfig(useTabs: boolean, tabSize: number): void {
  defaultUseTabs = useTabs;
  defaultTabSize = Math.max(1, Math.min(16, Math.round(tabSize || 4)));
}

export function reconfigureEditorIndent(view: EditorView, useTabs: boolean, tabSize: number): void {
  view.dispatch({
    effects: indentConfigCompartment.reconfigure(buildIndentExtensions(useTabs, tabSize)),
  });
}

export interface EditorOptions {
  parent: HTMLElement;
  doc: string;
  onChange?: (doc: string) => void;
  onBlur?: () => void;
  keys?: EditorKeySpec[];
  pythonAssist?: PythonAssistProvider;
  codeIntelligence?: CodeIntelligenceProvider;
  isCode?: boolean;
}

export function createEditor({
  parent,
  doc,
  onChange,
  onBlur,
  keys = [],
  pythonAssist,
  codeIntelligence,
  isCode = true,
}: EditorOptions): EditorView {
  const extensions: Extension[] = [
    keymapCompartment.of(buildKeymapExtension(keys)),
    basicSetup,
    tooltips({
      position: "fixed",
      parent: typeof document !== "undefined" ? document.body : undefined,
    }),
    keymap.of([indentWithTab]),
    indentConfigCompartment.of(buildIndentExtensions(defaultUseTabs, defaultTabSize)),
    codeModeCompartment.of(buildCodeModeExtensions(isCode)),
    ...(pythonAssist ? createPythonAssistExtension(pythonAssist) : []),
    ...createCodeIntelligenceExtension(codeIntelligence),
    debugLineField,
    findHighlightField,
    oneDark,
    EditorView.domEventHandlers({
      blur: () => {
        onBlur?.();
        return false;
      },
    }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange?.(u.state.doc.toString());
    }),
  ];
  const view = new EditorView({ parent, state: EditorState.create({ doc, extensions }) });
  viewKeySpecs.set(view, keys);
  return view;
}

/** Editable plain-text editor (e.g. for raw CSV/text view). */
export function createPlainTextEditor({ parent, doc, onChange, onBlur, keys = [] }: EditorOptions): EditorView {
  const extensions: Extension[] = [
    keymapCompartment.of(buildKeymapExtension(keys)),
    basicSetup,
    tooltips({
      position: "fixed",
      parent: typeof document !== "undefined" ? document.body : undefined,
    }),
    keymap.of([indentWithTab]),
    indentConfigCompartment.of(buildIndentExtensions(defaultUseTabs, defaultTabSize)),
    findHighlightField,
    oneDark,
    EditorView.domEventHandlers({
      blur: () => {
        onBlur?.();
        return false;
      },
    }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange?.(u.state.doc.toString());
    }),
  ];
  const view = new EditorView({ parent, state: EditorState.create({ doc, extensions }) });
  viewKeySpecs.set(view, keys);
  return view;
}

/** Read-only viewer for the generated Python. */
export function createViewer(parent: HTMLElement): EditorView {
  return new EditorView({
    parent,
    state: EditorState.create({
      doc: "",
      extensions: [basicSetup, python(), oneDark, EditorState.readOnly.of(true), EditorView.editable.of(false)],
    }),
  });
}

export function setDoc(view: EditorView, doc: string): void {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } });
}
