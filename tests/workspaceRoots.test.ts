import { describe, expect, it } from "vitest";
import {
  addExcludedPath,
  addWorkspaceRoot,
  getPrimaryRootDir,
  getWorkspaceRootDisplayName,
  isPathExcluded,
  normalizeExcludedPaths,
  normalizeWorkspaceRoots,
  removeExcludedPath,
  removeWorkspaceRoot,
  renameWorkspaceRoot,
  resolveRelativeCopyBase,
  type WorkspaceRoot,
} from "../src/workspaceRoots";
import { toRelativePath } from "../src/pathUtils";

describe("workspaceRoots helpers", () => {
  it("deduplicates and normalizes workspace roots", () => {
    const roots = normalizeWorkspaceRoots([
      { path: "/Users/kamil/projA/", kind: "folder" },
      { path: "/Users/kamil/projA", kind: "folder" },
      { path: "/Users/kamil/data.csv", kind: "file", name: "  Raw CSV  " },
      { path: "   ", kind: "folder" },
    ]);

    expect(roots).toEqual([
      { path: "/Users/kamil/projA/", kind: "folder" },
      { path: "/Users/kamil/data.csv", kind: "file", name: "Raw CSV" },
    ]);
  });

  it("adds, renames, and removes roots without touching other entries", () => {
    let roots: WorkspaceRoot[] = [{ path: "/projA", kind: "folder" }];

    const dup = addWorkspaceRoot(roots, { path: "/projA/", kind: "folder" });
    expect(dup.added).toBe(false);

    const addedFolder = addWorkspaceRoot(roots, { path: "/projB", kind: "folder" });
    expect(addedFolder.added).toBe(true);
    roots = addedFolder.roots;

    const addedFile = addWorkspaceRoot(roots, { path: "/gdrive/report.tex", kind: "file" });
    expect(addedFile.added).toBe(true);
    roots = addedFile.roots;

    roots = renameWorkspaceRoot(roots, "/gdrive/report.tex", "Sprawozdanie", "file");
    expect(getWorkspaceRootDisplayName(roots[2])).toBe("Sprawozdanie");
    expect(getPrimaryRootDir(roots)).toBe("/projA");

    roots = renameWorkspaceRoot(roots, "/gdrive/report.tex", "", "file");
    expect(getWorkspaceRootDisplayName(roots[2])).toBe("report.tex");

    roots = removeWorkspaceRoot(roots, "/projA", "folder");
    expect(roots).toEqual([
      { path: "/projB", kind: "folder" },
      { path: "/gdrive/report.tex", kind: "file" },
    ]);
    expect(getPrimaryRootDir(roots)).toBe("/projB");
  });

  it("computes Copy Path -> Relative against active document directory first", () => {
    const roots: WorkspaceRoot[] = [
      { path: "/Users/kamil/projA", kind: "folder" },
      { path: "/Users/kamil/GoogleDrive/figures", kind: "folder" },
      { path: "/Users/kamil/raw/data.csv", kind: "file" },
    ];

    // Active doc is /Users/kamil/projA/chapters/main.tex
    const base = resolveRelativeCopyBase(
      "/Users/kamil/projA/chapters/main.tex",
      "/Users/kamil/GoogleDrive/figures/plot.png",
      roots,
    );
    expect(base).toBe("/Users/kamil/projA/chapters");
    expect(toRelativePath(base!, "/Users/kamil/GoogleDrive/figures/plot.png")).toBe(
      "../../GoogleDrive/figures/plot.png",
    );
  });

  it("falls back to owning root folder when no active document has a path", () => {
    const roots: WorkspaceRoot[] = [
      { path: "/Users/kamil/projA", kind: "folder" },
      { path: "/Users/kamil/projB", kind: "folder" },
    ];

    const base = resolveRelativeCopyBase(null, "/Users/kamil/projB/sub/data.csv", roots);
    expect(base).toBe("/Users/kamil/projB");
    expect(toRelativePath(base!, "/Users/kamil/projB/sub/data.csv")).toBe("sub/data.csv");
  });

  it("manages excluded workspace paths with deduplication", () => {
    let excluded = normalizeExcludedPaths(["/projA/notes.txt/", "/projA/notes.txt", ""]);
    expect(excluded).toEqual(["/projA/notes.txt/"]);
    expect(isPathExcluded(excluded, "/projA/notes.txt")).toBe(true);

    excluded = addExcludedPath(excluded, "/projA/secret");
    expect(excluded).toEqual(["/projA/notes.txt/", "/projA/secret"]);

    excluded = removeExcludedPath(excluded, "/projA/notes.txt");
    expect(excluded).toEqual(["/projA/secret"]);
    expect(isPathExcluded(excluded, "/projA/notes.txt")).toBe(false);
  });
});
