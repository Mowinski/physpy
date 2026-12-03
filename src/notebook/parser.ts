import type { CellKind, CellState, ParsedCell } from "../types";

const CELL_HEADER_RE = /^# %%[^\S\n]*(.*)$/gm;

export function uncommentMarkdownBlock(raw: string): string {
  const lines = raw.split("\n");
  const allCommented = lines.every((l) => !l.trim() || /^\s*#/.test(l));
  if (!allCommented) return raw;
  return lines.map((l) => l.replace(/^\s*# ?/, "")).join("\n");
}

export function looksLikeCommentedMarkdownCell(raw: string): boolean {
  const lines = raw.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return false;
  if (!lines.every((l) => /^\s*#/.test(l))) return false;
  return lines.some((l) => /^\s*#\s*(\$\$|\\\[|#{1,6}\s)/.test(l));
}

export function extractMediaPathFromBlock(raw: string): string {
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*#\s*@media:\s*(.+)$/);
    if (m) return m[1].trim();
  }
  const stripped = uncommentMarkdownBlock(raw).trim();
  return stripped.split("\n")[0]?.trim() ?? "";
}

export function parseCellHeaderTag(rawTitle: string): { kind: CellKind; title: string } {
  const mdMatch = rawTitle.match(/^\[(?:markdown|md)\]\s*(.*)$/i);
  if (mdMatch) return { kind: "markdown", title: mdMatch[1].trim() };
  const mediaMatch = rawTitle.match(/^\[(?:media|pdf|image)\]\s*(.*)$/i);
  if (mediaMatch) return { kind: "media", title: mediaMatch[1].trim() };
  const depsMatch = rawTitle.match(/^\[(?:deps|dependencies|packages|requirements)\]\s*(.*)$/i);
  if (depsMatch) return { kind: "deps", title: depsMatch[1].trim() };
  return { kind: "code", title: rawTitle.trim() };
}

export function parseDocument(src: string): ParsedCell[] {
  const matches = [...src.matchAll(CELL_HEADER_RE)];
  if (matches.length === 0) {
    return [{ kind: "code", title: "", source: src }];
  }
  const out: ParsedCell[] = [];
  if (matches[0].index! > 0) {
    const pre = src.slice(0, matches[0].index!);
    if (pre.trim()) {
      out.push({ kind: "code", title: "", source: pre.replace(/\n+$/, "") });
    }
  }
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    let { kind, title } = parseCellHeaderTag(m[1].trim());
    let bodyStart = m.index! + m[0].length;
    if (src[bodyStart] === "\n") bodyStart++;
    const bodyEnd = i + 1 < matches.length ? matches[i + 1].index! : src.length;
    const rawBody = src.slice(bodyStart, bodyEnd).replace(/\n+$/, "");
    if (kind === "code" && looksLikeCommentedMarkdownCell(rawBody)) {
      kind = "markdown";
    }
    let source = rawBody;
    let venv = "";
    if (kind === "markdown") {
      source = uncommentMarkdownBlock(rawBody);
    } else if (kind === "media") {
      source = extractMediaPathFromBlock(rawBody);
    } else if (kind === "deps") {
      const remaining: string[] = [];
      for (const line of rawBody.split("\n")) {
        const vMatch = line.match(/^\s*#\s*@venv:\s*(.+)$/);
        if (vMatch) {
          venv = vMatch[1].trim();
        } else {
          remaining.push(line.replace(/^\s*#\s?/, ""));
        }
      }
      source = remaining.join("\n").trim();
    }
    out.push({ kind, title, source, venv });
  }
  return out.length ? out : [{ kind: "code", title: "", source: "" }];
}

export function serializeCells(cells: CellState[]): string {
  return (
    cells
      .map((c) => {
        const t = c.title.trim();
        if (c.kind === "markdown") {
          const header = t ? `# %% [markdown] ${t}` : "# %% [markdown]";
          const rawMd = c.view.state.doc.toString().replace(/\n+$/, "");
          const commented = rawMd
            ? rawMd
                .split("\n")
                .map((line) => (line.length > 0 ? `# ${line}` : "#"))
                .join("\n")
            : "#";
          return `${header}\n${commented}\n`;
        }
        if (c.kind === "media") {
          const header = t ? `# %% [media] ${t}` : "# %% [media]";
          const p = c.mediaPath.trim();
          return `${header}\n# @media: ${p}\n`;
        }
        if (c.kind === "deps") {
          const header = t ? `# %% [deps] ${t}` : "# %% [deps]";
          const venvLine = c.venvPath ? `# @venv: ${c.venvPath}\n` : "";
          const rawDeps = c.view.state.doc.toString().replace(/\n+$/, "");
          const commented = rawDeps
            ? rawDeps
                .split("\n")
                .map((line) => (line.length > 0 ? `# ${line}` : "#"))
                .join("\n")
            : "";
          return `${header}\n${venvLine}${commented}\n`;
        }
        const header = t ? `# %% ${t}` : "# %%";
        const body = c.view.state.doc.toString().replace(/\n+$/, "");
        return `${header}\n${body}\n`;
      })
      .join("\n")
      .replace(/\n+$/, "") + "\n"
  );
}
