import type { SynctexForwardResult } from "./backend";

/**
 * Normalize a file path for cross-platform equality comparison.
 */
export function normalizePathForCompare(filePath: string): string {
  const slashed = filePath.trim().replace(/\\/g, "/").replace(/\/\.\//g, "/");
  if (slashed.length > 1 && !/^[A-Za-z]:\/$/.test(slashed)) {
    return slashed.replace(/\/+$/, "");
  }
  return slashed;
}

/**
 * Return true if two file paths refer to the same location after normalization.
 */
export function pathsMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  return normalizePathForCompare(a) === normalizePathForCompare(b);
}

export interface PdfClickTarget {
  page: number;
  x: number;
  y: number;
  wrap: HTMLElement;
}

/**
 * Convert a mouse event inside a rendered PDF scroll container into 1-based page
 * number and SyncTeX coordinates (72 dpi big points from top-left of the page).
 */
export function extractPdfClickCoordinates(
  event: MouseEvent,
  wrapSelector: string,
  scale: number,
): PdfClickTarget | null {
  const target = event.target as HTMLElement | null;
  if (!target) return null;
  const wrap = target.closest<HTMLElement>(wrapSelector);
  if (!wrap) return null;

  const page = Number(wrap.dataset.page);
  if (!Number.isFinite(page) || page < 1) return null;

  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const rect = wrap.getBoundingClientRect();
  const x = Math.max(0, (event.clientX - rect.left) / safeScale);
  const y = Math.max(0, (event.clientY - rect.top) / safeScale);
  return { page: Math.floor(page), x, y, wrap };
}

/**
 * Scroll a PDF container to a SyncTeX forward-search target and show a transient
 * highlight box on the target page.
 */
export function scrollToAndHighlightSynctexTarget(
  scrollEl: HTMLElement,
  wrapSelector: string,
  target: SynctexForwardResult,
  scale: number,
): boolean {
  const wraps = scrollEl.querySelectorAll<HTMLElement>(wrapSelector);
  const wrap = wraps[target.page - 1];
  if (!wrap) return false;

  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const cssX = target.x * safeScale;
  const cssY = target.y * safeScale;

  const desiredTop = Math.max(
    0,
    wrap.offsetTop + cssY - scrollEl.clientHeight * 0.35,
  );
  scrollEl.scrollTop = desiredTop;

  for (const prev of scrollEl.querySelectorAll(".synctex-pdf-highlight")) {
    prev.remove();
  }

  const box = document.createElement("div");
  box.className = "synctex-pdf-highlight";
  if (target.width > 0 && target.height > 0) {
    box.style.left = `${Math.max(0, target.h * safeScale - 3)}px`;
    box.style.top = `${Math.max(0, (target.v - target.height) * safeScale - 3)}px`;
    box.style.width = `${Math.max(16, target.width * safeScale + 6)}px`;
    box.style.height = `${Math.max(14, target.height * safeScale + 6)}px`;
  } else {
    box.style.left = `${Math.max(0, cssX - 18)}px`;
    box.style.top = `${Math.max(0, cssY - 10)}px`;
    box.style.width = "36px";
    box.style.height = "20px";
  }

  wrap.append(box);
  window.setTimeout(() => {
    box.remove();
  }, 1800);

  return true;
}
