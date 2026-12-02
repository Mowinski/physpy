import { describe, expect, it } from "vitest";
import {
  collectWorkspaceTextFiles,
  computeLineDiffSummary,
  isAttachableTextPath,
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
});
