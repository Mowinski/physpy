import { describe, expect, it } from "vitest";
import {
  buildPpyContextContent,
  collectWorkspaceTextFiles,
  computeLineDiffSummary,
  formatAttachedFileLabel,
  formatCellNumberRanges,
  isAttachableTextPath,
  isPpyPath,
  parsePpyCellsForContext,
  resolveAttachedFileTarget,
  splitAiChatSegments,
} from "../src/aiChatContext";

describe("aiChatContext", () => {
  it("identifies attachable text file extensions", () => {
    expect(isAttachableTextPath("notes/report.tex")).toBe(true);
    expect(isAttachableTextPath("data/measurements.csv")).toBe(true);
    expect(isAttachableTextPath("lab1.ppy")).toBe(true);
    expect(isAttachableTextPath("README.md")).toBe(true);
    expect(isAttachableTextPath("diagram.png")).toBe(false);
    expect(isAttachableTextPath("paper.pdf")).toBe(false);
  });

  it("splits markdown and physpy-edit blocks cleanly", () => {
    const reply = [
      "Here is the updated script:",
      "",
      '```physpy-edit path="scripts/calc.py"',
      "x = 42",
      "print(x)",
      "```",
      "",
      "Let me know if you want more changes.",
    ].join("\n");

    const segs = splitAiChatSegments(reply);
    expect(segs).toHaveLength(3);
    expect(segs[0]).toEqual({ kind: "markdown", text: "Here is the updated script:\n\n" });
    expect(segs[1]).toEqual({
      kind: "edit",
      edit: {
        id: "edit_0",
        path: "scripts/calc.py",
        content: "x = 42\nprint(x)\n",
      },
    });
    expect(segs[2]).toEqual({ kind: "markdown", text: "\n\nLet me know if you want more changes." });
  });

  it("computes line diff summary accurately", () => {
    expect(computeLineDiffSummary("a\nb\nc", "a\nb\nc")).toEqual({
      added: 0,
      removed: 0,
      changed: false,
    });
    expect(computeLineDiffSummary("a\nb\nc", "a\nx\ny\nc")).toEqual({
      added: 2,
      removed: 1,
      changed: true,
    });
  });

  it("resolves attached file targets safely and rejects unattached files", () => {
    const attached = [
      { key: "/ws/src/a.py", path: "/ws/src/a.py", displayPath: "src/a.py" },
      { key: "/ws/docs/report.tex", path: "/ws/docs/report.tex", displayPath: "docs/report.tex" },
      { key: "tab:3", path: null, displayPath: "Untitled-3.ppy" },
    ];

    expect(resolveAttachedFileTarget("src/a.py", attached)?.key).toBe("/ws/src/a.py");
    expect(resolveAttachedFileTarget("report.tex", attached)?.key).toBe("/ws/docs/report.tex");
    expect(resolveAttachedFileTarget("Untitled-3.ppy", attached)?.key).toBe("tab:3");
    expect(resolveAttachedFileTarget("/etc/passwd", attached)).toBeNull();
    expect(resolveAttachedFileTarget("unattached.py", attached)).toBeNull();
  });

  it("collects workspace text files while skipping ignored dirs and binaries", async () => {
    const fsMap: Record<string, { name: string; path: string; is_dir: boolean }[]> = {
      "/ws": [
        { name: ".git", path: "/ws/.git", is_dir: true },
        { name: "node_modules", path: "/ws/node_modules", is_dir: true },
        { name: "src", path: "/ws/src", is_dir: true },
        { name: "report.tex", path: "/ws/report.tex", is_dir: false },
        { name: "plot.png", path: "/ws/plot.png", is_dir: false },
      ],
      "/ws/src": [{ name: "helper.py", path: "/ws/src/helper.py", is_dir: false }],
    };

    const files = await collectWorkspaceTextFiles("/ws", async (dir) => fsMap[dir] ?? []);
    expect(files.map((f) => f.path)).toEqual(["/ws/src/helper.py", "/ws/report.tex"]);
  });

  it("respects shouldExclude and fileFilter when collecting workspace text files", async () => {
    const fsMap: Record<string, { name: string; path: string; is_dir: boolean }[]> = {
      "/ws": [
        { name: "hidden_dir", path: "/ws/hidden_dir", is_dir: true },
        { name: "main.tex", path: "/ws/main.tex", is_dir: false },
        { name: "main.run.xml", path: "/ws/main.run.xml", is_dir: false },
        { name: "secret.tex", path: "/ws/secret.tex", is_dir: false },
      ],
      "/ws/hidden_dir": [{ name: "notes.tex", path: "/ws/hidden_dir/notes.tex", is_dir: false }],
    };

    const excluded = new Set(["/ws/hidden_dir", "/ws/secret.tex"]);
    const files = await collectWorkspaceTextFiles("/ws", async (dir) => fsMap[dir] ?? [], {
      shouldExclude: (p) => excluded.has(p),
      fileFilter: (name) => name.endsWith(".tex"),
    });
    expect(files.map((f) => f.path)).toEqual(["/ws/main.tex"]);
  });

  it("detects .ppy paths and parses notebook cells with previews", () => {
    expect(isPpyPath("lab1.ppy")).toBe(true);
    expect(isPpyPath("SUB/EXP.PPY")).toBe(true);
    expect(isPpyPath("helper.py")).toBe(false);
    expect(isPpyPath(null)).toBe(false);

    const src = [
      "# %% [markdown] Wstęp",
      "# # Pomiar przyspieszenia",
      "",
      "# %% Dane",
      "export g = 9.81 [m/s^2]",
      "h = 5 [m]",
      "",
      "# %%",
      "v = (2 * g * h)^0.5",
      "",
    ].join("\n");

    const cells = parsePpyCellsForContext(src);
    expect(cells).toHaveLength(3);
    expect(cells[0]).toMatchObject({ index: 0, number: 1, kind: "markdown", title: "Wstęp", preview: "# Pomiar przyspieszenia" });
    expect(cells[1]).toMatchObject({ index: 1, number: 2, kind: "code", title: "Dane", preview: "export g = 9.81 [m/s^2]" });
    expect(cells[2]).toMatchObject({ index: 2, number: 3, kind: "code", title: "", preview: "v = (2 * g * h)^0.5" });
  });

  it("formats compact cell ranges and attachment labels", () => {
    expect(formatCellNumberRanges([1, 2, 3, 5, 7, 8])).toBe("1-3, 5, 7-8");
    expect(formatCellNumberRanges([3, 1, 3])).toBe("1, 3");
    expect(formatAttachedFileLabel("lab.ppy", undefined, 4)).toBe("lab.ppy");
    expect(formatAttachedFileLabel("lab.ppy", [0, 1, 2, 3], 4)).toBe("lab.ppy");
    expect(formatAttachedFileLabel("lab.ppy", [2], 4)).toBe("lab.ppy (cell 3)");
    expect(formatAttachedFileLabel("lab.ppy", [0, 1, 3], 4)).toBe("lab.ppy (cells 1-2, 4)");
    expect(formatAttachedFileLabel("lab.ppy", [], 4)).toBe("lab.ppy (0 cells)");
  });

  it("builds full .ppy content by default and partial excerpts when specific cells are selected", () => {
    const src = [
      "# %% Pomiary",
      "x = 1 [m]",
      "",
      "# %% [markdown] Opis",
      "# Krótki opis",
      "",
      "# %% Wyniki",
      "y = 2 * x",
      "",
    ].join("\n");

    // Default (undefined): full raw file
    const fullDefault = buildPpyContextContent(src, undefined);
    expect(fullDefault.isPartial).toBe(false);
    expect(fullDefault.content).toBe(src);
    expect(fullDefault.selectedNumbers).toEqual([1, 2, 3]);

    // All cells selected: full raw file
    const fullAll = buildPpyContextContent(src, [0, 1, 2]);
    expect(fullAll.isPartial).toBe(false);
    expect(fullAll.content).toBe(src);

    // Subset: cells 1 and 3 only
    const partial = buildPpyContextContent(src, [0, 2]);
    expect(partial.isPartial).toBe(true);
    expect(partial.selectedNumbers).toEqual([1, 3]);
    expect(partial.totalCount).toBe(3);
    expect(partial.content).toContain("cells 1, 3 of 3");
    expect(partial.content).toContain("# %% [Cell 1] Pomiary\nx = 1 [m]");
    expect(partial.content).toContain("# %% [Cell 3] Wyniki\ny = 2 * x");
    expect(partial.content).not.toContain("Krótki opis");

    // Empty selection
    const empty = buildPpyContextContent(src, []);
    expect(empty.isPartial).toBe(true);
    expect(empty.selectedNumbers).toEqual([]);
    expect(empty.content).toBe("");
  });
});
