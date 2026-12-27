import { describe, expect, it } from "vitest";
import {
  collectSnapshotPaths,
  deriveSnapshotProjectId,
  formatSnapshotBytes,
  getSnapshotProjectDisplayName,
} from "../src/snapshotsHelper";

describe("snapshotsHelper", () => {
  it("derives deterministic project IDs for .physpy-proj and multi-root workspaces", () => {
    const id1 = deriveSnapshotProjectId("/Users/kamil/thesis/main.physpy-proj", []);
    const id2 = deriveSnapshotProjectId("/Users/kamil/other/main.physpy-proj", []);
    expect(id1).toMatch(/^main-[0-9a-f]{8}$/);
    expect(id2).toMatch(/^main-[0-9a-f]{8}$/);
    expect(id1).not.toBe(id2);

    const wsA = deriveSnapshotProjectId(null, [
      { path: "/tmp/folder-b", kind: "folder" },
      { path: "/tmp/folder-a", kind: "folder" },
    ]);
    const wsB = deriveSnapshotProjectId(null, [
      { path: "/tmp/folder-a", kind: "folder" },
      { path: "/tmp/folder-b", kind: "folder" },
    ]);
    expect(wsA).toBe(wsB);
    expect(wsA).toMatch(/^folder-a-[0-9a-f]{8}$/);
    expect(deriveSnapshotProjectId(null, [])).toBe("default-workspace");
  });

  it("collects unique multi-folder, project file, and external tab paths", () => {
    const paths = collectSnapshotPaths(
      [
        { path: "/work/physics", kind: "folder" },
        { path: "/work/notes", kind: "folder" },
        { path: "/work/standalone.py", kind: "file" },
      ],
      "/work/project.physpy-proj",
      [
        "/work/physics/lab1.ppy", // covered by /work/physics
        "/other/extra.tex", // outside folder roots, should be included
        "/work/standalone.py", // duplicate
      ],
    );

    expect(paths).toEqual([
      "/work/physics",
      "/work/notes",
      "/work/standalone.py",
      "/work/project.physpy-proj",
      "/other/extra.tex",
    ]);
  });

  it("formats display names and byte sizes", () => {
    expect(getSnapshotProjectDisplayName("/a/b/thesis.physpy-proj", [])).toBe("thesis");
    expect(
      getSnapshotProjectDisplayName(null, [
        { path: "/a/folder1", kind: "folder", name: "Lab 1" },
        { path: "/a/folder2", kind: "folder" },
      ]),
    ).toBe("Lab 1 (+1)");
    expect(getSnapshotProjectDisplayName(null, [])).toBe("No Workspace");

    expect(formatSnapshotBytes(512)).toBe("512 B");
    expect(formatSnapshotBytes(2048)).toBe("2.0 KB");
    expect(formatSnapshotBytes(1048576)).toBe("1.0 MB");
    expect(formatSnapshotBytes(null)).toBe("");
  });
});
