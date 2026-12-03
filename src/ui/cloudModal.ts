import * as backend from "../backend";
import {
  deletePublishedReport,
  getCloudAccountStatus,
  getCurrentCloudUser,
  listMyPublishedReports,
  onCloudAuthChange,
  publishHtmlReport,
  signInCloud,
  signOutCloud,
  signUpCloud,
} from "../firebaseCloud";
import { generateStaticNotebookHtml, type CodeExportVisibility } from "../htmlExport";
import type { CellState, TabDoc } from "../types";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

interface PendingCloudReport {
  html: string;
  title: string;
  notebookName: string;
}

export interface CloudModalDeps {
  getActiveTab: () => TabDoc | undefined;
  getCurrentPath: () => string | null;
  getCells: () => CellState[];
  setStatus: (text: string) => void;
  attachDialogLightDismiss: (dialog: HTMLDialogElement) => void;
}

export interface CloudModalController {
  openExportHtmlDialog: () => void;
  updateAiProviderRowsVisibility: () => void;
  refreshSettingsCloudStatus: () => Promise<void>;
}

export function createCloudModalController(deps: CloudModalDeps): CloudModalController {
  const exportHtmlDialog = $<HTMLDialogElement>("export-html-dialog");
  const exportHtmlForm = $<HTMLFormElement>("export-html-form");
  const exportHtmlDocTitle = $<HTMLInputElement>("export-html-doc-title");
  const exportHtmlCodeMode = $<HTMLSelectElement>("export-html-code-mode");
  const exportHtmlCellList = $<HTMLDivElement>("export-html-cell-list");
  const btnExportSelectAll = $<HTMLButtonElement>("btn-export-select-all");
  const btnExportDeselectAll = $<HTMLButtonElement>("btn-export-deselect-all");
  const btnExportSelectOutputs = $<HTMLButtonElement>("btn-export-select-outputs");
  const btnCancelExportHtml = $<HTMLButtonElement>("btn-cancel-export-html");
  const btnPublishHtmlCloud = $<HTMLButtonElement>("btn-publish-html-cloud");

  const publishCloudDialog = $<HTMLDialogElement>("publish-cloud-dialog");
  const cloudUserBadge = $<HTMLSpanElement>("cloud-user-badge");
  const cloudAuthForm = $<HTMLFormElement>("cloud-auth-form");
  const cloudAuthEmail = $<HTMLInputElement>("cloud-auth-email");
  const cloudAuthPassword = $<HTMLInputElement>("cloud-auth-password");
  const cloudAuthError = $<HTMLParagraphElement>("cloud-auth-error");
  const btnCloudSignin = $<HTMLButtonElement>("btn-cloud-signin");
  const btnCloudSignup = $<HTMLButtonElement>("btn-cloud-signup");
  const btnCloudCloseAuth = $<HTMLButtonElement>("btn-cloud-close-auth");
  const cloudPublishView = $<HTMLDivElement>("cloud-publish-view");
  const cloudQuotaText = $<HTMLSpanElement>("cloud-quota-text");
  const btnCloudSignout = $<HTMLButtonElement>("btn-cloud-signout");
  const cloudResultBox = $<HTMLDivElement>("cloud-result-box");
  const cloudResultUrl = $<HTMLInputElement>("cloud-result-url");
  const btnCloudCopyUrl = $<HTMLButtonElement>("btn-cloud-copy-url");
  const cloudResultOpen = $<HTMLAnchorElement>("cloud-result-open");
  const cloudPublishError = $<HTMLParagraphElement>("cloud-publish-error");
  const btnCloudRefresh = $<HTMLButtonElement>("btn-cloud-refresh");
  const cloudReportsList = $<HTMLDivElement>("cloud-reports-list");
  const btnCloudClose = $<HTMLButtonElement>("btn-cloud-close");
  const btnCloudPublishNow = $<HTMLButtonElement>("btn-cloud-publish-now");

  const cfgAiProviderSelect = $<HTMLSelectElement>("cfg-ai-provider");
  const cfgAiCloudPanel = $<HTMLDivElement>("cfg-ai-cloud-panel");
  const cfgCloudSignedOut = $<HTMLDivElement>("cfg-cloud-signed-out");
  const cfgCloudSignedIn = $<HTMLDivElement>("cfg-cloud-signed-in");
  const cfgCloudEmailInput = $<HTMLInputElement>("cfg-cloud-email");
  const cfgCloudPasswordInput = $<HTMLInputElement>("cfg-cloud-password");
  const cfgCloudAuthError = $<HTMLParagraphElement>("cfg-cloud-auth-error");
  const btnCfgCloudSignin = $<HTMLButtonElement>("btn-cfg-cloud-signin");
  const btnCfgCloudSignup = $<HTMLButtonElement>("btn-cfg-cloud-signup");
  const cfgCloudUserInfo = $<HTMLSpanElement>("cfg-cloud-user-info");
  const btnCfgCloudSignout = $<HTMLButtonElement>("btn-cfg-cloud-signout");
  const cfgAiLocalModelRow = $<HTMLDivElement>("cfg-ai-local-model-row");
  const cfgAiApiKeyRow = $<HTMLDivElement>("cfg-ai-api-key-row");

  deps.attachDialogLightDismiss(exportHtmlDialog);
  deps.attachDialogLightDismiss(publishCloudDialog);

  let pendingCloudReport: PendingCloudReport | null = null;

  function openExportHtmlDialog() {
    const tab = deps.getActiveTab();
    if (!tab || tab.kind === "settings" || tab.kind === "csv" || tab.kind === "latex") {
      deps.setStatus("Static HTML export is available for Python notebooks.");
      return;
    }

    const currentPath = deps.getCurrentPath();
    const cells = deps.getCells();

    const baseName = currentPath
      ? currentPath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") ?? ""
      : tab.untitledName.replace(/\.[^.]+$/, "");
    exportHtmlDocTitle.value = baseName;
    exportHtmlCodeMode.value = "folded";

    exportHtmlCellList.innerHTML = "";
    if (cells.length === 0) {
      exportHtmlCellList.innerHTML = `<div style="padding:10px;color:var(--dim);font-size:12px;">Notebook has no cells.</div>`;
    } else {
      cells.forEach((c, idx) => {
        const row = document.createElement("label");
        row.className = "export-cell-row";

        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = true;
        cb.dataset.cellId = String(c.id);

        const idxSpan = document.createElement("span");
        idxSpan.className = "export-cell-idx";
        idxSpan.textContent = `#${idx + 1}`;

        const kindBadge = document.createElement("span");
        kindBadge.className = `export-cell-kind ${c.kind}`;
        kindBadge.textContent =
          c.kind === "markdown"
            ? "MD"
            : c.kind === "media"
              ? "MEDIA"
              : c.kind === "deps"
                ? "DEPS"
                : "CODE";

        const descSpan = document.createElement("span");
        descSpan.className = "export-cell-preview";
        const rawText =
          c.title.trim() ||
          c.view.state.doc.sliceString(0, 60).trim().replace(/\s+/g, " ") ||
          "(empty)";
        descSpan.textContent = rawText;
        descSpan.title = rawText;

        const pillsWrap = document.createElement("span");
        pillsWrap.className = "export-cell-badges";

        const hasPlots = Boolean(c.lastPlots && c.lastPlots.length > 0);
        const hasTables = Boolean(c.lastTables && c.lastTables.length > 0);
        const hasOut = Boolean(
          c.lastFullStdout.trim() || c.lastNonTableStdout.trim() || c.lastLatex,
        );
        const hasErr = Boolean(c.lastStderr.trim());

        if (hasPlots) {
          const p = document.createElement("span");
          p.className = "export-output-pill";
          p.textContent = "plot";
          pillsWrap.appendChild(p);
        }
        if (hasTables) {
          const p = document.createElement("span");
          p.className = "export-output-pill";
          p.textContent = "table";
          pillsWrap.appendChild(p);
        }
        if (hasOut) {
          const p = document.createElement("span");
          p.className = "export-output-pill";
          p.textContent = "out";
          pillsWrap.appendChild(p);
        }
        if (hasErr) {
          const p = document.createElement("span");
          p.className = "export-output-pill";
          p.style.color = "var(--danger)";
          p.textContent = "err";
          pillsWrap.appendChild(p);
        }

        row.append(cb, idxSpan, kindBadge, descSpan, pillsWrap);
        exportHtmlCellList.appendChild(row);
      });
    }

    exportHtmlDialog.showModal();
  }

  btnExportSelectAll.addEventListener("click", () => {
    exportHtmlCellList.querySelectorAll<HTMLInputElement>("input[type='checkbox']").forEach((cb) => {
      cb.checked = true;
    });
  });

  btnExportDeselectAll.addEventListener("click", () => {
    exportHtmlCellList.querySelectorAll<HTMLInputElement>("input[type='checkbox']").forEach((cb) => {
      cb.checked = false;
    });
  });

  btnExportSelectOutputs.addEventListener("click", () => {
    deps.getCells().forEach((c) => {
      const cb = exportHtmlCellList.querySelector<HTMLInputElement>(
        `input[data-cell-id="${c.id}"]`,
      );
      if (!cb) return;
      if (c.kind === "markdown" || c.kind === "media") {
        cb.checked = true;
      } else if (c.kind === "code") {
        const hasContent = Boolean(
          (c.lastPlots && c.lastPlots.length > 0) ||
            (c.lastTables && c.lastTables.length > 0) ||
            c.lastFullStdout.trim() ||
            c.lastNonTableStdout.trim() ||
            c.lastLatex ||
            c.lastStderr.trim(),
        );
        cb.checked = hasContent;
      } else {
        cb.checked = false;
      }
    });
  });

  btnCancelExportHtml.addEventListener("click", () => {
    exportHtmlDialog.close();
  });

  exportHtmlForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const selectedIds = new Set<number>();
    exportHtmlCellList
      .querySelectorAll<HTMLInputElement>("input[type='checkbox']:checked")
      .forEach((cb) => {
        const id = Number(cb.dataset.cellId);
        if (!Number.isNaN(id)) selectedIds.add(id);
      });

    if (selectedIds.size === 0) {
      deps.setStatus("No cells selected for HTML export.");
      return;
    }

    const currentPath = deps.getCurrentPath();
    const title = exportHtmlDocTitle.value.trim();
    const codeVisibility = (exportHtmlCodeMode.value || "folded") as CodeExportVisibility;
    const notebookName = currentPath
      ? currentPath.split(/[\\/]/).pop() ?? "notebook.ppy"
      : (deps.getActiveTab()?.untitledName ?? "notebook.ppy");

    exportHtmlDialog.close();

    try {
      const html = generateStaticNotebookHtml(deps.getCells(), {
        title,
        notebookName,
        documentPath: currentPath,
        codeVisibility,
        selectedCellIds: selectedIds,
      });

      const defaultPath = currentPath
        ? currentPath.replace(/\.ppy$/i, "") + ".html"
        : notebookName.replace(/\.ppy$/i, "") + ".html";

      const saved = await backend.exportHtmlFile(html, defaultPath);
      if (saved) {
        deps.setStatus(`Exported static HTML report to ${saved}`);
      }
    } catch (err) {
      deps.setStatus(`Failed to export HTML: ${String(err)}`);
    }
  });

  function collectExportHtmlPayload(): PendingCloudReport | null {
    const selectedIds = new Set<number>();
    exportHtmlCellList
      .querySelectorAll<HTMLInputElement>("input[type='checkbox']:checked")
      .forEach((cb) => {
        const id = Number(cb.dataset.cellId);
        if (!Number.isNaN(id)) selectedIds.add(id);
      });

    if (selectedIds.size === 0) {
      deps.setStatus("No cells selected for HTML export.");
      return null;
    }

    const currentPath = deps.getCurrentPath();
    const title = exportHtmlDocTitle.value.trim();
    const codeVisibility = (exportHtmlCodeMode.value || "folded") as CodeExportVisibility;
    const notebookName = currentPath
      ? currentPath.split(/[\\/]/).pop() ?? "notebook.ppy"
      : (deps.getActiveTab()?.untitledName ?? "notebook.ppy");

    const html = generateStaticNotebookHtml(deps.getCells(), {
      title,
      notebookName,
      documentPath: currentPath,
      codeVisibility,
      selectedCellIds: selectedIds,
    });

    return {
      html,
      title: title || notebookName.replace(/\.ppy$/i, ""),
      notebookName,
    };
  }

  function setCloudAuthError(msg: string | null) {
    if (!msg) {
      cloudAuthError.hidden = true;
      cloudAuthError.textContent = "";
    } else {
      cloudAuthError.hidden = false;
      cloudAuthError.textContent = msg;
    }
  }

  function setCloudPublishError(msg: string | null) {
    if (!msg) {
      cloudPublishError.hidden = true;
      cloudPublishError.textContent = "";
    } else {
      cloudPublishError.hidden = false;
      cloudPublishError.textContent = msg;
    }
  }

  async function refreshCloudReportsList() {
    if (!getCurrentCloudUser()) return;
    cloudQuotaText.textContent = "Loading reports…";
    setCloudPublishError(null);
    try {
      const res = await listMyPublishedReports();
      cloudQuotaText.textContent = `Plan: ${res.plan.toUpperCase()} · ${res.reportsCount} / ${res.maxReports} reports`;
      cloudReportsList.innerHTML = "";
      if (res.reports.length === 0) {
        cloudReportsList.innerHTML = `<div class="cloud-reports-empty">No published reports yet.</div>`;
        return;
      }
      for (const item of res.reports) {
        const row = document.createElement("div");
        row.className = "cloud-report-row";

        const info = document.createElement("div");
        info.className = "cloud-report-info";

        const titleEl = document.createElement("div");
        titleEl.className = "cloud-report-title";
        titleEl.textContent = item.title || item.notebookName;

        const metaEl = document.createElement("div");
        metaEl.className = "cloud-report-meta";
        const kb = Math.max(1, Math.round(item.sizeBytes / 1024));
        metaEl.textContent = `${kb} KB · ${item.views} views · /r/${item.reportId}`;

        info.appendChild(titleEl);
        info.appendChild(metaEl);

        const actions = document.createElement("div");
        actions.className = "cloud-report-actions";

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "export-link-btn";
        copyBtn.textContent = "Copy";
        copyBtn.addEventListener("click", async () => {
          await navigator.clipboard.writeText(item.url);
          copyBtn.textContent = "Copied!";
          setTimeout(() => {
            copyBtn.textContent = "Copy";
          }, 1500);
        });

        const openLink = document.createElement("a");
        openLink.href = item.url;
        openLink.target = "_blank";
        openLink.rel = "noopener noreferrer";
        openLink.className = "export-link-btn";
        openLink.textContent = "Open";
        openLink.addEventListener("click", (e) => {
          e.preventDefault();
          void backend.openExternalUrl(item.url);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "export-link-btn";
        delBtn.style.color = "#f87171";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", async () => {
          delBtn.disabled = true;
          try {
            await deletePublishedReport(item.reportId);
            await refreshCloudReportsList();
          } catch (err) {
            setCloudPublishError(`Delete failed: ${String(err)}`);
            delBtn.disabled = false;
          }
        });

        actions.appendChild(copyBtn);
        actions.appendChild(openLink);
        actions.appendChild(delBtn);

        row.appendChild(info);
        row.appendChild(actions);
        cloudReportsList.appendChild(row);
      }
    } catch (err) {
      cloudQuotaText.textContent = "Could not load reports";
      setCloudPublishError(err instanceof Error ? err.message : String(err));
    }
  }

  function updateAiProviderRowsVisibility() {
    const isCloud = cfgAiProviderSelect.value === "physpy_cloud";
    cfgAiCloudPanel.hidden = !isCloud;
    cfgAiLocalModelRow.hidden = isCloud;
    cfgAiApiKeyRow.hidden = isCloud;
    if (isCloud && getCurrentCloudUser()) {
      void refreshSettingsCloudStatus();
    }
  }

  async function refreshSettingsCloudStatus() {
    const user = getCurrentCloudUser();
    if (!user) return;
    cfgCloudUserInfo.textContent = `${user.email || user.uid} · Loading quota…`;
    try {
      const st = await getCloudAccountStatus();
      cfgCloudUserInfo.textContent = `${st.email || st.uid} · ${st.plan.toUpperCase()} (${st.aiRequestsToday}/${st.aiDailyLimit} AI today)`;
    } catch {
      cfgCloudUserInfo.textContent = `${user.email || user.uid} · Signed in`;
    }
  }

  cfgAiProviderSelect.addEventListener("change", () => {
    updateAiProviderRowsVisibility();
  });

  btnCfgCloudSignin.addEventListener("click", async () => {
    cfgCloudAuthError.hidden = true;
    btnCfgCloudSignin.disabled = true;
    try {
      await signInCloud(cfgCloudEmailInput.value.trim(), cfgCloudPasswordInput.value);
    } catch (err) {
      cfgCloudAuthError.hidden = false;
      cfgCloudAuthError.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      btnCfgCloudSignin.disabled = false;
    }
  });

  btnCfgCloudSignup.addEventListener("click", async () => {
    cfgCloudAuthError.hidden = true;
    const email = cfgCloudEmailInput.value.trim();
    const password = cfgCloudPasswordInput.value;
    if (!email || password.length < 6) {
      cfgCloudAuthError.hidden = false;
      cfgCloudAuthError.textContent = "Enter a valid email and a password of at least 6 characters.";
      return;
    }
    btnCfgCloudSignup.disabled = true;
    try {
      await signUpCloud(email, password);
    } catch (err) {
      cfgCloudAuthError.hidden = false;
      cfgCloudAuthError.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      btnCfgCloudSignup.disabled = false;
    }
  });

  btnCfgCloudSignout.addEventListener("click", async () => {
    await signOutCloud();
  });

  onCloudAuthChange((user) => {
    if (user) {
      cloudAuthForm.hidden = true;
      cloudPublishView.hidden = false;
      cloudUserBadge.hidden = false;
      cloudUserBadge.textContent = user.email || user.uid;
      cfgCloudSignedOut.hidden = true;
      cfgCloudSignedIn.hidden = false;
      void refreshSettingsCloudStatus();
      if (publishCloudDialog.open) {
        void refreshCloudReportsList();
      }
    } else {
      cloudAuthForm.hidden = false;
      cloudPublishView.hidden = true;
      cloudUserBadge.hidden = true;
      cloudUserBadge.textContent = "";
      cloudResultBox.hidden = true;
      cfgCloudSignedOut.hidden = false;
      cfgCloudSignedIn.hidden = true;
      cfgCloudUserInfo.textContent = "Signed out";
    }
  });

  btnPublishHtmlCloud.addEventListener("click", () => {
    const payload = collectExportHtmlPayload();
    if (!payload) return;
    pendingCloudReport = payload;
    exportHtmlDialog.close();
    cloudResultBox.hidden = true;
    setCloudAuthError(null);
    setCloudPublishError(null);
    btnCloudPublishNow.disabled = false;
    btnCloudPublishNow.textContent = "Publish Current Report";
    publishCloudDialog.showModal();
    if (getCurrentCloudUser()) {
      void refreshCloudReportsList();
    }
  });

  btnCloudCloseAuth.addEventListener("click", () => publishCloudDialog.close());
  btnCloudClose.addEventListener("click", () => publishCloudDialog.close());

  cloudAuthForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    setCloudAuthError(null);
    btnCloudSignin.disabled = true;
    try {
      await signInCloud(cloudAuthEmail.value.trim(), cloudAuthPassword.value);
    } catch (err) {
      setCloudAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      btnCloudSignin.disabled = false;
    }
  });

  btnCloudSignup.addEventListener("click", async () => {
    setCloudAuthError(null);
    const email = cloudAuthEmail.value.trim();
    const password = cloudAuthPassword.value;
    if (!email || password.length < 6) {
      setCloudAuthError("Enter a valid email and a password of at least 6 characters.");
      return;
    }
    btnCloudSignup.disabled = true;
    try {
      await signUpCloud(email, password);
    } catch (err) {
      setCloudAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      btnCloudSignup.disabled = false;
    }
  });

  btnCloudSignout.addEventListener("click", async () => {
    await signOutCloud();
  });

  btnCloudRefresh.addEventListener("click", () => {
    void refreshCloudReportsList();
  });

  btnCloudCopyUrl.addEventListener("click", async () => {
    if (!cloudResultUrl.value) return;
    await navigator.clipboard.writeText(cloudResultUrl.value);
    btnCloudCopyUrl.textContent = "Copied!";
    setTimeout(() => {
      btnCloudCopyUrl.textContent = "Copy";
    }, 1500);
  });

  cloudResultOpen.addEventListener("click", (e) => {
    e.preventDefault();
    if (cloudResultUrl.value) {
      void backend.openExternalUrl(cloudResultUrl.value);
    }
  });

  btnCloudPublishNow.addEventListener("click", async () => {
    if (!pendingCloudReport) return;
    setCloudPublishError(null);
    btnCloudPublishNow.disabled = true;
    btnCloudPublishNow.textContent = "Publishing…";
    try {
      const res = await publishHtmlReport(pendingCloudReport);
      cloudResultUrl.value = res.url;
      cloudResultOpen.href = res.url;
      cloudResultBox.hidden = false;
      deps.setStatus(`Published report online: ${res.url}`);
      await refreshCloudReportsList();
    } catch (err) {
      setCloudPublishError(err instanceof Error ? err.message : String(err));
    } finally {
      btnCloudPublishNow.disabled = false;
      btnCloudPublishNow.textContent = "Publish Current Report";
    }
  });

  return {
    openExportHtmlDialog,
    updateAiProviderRowsVisibility,
    refreshSettingsCloudStatus,
  };
}
