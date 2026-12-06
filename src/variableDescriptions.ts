import { PHYSPY_IDENT_RE, replaceSymbolsInIdent } from "./editor/symbols";

/**
 * Splits a single source line into its code portion and trailing `# ...` comment,
 * ignoring `#` characters inside single- or double-quoted string literals.
 */
export function splitCodeAndComment(line: string): { code: string; comment: string | null } {
  let quote: "'" | '"' | null = null;
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "#") {
      return {
        code: line.slice(0, i),
        comment: line.slice(i + 1).trim() || null,
      };
    }
  }

  return { code: line, comment: null };
}

function normalizeDescComment(raw: string | null): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned.startsWith("%%")) return null;
  if (/^@media\s*:/i.test(cleaned)) return null;
  cleaned = cleaned.replace(/^@desc\s*:\s*/i, "").trim();
  return cleaned || null;
}

function extractBlockTarget(code: string): string | null {
  const trimmed = code.trim();
  if (!trimmed) return null;
  const m = trimmed.match(
    /^(?:export\s+)?(?:async\s+def|def|class|struct)\s+((?:\\[A-Za-z]+\w*|[A-Za-z_]\w*))\b/,
  );
  return m ? m[1] : null;
}

function extractAssignedTargets(code: string): string[] {
  let trimmed = code.trim();
  if (
    !trimmed ||
    /^(?:async\s+def|def|class|struct|if|elif|else|for|while|with|try|except|finally|return|import|from)\b/.test(
      trimmed,
    )
  ) {
    return [];
  }

  // Strip optional export / const prefixes
  trimmed = trimmed.replace(/^(?:export\s+const|const\s+export|export|const)\b\s*/, "");
  if (/^(?:async\s+def|def|class|struct)\b/.test(trimmed)) {
    return [];
  }

  // Match simple assignment `lhs = rhs` (excluding `==`, `!=`, `<=`, `>=`)
  const eqIdx = trimmed.search(/(?<![=!<>])=(?!=)/);
  if (eqIdx <= 0) return [];

  const lhs = trimmed.slice(0, eqIdx).trim();
  if (!lhs) return [];

  // Strip optional type annotation `x: float`
  const parts = lhs.split(",");
  const names: string[] = [];
  for (const part of parts) {
    const withoutType = part.split(":")[0].trim();
    if (PHYSPY_IDENT_RE.test(withoutType)) {
      names.push(withoutType);
    }
  }
  return names;
}

function indentLength(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === " ") count += 1;
    else if (line[i] === "\t") count += 4;
    else break;
  }
  return count;
}

function findBlockHeaderEnd(lines: string[], startIdx: number): number {
  let depth = 0;
  for (let i = startIdx; i < lines.length; i++) {
    const { code } = splitCodeAndComment(lines[i]);
    let quote: "'" | '"' | null = null;
    let escaped = false;
    for (let j = 0; j < code.length; j++) {
      const ch = code[j];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (quote) {
        if (ch === "\\") escaped = true;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
      } else if (ch === "(" || ch === "[" || ch === "{") {
        depth++;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        depth = Math.max(0, depth - 1);
      }
    }
    if (depth === 0 && code.trimEnd().endsWith(":")) {
      return i;
    }
  }
  return startIdx;
}

interface LeadingBodyDesc {
  kind: "comment" | "docstring";
  startLine: number;
  endLine: number;
  indent: string;
  text: string;
  quote?: '"""' | "'''";
  prefix?: string;
}

function findLeadingBodyDescription(
  lines: string[],
  headerStartIdx: number,
  headerEndIdx: number,
): LeadingBodyDesc | null {
  const baseIndent = indentLength(lines[headerStartIdx]);

  for (let j = headerEndIdx + 1; j < lines.length; j++) {
    const rawLine = lines[j];
    if (!rawLine.trim()) continue;
    if (indentLength(rawLine) <= baseIndent) return null;

    const indent = rawLine.match(/^[ \t]*/)?.[0] ?? "";
    const { code, comment } = splitCodeAndComment(rawLine);
    const trimmedCode = code.trim();

    if (!trimmedCode && comment !== null) {
      const firstNorm = normalizeDescComment(comment);
      if (!firstNorm) return null;

      const commentParts = [firstNorm];
      let endLine = j;
      for (let k = j + 1; k < lines.length; k++) {
        const nextLine = lines[k];
        if (!nextLine.trim()) break;
        if (indentLength(nextLine) !== indentLength(rawLine)) break;
        const nextSplit = splitCodeAndComment(nextLine);
        if (nextSplit.code.trim() || nextSplit.comment === null) break;
        const nextNorm = normalizeDescComment(nextSplit.comment);
        if (!nextNorm) break;
        commentParts.push(nextNorm);
        endLine = k;
      }

      return {
        kind: "comment",
        startLine: j,
        endLine,
        indent,
        text: commentParts.join(" "),
      };
    }

    // Check for leading Python docstring: `"""..."""` or `'''...'''` (with optional r/u prefix)
    const docMatch = trimmedCode.match(/^([rRuU]{0,2})("""|''')([\s\S]*)$/);
    if (docMatch) {
      const prefix = docMatch[1];
      const quote = docMatch[2] as '"""' | "'''";
      const rest = docMatch[3];
      const closeSame = rest.indexOf(quote);
      if (closeSame >= 0) {
        const trailing = rest.slice(closeSame + 3).trim();
        if (!trailing) {
          const text = rest.slice(0, closeSame).trim();
          return text
            ? { kind: "docstring", startLine: j, endLine: j, indent, text, quote, prefix }
            : null;
        }
        return null;
      }

      const parts = [rest.trim()].filter(Boolean);
      for (let k = j + 1; k < lines.length; k++) {
        const closeIdx = lines[k].indexOf(quote);
        if (closeIdx >= 0) {
          const beforeClose = lines[k].slice(0, closeIdx).trim();
          if (beforeClose) parts.push(beforeClose);
          const text = parts.join(" ").trim();
          return text
            ? { kind: "docstring", startLine: j, endLine: k, indent, text, quote, prefix }
            : null;
        }
        const mid = lines[k].trim();
        if (mid) parts.push(mid);
      }
      return null;
    }

    return null;
  }

  return null;
}

/**
 * Extracts variable and function/class/struct descriptions from a Python/PhysPy source string.
 * Supports:
 * - inline comments (`m_0 = 24.5 [g]  # masa piknometru`, `export def f(x):  # opis`)
 * - comment lines immediately above a definition (`# @desc: ...` or `# ...`)
 * - leading comment lines or docstrings inside a `def`/`class`/`struct` body
 * Stores both the raw identifier and its normalized Python identifier (`\rho` -> `ρ`).
 */
export function extractVariableDescriptions(source: string): Map<string, string> {
  const map = new Map<string, string>();
  const lines = source.split(/\r?\n/);
  let pendingComment: string | null = null;
  const consumedLines = new Set<number>();

  const storeDesc = (rawName: string, desc: string) => {
    map.set(rawName, desc);
    const pyName = replaceSymbolsInIdent(rawName);
    if (pyName && pyName !== rawName) {
      map.set(pyName, desc);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    if (consumedLines.has(i)) continue;
    const { code, comment } = splitCodeAndComment(lines[i]);
    const trimmedCode = code.trim();

    if (!trimmedCode) {
      if (comment !== null) {
        pendingComment = normalizeDescComment(comment);
      } else {
        // Blank line resets pending comment so unrelated comments don't leak down
        pendingComment = null;
      }
      continue;
    }

    // Preserve a preceding comment across decorators (`@cache`, etc.)
    if (trimmedCode.startsWith("@")) {
      continue;
    }

    const blockTarget = extractBlockTarget(trimmedCode);
    if (blockTarget) {
      const hdrEnd = findBlockHeaderEnd(lines, i);
      const hdrComment =
        hdrEnd !== i ? splitCodeAndComment(lines[hdrEnd]).comment : comment;
      const inlineDesc = normalizeDescComment(hdrComment) ?? normalizeDescComment(comment);
      const bodyDesc = findLeadingBodyDescription(lines, i, hdrEnd);
      const usedBodyComment = !inlineDesc && !pendingComment && bodyDesc?.kind === "comment";
      const desc = inlineDesc ?? pendingComment ?? bodyDesc?.text ?? null;
      pendingComment = null;

      if (desc) {
        storeDesc(blockTarget, desc);
        if (usedBodyComment && bodyDesc) {
          for (let k = bodyDesc.startLine; k <= bodyDesc.endLine; k++) {
            consumedLines.add(k);
          }
        }
      }

      i = hdrEnd;
      continue;
    }

    const targets = extractAssignedTargets(trimmedCode);
    const desc = normalizeDescComment(comment) ?? pendingComment;
    pendingComment = null;

    if (targets.length > 0 && desc) {
      for (const rawName of targets) {
        storeDesc(rawName, desc);
      }
    }
  }

  return map;
}

/**
 * Updates or removes the description comment on a variable, function, class, or struct definition.
 * Returns the updated source and whether a matching definition was found.
 */
export function updateVariableDescriptionInSource(
  source: string,
  varName: string,
  newDescription: string,
): { updated: string; changed: boolean } {
  const targetRaw = varName.trim();
  const targetNorm = replaceSymbolsInIdent(targetRaw);
  const cleanDesc = newDescription.replace(/\r?\n/g, " ").trim();
  const lines = source.split(/\r?\n/);

  const isTargetMatch = (candidate: string) =>
    candidate === targetRaw || replaceSymbolsInIdent(candidate) === targetNorm;

  for (let i = 0; i < lines.length; i++) {
    const { code } = splitCodeAndComment(lines[i]);
    const blockTarget = extractBlockTarget(code);

    if (blockTarget) {
      const hdrEnd = findBlockHeaderEnd(lines, i);
      if (!isTargetMatch(blockTarget)) {
        i = hdrEnd;
        continue;
      }

      const { code: hdrCode, comment: hdrComment } = splitCodeAndComment(lines[hdrEnd]);
      const bodyDesc = findLeadingBodyDescription(lines, i, hdrEnd);

      if (hdrComment !== null) {
        const codeTrimmed = hdrCode.replace(/\s+$/, "");
        lines[hdrEnd] = cleanDesc ? `${codeTrimmed}  # ${cleanDesc}` : codeTrimmed;
      } else if (bodyDesc?.kind === "comment") {
        const spanLen = bodyDesc.endLine - bodyDesc.startLine + 1;
        if (cleanDesc) {
          lines.splice(bodyDesc.startLine, spanLen, `${bodyDesc.indent}# ${cleanDesc}`);
        } else {
          lines.splice(bodyDesc.startLine, spanLen);
        }
      } else if (bodyDesc?.kind === "docstring") {
        const spanLen = bodyDesc.endLine - bodyDesc.startLine + 1;
        const quote = bodyDesc.quote ?? '"""';
        const prefix = bodyDesc.prefix ?? "";
        if (cleanDesc) {
          if (!cleanDesc.includes(quote)) {
            lines.splice(
              bodyDesc.startLine,
              spanLen,
              `${bodyDesc.indent}${prefix}${quote}${cleanDesc}${quote}`,
            );
          } else {
            const codeTrimmed = hdrCode.replace(/\s+$/, "");
            lines[hdrEnd] = `${codeTrimmed}  # ${cleanDesc}`;
          }
        } else {
          lines.splice(bodyDesc.startLine, spanLen);
        }
      } else {
        const codeTrimmed = hdrCode.replace(/\s+$/, "");
        if (cleanDesc) {
          lines[hdrEnd] = `${codeTrimmed}  # ${cleanDesc}`;
        } else {
          lines[hdrEnd] = codeTrimmed;
        }
      }

      // Remove a `# @desc:` (or plain comment when clearing) immediately above if present
      if (i > 0) {
        const prev = splitCodeAndComment(lines[i - 1]);
        if (
          !prev.code.trim() &&
          prev.comment &&
          (/^@desc\s*:/i.test(prev.comment) || (!cleanDesc && normalizeDescComment(prev.comment)))
        ) {
          lines.splice(i - 1, 1);
        }
      }

      return { updated: lines.join("\n"), changed: true };
    }

    const targets = extractAssignedTargets(code);
    const matches = targets.some(isTargetMatch);
    if (!matches) continue;

    const codeTrimmed = code.replace(/\s+$/, "");
    if (cleanDesc) {
      lines[i] = `${codeTrimmed}  # ${cleanDesc}`;
    } else {
      lines[i] = codeTrimmed;
    }

    // Remove a `# @desc:` comment immediately above if present to avoid stale duplicates
    if (i > 0) {
      const prev = splitCodeAndComment(lines[i - 1]);
      if (!prev.code.trim() && prev.comment && /^@desc\s*:/i.test(prev.comment)) {
        lines.splice(i - 1, 1);
      }
    }

    return { updated: lines.join("\n"), changed: true };
  }

  return { updated: source, changed: false };
}
