import type { EditorView } from "@codemirror/view";
import katex from "katex";
import type { CellState } from "../types";

export interface MatrixDialogDeps {
  dialog: HTMLDialogElement;
  form: HTMLFormElement;
  rowsInput: HTMLInputElement;
  colsInput: HTMLInputElement;
  varNameInput: HTMLInputElement;
  inputsGrid: HTMLDivElement;
  previewRender: HTMLDivElement;
  btnInsertMatrix: HTMLButtonElement;
  btnClose: HTMLButtonElement;
  btnCancel: HTMLButtonElement;
  getCells: () => CellState[];
  markDirty: () => void;
}

export interface MatrixDialogController {
  open: (targetView?: EditorView) => void;
}

export function createMatrixDialogController(
  deps: MatrixDialogDeps,
): MatrixDialogController {
  let matrixCurrentTargetView: EditorView | null = null;

  function getMatrixDimensions(): { rows: number; cols: number } {
    const r = Math.max(1, Math.min(8, parseInt(deps.rowsInput.value, 10) || 2));
    const c = Math.max(1, Math.min(8, parseInt(deps.colsInput.value, 10) || 2));
    return { rows: r, cols: c };
  }

  function updateMatrixPreview() {
    const { rows, cols } = getMatrixDimensions();
    const latexRows: string[] = [];

    for (let r = 0; r < rows; r++) {
      const rowVals: string[] = [];
      for (let c = 0; c < cols; c++) {
        const inp = deps.inputsGrid.querySelector<HTMLInputElement>(
          `input[data-r="${r}"][data-c="${c}"]`,
        );
        const val = inp?.value.trim() || "0";
        rowVals.push(val.replace(/j\b/g, "i").replace(/\\([a-zA-Z]+)/g, "$1"));
      }
      latexRows.push(rowVals.join(" & "));
    }

    const varName = deps.varNameInput.value.trim();
    const prefix = varName ? `${varName} = ` : "";
    const latex = `${prefix}\\begin{pmatrix}\n${latexRows.join(" \\\\[0.5em]\n")}\n\\end{pmatrix}`;

    try {
      katex.render(latex, deps.previewRender, { displayMode: true, throwOnError: false });
    } catch {
      deps.previewRender.textContent = latex;
    }
  }

  function buildMatrixInputsGrid(preserveExisting = true) {
    const { rows, cols } = getMatrixDimensions();
    const existingValues: Map<string, string> = new Map();

    if (preserveExisting) {
      const currentInputs = deps.inputsGrid.querySelectorAll<HTMLInputElement>("input");
      currentInputs.forEach((inp) => {
        const r = inp.getAttribute("data-r");
        const c = inp.getAttribute("data-c");
        if (r !== null && c !== null) {
          existingValues.set(`${r},${c}`, inp.value);
        }
      });
    }

    deps.inputsGrid.innerHTML = "";
    deps.inputsGrid.style.gridTemplateColumns = `repeat(${cols}, minmax(60px, 1fr))`;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "matrix-cell-inp";
        inp.setAttribute("data-r", String(r));
        inp.setAttribute("data-c", String(c));
        inp.placeholder = "0";
        inp.spellcheck = false;

        const prevVal = existingValues.get(`${r},${c}`);
        inp.value = prevVal !== undefined ? prevVal : r === c ? "1" : "0";

        inp.addEventListener("input", () => updateMatrixPreview());
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (r === rows - 1 && c === cols - 1) {
              submitMatrixDialog();
            } else {
              const nextC = (c + 1) % cols;
              const nextR = nextC === 0 ? r + 1 : r;
              const nextInp = deps.inputsGrid.querySelector<HTMLInputElement>(
                `input[data-r="${nextR}"][data-c="${nextC}"]`,
              );
              nextInp?.focus();
              nextInp?.select();
            }
          } else if (e.key === "ArrowRight" && inp.selectionStart === inp.value.length) {
            const nextInp = deps.inputsGrid.querySelector<HTMLInputElement>(
              `input[data-r="${r}"][data-c="${c + 1}"]`,
            );
            if (nextInp) {
              nextInp.focus();
              nextInp.select();
            }
          } else if (e.key === "ArrowLeft" && inp.selectionStart === 0) {
            const prevInp = deps.inputsGrid.querySelector<HTMLInputElement>(
              `input[data-r="${r}"][data-c="${c - 1}"]`,
            );
            if (prevInp) {
              prevInp.focus();
              prevInp.select();
            }
          } else if (e.key === "ArrowDown") {
            const downInp = deps.inputsGrid.querySelector<HTMLInputElement>(
              `input[data-r="${r + 1}"][data-c="${c}"]`,
            );
            if (downInp) {
              downInp.focus();
              downInp.select();
            }
          } else if (e.key === "ArrowUp") {
            const upInp = deps.inputsGrid.querySelector<HTMLInputElement>(
              `input[data-r="${r - 1}"][data-c="${c}"]`,
            );
            if (upInp) {
              upInp.focus();
              upInp.select();
            }
          }
        });

        deps.inputsGrid.append(inp);
      }
    }

    updateMatrixPreview();
  }

  function open(targetView?: EditorView) {
    if (targetView) {
      matrixCurrentTargetView = targetView;
    } else {
      const cells = deps.getCells();
      const focused = cells.find((c) => c.view.hasFocus);
      matrixCurrentTargetView = focused ? focused.view : (cells[0]?.view ?? null);
    }

    buildMatrixInputsGrid(false);
    deps.dialog.showModal();
    setTimeout(() => {
      const first = deps.inputsGrid.querySelector<HTMLInputElement>("input");
      first?.focus();
      first?.select();
    }, 50);
  }

  function submitMatrixDialog() {
    const { rows, cols } = getMatrixDimensions();
    const rowLines: string[] = [];

    for (let r = 0; r < rows; r++) {
      const rowVals: string[] = [];
      for (let c = 0; c < cols; c++) {
        const inp = deps.inputsGrid.querySelector<HTMLInputElement>(
          `input[data-r="${r}"][data-c="${c}"]`,
        );
        const val = inp?.value.trim() || "0";
        rowVals.push(val);
      }
      rowLines.push(rowVals.join(", "));
    }

    let code = "";
    const varName = deps.varNameInput.value.trim();
    const assign = varName ? `${varName} = ` : "";

    if (rows === 1) {
      code = `${assign}[${rowLines[0]}]`;
    } else {
      const formatted = rowLines
        .map((line, idx) => {
          const isLast = idx === rows - 1;
          return `    ${line}${isLast ? "" : " ;"}`;
        })
        .join("\n");
      code = `${assign}[\n${formatted}\n]`;
    }

    if (matrixCurrentTargetView) {
      const state = matrixCurrentTargetView.state;
      const sel = state.selection.main;
      matrixCurrentTargetView.dispatch({
        changes: { from: sel.from, to: sel.to, insert: code },
        selection: { anchor: sel.from + code.length },
      });
      matrixCurrentTargetView.focus();
    }

    deps.dialog.close();
    deps.markDirty();
  }

  deps.btnInsertMatrix.addEventListener("click", () => open());
  deps.btnClose.addEventListener("click", () => deps.dialog.close());
  deps.btnCancel.addEventListener("click", () => deps.dialog.close());
  deps.rowsInput.addEventListener("change", () => buildMatrixInputsGrid(true));
  deps.colsInput.addEventListener("change", () => buildMatrixInputsGrid(true));
  deps.varNameInput.addEventListener("input", () => updateMatrixPreview());

  document.querySelectorAll<HTMLButtonElement>(".matrix-preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = btn.getAttribute("data-r");
      const c = btn.getAttribute("data-c");
      if (r && c) {
        deps.rowsInput.value = r;
        deps.colsInput.value = c;
        buildMatrixInputsGrid(false);
      }
    });
  });

  deps.form.addEventListener("submit", (e) => {
    const submitter = e.submitter as HTMLButtonElement | null;
    if (submitter?.value === "insert") {
      e.preventDefault();
      submitMatrixDialog();
    }
  });

  return { open };
}
