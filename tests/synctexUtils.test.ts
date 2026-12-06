// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  extractPdfClickCoordinates,
  normalizePathForCompare,
  pathsMatch,
  scrollToAndHighlightSynctexTarget,
} from "../src/synctexUtils";

describe("synctexUtils", () => {
  it("normalizes and compares paths across separators and ./ segments", () => {
    expect(normalizePathForCompare("/a/b/./c.tex")).toBe("/a/b/c.tex");
    expect(normalizePathForCompare("C:\\proj\\./sub.tex")).toBe("C:/proj/sub.tex");
    expect(pathsMatch("/proj/./chapters/ch1.tex", "/proj/chapters/ch1.tex")).toBe(true);
    expect(pathsMatch("/proj/a.tex", "/proj/b.tex")).toBe(false);
    expect(pathsMatch(null, "/proj/a.tex")).toBe(false);
  });

  it("extracts 1-based page and 72dpi coordinates from PDF click event", () => {
    const wrap = document.createElement("div");
    wrap.className = "latex-pdf-page-wrap";
    wrap.dataset.page = "2";
    wrap.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 50,
        right: 700,
        bottom: 950,
        width: 600,
        height: 900,
        x: 100,
        y: 50,
        toJSON: () => ({}),
      }) as DOMRect;

    const canvas = document.createElement("canvas");
    wrap.append(canvas);
    document.body.append(wrap);

    const ev = new MouseEvent("click", { clientX: 250, clientY: 200, bubbles: true });
    Object.defineProperty(ev, "target", { value: canvas });

    const hit = extractPdfClickCoordinates(ev, ".latex-pdf-page-wrap", 1.5);
    expect(hit).not.toBeNull();
    expect(hit?.page).toBe(2);
    expect(hit?.x).toBeCloseTo(100, 5);
    expect(hit?.y).toBeCloseTo(100, 5);

    wrap.remove();
  });

  it("returns null when click is outside a page wrap", () => {
    const div = document.createElement("div");
    const ev = new MouseEvent("click", { clientX: 10, clientY: 10 });
    Object.defineProperty(ev, "target", { value: div });
    expect(extractPdfClickCoordinates(ev, ".latex-pdf-page-wrap", 1.0)).toBeNull();
  });

  it("scrolls to forward search target and places highlight box", () => {
    const scrollEl = document.createElement("div");
    Object.defineProperty(scrollEl, "clientHeight", { value: 400, configurable: true });

    const wrap1 = document.createElement("div");
    wrap1.className = "latex-pdf-page-wrap";
    Object.defineProperty(wrap1, "offsetTop", { value: 0, configurable: true });

    const wrap2 = document.createElement("div");
    wrap2.className = "latex-pdf-page-wrap";
    Object.defineProperty(wrap2, "offsetTop", { value: 1000, configurable: true });

    scrollEl.append(wrap1, wrap2);

    const ok = scrollToAndHighlightSynctexTarget(
      scrollEl,
      ".latex-pdf-page-wrap",
      { page: 2, x: 120, y: 200, h: 100, v: 200, width: 300, height: 12 },
      1.5,
    );
    expect(ok).toBe(true);
    // wrap2.offsetTop (1000) + y*1.5 (300) - 400*0.35 (140) = 1160
    expect(scrollEl.scrollTop).toBe(1160);
    const box = wrap2.querySelector<HTMLDivElement>(".synctex-pdf-highlight");
    expect(box).not.toBeNull();
    expect(box?.style.left).toBe("147px");
  });
});
