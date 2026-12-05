import {
  callCloudAiAssist,
  getCurrentCloudUser,
  type CloudAiAssistResult,
} from "./firebaseCloud";

export interface DiffLine {
  kind: "equal" | "remove" | "add";
  text: string;
}

/**
 * Computes a line-by-line diff between `before` and `after` using LCS.
 * Falls back to a simple block diff when the line matrix is very large.
 */
export function computeLineDiff(before: string, after: string): DiffLine[] {
  const normBefore = before.replace(/\r\n/g, "\n");
  const normAfter = after.replace(/\r\n/g, "\n");
  if (normBefore === normAfter) {
    return normBefore.split("\n").map((text) => ({ kind: "equal", text }));
  }

  const a = normBefore.split("\n");
  const b = normAfter.split("\n");
  const m = a.length;
  const n = b.length;

  if (m * n > 200_000) {
    return [
      ...a.map((text) => ({ kind: "remove" as const, text })),
      ...b.map((text) => ({ kind: "add" as const, text })),
    ];
  }

  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = dp[i - 1][j] >= dp[i][j - 1] ? dp[i - 1][j] : dp[i][j - 1];
      }
    }
  }

  const result: DiffLine[] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
      result.push({ kind: "equal", text: a[i - 1] });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      result.push({ kind: "add", text: b[j - 1] });
      j--;
    } else {
      result.push({ kind: "remove", text: a[i - 1] });
      i--;
    }
  }

  result.reverse();
  return result;
}

/**
 * Renders a visual line-diff preview element comparing `before` and `after`.
 */
export function renderProofreadDiffElement(before: string, after: string): HTMLElement {
  const container = document.createElement("div");
  container.className = "proofread-diff-view";

  if (before.replace(/\r\n/g, "\n") === after.replace(/\r\n/g, "\n")) {
    const empty = document.createElement("div");
    empty.className = "proofread-diff-empty";
    empty.textContent = "Brak zmian — tekst jest poprawny.";
    container.append(empty);
    return container;
  }

  const lines = computeLineDiff(before, after);
  for (const line of lines) {
    const row = document.createElement("div");
    row.className = `proofread-diff-line is-${line.kind}`;

    const prefix = document.createElement("span");
    prefix.className = "proofread-diff-prefix";
    prefix.textContent = line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " ";

    const content = document.createElement("span");
    content.className = "proofread-diff-text";
    content.textContent = line.text || " ";

    row.append(prefix, content);
    container.append(row);
  }

  return container;
}

export function formatProofreadTokenSuffix(res: CloudAiAssistResult): string {
  const parts: string[] = [];
  if (typeof res.input_tokens === "number") parts.push(`↑ ${res.input_tokens} tok`);
  if (typeof res.output_tokens === "number") parts.push(`↓ ${res.output_tokens} tok`);
  return parts.length > 0 ? ` [${parts.join(" · ")}]` : "";
}

/**
 * Calls PhysPy Cloud AI (`cloudAiAssist` in `proofread` mode, Pro plan required).
 */
export async function requestCloudProofread(params: {
  text: string;
  format: "markdown" | "latex";
  extraSystemPrompt?: string;
}): Promise<CloudAiAssistResult> {
  if (!params.text.trim()) {
    throw new Error("Zaznacz tekst lub wpisz treść przed sprawdzeniem pisowni.");
  }
  if (!getCurrentCloudUser()) {
    throw new Error("Sprawdzanie pisowni i stylu (AI) wymaga zalogowania do PhysPy Cloud (plan Pro).");
  }
  return await callCloudAiAssist({
    mode: "proofread",
    format: params.format,
    prompt: "proofread",
    cellSource: params.text,
    contextBefore: "",
    exports: {},
    extraSystemPrompt: params.extraSystemPrompt,
  });
}
