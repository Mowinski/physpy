import { describe, expect, it } from "vitest";
import {
  formatWarningLocationLabel,
  WARNING_CELL_TITLE_MAX_CHARS,
} from "../src/warningUtils";

describe("formatWarningLocationLabel", () => {
  it("uses user-defined cell title when provided", () => {
    expect(formatWarningLocationLabel(11, 5, "Cell 6")).toEqual({
      text: "Cell 6:5",
      title: "Jump to Cell 6, line 5",
    });
  });

  it("trims whitespace around cell title and falls back when empty", () => {
    expect(formatWarningLocationLabel(14, 1, "  Kinematics  ")).toEqual({
      text: "Kinematics:1",
      title: "Jump to Kinematics, line 1",
    });
    expect(formatWarningLocationLabel(14, 1, "   ")).toEqual({
      text: "Cell 14:1",
      title: "Jump to Cell 14, line 1",
    });
    expect(formatWarningLocationLabel(14, 1, undefined)).toEqual({
      text: "Cell 14:1",
      title: "Jump to Cell 14, line 1",
    });
  });

  it("does not truncate titles up to 40 characters", () => {
    const exact40 = "a".repeat(WARNING_CELL_TITLE_MAX_CHARS);
    expect(formatWarningLocationLabel(3, 2, exact40)).toEqual({
      text: `${exact40}:2`,
      title: `Jump to ${exact40}, line 2`,
    });
  });

  it("truncates titles longer than 40 characters with ellipsis and preserves full title in tooltip", () => {
    const longTitle = "Obliczenia energii kinetycznej i potencjalnej układu";
    const result = formatWarningLocationLabel(2, 10, longTitle);
    expect(result.text).toBe("Obliczenia energii kinetycznej i potencj...:10");
    expect(result.title).toBe(`Jump to ${longTitle}, line 10`);
  });

  it("avoids trailing space before ellipsis when truncating at a word boundary", () => {
    const titleWithSpaceAt40 = "123456789012345678901234567890123456789 extra";
    const result = formatWarningLocationLabel(1, 3, titleWithSpaceAt40);
    expect(result.text).toBe("123456789012345678901234567890123456789...:3");
  });
});
