import { describe, expect, it } from "vitest";
import { getBasename, getParentDir, remapPathPrefix, toRelativePath } from "../src/pathUtils";

describe("toRelativePath", () => {
  it("computes relative path for a file inside the base directory", () => {
    expect(
      toRelativePath("/Users/kamil/Projects/physpy", "/Users/kamil/Projects/physpy/examples/demo.ppy"),
    ).toBe("examples/demo.ppy");
  });

  it("handles trailing slashes on rootDir", () => {
    expect(
      toRelativePath("/Users/kamil/Projects/physpy/", "/Users/kamil/Projects/physpy/main.tex"),
    ).toBe("main.tex");
  });

  it("returns '.' when target equals rootDir", () => {
    expect(toRelativePath("/Users/kamil/Projects/physpy", "/Users/kamil/Projects/physpy")).toBe(".");
  });

  it("uses '..' when target is outside rootDir on the same drive", () => {
    expect(
      toRelativePath("/Users/kamil/Projects/physpy", "/Users/kamil/Projects/other/notes.md"),
    ).toBe("../other/notes.md");
  });

  it("normalizes Windows backslashes and keeps different drives absolute", () => {
    expect(toRelativePath("C:\\work\\proj", "C:\\work\\proj\\src\\main.py")).toBe("src/main.py");
    expect(toRelativePath("C:\\work\\proj", "D:\\data\\file.csv")).toBe("D:\\data\\file.csv");
  });
});

describe("getParentDir & getBasename", () => {
  it("extracts parent directory and basename for POSIX and Windows paths", () => {
    expect(getParentDir("/Users/kamil/proj/demo.ppy")).toBe("/Users/kamil/proj");
    expect(getBasename("/Users/kamil/proj/demo.ppy")).toBe("demo.ppy");
    expect(getParentDir("C:\\work\\proj\\demo.ppy")).toBe("C:\\work\\proj");
    expect(getBasename("C:\\work\\proj\\demo.ppy")).toBe("demo.ppy");
    expect(getParentDir("/Users/kamil/proj/")).toBe("/Users/kamil");
    expect(getBasename("/Users/kamil/proj/")).toBe("proj");
  });
});

describe("remapPathPrefix", () => {
  it("remaps exact file path", () => {
    expect(
      remapPathPrefix("/ws/a.ppy", "/ws/a.ppy", "/ws/sub/a.ppy", false),
    ).toBe("/ws/sub/a.ppy");
  });

  it("remaps nested files when a directory is moved", () => {
    expect(
      remapPathPrefix("/ws/old/sub/file.ppy", "/ws/old", "/ws/new/old", true),
    ).toBe("/ws/new/old/sub/file.ppy");
    expect(
      remapPathPrefix("C:\\ws\\old\\file.ppy", "C:\\ws\\old", "C:\\ws\\new", true),
    ).toBe("C:\\ws\\new\\file.ppy");
  });

  it("does not remap unrelated paths with similar prefix", () => {
    expect(
      remapPathPrefix("/ws/old_other/file.ppy", "/ws/old", "/ws/new", true),
    ).toBe("/ws/old_other/file.ppy");
  });
});
