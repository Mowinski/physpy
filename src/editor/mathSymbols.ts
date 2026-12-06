/**
 * "Conceal" extension:
 * - renders `\rho_0` as ρ₀ (via KaTeX),
 * - renders `^2`, `^-1`, `^n`, `^(n+1)` or `**2` as superscripts (² ⁻¹ ⁿ ⁽ⁿ⁺¹⁾),
 * while the document text stays plain ASCII. When the cursor/selection touches
 * a decorated range, the raw source is shown so it can be edited.
 */
import { RangeSetBuilder, StateEffect, type Text } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { Tree } from "@lezer/common";
import katex from "katex";
import {
  ACCENTS,
  CONST_CALL_RE,
  SYMBOLS,
  SYMBOL_RE,
  SYMBOL_TAIL_SOURCE,
  accentToLatex,
  getEffectiveConstant,
  isValidAccentSymbol,
  isValidSymbol,
  toLatex,
} from "./symbols";

export const refreshMathSymbolsEffect = StateEffect.define<null>();

const ACCENT_ALT = Object.keys(ACCENTS).join("|");
const EXPR_SYMBOL_SOURCE = `\\\\(?:(${ACCENT_ALT})\\{((?:\\\\[A-Za-z]+\\w*|[A-Za-z_]\\w*))\\}|([A-Za-z]+))(${SYMBOL_TAIL_SOURCE})|([A-Za-z_]\\w*)`;

/**
 * Matches exponentiation after a base character (alphanumeric, `_`, `)`, `}`):
 * `^2`, `^-2`, `^n`, `^\alpha`, `^(n+1)`, or `**2`, `**(n+1)`.
 */
const POWER_RE = /(?<=[\w)}])(\*\*|\^)(\([^()\n]+\)|-?[A-Za-z0-9_]+|\\[A-Za-z]+)/g;
const SQRT_PREFIX_RE = /(?<![A-Za-z0-9_])(?:(?:np|numpy|math|sp|sympy|jnp|cp)\.)?sqrt\(/g;
const UNIT_ARROW_RE = /->(?=\s*\[[^[\]\n,;:="']+\])/g;
const UNIT_LITERAL_RE =
  /(?:(?<![A-Za-z0-9_\\])(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:\(\d+(?:\.\d+)?\))?(?:[eE][+-]?\d[\d_]*)?|->)\s*(\[([^[\]\n,;:="']+)\])/g;
const STRUCT_HEADER_RE =
  /^[ \t]*(?:export[ \t]+)?struct[ \t]+[A-Za-z_]\w*(?:\([^)]*\))?[ \t]*:[ \t]*(?:#.*)?$/;
const STRUCT_FIELD_UNIT_RE =
  /^([ \t]+)(?:\\?[A-Za-z_]\w*(?:_[A-Za-z0-9_\\{}]+)?)[ \t]*:[ \t]*(\[([^[\]\n,;:="']+)\])(?:[ \t]*=.*)?[ \t]*(?:#.*)?$/;
const UNIT_SYMBOL_RE = /\\([A-Za-z]+)/g;
const UNIT_MICRO_SPACE_RE = /μ\s+([A-Za-zΩ]+)/g;
const UNIT_MUL_RE = /\s*(?<!\*)\*(?!\*)\s*/g;
const UNIT_POWER_RE = /(?<=[\p{L}\p{N})°%])(\*\*|\^)(\([^()\n]+\)|[+-]?[\p{L}\p{N}.]+)/gu;

export interface UnitSpan {
  start: number;
  end: number;
  raw: string;
  inner: string;
}

export interface UnitDisplayPart {
  kind: "text" | "sup";
  value: string;
}

function isInsideStructBody(doc: Text, lineNumber: number, fieldIndentLen: number): boolean {
  for (let l = lineNumber - 1; l >= 1; l--) {
    const prevText = doc.line(l).text;
    const stripped = prevText.trim();
    if (!stripped || stripped.startsWith("#")) continue;
    const prevIndentLen = prevText.length - prevText.replace(/^[ \t]+/, "").length;
    if (prevIndentLen < fieldIndentLen) {
      return STRUCT_HEADER_RE.test(prevText);
    }
  }
  return false;
}

/**
 * Find physical unit bracket literals (`1000.0 [kg/m^3]`, `x -> [kPa]`, and `struct` field `a: [mm]`)
 * within a single line of PhysPy source code. Offsets are relative to the start of `lineText`.
 */
export function findUnitLiteralsInLine(
  lineText: string,
  lineNumber = 1,
  doc?: Text,
): UnitSpan[] {
  const spans: UnitSpan[] = [];
  const seen = new Set<number>();

  const fieldMatch = STRUCT_FIELD_UNIT_RE.exec(lineText);
  if (fieldMatch && doc && isInsideStructBody(doc, lineNumber, fieldMatch[1].length)) {
    const raw = fieldMatch[2];
    const inner = fieldMatch[3].trim();
    if (inner.length > 0) {
      const start = lineText.indexOf(raw, fieldMatch[1].length);
      if (start >= 0) {
        seen.add(start);
        spans.push({ start, end: start + raw.length, raw, inner });
      }
    }
  }

  for (const m of lineText.matchAll(UNIT_LITERAL_RE)) {
    const raw = m[1];
    const inner = m[2].trim();
    if (!inner) continue;
    const start = m.index! + (m[0].length - raw.length);
    if (seen.has(start)) continue;
    seen.add(start);
    spans.push({ start, end: start + raw.length, raw, inner });
  }

  spans.sort((a, b) => a.start - b.start);
  return spans;
}

/**
 * Format raw inner unit text (e.g. `kg/m^3`, `\mu m`, `W/(m^2*K^4)`) into plain text and superscript parts
 * for rendering inside a compact inline unit pill.
 */
export function formatUnitParts(rawInner: string): UnitDisplayPart[] {
  let normalized = rawInner.trim();
  normalized = normalized.replace(UNIT_SYMBOL_RE, (full, name: string) =>
    name in SYMBOLS ? SYMBOLS[name] : full,
  );
  normalized = normalized.replace(UNIT_MICRO_SPACE_RE, "μ$1");
  normalized = normalized.replace(UNIT_MUL_RE, "·");

  const parts: UnitDisplayPart[] = [];
  let cursor = 0;
  for (const m of normalized.matchAll(new RegExp(UNIT_POWER_RE.source, "gu"))) {
    const idx = m.index!;
    if (idx > cursor) {
      parts.push({ kind: "text", value: normalized.slice(cursor, idx) });
    }
    const rawExp = m[2];
    const exp = rawExp.startsWith("(") && rawExp.endsWith(")") ? rawExp.slice(1, -1) : rawExp;
    parts.push({ kind: "sup", value: exp });
    cursor = idx + m[0].length;
  }
  if (cursor < normalized.length) {
    parts.push({ kind: "text", value: normalized.slice(cursor) });
  }
  return parts;
}

function expToLatex(exp: string): string {
  // Strip outer parens for simple expressions like `(n+1)` -> `n+1`, keep if needed
  const inner = exp.startsWith("(") && exp.endsWith(")") ? exp.slice(1, -1) : exp;
  return `{}^{${inner.replace(/_/g, "\\_")}}`;
}

function findSqrtCalls(text: string): Array<{ start: number; end: number; inner: string; raw: string }> {
  const results: Array<{ start: number; end: number; inner: string; raw: string }> = [];
  const re = new RegExp(SQRT_PREFIX_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const openParen = start + m[0].length - 1;
    let depth = 1;
    let hasTopComma = false;
    let i = openParen + 1;
    let quote: string | null = null;

    while (i < text.length && depth > 0) {
      const ch = text[i];
      if (quote) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
      } else if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        depth--;
        if (depth === 0) break;
      } else if (ch === "," && depth === 1) {
        hasTopComma = true;
      }
      i++;
    }

    if (depth === 0 && !hasTopComma) {
      const inner = text.slice(openParen + 1, i);
      if (inner.trim().length > 0) {
        results.push({ start, end: i + 1, inner, raw: text.slice(start, i + 1) });
      }
    }
  }
  return results;
}

function exprToLatex(expr: string): string {
  let out = expr.trim();

  // 1. Recursively convert nested sqrt(...) calls and protect them with placeholders
  const sqrtPlaceholders: string[] = [];
  const nested = findSqrtCalls(out);
  if (nested.length > 0) {
    let rebuilt = "";
    let cursor = 0;
    for (const call of nested) {
      if (call.start < cursor) continue;
      rebuilt += out.slice(cursor, call.start);
      const token = `\u0000SQRT${sqrtPlaceholders.length}\u0000`;
      sqrtPlaceholders.push(`\\sqrt{${exprToLatex(call.inner)}}`);
      rebuilt += token;
      cursor = call.end;
    }
    rebuilt += out.slice(cursor);
    out = rebuilt;
  }

  // 2. Convert ** and ^ powers BEFORE symbol/text substitution so `}` doesn't block lookbehind
  //    and `**` is never turned into `\cdot \cdot`.
  out = out.replace(new RegExp(POWER_RE.source, "g"), (_full, _op: string, exp: string) => {
    const inner = exp.startsWith("(") && exp.endsWith(")") ? exp.slice(1, -1) : exp;
    return `^{${inner}}`;
  });

  // 3. Convert built-in physical constants \const{name}, PhysPy \symbols, and plain identifiers
  out = out.replace(new RegExp(CONST_CALL_RE.source, "g"), (full, cname: string) => {
    const entry = getEffectiveConstant(cname);
    return entry ? entry.latex : full;
  });

  out = out.replace(
    new RegExp(EXPR_SYMBOL_SOURCE, "g"),
    (
      full,
      accent?: string,
      inner?: string,
      symName?: string,
      symTail?: string,
      plainIdent?: string,
    ) => {
      if (accent !== undefined && inner !== undefined) {
        if (isValidAccentSymbol(accent, inner)) {
          return accentToLatex(accent, inner, symTail ?? "");
        }
        return full;
      }
      if (symName !== undefined) {
        if (isValidSymbol(symName, symTail ?? "")) {
          return toLatex(symName, symTail ?? "");
        }
        return full;
      }
      if (plainIdent !== undefined) {
        if (plainIdent.includes("_") || plainIdent.length > 1) {
          return `\\text{${plainIdent.replace(/_/g, "\\_")}}`;
        }
        return plainIdent;
      }
      return full;
    },
  );

  // 4. Format remaining multiplication `*` cleanly (never touching `**`)
  out = out.replace(/\s*(?<!\*)\*(?!\*)\s*/g, " \\cdot ");

  // 5. Restore nested sqrt placeholders
  for (let idx = 0; idx < sqrtPlaceholders.length; idx++) {
    out = out.replace(`\u0000SQRT${idx}\u0000`, sqrtPlaceholders[idx]);
  }
  return out;
}

class MathWidget extends WidgetType {
  constructor(
    readonly latex: string,
    readonly raw: string,
    readonly cls: string = "cm-math-symbol",
    readonly titleText: string = raw,
  ) {
    super();
  }

  eq(other: MathWidget): boolean {
    return (
      other.latex === this.latex &&
      other.cls === this.cls &&
      other.raw === this.raw &&
      other.titleText === this.titleText
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = this.cls;
    span.title = this.titleText;
    try {
      katex.render(this.latex, span, { throwOnError: true, output: "html" });
    } catch {
      span.textContent = this.raw;
    }

    // When the user clicks the widget, position the cursor cleanly at the end of the
    // raw LaTeX token in CodeMirror and reveal the raw source for immediate editing.
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      try {
        const pos = view.posAtDOM(span);
        if (pos != null && pos >= 0) {
          const targetPos = Math.min(view.state.doc.length, pos + this.raw.length);
          view.dispatch({
            selection: { anchor: targetPos, head: targetPos },
            scrollIntoView: false,
          });
          view.focus();
        }
      } catch {
        view.focus();
      }
    });

    return span;
  }

  updateDOM(): boolean {
    // Always recreate the widget DOM when `eq()` is false so CodeMirror re-measures
    // the updated KaTeX box cleanly and `mousedown` uses the current `this.raw`.
    return false;
  }

  // Prevent CodeMirror from treating internal KaTeX DOM nodes as editable document content,
  // which stops DOMObserver from observing KaTeX mutations and producing ghost text or corrupt offsets.
  ignoreEvent(): boolean {
    return true;
  }
}

class UnitWidget extends WidgetType {
  constructor(
    readonly inner: string,
    readonly raw: string,
  ) {
    super();
  }

  eq(other: UnitWidget): boolean {
    return other.inner === this.inner && other.raw === this.raw;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-unit-literal cm-unit-badge";
    span.title = this.raw;
    for (const part of formatUnitParts(this.inner)) {
      if (part.kind === "sup") {
        const sup = document.createElement("sup");
        sup.className = "cm-unit-sup";
        sup.textContent = part.value;
        span.appendChild(sup);
      } else {
        span.appendChild(document.createTextNode(part.value));
      }
    }

    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      try {
        const pos = view.posAtDOM(span);
        if (pos != null && pos >= 0) {
          // Place cursor right before the closing `]` so the user can edit the unit immediately.
          const targetPos = Math.min(view.state.doc.length, pos + Math.max(1, this.raw.length - 1));
          view.dispatch({
            selection: { anchor: targetPos, head: targetPos },
            scrollIntoView: false,
          });
          view.focus();
        }
      } catch {
        view.focus();
      }
    });

    return span;
  }

  updateDOM(): boolean {
    return false;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function inStringOrComment(state: EditorView["state"], tree: Tree, pos: number): boolean {
  for (let node: any = tree.resolveInner(pos, 1); node; node = node.parent) {
    if (/Comment/.test(node.name)) return true;
    if (/String/.test(node.name)) {
      const strText = state.doc.sliceString(node.from, node.to);
      if (/^[bBuU]*[fF]/.test(strText)) {
        const offset = pos - node.from;
        const before = strText.slice(0, offset);
        const after = strText.slice(offset);
        const openIdx = before.lastIndexOf("{");
        const closeBefore = before.lastIndexOf("}");
        if (openIdx > closeBefore && after.includes("}")) {
          return false;
        }
      }
      return true;
    }
  }
  return false;
}

interface Item {
  from: number;
  to: number;
  deco: Decoration;
  atomic: boolean;
}

function buildDecorations(view: EditorView): { decorations: DecorationSet; atomicDecos: DecorationSet } {
  const items: Item[] = [];
  const { state } = view;
  const tree = syntaxTree(state);
  const cursorTouches = (start: number, end: number) =>
    state.selection.ranges.some((r) => r.from <= end && r.to >= start);

  const symbolRe = new RegExp(SYMBOL_RE.source, "g");
  const powerRe = new RegExp(POWER_RE.source, "g");
  const scannedLines = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    const lineStart = state.doc.lineAt(from).number;
    const lineEnd = state.doc.lineAt(to).number;

    for (let l = lineStart; l <= lineEnd; l++) {
      if (scannedLines.has(l)) continue;
      scannedLines.add(l);

      const line = state.doc.line(l);
      const text = line.text;
      const lineFrom = line.from;

      const unitSpans = findUnitLiteralsInLine(text, l, state.doc)
        .map((u) => ({
          start: lineFrom + u.start,
          end: lineFrom + u.end,
          raw: u.raw,
          inner: u.inner,
        }))
        .filter((u) => !inStringOrComment(state, tree, u.start));

      const isInsideUnit = (start: number, end: number) =>
        unitSpans.some((u) => start >= u.start && end <= u.end);

      for (const u of unitSpans) {
        if (cursorTouches(u.start, u.end)) {
          items.push({
            from: u.start,
            to: u.end,
            deco: Decoration.mark({ class: "cm-unit-literal cm-unit-editing" }),
            atomic: false,
          });
        } else {
          items.push({
            from: u.start,
            to: u.end,
            deco: Decoration.replace({
              widget: new UnitWidget(u.inner, u.raw),
            }),
            atomic: true,
          });
        }
      }

      for (const call of findSqrtCalls(text)) {
        const start = lineFrom + call.start;
        const end = lineFrom + call.end;
        if (isInsideUnit(start, end) || inStringOrComment(state, tree, start) || cursorTouches(start, end)) continue;
        items.push({
          from: start,
          to: end,
          deco: Decoration.replace({
            widget: new MathWidget(`\\sqrt{${exprToLatex(call.inner)}}`, call.raw, "cm-math-sqrt"),
          }),
          atomic: true,
        });
      }

      for (const m of text.matchAll(new RegExp(CONST_CALL_RE.source, "g"))) {
        const start = lineFrom + m.index!;
        const end = start + m[0].length;
        const [raw, cname] = m;
        const entry = getEffectiveConstant(cname);
        if (!entry) continue;
        if (isInsideUnit(start, end) || inStringOrComment(state, tree, start) || cursorTouches(start, end)) continue;
        const title = entry.overridden
          ? `${raw} = ${entry.value} ${entry.unit} (${entry.label}; default: ${entry.defaultValue})`
          : `${raw} = ${entry.value} ${entry.unit} (${entry.label})`;
        items.push({
          from: start,
          to: end,
          deco: Decoration.replace({
            widget: new MathWidget(
              entry.latex,
              raw,
              entry.overridden ? "cm-math-symbol cm-math-const cm-math-const-overridden" : "cm-math-symbol cm-math-const",
              title,
            ),
          }),
          atomic: true,
        });
      }

      for (const m of text.matchAll(symbolRe)) {
        let start = lineFrom + m.index!;
        const end = start + m[0].length;
        let [raw, accent, inner, name, tail] = m;
        let latex: string | null = null;
        if (accent !== undefined && inner !== undefined) {
          if (isValidAccentSymbol(accent, inner)) {
            latex = accentToLatex(accent, inner, tail ?? "");
          }
        } else if (name !== undefined && isValidSymbol(name, tail ?? "")) {
          latex = toLatex(name, tail ?? "");
        }
        if (latex === null) continue;
        const prefixMatch = /(?:^|[^A-Za-z0-9_\\])([A-Za-z][A-Za-z0-9]*)_$/.exec(text.slice(0, m.index!));
        if (prefixMatch) {
          const base = prefixMatch[1];
          const baseLatex = base.length === 1 ? base : `\\mathrm{${base}}`;
          start -= base.length + 1;
          raw = `${base}_${raw}`;
          latex = `${baseLatex}_{${latex}}`;
        }
        if (isInsideUnit(start, end) || inStringOrComment(state, tree, start) || cursorTouches(start, end)) continue;
        items.push({
          from: start,
          to: end,
          deco: Decoration.replace({ widget: new MathWidget(latex, raw) }),
          atomic: true,
        });
      }

      for (const m of text.matchAll(powerRe)) {
        const start = lineFrom + m.index!;
        const end = start + m[0].length;
        const [raw, , exp] = m;
        if (isInsideUnit(start, end) || inStringOrComment(state, tree, start) || cursorTouches(start, end)) continue;
        items.push({
          from: start,
          to: end,
          deco: Decoration.replace({
            widget: new MathWidget(expToLatex(exp), raw, "cm-math-power"),
          }),
          atomic: true,
        });
      }

      for (const m of text.matchAll(UNIT_ARROW_RE)) {
        const start = lineFrom + m.index!;
        const end = start + m[0].length;
        if (isInsideUnit(start, end) || inStringOrComment(state, tree, start) || cursorTouches(start, end)) continue;
        items.push({
          from: start,
          to: end,
          deco: Decoration.replace({
            widget: new MathWidget("\\to", "->", "cm-math-arrow"),
          }),
          atomic: true,
        });
      }
    }
  }

  items.sort((a, b) => a.from - b.from || a.to - b.to);
  const builder = new RangeSetBuilder<Decoration>();
  const atomicBuilder = new RangeSetBuilder<Decoration>();
  let lastEnd = -1;
  for (const it of items) {
    if (it.from < lastEnd) continue; // skip overlapping
    builder.add(it.from, it.to, it.deco);
    if (it.atomic) {
      atomicBuilder.add(it.from, it.to, it.deco);
    }
    lastEnd = it.to;
  }
  return { decorations: builder.finish(), atomicDecos: atomicBuilder.finish() };
}

export const mathSymbols = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomicDecos: DecorationSet;

    constructor(view: EditorView) {
      const built = buildDecorations(view);
      this.decorations = built.decorations;
      this.atomicDecos = built.atomicDecos;
    }

    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.selectionSet ||
        syntaxTree(u.startState) !== syntaxTree(u.state) ||
        u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshMathSymbolsEffect)))
      ) {
        const built = buildDecorations(u.view);
        this.decorations = built.decorations;
        this.atomicDecos = built.atomicDecos;
      }
    }
  },
  {
    decorations: (v) => v.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => {
        return view.plugin(plugin)?.atomicDecos || Decoration.none;
      }),
  },
);
