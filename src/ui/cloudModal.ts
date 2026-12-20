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
  let isCloudBusy = false;
  let isRefreshingReports = false;

  function createSpinner(label: string, small = false): HTMLProgressElement {
    const prog = document.createElement("progress");
    prog.className = small ? "loading-spinner loading-spinner-sm" : "loading-spinner";
    prog.setAttribute("aria-label", label);
    return prog;
  }

  function setButtonLoading(
    btn: HTMLButtonElement,
    loading: boolean,
    loadingText: string,
    idleText: string,
  ) {
    btn.textContent = "";
    if (loading) {
      btn.classList.add("is-loading");
      btn.append(createSpinner(loadingText, true), document.createTextNode(loadingText));
    } else {
      btn.classList.remove("is-loading");
      btn.textContent = idleText;
    }
  }

  function setPublishDialogBusy(busy: boolean) {
    isCloudBusy = busy;
    publishCloudDialog.dataset.busy = busy ? "true" : "false";
    publishCloudDialog.setAttribute("aria-busy", String(busy));
    publishCloudDialog.classList.toggle("is-busy", busy);

    // Lock/unlock all interactive controls inside the dialog so no concurrent action or close can fire
    publishCloudDialog
      .querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")
      .forEach((el) => {
        if (el === cloudResultUrl) return; // keep readonly URL copyable when idle
        el.disabled = busy;
      });
    publishCloudDialog.querySelectorAll<HTMLAnchorElement>("a").forEach((a) => {
      a.classList.toggle("is-disabled", busy);
      if (busy) {
        a.setAttribute("aria-disabled", "true");
        a.tabIndex = -1;
      } else {
        a.removeAttribute("aria-disabled");
        a.removeAttribute("tabindex");
      }
    });
  }

  // Block Escape / Enter / Space while publishing or authenticating
  publishCloudDialog.addEventListener("cancel", (e) => {
    if (isCloudBusy) {
      e.preventDefault();
    }
  });
  publishCloudDialog.addEventListener("keydown", (e) => {
    if (isCloudBusy && (e.key === "Escape" || e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      e.stopPropagation();
    }
  });

  function openExportHtmlDialog() {
    const tab = deps.getActiveTab();
    if (!tab || tab.kind === "settings" || tab.kind === "csv" || tab.kind === "latex" || tab.kind === "text") {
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

  async function refreshCloudReportsList(force = false) {
    if (!getCurrentCloudUser()) return;
    if (isRefreshingReports && !force) return;
    isRefreshingReports = true;
    btnCloudRefresh.disabled = true;
    setButtonLoading(btnCloudRefresh, true, "Loading…", "Refresh");

    cloudQuotaText.textContent = "";
    cloudQuotaText.classList.add("is-loading");
    cloudQuotaText.append(
      createSpinner("Loading reports", true),
      document.createTextNode("Loading reports…"),
    );

    cloudReportsList.textContent = "";
    const loadingBox = document.createElement("div");
    loadingBox.className = "cloud-loading-state";
    loadingBox.append(createSpinner("Loading published reports"));
    const loadingText = document.createElement("span");
    loadingText.textContent = "Loading published reports…";
    loadingBox.append(loadingText);
    cloudReportsList.append(loadingBox);

    setCloudPublishError(null);
    try {
      const res = await listMyPublishedReports();
      cloudQuotaText.classList.remove("is-loading");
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
        copyBtn.disabled = isCloudBusy;
        copyBtn.addEventListener("click", async () => {
          if (isCloudBusy) return;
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
        if (isCloudBusy) {
          openLink.classList.add("is-disabled");
          openLink.setAttribute("aria-disabled", "true");
        }
        openLink.addEventListener("click", (e) => {
          e.preventDefault();
          if (isCloudBusy) return;
          void backend.openExternalUrl(item.url);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "export-link-btn";
        delBtn.style.color = "#f87171";
        delBtn.textContent = "Delete";
        delBtn.disabled = isCloudBusy;
        delBtn.addEventListener("click", async () => {
          if (isCloudBusy) return;
          setPublishDialogBusy(true);
          setButtonLoading(delBtn, true, "Deleting…", "Delete");
          try {
            await deletePublishedReport(item.reportId);
            await refreshCloudReportsList(true);
          } catch (err) {
            setCloudPublishError(`Delete failed: ${String(err)}`);
            setButtonLoading(delBtn, false, "Deleting…", "Delete");
          } finally {
            setPublishDialogBusy(false);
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
      cloudQuotaText.classList.remove("is-loading");
      cloudQuotaText.textContent = "Could not load reports";
      cloudReportsList.innerHTML = `<div class="cloud-reports-empty">Could not load reports.</div>`;
      setCloudPublishError(err instanceof Error ? err.message : String(err));
    } finally {
      isRefreshingReports = false;
      setButtonLoading(btnCloudRefresh, false, "Loading…", "Refresh");
      btnCloudRefresh.disabled = isCloudBusy;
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
    cfgCloudUserInfo.textContent = "";
    cfgCloudUserInfo.classList.add("is-loading");
    cfgCloudUserInfo.append(
      createSpinner("Loading quota", true),
      document.createTextNode(`${user.email || user.uid} · Loading quota…`),
    );
    try {
      const st = await getCloudAccountStatus();
      cfgCloudUserInfo.classList.remove("is-loading");
      cfgCloudUserInfo.textContent = `${st.email || st.uid} · ${st.plan.toUpperCase()} (${st.aiRequestsToday}/${st.aiDailyLimit} AI today)`;
    } catch {
      cfgCloudUserInfo.classList.remove("is-loading");
      cfgCloudUserInfo.textContent = `${user.email || user.uid} · Signed in`;
    }
  }

  cfgAiProviderSelect.addEventListener("change", () => {
    updateAiProviderRowsVisibility();
  });

  btnCfgCloudSignin.addEventListener("click", async () => {
    cfgCloudAuthError.hidden = true;
    btnCfgCloudSignin.disabled = true;
    btnCfgCloudSignup.disabled = true;
    setButtonLoading(btnCfgCloudSignin, true, "Signing in…", "Sign In");
    try {
      await signInCloud(cfgCloudEmailInput.value.trim(), cfgCloudPasswordInput.value);
    } catch (err) {
      cfgCloudAuthError.hidden = false;
      cfgCloudAuthError.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      setButtonLoading(btnCfgCloudSignin, false, "Signing in…", "Sign In");
      btnCfgCloudSignin.disabled = false;
      btnCfgCloudSignup.disabled = false;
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
    btnCfgCloudSignin.disabled = true;
    btnCfgCloudSignup.disabled = true;
    setButtonLoading(btnCfgCloudSignup, true, "Creating…", "Create Account");
    try {
      await signUpCloud(email, password);
    } catch (err) {
      cfgCloudAuthError.hidden = false;
      cfgCloudAuthError.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      setButtonLoading(btnCfgCloudSignup, false, "Creating…", "Create Account");
      btnCfgCloudSignin.disabled = false;
      btnCfgCloudSignup.disabled = false;
    }
  });

  btnCfgCloudSignout.addEventListener("click", async () => {
    btnCfgCloudSignout.disabled = true;
    setButtonLoading(btnCfgCloudSignout, true, "Signing out…", "Sign Out");
    try {
      await signOutCloud();
    } finally {
      setButtonLoading(btnCfgCloudSignout, false, "Signing out…", "Sign Out");
      btnCfgCloudSignout.disabled = false;
    }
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
    setPublishDialogBusy(false);
    setButtonLoading(btnCloudPublishNow, false, "Publishing…", "Publish Current Report");
    publishCloudDialog.showModal();
    if (getCurrentCloudUser()) {
      void refreshCloudReportsList();
    }
  });

  btnCloudCloseAuth.addEventListener("click", () => {
    if (!isCloudBusy) publishCloudDialog.close();
  });
  btnCloudClose.addEventListener("click", () => {
    if (!isCloudBusy) publishCloudDialog.close();
  });

  cloudAuthForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isCloudBusy) return;
    setCloudAuthError(null);
    setPublishDialogBusy(true);
    setButtonLoading(btnCloudSignin, true, "Signing in…", "Sign In");
    try {
      await signInCloud(cloudAuthEmail.value.trim(), cloudAuthPassword.value);
    } catch (err) {
      setCloudAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setButtonLoading(btnCloudSignin, false, "Signing in…", "Sign In");
      setPublishDialogBusy(false);
    }
  });

  btnCloudSignup.addEventListener("click", async () => {
    if (isCloudBusy) return;
    setCloudAuthError(null);
    const email = cloudAuthEmail.value.trim();
    const password = cloudAuthPassword.value;
    if (!email || password.length < 6) {
      setCloudAuthError("Enter a valid email and a password of at least 6 characters.");
      return;
    }
    setPublishDialogBusy(true);
    setButtonLoading(btnCloudSignup, true, "Creating…", "Create Account");
    try {
      await signUpCloud(email, password);
    } catch (err) {
      setCloudAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setButtonLoading(btnCloudSignup, false, "Creating…", "Create Account");
      setPublishDialogBusy(false);
    }
  });

  btnCloudSignout.addEventListener("click", async () => {
    if (isCloudBusy) return;
    setPublishDialogBusy(true);
    setButtonLoading(btnCloudSignout, true, "Signing out…", "Sign Out");
    try {
      await signOutCloud();
    } finally {
      setButtonLoading(btnCloudSignout, false, "Signing out…", "Sign Out");
      setPublishDialogBusy(false);
    }
  });

  btnCloudRefresh.addEventListener("click", () => {
    if (isCloudBusy) return;
    void refreshCloudReportsList();
  });

  btnCloudCopyUrl.addEventListener("click", async () => {
    if (isCloudBusy || !cloudResultUrl.value) return;
    await navigator.clipboard.writeText(cloudResultUrl.value);
    btnCloudCopyUrl.textContent = "Copied!";
    setTimeout(() => {
      btnCloudCopyUrl.textContent = "Copy";
    }, 1500);
  });

  cloudResultOpen.addEventListener("click", (e) => {
    e.preventDefault();
    if (!isCloudBusy && cloudResultUrl.value) {
      void backend.openExternalUrl(cloudResultUrl.value);
    }
  });

  btnCloudPublishNow.addEventListener("click", async () => {
    if (!pendingCloudReport || isCloudBusy) return;
    setCloudPublishError(null);
    setPublishDialogBusy(true);
    setButtonLoading(btnCloudPublishNow, true, "Publishing…", "Publish Current Report");
    try {
      const res = await publishHtmlReport(pendingCloudReport);
      cloudResultUrl.value = res.url;
      cloudResultOpen.href = res.url;
      cloudResultBox.hidden = false;
      deps.setStatus(`Published report online: ${res.url}`);
      await refreshCloudReportsList(true);
    } catch (err) {
      setCloudPublishError(err instanceof Error ? err.message : String(err));
    } finally {
      setButtonLoading(btnCloudPublishNow, false, "Publishing…", "Publish Current Report");
      setPublishDialogBusy(false);
    }
  });

  return {
    openExportHtmlDialog,
    updateAiProviderRowsVisibility,
    refreshSettingsCloudStatus,
  };
}
