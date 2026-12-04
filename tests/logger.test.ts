// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  createLogger,
  getDefaultMinLogLevel,
  shouldLog,
  type LogLevel,
} from "../src/logger";

describe("logger", () => {
  it("selects info for production builds and debug for local builds", () => {
    expect(getDefaultMinLogLevel(true)).toBe("info");
    expect(getDefaultMinLogLevel(false)).toBe("debug");
  });

  it("filters levels correctly for info (prod) and debug (local)", () => {
    const levels: LogLevel[] = ["error", "warning", "info", "debug"];
    expect(levels.filter((l) => shouldLog(l, "info"))).toEqual([
      "error",
      "warning",
      "info",
    ]);
    expect(levels.filter((l) => shouldLog(l, "debug"))).toEqual([
      "error",
      "warning",
      "info",
      "debug",
    ]);
  });

  it("omits debug entries when minLevel is info and writes all in debug mode", () => {
    const prodWrite = vi.fn();
    const prodLogger = createLogger({
      minLevel: "info",
      writer: { write: prodWrite },
    });

    prodLogger.debug("editor", "debug msg");
    prodLogger.info("editor", "info msg");
    prodLogger.warn("editor", "warn msg");
    prodLogger.error("editor", "error msg", new Error("boom"));

    expect(prodWrite).toHaveBeenCalledTimes(3);
    expect(prodWrite.mock.calls.map((c) => c[0])).toEqual(["info", "warning", "error"]);
    expect(prodWrite.mock.calls[2][3]).toContain("boom");

    const devWrite = vi.fn();
    const devLogger = createLogger({
      minLevel: "debug",
      writer: { write: devWrite },
    });

    devLogger.debug("editor", "debug msg");
    devLogger.info("editor", "info msg");
    expect(devWrite).toHaveBeenCalledTimes(2);
    expect(devWrite.mock.calls[0][0]).toBe("debug");
  });
});
