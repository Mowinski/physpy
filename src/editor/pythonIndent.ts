import { indentService } from "@codemirror/language";
import type { Text } from "@codemirror/state";

const DEDENT_STMT_RE = /^(?:return|break|continue|pass|raise)(?:\b|$)/;

/**
 * Strips string literals and `#` comments from a single line so bracket and
 * trailing-colon checks are not fooled by punctuation inside strings/comments.
 */
function stripStringsAndComments(line: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < line.length) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (line.startsWith(quote, i)) {
        i += quote.length;
        quote = null;
        continue;
      }
      i++;
      continue;
    }
    if (ch === "#") break;
    if (line.startsWith("'''", i) || line.startsWith('"""', i)) {
      quote = line.slice(i, i + 3);
      i += 3;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function leadingSpaces(text: string, tabSize: number): number {
  let count = 0;
  for (const ch of text) {
    if (ch === " ") count += 1;
    else if (ch === "\t") count += tabSize;
    else break;
  }
  return count;
}

function bracketDelta(code: string): number {
  let delta = 0;
  for (const ch of code) {
    if (ch === "(" || ch === "[" || ch === "{") delta++;
    else if (ch === ")" || ch === "]" || ch === "}") delta--;
  }
  return delta;
}

/**
 * Computes Python/PhysPy line indentation at `pos` without relying on Lezer's
 * Python parser, which can lose bracket sync on PhysPy syntax such as
 * `\bar{\beta_1_1}` or `export const`.
 */
export function computePhysPyIndent(doc: Text, pos: number, unit: number, tabSize: number): number {
  const curLine = doc.lineAt(pos);
  let prevLineNum = curLine.number - 1;
  while (prevLineNum >= 1 && !doc.line(prevLineNum).text.trim()) {
    prevLineNum--;
  }
  if (prevLineNum < 1) return 0;

  const prevLine = doc.line(prevLineNum);
  const prevIndent = leadingSpaces(prevLine.text, tabSize);
  const cleaned = stripStringsAndComments(prevLine.text).trim();
  const delta = bracketDelta(cleaned);

  if (delta > 0) {
    return prevIndent + unit;
  }

  if (delta < 0) {
    let balance = delta;
    for (let ln = prevLineNum - 1; ln >= 1 && balance < 0; ln--) {
      const earlier = doc.line(ln);
      balance += bracketDelta(stripStringsAndComments(earlier.text));
      if (balance >= 0) {
        return leadingSpaces(earlier.text, tabSize);
      }
    }
    return Math.max(0, prevIndent - unit);
  }

  if (cleaned.endsWith(":")) {
    return prevIndent + unit;
  }

  if (DEDENT_STMT_RE.test(cleaned)) {
    return Math.max(0, prevIndent - unit);
  }

  return prevIndent;
}

export const physpyIndentService = indentService.of((context, pos) => {
  return computePhysPyIndent(context.state.doc, pos, context.unit, context.state.tabSize);
});
