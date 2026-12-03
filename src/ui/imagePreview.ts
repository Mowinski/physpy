import * as backend from "../backend";

export interface ImagePreviewDeps {
  imageViewEl: HTMLDivElement;
  getRootDir: () => string | null;
  mimeForPath: (filePath: string) => string;
  toWorkspaceRelativeIfPossible: (absPath: string) => string;
  setStatus: (text: string) => void;
}

export interface ImagePreviewController {
  load: (filePath: string | null) => Promise<void>;
}

export function createImagePreviewController(
  deps: ImagePreviewDeps,
): ImagePreviewController {
  let currentImagePreviewBlobUrl: string | null = null;
  let imagePreviewScale = 1;
  let imagePreviewTx = 0;
  let imagePreviewTy = 0;
  let imagePreviewBg: "checker" | "white" | "dark" = "checker";

  async function load(filePath: string | null): Promise<void> {
    const { imageViewEl } = deps;
    imageViewEl.innerHTML = "";
    if (currentImagePreviewBlobUrl) {
      URL.revokeObjectURL(currentImagePreviewBlobUrl);
      currentImagePreviewBlobUrl = null;
    }
    if (!filePath || !backend.inTauri) return;

    const fileName = filePath.split(/[\\/]/).pop() ?? filePath;

    const toolbar = document.createElement("div");
    toolbar.className = "image-view-toolbar";

    const titleEl = document.createElement("span");
    titleEl.className = "image-view-title";
    titleEl.textContent = `🖼 ${fileName}`;

    const metaEl = document.createElement("span");
    metaEl.className = "image-view-meta";
    metaEl.textContent = "Loading…";

    const spacer = document.createElement("div");
    spacer.className = "csv-toolbar-spacer";

    const btnZoomOut = document.createElement("button");
    btnZoomOut.type = "button";
    btnZoomOut.className = "latex-small-btn";
    btnZoomOut.textContent = "−";
    btnZoomOut.title = "Zoom out";

    const btnZoomReset = document.createElement("button");
    btnZoomReset.type = "button";
    btnZoomReset.className = "latex-small-btn";
    btnZoomReset.textContent = "100% / Fit";
    btnZoomReset.title = "Reset zoom and pan";

    const btnZoomIn = document.createElement("button");
    btnZoomIn.type = "button";
    btnZoomIn.className = "latex-small-btn";
    btnZoomIn.textContent = "+";
    btnZoomIn.title = "Zoom in";

    const btnBg = document.createElement("button");
    btnBg.type = "button";
    btnBg.className = "latex-small-btn";
    btnBg.textContent = `Bg: ${imagePreviewBg}`;
    btnBg.title = "Cycle image background (checkerboard / white / dark)";

    const btnCopyLatex = document.createElement("button");
    btnCopyLatex.type = "button";
    btnCopyLatex.className = "latex-small-btn";
    btnCopyLatex.textContent = "📋 \\includegraphics";
    btnCopyLatex.title = "Copy LaTeX \\includegraphics snippet for this image";

    const btnReload = document.createElement("button");
    btnReload.type = "button";
    btnReload.className = "latex-small-btn";
    btnReload.textContent = "↻ Reload";
    btnReload.title = "Reload image from disk";

    toolbar.append(
      titleEl,
      metaEl,
      spacer,
      btnZoomOut,
      btnZoomReset,
      btnZoomIn,
      btnBg,
      btnCopyLatex,
      btnReload,
    );

    const stage = document.createElement("div");
    stage.className = "image-view-stage";

    const canvas = document.createElement("div");
    canvas.className = "image-view-canvas";

    const img = document.createElement("img");
    img.className = `image-view-img bg-${imagePreviewBg}`;
    img.alt = fileName;
    img.draggable = false;

    canvas.append(img);
    stage.append(canvas);
    imageViewEl.append(toolbar, stage);

    imagePreviewScale = 1;
    imagePreviewTx = 0;
    imagePreviewTy = 0;

    const applyTransform = () => {
      canvas.style.transform = `translate(${imagePreviewTx}px, ${imagePreviewTy}px) scale(${imagePreviewScale})`;
      btnZoomReset.textContent = `${Math.round(imagePreviewScale * 100)}%`;
    };

    btnZoomOut.addEventListener("click", () => {
      imagePreviewScale = Math.max(0.2, Math.round((imagePreviewScale / 1.2) * 100) / 100);
      applyTransform();
    });

    btnZoomIn.addEventListener("click", () => {
      imagePreviewScale = Math.min(16, Math.round(imagePreviewScale * 1.2 * 100) / 100);
      applyTransform();
    });

    btnZoomReset.addEventListener("click", () => {
      imagePreviewScale = 1;
      imagePreviewTx = 0;
      imagePreviewTy = 0;
      applyTransform();
    });

    btnBg.addEventListener("click", () => {
      imagePreviewBg =
        imagePreviewBg === "checker"
          ? "white"
          : imagePreviewBg === "white"
            ? "dark"
            : "checker";
      img.className = `image-view-img bg-${imagePreviewBg}`;
      btnBg.textContent = `Bg: ${imagePreviewBg}`;
    });

    btnCopyLatex.addEventListener("click", async () => {
      const rel = deps.toWorkspaceRelativeIfPossible(filePath);
      const snippet = `\\includegraphics[width=0.8\\textwidth]{${rel}}`;
      try {
        await navigator.clipboard.writeText(snippet);
        deps.setStatus(`Copied ${snippet}`);
      } catch {
        // ignore clipboard errors
      }
    });

    btnReload.addEventListener("click", () => {
      void load(filePath);
    });

    stage.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const nextScale = Math.max(0.2, Math.min(16, imagePreviewScale * factor));
        const rect = stage.getBoundingClientRect();
        const cx = e.clientX - (rect.left + rect.width / 2);
        const cy = e.clientY - (rect.top + rect.height / 2);
        const ratio = nextScale / imagePreviewScale;
        imagePreviewTx = cx - (cx - imagePreviewTx) * ratio;
        imagePreviewTy = cy - (cy - imagePreviewTy) * ratio;
        imagePreviewScale = nextScale;
        applyTransform();
      },
      { passive: false },
    );

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origTx = 0;
    let origTy = 0;

    stage.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      origTx = imagePreviewTx;
      origTy = imagePreviewTy;
    });

    window.addEventListener("mousemove", (e) => {
      if (!dragging || imageViewEl.hidden) return;
      imagePreviewTx = origTx + (e.clientX - startX);
      imagePreviewTy = origTy + (e.clientY - startY);
      applyTransform();
    });

    window.addEventListener("mouseup", () => {
      dragging = false;
    });

    try {
      const bytes = await backend.readBinaryFile(filePath, deps.getRootDir());
      const sizeKb = (bytes.length / 1024).toFixed(1);
      const blob = new Blob([new Uint8Array(bytes)], { type: deps.mimeForPath(filePath) });
      const url = URL.createObjectURL(blob);
      currentImagePreviewBlobUrl = url;
      img.addEventListener("load", () => {
        metaEl.textContent = `${img.naturalWidth} × ${img.naturalHeight} px · ${sizeKb} KB · Wheel to zoom · Drag to pan`;
      });
      img.src = url;
    } catch (err) {
      metaEl.textContent = `Failed to load image: ${String(err)}`;
    }
  }

  return { load };
}
