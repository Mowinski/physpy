// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  TextEditorController,
  computeProportionalScrollTop,
  isMarkdownFilePath,
} from "../src/textEditor";

describe("textEditor helpers", () => {
  it("detects markdown file paths", () => {
    expect(isMarkdownFilePath("/proj/AGENTS.md")).toBe(true);
    expect(isMarkdownFilePath("notes.MD")).toBe(true);
    expect(isMarkdownFilePath("/proj/notes.txt")).toBe(false);
    expect(isMarkdownFilePath(null)).toBe(false);
  });

  it("computes proportional scrollTop cleanly", () => {
    expect(computeProportionalScrollTop(0, 1000, 200, 2000, 400)).toBe(0);
    expect(computeProportionalScrollTop(400, 1000, 200, 2000, 400)).toBe(800);
    expect(computeProportionalScrollTop(800, 1000, 200, 2000, 400)).toBe(1600);
    expect(computeProportionalScrollTop(100, 200, 200, 1000, 400)).toBe(0);
  });
});

describe("TextEditorController", () => {
  it("renders side-by-side Markdown preview automatically for .md files and hides it for .txt", () => {
    const host = document.createElement("div");
    const ctrl = new TextEditorController({
      container: host,
      onChange: vi.fn(),
      onSave: vi.fn(),
    });

    ctrl.load("# Hello\n\nSome **bold** text and $E = mc^2$.", {
      path: "/proj/AGENTS.md",
      dirty: false,
    });

    const previewPane = host.querySelector<HTMLDivElement>(".text-editor-preview-pane")!;
    const previewContent = host.querySelector<HTMLDivElement>(".text-editor-preview-content")!;
    const toggleBtn = host.querySelector<HTMLButtonElement>(".text-editor-toggle-btn")!;

    expect(previewPane.hidden).toBe(false);
    expect(toggleBtn.hidden).toBe(false);
    expect(previewContent.innerHTML).toContain("Hello");
    expect(previewContent.innerHTML).toContain("<strong>bold</strong>");

    toggleBtn.click();
    expect(previewPane.hidden).toBe(true);

    ctrl.load("plain text", { path: "/proj/notes.txt", dirty: false });
    expect(previewPane.hidden).toBe(true);
    expect(toggleBtn.hidden).toBe(true);
  });
});
