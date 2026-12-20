import { describe, expect, it } from "vitest";
import {
  collectAgentsMdCandidatePaths,
  combineSystemPrompts,
  loadAgentsMdInstructions,
} from "../src/agentsMd";

describe("collectAgentsMdCandidatePaths", () => {
  it("collects root AGENTS.md from workspaceRoots and rootDir fallback", () => {
    expect(
      collectAgentsMdCandidatePaths({
        workspaceRoots: [{ path: "/proj", kind: "folder" }],
      }),
    ).toEqual(["/proj/AGENTS.md"]);

    expect(
      collectAgentsMdCandidatePaths({
        workspaceRoots: [],
        rootDir: "/fallback",
      }),
    ).toEqual(["/fallback/AGENTS.md"]);
  });

  it("collects hierarchical AGENTS.md from root down to active file directory", () => {
    expect(
      collectAgentsMdCandidatePaths({
        workspaceRoots: [{ path: "/proj", kind: "folder" }],
        activeFilePath: "/proj/physics/optics/lens.ppy",
      }),
    ).toEqual([
      "/proj/AGENTS.md",
      "/proj/physics/AGENTS.md",
      "/proj/physics/optics/AGENTS.md",
    ]);
  });

  it("handles multiple workspace roots and standalone active file outside roots", () => {
    expect(
      collectAgentsMdCandidatePaths({
        workspaceRoots: [
          { path: "/proj-a", kind: "folder" },
          { path: "/proj-b", kind: "folder" },
        ],
        activeFilePath: "/other/dir/script.ppy",
      }),
    ).toEqual([
      "/proj-a/AGENTS.md",
      "/proj-b/AGENTS.md",
      "/other/dir/AGENTS.md",
    ]);
  });

  it("skips excluded AGENTS.md paths", () => {
    expect(
      collectAgentsMdCandidatePaths({
        workspaceRoots: [{ path: "/proj", kind: "folder" }],
        activeFilePath: "/proj/sub/note.ppy",
        excludedPaths: ["/proj/sub/AGENTS.md"],
      }),
    ).toEqual(["/proj/AGENTS.md"]);
  });
});

describe("loadAgentsMdInstructions", () => {
  it("reads existing AGENTS.md files, skips missing/empty ones, and formats relative paths", async () => {
    const files: Record<string, string> = {
      "/proj/AGENTS.md": "Use SI units everywhere.\n",
      "/proj/sub/AGENTS.md": "   ",
      "/proj/sub/deep/AGENTS.md": "Plot with matplotlib.",
    };

    const res = await loadAgentsMdInstructions({
      workspaceRoots: [{ path: "/proj", kind: "folder" }],
      activeFilePath: "/proj/sub/deep/calc.ppy",
      readFile: async (path) => {
        if (!(path in files)) throw new Error("ENOENT");
        return files[path];
      },
    });

    expect(res.files).toEqual(["/proj/AGENTS.md", "/proj/sub/deep/AGENTS.md"]);
    expect(res.text).toBe(
      "### AGENTS.md\nUse SI units everywhere.\n\n### sub/deep/AGENTS.md\nPlot with matplotlib.",
    );
  });

  it("prefers unsaved open tab content over disk content", async () => {
    const res = await loadAgentsMdInstructions({
      workspaceRoots: [{ path: "/proj", kind: "folder" }],
      readFile: async () => "Old disk instructions",
      readOpenTabContent: (path) =>
        path === "/proj/AGENTS.md" ? "Updated unsaved instructions" : null,
    });

    expect(res.text).toBe("### AGENTS.md\nUpdated unsaved instructions");
  });

  it("truncates output when exceeding maxChars", async () => {
    const res = await loadAgentsMdInstructions({
      workspaceRoots: [{ path: "/proj", kind: "folder" }],
      readFile: async () => "A".repeat(200),
      maxChars: 50,
    });

    expect(res.text.length).toBeLessThanOrEqual(50);
    expect(res.text.endsWith("\n...[truncated]")).toBe(true);
  });
});

describe("combineSystemPrompts", () => {
  it("combines AGENTS.md and user system prompt cleanly", () => {
    expect(combineSystemPrompts("### AGENTS.md\nUse SI.", "Answer in Polish.")).toBe(
      "[Project Instructions (AGENTS.md)]\n### AGENTS.md\nUse SI.\n\n[User System Prompt]\nAnswer in Polish.",
    );
    expect(combineSystemPrompts("### AGENTS.md\nUse SI.", "")).toBe(
      "[Project Instructions (AGENTS.md)]\n### AGENTS.md\nUse SI.",
    );
    expect(combineSystemPrompts("", "Answer in Polish.")).toBe("Answer in Polish.");
    expect(combineSystemPrompts("", "")).toBe("");
  });
});
