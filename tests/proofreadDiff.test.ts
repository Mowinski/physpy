// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeLineDiff,
  formatProofreadTokenSuffix,
  renderProofreadDiffElement,
  requestCloudProofread,
} from "../src/proofreadDiff";
import * as firebaseCloud from "../src/firebaseCloud";

describe("proofreadDiff", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("computes equal diff when before and after match", () => {
    const diff = computeLineDiff("Line 1\nLine 2", "Line 1\nLine 2");
    expect(diff).toEqual([
      { kind: "equal", text: "Line 1" },
      { kind: "equal", text: "Line 2" },
    ]);
  });

  it("computes line additions and removals while preserving unchanged LaTeX lines", () => {
    const before = "Wstepny opis eksperymentu.\n$$E = m c^2$$\nKoniec.";
    const after = "Wstępny opis eksperymentu.\n$$E = m c^2$$\nKoniec.";
    const diff = computeLineDiff(before, after);
    expect(diff).toEqual([
      { kind: "remove", text: "Wstepny opis eksperymentu." },
      { kind: "add", text: "Wstępny opis eksperymentu." },
      { kind: "equal", text: "$$E = m c^2$$" },
      { kind: "equal", text: "Koniec." },
    ]);
  });

  it("renders empty-change notice when texts are identical", () => {
    const el = renderProofreadDiffElement("Bez zmian.", "Bez zmian.");
    expect(el.querySelector(".proofread-diff-empty")?.textContent).toContain("Brak zmian");
  });

  it("renders add and remove rows when text differs", () => {
    const el = renderProofreadDiffElement("Bledny tekst.", "Błędny tekst.");
    const removed = el.querySelectorAll(".proofread-diff-line.is-remove");
    const added = el.querySelectorAll(".proofread-diff-line.is-add");
    expect(removed).toHaveLength(1);
    expect(added).toHaveLength(1);
    expect(removed[0].textContent).toContain("Bledny tekst.");
    expect(added[0].textContent).toContain("Błędny tekst.");
  });

  it("formats token suffix cleanly", () => {
    expect(
      formatProofreadTokenSuffix({ code: "ok", input_tokens: 120, output_tokens: 45 }),
    ).toBe(" [↑ 120 tok · ↓ 45 tok]");
    expect(formatProofreadTokenSuffix({ code: "ok" })).toBe("");
  });

  it("rejects empty text and unauthenticated users in requestCloudProofread", async () => {
    await expect(
      requestCloudProofread({ text: "   ", format: "markdown" }),
    ).rejects.toThrow("Zaznacz tekst");

    vi.spyOn(firebaseCloud, "getCurrentCloudUser").mockReturnValue(null);
    await expect(
      requestCloudProofread({ text: "Tekst do korekty.", format: "latex" }),
    ).rejects.toThrow("plan Pro");
  });

  it("calls callCloudAiAssist in proofread mode for authenticated users", async () => {
    vi.spyOn(firebaseCloud, "getCurrentCloudUser").mockReturnValue({
      uid: "u1",
    } as unknown as ReturnType<typeof firebaseCloud.getCurrentCloudUser>);
    const spy = vi.spyOn(firebaseCloud, "callCloudAiAssist").mockResolvedValue({
      code: "Poprawiony tekst.",
      explanation: "Poprawiono literówkę.",
      input_tokens: 50,
      output_tokens: 20,
    });

    const res = await requestCloudProofread({
      text: "Poprawiony tekts.",
      format: "latex",
      extraSystemPrompt: "Styl naukowy",
    });

    expect(spy).toHaveBeenCalledWith({
      mode: "proofread",
      format: "latex",
      prompt: "proofread",
      cellSource: "Poprawiony tekts.",
      contextBefore: "",
      exports: {},
      extraSystemPrompt: "Styl naukowy",
    });
    expect(res.code).toBe("Poprawiony tekst.");
  });
});
