import * as backend from "../backend";
import { convertIpynbToPpy } from "../ipynbImport";

export interface IpynbImportModalDeps {
  dialog: HTMLDialogElement;
  form: HTMLFormElement;
  targetInput: HTMLInputElement;
  optExport: HTMLInputElement;
  optPlt: HTMLInputElement;
  statusBanner: HTMLDivElement;
  previewEl: HTMLPreElement;
  dialogError: HTMLDivElement;
  btnSave: HTMLButtonElement;
  btnBrowseTarget: HTMLButtonElement;
  requireTauri: () => boolean;
  refreshFileTree: () => Promise<void>;
  openFileByPath: (path: string) => Promise<void>;
  setStatus: (text: string) => void;
}

export interface IpynbImportModalController {
  open: (ipynbPath: string) => Promise<void>;
}

export function createIpynbImportModalController(
  deps: IpynbImportModalDeps,
): IpynbImportModalController {
  let activeIpynbRawJson = "";
  let activeIpynbConvertedPpy = "";

  function refreshIpynbPreview() {
    if (!activeIpynbRawJson) return;
    const res = convertIpynbToPpy(activeIpynbRawJson, {
      autoExport: deps.optExport.checked,
      convertPltShow: deps.optPlt.checked,
    });
    activeIpynbConvertedPpy = res.ppySource;

    if (!res.ok) {
      deps.statusBanner.className = "ipynb-status-banner is-error";
      deps.statusBanner.textContent = `✗ Import failed: ${res.error ?? "Unknown error"}`;
      deps.previewEl.textContent = "";
      deps.btnSave.disabled = true;
      return;
    }

    const details: string[] = [
      `${res.codeCellCount} code cell${res.codeCellCount === 1 ? "" : "s"}`,
    ];
    if (res.markdownCellCount > 0) {
      details.push(`${res.markdownCellCount} markdown block${res.markdownCellCount === 1 ? "" : "s"}`);
    }
    if (res.autoExportedNames.length > 0) {
      details.push(`auto-exported: ${res.autoExportedNames.join(", ")}`);
    }
    if (res.convertedPlotsCount > 0) {
      details.push(`${res.convertedPlotsCount} plt.show() → plot plt`);
    }

    deps.statusBanner.className = "ipynb-status-banner is-ok";
    deps.statusBanner.textContent = `✓ Successfully converted to PhysPy format (${details.join(" · ")})`;
    deps.previewEl.textContent = res.ppySource;
    deps.btnSave.disabled = false;
  }

  async function open(ipynbPath: string) {
    if (!deps.requireTauri()) return;
    deps.dialogError.hidden = true;
    activeIpynbRawJson = "";
    activeIpynbConvertedPpy = "";
    const defaultTarget = ipynbPath.replace(/\.ipynb$/i, "") + ".ppy";
    deps.targetInput.value = defaultTarget;
    deps.statusBanner.className = "ipynb-status-banner";
    deps.statusBanner.textContent = "Reading Jupyter Notebook…";
    deps.previewEl.textContent = "";
    deps.btnSave.disabled = true;
    deps.dialog.returnValue = "";
    deps.dialog.showModal();

    try {
      activeIpynbRawJson = await backend.readFileByPath(ipynbPath);
      refreshIpynbPreview();
    } catch (e) {
      deps.statusBanner.className = "ipynb-status-banner is-error";
      deps.statusBanner.textContent = `✗ Could not read file: ${String(e)}`;
      deps.btnSave.disabled = true;
    }
  }

  async function saveImportedIpynb() {
    const targetPath = deps.targetInput.value.trim();
    if (!targetPath) {
      deps.dialogError.hidden = false;
      deps.dialogError.textContent = "Please provide a destination .ppy file path.";
      return;
    }
    if (!activeIpynbConvertedPpy) return;
    const finalPath = targetPath.endsWith(".ppy") ? targetPath : `${targetPath}.ppy`;
    try {
      await backend.writeFileByPath(finalPath, activeIpynbConvertedPpy);
      deps.dialog.close();
      await deps.refreshFileTree();
      await deps.openFileByPath(finalPath);
      deps.setStatus(`Imported Jupyter Notebook to ${finalPath}`);
    } catch (e) {
      deps.dialogError.hidden = false;
      deps.dialogError.textContent = `Failed to save file: ${String(e)}`;
    }
  }

  deps.optExport.addEventListener("change", refreshIpynbPreview);
  deps.optPlt.addEventListener("change", refreshIpynbPreview);

  deps.btnBrowseTarget.addEventListener("click", async () => {
    const picked = await backend.pickSavePpyPath(deps.targetInput.value.trim() || "imported.ppy");
    if (picked) {
      deps.targetInput.value = picked;
    }
  });

  deps.dialog.addEventListener("close", () => {
    deps.dialog.returnValue = "";
  });

  deps.form.addEventListener("submit", (e) => {
    const submitter = e.submitter as HTMLButtonElement | null;
    if (submitter?.value === "save") {
      e.preventDefault();
      void saveImportedIpynb();
    }
  });

  return { open };
}
