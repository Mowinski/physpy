/**
 * Lightweight Markdown + LaTeX (KaTeX) renderer for PhysPy Markdown cells.
 * Supports:
 * - Display math: `$$ ... $$` and `\[ ... \]`
 * - Inline math: `$ ... $` and `\( ... \)`
 * - Headings (`#`..`######`), bold/italic, inline/fenced code blocks,
 *   lists (`-`, `*`, `1.`), blockquotes (`>`), tables (`| col |`), horizontal rules (`---`).
 */
import katex from "katex";
import { ACCENTS, SYMBOLS, accentToLatex, isValidAccentSymbol, isValidSymbol, toLatex } from "./editor/symbols";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function stripCommentedMarkdown(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return raw;
  const allStartWithHash = nonEmpty.every((l) => /^\s*#/.test(l));
  const hasCommentedMathOrMd = nonEmpty.some((l) =>
    /^\s*#\s*(\$\$|\\\[|\\frac|\\int|\\sum|#{1,6}\s|[-*]\s)/.test(l),
  );
  if (allStartWithHash && (hasCommentedMathOrMd || nonEmpty.length > 1)) {
    return lines.map((l) => l.replace(/^\s*# ?/, "")).join("\n");
  }
  return raw;
}

export function renderMarkdownWithLatex(markdown: string): string {
  const placeholders: string[] = [];
  const stash = (html: string): string => {
    const id = `\u0000PH_${placeholders.length}_\u0000`;
    placeholders.push(html);
    return id;
  };

  let text = stripCommentedMarkdown(markdown).replace(/\r\n/g, "\n");

  // 1. Stash fenced code blocks ```lang ... ```
  text = text.replace(/```([A-Za-z0-9_-]*)\n([\s\S]*?)```/g, (_, lang: string, code: string) => {
    const langAttr = lang ? ` data-lang="${escapeHtml(lang)}"` : "";
    return stash(
      `<pre class="md-code-block"${langAttr}><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`,
    );
  });

  // 2. Stash inline code `...`
  text = text.replace(/`([^`\n]+)`/g, (_, code: string) =>
    stash(`<code class="md-inline-code">${escapeHtml(code)}</code>`),
  );

  // 3. Stash display math `$$ ... $$` and `\[ ... \]`
  const renderMath = (tex: string, displayMode: boolean): string => {
    // Clean any stray leading `# ` comment markers inside multiline math blocks
    const cleanedTex = tex
      .split("\n")
      .map((l) => l.replace(/^\s*#\s?/, ""))
      .join("\n")
      .replace(/#\s*$/, "")
      .trim();
    try {
      const rendered = katex.renderToString(cleanedTex, {
        displayMode,
        throwOnError: false,
        output: "html",
      });
      return displayMode
        ? `<div class="md-math-block">${rendered}</div>`
        : `<span class="md-math-inline">${rendered}</span>`;
    } catch {
      return `<code>${escapeHtml(cleanedTex)}</code>`;
    }
  };

  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex: string) => stash(renderMath(tex, true)));
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex: string) => stash(renderMath(tex, true)));

  // 4. Stash inline math `$ ... $` and `\( ... \)`
  text = text.replace(
    /(?<!\\|\$)\$(?!\s)((?:\\.|[^$\n])+?)(?<!\s|\\)\$(?!\$)/g,
    (_, tex: string) => stash(renderMath(tex, false)),
  );
  text = text.replace(/\\\(([\s\S]+?)\\\)/g, (_, tex: string) => stash(renderMath(tex, false)));

  // 5. Format inline Markdown on escaped text
  const formatInline = (raw: string): string => {
    let s = escapeHtml(raw);
    // Bold `**text**`
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    // Italic `*text*`
    s = s.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");
    // Links `[label](url)`
    s = s.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
    );
    return s;
  };

  // 6. Process block-level elements line by line
  const lines = text.split("\n");
  const outHtml: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Standalone stashed block (fenced code or display math)
    if (/^\u0000PH_\d+_\u0000$/.test(trimmed)) {
      outHtml.push(trimmed);
      i++;
      continue;
    }

    // Heading `#`..`######`
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      outHtml.push(`<h${level} class="md-h${level}">${formatInline(headingMatch[2].trim())}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule `---` or `***`
    if (/^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(trimmed)) {
      outHtml.push("<hr />");
      i++;
      continue;
    }

    // Blockquote `> ...`
    if (trimmed.startsWith(">")) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      outHtml.push(`<blockquote>${qLines.map(formatInline).join("<br />")}</blockquote>`);
      continue;
    }

    // Markdown Table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])
    ) {
      const parseRow = (rowStr: string) =>
        rowStr
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => formatInline(c.trim()));

      const headers = parseRow(lines[i]);
      i += 2; // skip header + separator line
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        bodyRows.push(parseRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      outHtml.push(`<table class="md-table">${thead}${tbody}</table>`);
      continue;
    }

    // Unordered list `- ` or `* `
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${formatInline(lines[i].replace(/^\s*[-*+]\s+/, ""))}</li>`);
        i++;
      }
      outHtml.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list `1. `
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${formatInline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i++;
      }
      outHtml.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,6}\s|```|>|\s*[-*+]\s|\s*\d+\.\s|(?:-{3,}|\*{3,})\s*$)/.test(lines[i])
    ) {
      paraLines.push(formatInline(lines[i]));
      i++;
    }
    outHtml.push(`<p>${paraLines.join("<br />")}</p>`);
  }

  // Restore placeholders
  let finalHtml = outHtml.join("\n");
  finalHtml = finalHtml.replace(/\u0000PH_(\d+)_\u0000/g, (_, idxStr: string) => {
    return placeholders[Number(idxStr)] ?? "";
  });

  return finalHtml;
}

const STDOUT_LATEX_RE = /\\\$|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;

/** Render `$...$` and `$$...$$` math inside plain-text cell stdout into HTML with KaTeX. */
export function renderStdoutWithLatexHtml(stdout: string): string {
  if (!stdout.includes("$")) {
    return escapeHtml(stdout);
  }
  let out = "";
  let lastIndex = 0;
  const re = new RegExp(STDOUT_LATEX_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(stdout)) !== null) {
    if (m.index > lastIndex) {
      out += escapeHtml(stdout.slice(lastIndex, m.index));
    }
    const [full, displayTex, inlineTex] = m;
    if (full === "\\$") {
      out += "$";
    } else if (displayTex !== undefined) {
      const cleaned = displayTex.trim();
      if (!cleaned) {
        out += escapeHtml(full);
      } else {
        try {
          const rendered = katex.renderToString(cleaned, {
            displayMode: true,
            throwOnError: false,
            output: "html",
          });
          out += `<span class="output-math-block">${rendered}</span>`;
        } catch {
          out += escapeHtml(full);
        }
      }
    } else if (inlineTex !== undefined) {
      const cleaned = inlineTex.trim();
      if (!cleaned) {
        out += escapeHtml(full);
      } else {
        try {
          const rendered = katex.renderToString(cleaned, {
            displayMode: false,
            throwOnError: false,
            output: "html",
          });
          out += `<span class="output-math-inline">${rendered}</span>`;
        } catch {
          out += escapeHtml(full);
        }
      }
    }
    lastIndex = re.lastIndex;
  }
  if (lastIndex < stdout.length) {
    out += escapeHtml(stdout.slice(lastIndex));
  }
  return out;
}

const DESC_DELIMITED_MATH_RE =
  /\\\$|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)/g;

const BARE_LATEX_SYMBOLS = new Set([
  ...Object.keys(SYMBOLS),
  "infty",
  "partial",
  "nabla",
  "pm",
  "mp",
  "times",
  "cdot",
  "approx",
  "equiv",
  "neq",
  "leq",
  "geq",
  "le",
  "ge",
  "to",
  "rightarrow",
  "leftarrow",
  "Rightarrow",
  "circ",
  "int",
  "sum",
  "prod",
  "lim",
  "varepsilon",
  "varphi",
  "vartheta",
  "varrho",
  "varsigma",
  "varpi",
  "ell",
  "propto",
  "sim",
  "simeq",
  "cong",
  "perp",
  "parallel",
  "angle",
  "forall",
  "exists",
  "in",
  "notin",
  "subset",
  "supset",
  "cup",
  "cap",
  "emptyset",
]);

const BARE_LATEX_ACCENTS = Object.keys(ACCENTS).join("|");
const NESTED_BRACE_ARG = `\\{(?:[^{}]|\\{[^{}]*\\})*\\}`;
const BARE_SUB_SUP = `(?:(?:\\\\limits)?(?:_(?:${NESTED_BRACE_ARG}|\\\\[A-Za-z]+|[A-Za-z0-9]+)|\\^(?:${NESTED_BRACE_ARG}|\\\\[A-Za-z]+|[+-]?[A-Za-z0-9]+)))*`;
const BARE_LATEX_RE = new RegExp(
  [
    // 1. \frac{...}{...}
    `(\\\\frac${NESTED_BRACE_ARG}${NESTED_BRACE_ARG})`,
    // 2. \sqrt[...]{...} or \sqrt{...}
    `(\\\\sqrt(?:\\[[^\\]]*\\])?${NESTED_BRACE_ARG})`,
    // 3. \bar{u}_a, \hat{\theta}, \mathrm{...}, \text{...}, etc.
    `(\\\\(${BARE_LATEX_ACCENTS}|mathrm|mathbf|mathit|text|mathcal)\\{((?:[^{}]|\\{[^{}]*\\})*)\\}(${BARE_SUB_SUP}))`,
    // 4. \theta, \rho_0, \int\limits_{r_{min}}^{\infty}, \m_0, etc.
    `(\\\\([A-Za-z]+)(${BARE_SUB_SUP}))`,
  ].join("|"),
  "g",
);

function renderDescriptionKatex(tex: string, fallbackRaw: string, displayMode: boolean): string {
  const cleaned = tex.trim();
  if (!cleaned) return escapeHtml(fallbackRaw);
  try {
    const rendered = katex.renderToString(cleaned, {
      displayMode,
      throwOnError: false,
      output: "html",
    });
    return displayMode
      ? `<div class="desc-math-block">${rendered}</div>`
      : `<span class="desc-math-inline">${rendered}</span>`;
  } catch {
    return escapeHtml(fallbackRaw);
  }
}

function renderBareLatexInPlainText(segment: string): string {
  if (!segment.includes("\\")) {
    return escapeHtml(segment);
  }
  let out = "";
  let lastIndex = 0;
  const re = new RegExp(BARE_LATEX_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(segment)) !== null) {
    const [full, fracTex, sqrtTex, accentFull, accentName, accentInner, accentSubSup, symFull, symName, symSubSup] =
      m;

    let latexToRender: string | null = null;
    if (fracTex) {
      latexToRender = fracTex;
    } else if (sqrtTex) {
      latexToRender = sqrtTex;
    } else if (accentFull && accentName !== undefined && accentInner !== undefined) {
      if (accentName in ACCENTS && isValidAccentSymbol(accentName, accentInner)) {
        const subTail = accentSubSup && /^_[A-Za-z0-9]+$/.test(accentSubSup) ? accentSubSup : "";
        latexToRender = subTail
          ? accentToLatex(accentName, accentInner, subTail)
          : `${accentToLatex(accentName, accentInner, "")}${accentSubSup ?? ""}`;
      } else {
        latexToRender = accentFull;
      }
    } else if (symFull && symName !== undefined) {
      const tail = symSubSup ?? "";
      if (BARE_LATEX_SYMBOLS.has(symName)) {
        latexToRender =
          tail && /^_[A-Za-z0-9]+$/.test(tail) && symName in SYMBOLS
            ? toLatex(symName, tail)
            : symFull;
      } else if (tail && /^_[A-Za-z0-9]+$/.test(tail) && isValidSymbol(symName, tail)) {
        latexToRender = toLatex(symName, tail);
      }
    }

    if (latexToRender !== null) {
      if (m.index > lastIndex) {
        out += escapeHtml(segment.slice(lastIndex, m.index));
      }
      out += renderDescriptionKatex(latexToRender, full, false);
      lastIndex = re.lastIndex;
    }
  }
  if (lastIndex < segment.length) {
    out += escapeHtml(segment.slice(lastIndex));
  }
  return out;
}

/**
 * Render a variable/function description string into HTML with KaTeX support.
 * Supports display math (`$$...$$`, `\[...\]`), inline math (`$...$`, `\(...\)`),
 * and bare LaTeX commands (`\theta`, `\rho_0`, `\frac{a}{b}`, `\sqrt{x}`, `\int\limits_{r_{min}}^{\infty}`).
 */
export function renderDescriptionWithLatexHtml(description: string): string {
  if (!description.includes("$") && !description.includes("\\")) {
    return escapeHtml(description);
  }
  let out = "";
  let lastIndex = 0;
  const re = new RegExp(DESC_DELIMITED_MATH_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(description)) !== null) {
    if (m.index > lastIndex) {
      out += renderBareLatexInPlainText(description.slice(lastIndex, m.index));
    }
    const [full, ddTex, bracketTex, dollarTex, parenTex] = m;
    if (full === "\\$") {
      out += "$";
    } else if (ddTex !== undefined || bracketTex !== undefined) {
      out += renderDescriptionKatex(ddTex ?? bracketTex ?? "", full, true);
    } else {
      out += renderDescriptionKatex(dollarTex ?? parenTex ?? "", full, false);
    }
    lastIndex = re.lastIndex;
  }
  if (lastIndex < description.length) {
    out += renderBareLatexInPlainText(description.slice(lastIndex));
  }
  return out;
}
