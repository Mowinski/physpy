import { describe, expect, it } from "vitest";
import {
  ensureProjectFileExtension,
  getProjectDisplayName,
  isProjectFilePath,
  parseProjectFile,
  PROJECT_FILE_VERSION,
  serializeProjectFile,
} from "../src/projectFile";

describe("projectFile", () => {
  it("detects and normalizes .physpy-proj extensions", () => {
    expect(isProjectFilePath("/tmp/lab1.physpy-proj")).toBe(true);
    expect(isProjectFilePath("/tmp/lab1.PHYSPY-PROJ")).toBe(true);
    expect(isProjectFilePath("/tmp/lab1.ppy")).toBe(false);

    expect(ensureProjectFileExtension("/tmp/lab1")).toBe("/tmp/lab1.physpy-proj");
    expect(ensureProjectFileExtension("/tmp/lab1.physpy-proj")).toBe("/tmp/lab1.physpy-proj");
    expect(getProjectDisplayName("/tmp/optika.physpy-proj")).toBe("optika");
    expect(getProjectDisplayName("/tmp/optika.physpy-proj", { version: 1, name: "Optyka Lab 59", roots: [], tabs: [] })).toBe("Optyka Lab 59");
  });

  it("round-trips workspace roots, excluded paths, pythonPath, constants, and tabs", () => {
    const serialized = serializeProjectFile({
      name: "Ćwiczenie 59",
      roots: [
        { path: "/Users/kamil/lab59", kind: "folder" },
        { path: "/Users/kamil/lab59", kind: "folder" },
        { path: "/Users/kamil/Drive/report.tex", kind: "file", name: "Sprawozdanie" },
      ],
      excludedPaths: ["/Users/kamil/lab59/tmp.log", "/Users/kamil/lab59/tmp.log"],
      pythonPath: "/Users/kamil/lab59/.venv/bin/python3",
      constants: { g: 9.812, c: 299792458, invalid: Number.NaN },
      tabs: ["/Users/kamil/lab59/calc.ppy", "/Users/kamil/Drive/report.tex", "/Users/kamil/lab59/calc.ppy"],
      activeTabPath: "/Users/kamil/Drive/report.tex",
    });

    const parsed = parseProjectFile(serialized);
    expect(parsed.version).toBe(PROJECT_FILE_VERSION);
    expect(parsed.name).toBe("Ćwiczenie 59");
    expect(parsed.roots).toEqual([
      { path: "/Users/kamil/lab59", kind: "folder" },
      { path: "/Users/kamil/Drive/report.tex", kind: "file", name: "Sprawozdanie" },
    ]);
    expect(parsed.excludedPaths).toEqual(["/Users/kamil/lab59/tmp.log"]);
    expect(parsed.pythonPath).toBe("/Users/kamil/lab59/.venv/bin/python3");
    expect(parsed.constants).toEqual({ g: 9.812, c: 299792458 });
    expect(parsed.tabs).toEqual(["/Users/kamil/lab59/calc.ppy", "/Users/kamil/Drive/report.tex"]);
    expect(parsed.activeTabPath).toBe("/Users/kamil/Drive/report.tex");
  });

  it("rejects invalid JSON or non-object project files", () => {
    expect(() => parseProjectFile("{not valid")).toThrow();
    expect(() => parseProjectFile("[]")).toThrow();
  });
});
