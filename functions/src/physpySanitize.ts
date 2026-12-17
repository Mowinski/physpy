const PHYSPY_SYMBOLS = new Set([
  "alpha",
  "beta",
  "gamma",
  "delta",
  "epsilon",
  "zeta",
  "eta",
  "theta",
  "iota",
  "kappa",
  "lambda",
  "mu",
  "nu",
  "xi",
  "pi",
  "rho",
  "sigma",
  "tau",
  "upsilon",
  "phi",
  "chi",
  "psi",
  "omega",
  "Gamma",
  "Delta",
  "Theta",
  "Lambda",
  "Xi",
  "Pi",
  "Sigma",
  "Upsilon",
  "Phi",
  "Psi",
  "Omega",
  "hbar",
  "nabla",
]);

const PHYSPY_ACCENTS = new Set([
  "bar",
  "overline",
  "hat",
  "vec",
  "dot",
  "ddot",
  "tilde",
  "prime",
  "dprime",
]);

const SUBSCRIPT_TEXT_WRAPPERS = new Set([
  "mathrm",
  "text",
  "textrm",
  "textsf",
  "texttt",
  "mathit",
  "mathbf",
  "mathsf",
  "mathtt",
  "mathnormal",
  "rm",
  "bf",
  "it",
  "sf",
  "tt",
  "operatorname",
  "mbox",
  "hbox",
]);

const STRICT_STRING_START_RE = /^([rbuft]{0,2})('''|"""|'|")/i;
const CONST_CALL_RE = /^\\const\{[A-Za-z0-9_]+\}/;
const VALID_ACCENT_INNER_RE = /^(?:\\[A-Za-z]+\w*|[A-Za-z_]\w*)$/;
const FONT_WRAPPER_RE = /^\\([A-Za-z]+)\s*\{([^{}\n\r]+)\}$/;
const ASCII_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*/;
const ASCII_WORD_RE = /^[A-Za-z]+/;
const ASCII_ALNUM_RE = /^[A-Za-z0-9]+/;
const MARKDOWN_CODE_BLOCK_RE =
  /(^|\n)([ \t]*)(`{3,})([^\n]*)\n([\s\S]*?)\n[ \t]*\3(?=[ \t]*(?:\n|$))/g;
const PHYSPY_EDIT_PATH_RE = /(?:path|file)=["']?([^"'\r\n]+)["']?/;

interface SubscriptToken {
  kind: "plain" | "symbol" | "accent";
  text: string;
  sepBefore: boolean;
}

function isAsciiLetter(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiAlnum(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

function findMatchingBrace(src: string, openIdx: number): number {
  if (openIdx >= src.length || src[openIdx] !== "{") return -1;
  let depth = 1;
  for (let i = openIdx + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\n" || ch === "\r") return -1;
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function sanitizeAccentInner(rawInner: string): string | null {
  let inner = rawInner.trim();
  if (!inner) return null;
  const wrapMatch = FONT_WRAPPER_RE.exec(inner);
  if (wrapMatch && SUBSCRIPT_TEXT_WRAPPERS.has(wrapMatch[1])) {
    inner = wrapMatch[2].trim();
  }
  if (inner.includes("_{") || inner.includes("_\\")) {
    inner = sanitizePhyspySubscripts(inner);
  }
  return VALID_ACCENT_INNER_RE.test(inner) ? inner : null;
}

function parseSubscriptBody(body: string): SubscriptToken[] | null {
  const tokens: SubscriptToken[] = [];
  let pendingSep = false;
  let i = 0;
  const n = body.length;

  while (i < n) {
    const ch = body[i];
    if (ch === " " || ch === "\t" || ch === "," || ch === "_") {
      pendingSep = true;
      i++;
      continue;
    }
    if (ch === "{") {
      const close = findMatchingBrace(body, i);
      if (close === -1) return null;
      const innerTokens = parseSubscriptBody(body.slice(i + 1, close));
      if (innerTokens === null) return null;
      if (innerTokens.length > 0) {
        if (pendingSep) innerTokens[0].sepBefore = true;
        tokens.push(...innerTokens);
        pendingSep = false;
      }
      i = close + 1;
      continue;
    }
    if (ch === "\\") {
      const cmdMatch = ASCII_WORD_RE.exec(body.slice(i + 1));
      if (!cmdMatch) {
        if (i + 1 < n && "_,; :".includes(body[i + 1])) {
          pendingSep = true;
          i += 2;
          continue;
        }
        return null;
      }
      const cmd = cmdMatch[0];
      const after = i + 1 + cmd.length;
      if (SUBSCRIPT_TEXT_WRAPPERS.has(cmd)) {
        let j = after;
        while (j < n && (body[j] === " " || body[j] === "\t")) j++;
        if (j < n && body[j] === "{") {
          const close = findMatchingBrace(body, j);
          if (close === -1) return null;
          const innerTokens = parseSubscriptBody(body.slice(j + 1, close));
          if (innerTokens === null) return null;
          if (innerTokens.length > 0) {
            if (pendingSep) innerTokens[0].sepBefore = true;
            tokens.push(...innerTokens);
            pendingSep = false;
          }
          i = close + 1;
          continue;
        }
        i = after;
        continue;
      }
      if (PHYSPY_ACCENTS.has(cmd)) {
        if (after < n && body[after] === "{") {
          const close = findMatchingBrace(body, after);
          if (close === -1) return null;
          const cleanInner = sanitizeAccentInner(body.slice(after + 1, close));
          if (cleanInner === null) return null;
          tokens.push({ kind: "accent", text: `\\${cmd}{${cleanInner}}`, sepBefore: pendingSep });
          pendingSep = false;
          i = close + 1;
          continue;
        }
        return null;
      }
      if (PHYSPY_SYMBOLS.has(cmd)) {
        tokens.push({ kind: "symbol", text: `\\${cmd}`, sepBefore: pendingSep });
        pendingSep = false;
        i = after;
        continue;
      }
      if (after < n && body[after] === "{") return null;
      tokens.push({ kind: "plain", text: cmd, sepBefore: pendingSep });
      pendingSep = false;
      i = after;
      continue;
    }
    const alnumMatch = ASCII_ALNUM_RE.exec(body.slice(i));
    if (alnumMatch) {
      tokens.push({ kind: "plain", text: alnumMatch[0], sepBefore: pendingSep });
      pendingSep = false;
      i += alnumMatch[0].length;
      continue;
    }
    return null;
  }

  return tokens.length > 0 ? tokens : null;
}

function formatSubscriptTokens(tokens: SubscriptToken[]): string {
  const parts: string[] = [];
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    if (idx > 0) {
      const prev = tokens[idx - 1];
      const needsSep =
        tok.sepBefore ||
        tok.kind === "symbol" ||
        tok.kind === "accent" ||
        (prev.kind === "symbol" && tok.kind === "plain" && isAsciiLetter(tok.text[0]));
      if (needsSep) parts.push("_");
    }
    parts.push(tok.text);
  }
  return parts.join("");
}

function consumeSymbolTail(src: string, start: number, out: string[]): number {
  let i = start;
  const n = src.length;
  while (i < n) {
    if (src[i] === "_") {
      if (i + 1 < n && src[i + 1] === "{") {
        const close = findMatchingBrace(src, i + 1);
        if (close !== -1) {
          const tokens = parseSubscriptBody(src.slice(i + 2, close));
          if (tokens !== null) {
            out.push("_" + formatSubscriptTokens(tokens));
            i = close + 1;
            continue;
          }
        }
        break;
      }
      if (i + 1 < n && src[i + 1] === "\\") {
        const cmdMatch = ASCII_WORD_RE.exec(src.slice(i + 2));
        if (cmdMatch) {
          const cmd = cmdMatch[0];
          const after = i + 2 + cmd.length;
          if (SUBSCRIPT_TEXT_WRAPPERS.has(cmd) && after < n && src[after] === "{") {
            const close = findMatchingBrace(src, after);
            if (close !== -1) {
              const tokens = parseSubscriptBody(src.slice(after + 1, close));
              if (tokens !== null) {
                out.push("_" + formatSubscriptTokens(tokens));
                i = close + 1;
                continue;
              }
            }
          }
          if (PHYSPY_ACCENTS.has(cmd) && after < n && src[after] === "{") {
            const close = findMatchingBrace(src, after);
            if (close !== -1) {
              const cleanInner = sanitizeAccentInner(src.slice(after + 1, close));
              if (cleanInner !== null) {
                out.push(`_\\${cmd}{${cleanInner}}`);
                i = close + 1;
                continue;
              }
            }
          }
          if (PHYSPY_SYMBOLS.has(cmd) && (after >= n || !isAsciiLetter(src[after]))) {
            out.push(`_\\${cmd}`);
            i = after;
            continue;
          }
        }
        break;
      }
      if (i + 1 < n && (isAsciiAlnum(src[i + 1]) || src[i + 1] === "_")) {
        out.push("_");
        i++;
        continue;
      }
      break;
    }
    if (isAsciiAlnum(src[i])) {
      out.push(src[i]);
      i++;
      continue;
    }
    break;
  }
  return i;
}

function trySanitizeCodeToken(src: string, i: number, out: string[]): number | null {
  const n = src.length;
  const c = src[i];

  if (c === "\\") {
    const constMatch = CONST_CALL_RE.exec(src.slice(i));
    if (constMatch) {
      out.push(constMatch[0]);
      return i + constMatch[0].length;
    }
    const cmdMatch = ASCII_WORD_RE.exec(src.slice(i + 1));
    if (!cmdMatch) return null;
    const cmd = cmdMatch[0];
    const after = i + 1 + cmd.length;
    if (PHYSPY_ACCENTS.has(cmd) && after < n && src[after] === "{") {
      const close = findMatchingBrace(src, after);
      if (close !== -1) {
        const cleanInner = sanitizeAccentInner(src.slice(after + 1, close));
        if (cleanInner !== null) {
          out.push(`\\${cmd}{${cleanInner}}`);
        } else {
          out.push(src.slice(i, close + 1));
        }
        return consumeSymbolTail(src, close + 1, out);
      }
    }
    out.push(`\\${cmd}`);
    return consumeSymbolTail(src, after, out);
  }

  if (isAsciiLetter(c) || c === "_") {
    const identMatch = ASCII_IDENT_RE.exec(src.slice(i));
    if (!identMatch) return null;
    const ident = identMatch[0];
    const end = i + ident.length;
    if (
      end < n &&
      src[end] === "{" &&
      ident.endsWith("_") &&
      !ident.endsWith("__") &&
      /[A-Za-z]/.test(ident)
    ) {
      const close = findMatchingBrace(src, end);
      if (close !== -1) {
        const tokens = parseSubscriptBody(src.slice(end + 1, close));
        if (tokens !== null) {
          out.push(ident + formatSubscriptTokens(tokens));
          return consumeSymbolTail(src, close + 1, out);
        }
      }
    }
    out.push(ident);
    return end;
  }

  return null;
}

function scanStringSanitize(
  src: string,
  start: number,
  quote: string,
  isFstring: boolean,
  out: string[],
): number {
  let i = start;
  const n = src.length;
  let braceDepth = 0;
  let parenDepth = 0;
  let inFormatSpec = false;

  while (i < n) {
    const c = src[i];
    if (braceDepth === 0 && src.startsWith(quote, i)) {
      out.push(quote);
      return i + quote.length;
    }
    if (quote.length === 1 && c === "\n" && braceDepth === 0) {
      return i;
    }

    if (isFstring) {
      if (braceDepth === 0 && c === "{") {
        if (i + 1 < n && src[i + 1] === "{") {
          out.push("{{");
          i += 2;
          continue;
        }
        braceDepth = 1;
        parenDepth = 0;
        inFormatSpec = false;
        out.push(c);
        i++;
        continue;
      }
      if (braceDepth === 0 && c === "}") {
        if (i + 1 < n && src[i + 1] === "}") {
          out.push("}}");
          i += 2;
          continue;
        }
      }
      if (braceDepth > 0) {
        if (!inFormatSpec) {
          if (c === "'" || c === '"' || isAsciiLetter(c)) {
            const prevIsIdent = i > 0 && (isAsciiAlnum(src[i - 1]) || src[i - 1] === "_");
            const innerMatch = prevIsIdent ? null : STRICT_STRING_START_RE.exec(src.slice(i));
            if (innerMatch) {
              const [, innerPrefix, innerQuote] = innerMatch;
              out.push(innerMatch[0]);
              i = scanStringSanitize(
                src,
                i + innerMatch[0].length,
                innerQuote,
                innerPrefix.toLowerCase().includes("f"),
                out,
              );
              continue;
            }
          }
          if (c === "(" || c === "[") {
            parenDepth++;
            out.push(c);
            i++;
            continue;
          }
          if ((c === ")" || c === "]") && parenDepth > 0) {
            parenDepth--;
            out.push(c);
            i++;
            continue;
          }
          if (c === ":" && braceDepth === 1 && parenDepth === 0) {
            if (src[i + 1] !== "=") {
              inFormatSpec = true;
            }
            out.push(c);
            i++;
            continue;
          }
        }
        if (c === "{") {
          braceDepth++;
          out.push(c);
          i++;
          continue;
        }
        if (c === "}") {
          braceDepth--;
          if (braceDepth === 0) {
            inFormatSpec = false;
            parenDepth = 0;
          }
          out.push(c);
          i++;
          continue;
        }
        if (!inFormatSpec && (c === "\\" || isAsciiLetter(c) || c === "_")) {
          const nextI = trySanitizeCodeToken(src, i, out);
          if (nextI !== null) {
            i = nextI;
            continue;
          }
        }
        out.push(c);
        i++;
        continue;
      }
    }

    if (c === "\\") {
      out.push(src.slice(i, i + 2));
      i += 2;
      continue;
    }
    out.push(c);
    i++;
  }
  return n;
}

/**
 * Normalizes LaTeX braced subscripts in AI-generated PhysPy code (e.g. `\u_{ta}` -> `\u_ta`).
 * Preserves comments, regular/raw string literals, and f-string text/format specs.
 */
export function sanitizePhyspySubscripts(src: string): string {
  if (!src.includes("_{") && !src.includes("_\\")) {
    return src;
  }
  const out: string[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "#") {
      const nl = src.indexOf("\n", i);
      const end = nl === -1 ? n : nl;
      out.push(src.slice(i, end));
      i = end;
      continue;
    }
    if (c === "'" || c === '"' || isAsciiLetter(c)) {
      const prevIsIdent = i > 0 && (isAsciiAlnum(src[i - 1]) || src[i - 1] === "_");
      const m = prevIsIdent ? null : STRICT_STRING_START_RE.exec(src.slice(i));
      if (m) {
        const [, prefix, quote] = m;
        out.push(m[0]);
        i = scanStringSanitize(
          src,
          i + m[0].length,
          quote,
          prefix.toLowerCase().includes("f"),
          out,
        );
        continue;
      }
    }
    if (c === "\\" || isAsciiLetter(c) || c === "_") {
      const nextI = trySanitizeCodeToken(src, i, out);
      if (nextI !== null) {
        i = nextI;
        continue;
      }
    }
    out.push(c);
    i++;
  }
  return out.join("");
}

/**
 * Sanitizes braced subscripts inside fenced PhysPy/Python code blocks in AI Chat Markdown replies
 * while leaving LaTeX prose (`$...$`, `$$...$$`) and non-Python code blocks untouched.
 */
export function sanitizeAiChatMarkdown(markdown: string): string {
  if ((!markdown.includes("_{") && !markdown.includes("_\\")) || !markdown.includes("```")) {
    return markdown;
  }
  return markdown.replace(
    MARKDOWN_CODE_BLOCK_RE,
    (full, lead: string, indent: string, fence: string, info: string, body: string) => {
      const infoTrimmed = info.trim();
      const lang = (infoTrimmed.split(/\s+/, 1)[0] ?? "").toLowerCase();
      let shouldSanitize = lang === "physpy" || lang === "python" || lang === "py" || lang === "ppy";
      if (!shouldSanitize && lang === "physpy-edit") {
        const pathMatch = PHYSPY_EDIT_PATH_RE.exec(infoTrimmed);
        if (pathMatch) {
          const fpath = pathMatch[1].trim().toLowerCase();
          shouldSanitize = fpath.endsWith(".ppy") || fpath.endsWith(".py");
        }
      }
      if (!shouldSanitize) return full;
      const fixed = sanitizePhyspySubscripts(body);
      if (fixed === body) return full;
      return `${lead}${indent}${fence}${info}\n${fixed}\n${indent}${fence}`;
    },
  );
}
