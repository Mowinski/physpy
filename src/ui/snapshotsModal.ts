import * as backend from "../backend";
import * as firebaseCloud from "../firebaseCloud";
import {
  collectSnapshotPaths,
  deriveSnapshotProjectId,
  formatSnapshotBytes,
  formatSnapshotTime,
  getSnapshotProjectDisplayName,
} from "../snapshotsHelper";
import { getWorkspaceRootDisplayName, type WorkspaceRoot } from "../workspaceRoots";

export interface SnapshotsModalDeps {
  getWorkspaceRoots: () => WorkspaceRoot[];
  getActiveProjectPath: () => string | null;
  getOpenTabPaths: () => string[];
  getActiveTabPath: () => string | null;
  setStatus: (msg: string) => void;
  onAfterRestore: () => Promise<void>;
  openProjectFile: (projectPath: string) => Promise<void>;
  openCloudSettings: () => void;
}

export interface SnapshotsModalController {
  openSnapshotsModal: () => Promise<void>;
}

async function confirmAction(opts: {
  title: string;
  message: string;
  confirmLabel: string;
}): Promise<boolean> {
  const dialog = document.getElementById("confirm-dialog") as HTMLDialogElement | null;
  const titleEl = document.getElementById("confirm-dialog-title") as HTMLHeadingElement | null;
  const msgEl = document.getElementById("confirm-dialog-message") as HTMLParagraphElement | null;
  const cancelBtn = document.getElementById("btn-confirm-cancel") as HTMLButtonElement | null;
  const okBtn = document.getElementById("btn-confirm-ok") as HTMLButtonElement | null;

  if (!dialog || !titleEl || !msgEl || !cancelBtn || !okBtn) {
    return window.confirm(`${opts.title}\n\n${opts.message}`);
  }

  titleEl.textContent = opts.title;
  msgEl.textContent = opts.message;
  cancelBtn.textContent = "Cancel";
  okBtn.textContent = opts.confirmLabel;
  dialog.returnValue = "";

  return new Promise((resolve) => {
    const onClose = () => {
      dialog.removeEventListener("close", onClose);
      const confirmed = dialog.returnValue === "confirm";
      dialog.returnValue = "";
      resolve(confirmed);
    };
    dialog.addEventListener("close", onClose);
    if (!dialog.open) dialog.showModal();
  });
}

export function createSnapshotsModalController(
  deps: SnapshotsModalDeps,
): SnapshotsModalController {
  const dialog = document.getElementById("snapshots-dialog") as HTMLDialogElement | null;
  const projectLabelEl = document.getElementById("snapshots-project-label") as HTMLSpanElement | null;
  const pathsSummaryEl = document.getElementById("snapshots-paths-summary") as HTMLParagraphElement | null;
  const noteInputEl = document.getElementById("snapshot-note-input") as HTMLInputElement | null;
  const createBtn = document.getElementById("btn-create-snapshot") as HTMLButtonElement | null;
  const listEl = document.getElementById("snapshots-list") as HTMLDivElement | null;
  const cloudListEl = document.getElementById("snapshots-cloud-list") as HTMLDivElement | null;
  const cloudAccountBarEl = document.getElementById("snapshots-cloud-account-bar") as HTMLDivElement | null;
  const statusEl = document.getElementById("snapshots-status") as HTMLParagraphElement | null;
  const progressWrapEl = document.getElementById("snapshots-progress-wrap") as HTMLDivElement | null;
  const progressLabelEl = document.getElementById("snapshots-progress-label") as HTMLSpanElement | null;
  const progressPctEl = document.getElementById("snapshots-progress-pct") as HTMLSpanElement | null;
  const progressBarEl = document.getElementById("snapshots-progress-bar") as HTMLProgressElement | null;
  const closeBtn = document.getElementById("btn-close-snapshots") as HTMLButtonElement | null;
  const closeIconBtn = document.getElementById("btn-close-snapshots-x") as HTMLButtonElement | null;
  const tabLocalBtn = document.getElementById("tab-snapshots-local") as HTMLButtonElement | null;
  const tabCloudBtn = document.getElementById("tab-snapshots-cloud") as HTMLButtonElement | null;
  const paneLocalEl = document.getElementById("snapshots-pane-local") as HTMLDivElement | null;
  const paneCloudEl = document.getElementById("snapshots-pane-cloud") as HTMLDivElement | null;

  let busy = false;
  let activeTab: "local" | "cloud" = "local";

  function setModalStatus(msg: string, isError = false): void {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.classList.toggle("is-error", isError);
    statusEl.hidden = !msg;
  }

  function setProgress(label: string, percent?: number | null): void {
    if (!progressWrapEl || !progressLabelEl || !progressPctEl || !progressBarEl) return;
    progressWrapEl.hidden = false;
    progressLabelEl.textContent = label;
    if (typeof percent === "number" && Number.isFinite(percent)) {
      const clamped = Math.max(0, Math.min(100, percent));
      progressBarEl.max = 100;
      progressBarEl.value = clamped;
      progressPctEl.textContent = `${Math.round(clamped)}%`;
    } else {
      progressBarEl.removeAttribute("value");
      progressPctEl.textContent = "";
    }
  }

  function clearProgress(): void {
    if (!progressWrapEl) return;
    progressWrapEl.hidden = true;
  }

  function setBusy(nextBusy: boolean): void {
    busy = nextBusy;
    if (createBtn) createBtn.disabled = nextBusy;
    if (noteInputEl) noteInputEl.disabled = nextBusy;
    listEl?.querySelectorAll("button").forEach((b) => {
      b.disabled = nextBusy;
    });
    cloudListEl?.querySelectorAll("button").forEach((b) => {
      b.disabled = nextBusy;
    });
  }

  function switchTab(next: "local" | "cloud"): void {
    activeTab = next;
    const isLocal = next === "local";
    tabLocalBtn?.classList.toggle("active", isLocal);
    tabCloudBtn?.classList.toggle("active", !isLocal);
    tabLocalBtn?.setAttribute("aria-selected", String(isLocal));
    tabCloudBtn?.setAttribute("aria-selected", String(!isLocal));
    if (paneLocalEl) paneLocalEl.hidden = !isLocal;
    if (paneCloudEl) paneCloudEl.hidden = isLocal;
    setModalStatus("");
    if (isLocal) {
      void refreshList();
    } else {
      void refreshCloudList();
    }
  }

  function currentProjectContext() {
    const roots = deps.getWorkspaceRoots();
    const activeProjectPath = deps.getActiveProjectPath();
    const openTabPaths = deps.getOpenTabPaths();
    const projectId = deriveSnapshotProjectId(activeProjectPath, roots);
    const displayName = getSnapshotProjectDisplayName(activeProjectPath, roots);
    const paths = collectSnapshotPaths(roots, activeProjectPath, openTabPaths);
    return { roots, activeProjectPath, openTabPaths, projectId, displayName, paths };
  }

  async function checkProAccess(): Promise<{ ok: boolean; email?: string | null; reason?: string }> {
    if (!firebaseCloud.isCloudConfigured()) {
      return { ok: false, reason: "PhysPy Cloud is not configured in this build." };
    }
    const user = firebaseCloud.getCurrentCloudUser();
    if (!user) {
      return { ok: false, reason: "Sign in to PhysPy Cloud to use cloud snapshots." };
    }
    try {
      const account = await firebaseCloud.getCloudAccountStatus();
      if (account.plan !== "pro") {
        return {
          ok: false,
          email: account.email,
          reason: `Current plan: ${account.plan}. Cloud project snapshots require a Pro plan.`,
        };
      }
      return { ok: true, email: account.email };
    } catch (err) {
      return { ok: false, reason: `Failed to verify Cloud account: ${String(err)}` };
    }
  }

  function renderSnapshotsList(snapshots: backend.SnapshotInfo[], projectId: string): void {
    if (!listEl) return;
    listEl.innerHTML = "";

    if (snapshots.length === 0) {
      const empty = document.createElement("div");
      empty.className = "snapshots-empty";
      empty.textContent =
        "No snapshots saved yet for this project. Enter a note above and click Save Snapshot.";
      listEl.appendChild(empty);
      return;
    }

    for (const snap of snapshots) {
      const row = document.createElement("div");
      row.className = "snapshot-item";

      const mainCol = document.createElement("div");
      mainCol.className = "snapshot-item-main";

      const titleRow = document.createElement("div");
      titleRow.className = "snapshot-item-title-row";

      const noteSpan = document.createElement("span");
      noteSpan.className = "snapshot-item-note";
      noteSpan.textContent = snap.note || "(no note)";

      const idBadge = document.createElement("code");
      idBadge.className = "snapshot-item-id";
      idBadge.textContent = snap.short_id;

      titleRow.append(noteSpan, idBadge);

      const metaRow = document.createElement("div");
      metaRow.className = "snapshot-item-meta";
      const metaParts = [formatSnapshotTime(snap.time)];
      if (typeof snap.total_files === "number") {
        metaParts.push(`${snap.total_files} files`);
      }
      const sizeStr = formatSnapshotBytes(snap.total_bytes);
      if (sizeStr) metaParts.push(sizeStr);
      if (snap.paths.length > 0) {
        metaParts.push(`${snap.paths.length} root${snap.paths.length === 1 ? "" : "s"}`);
      }
      metaRow.textContent = metaParts.join(" · ");
      if (snap.paths.length > 0) {
        metaRow.title = snap.paths.join("\n");
      }

      mainCol.append(titleRow, metaRow);

      const actionsCol = document.createElement("div");
      actionsCol.className = "snapshot-item-actions";

      const uploadBtn = document.createElement("button");
      uploadBtn.type = "button";
      uploadBtn.className = "snapshot-upload-btn";
      uploadBtn.textContent = "☁ Upload";
      uploadBtn.title = "Upload snapshot to PhysPy Cloud (Pro)";
      uploadBtn.addEventListener("click", () => {
        if (busy) return;
        void handleUploadToCloud(projectId, snap);
      });

      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "snapshot-restore-btn";
      restoreBtn.textContent = "↺ Restore";
      restoreBtn.title = "Restore project files from this snapshot";
      restoreBtn.addEventListener("click", () => {
        if (busy) return;
        void handleRestore(projectId, snap);
      });

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "snapshot-delete-btn";
      deleteBtn.textContent = "🗑";
      deleteBtn.title = "Delete this snapshot";
      deleteBtn.setAttribute("aria-label", `Delete snapshot ${snap.short_id}`);
      deleteBtn.addEventListener("click", () => {
        if (busy) return;
        void handleDelete(projectId, snap);
      });

      actionsCol.append(uploadBtn, restoreBtn, deleteBtn);
      row.append(mainCol, actionsCol);
      listEl.appendChild(row);
    }
  }

  function renderCloudSnapshotsList(items: firebaseCloud.CloudProjectSnapshotItem[]): void {
    if (!cloudListEl) return;
    cloudListEl.innerHTML = "";

    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "snapshots-empty";
      empty.textContent =
        "No cloud snapshots uploaded yet. Upload a local snapshot using the ☁ Upload button.";
      cloudListEl.appendChild(empty);
      return;
    }

    for (const item of items) {
      const row = document.createElement("div");
      row.className = "snapshot-item";

      const mainCol = document.createElement("div");
      mainCol.className = "snapshot-item-main";

      const titleRow = document.createElement("div");
      titleRow.className = "snapshot-item-title-row";

      const noteSpan = document.createElement("span");
      noteSpan.className = "snapshot-item-note";
      noteSpan.textContent = item.note
        ? `${item.projectName} — ${item.note}`
        : item.projectName;

      const idBadge = document.createElement("code");
      idBadge.className = "snapshot-item-id";
      idBadge.textContent = item.snapshotId.slice(0, 8);

      titleRow.append(noteSpan, idBadge);

      const metaRow = document.createElement("div");
      metaRow.className = "snapshot-item-meta";
      const parts = [formatSnapshotTime(item.snapshotTime || item.createdAt || "")];
      const sizeStr = formatSnapshotBytes(item.sizeBytes);
      if (sizeStr) parts.push(sizeStr);
      parts.push(`${item.rootsCount} root${item.rootsCount === 1 ? "" : "s"}`);
      metaRow.textContent = parts.join(" · ");

      mainCol.append(titleRow, metaRow);

      const actionsCol = document.createElement("div");
      actionsCol.className = "snapshot-item-actions";

      const importBtn = document.createElement("button");
      importBtn.type = "button";
      importBtn.className = "snapshot-import-btn";
      importBtn.textContent = "⬇ Import Project…";
      importBtn.title = "Download and import this project into a local folder";
      importBtn.addEventListener("click", () => {
        if (busy) return;
        void handleImportFromCloud(item);
      });

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "snapshot-delete-btn";
      deleteBtn.textContent = "🗑";
      deleteBtn.title = "Delete this cloud snapshot";
      deleteBtn.setAttribute("aria-label", `Delete cloud snapshot ${item.id}`);
      deleteBtn.addEventListener("click", () => {
        if (busy) return;
        void handleDeleteCloud(item);
      });

      actionsCol.append(importBtn, deleteBtn);
      row.append(mainCol, actionsCol);
      cloudListEl.appendChild(row);
    }
  }

  async function refreshList(): Promise<void> {
    const { projectId, displayName, paths } = currentProjectContext();
    if (projectLabelEl) {
      projectLabelEl.textContent = displayName;
    }
    if (pathsSummaryEl) {
      if (paths.length === 0) {
        pathsSummaryEl.textContent = "No workspace folders or files are currently open.";
      } else {
        pathsSummaryEl.textContent = `Includes ${paths.length} workspace path${paths.length === 1 ? "" : "s"} (excludes .venv, node_modules, __pycache__, *.synctex.gz).`;
        pathsSummaryEl.title = paths.join("\n");
      }
    }

    if (!backend.inTauri) {
      setModalStatus("Snapshots require the desktop Tauri runtime.", true);
      renderSnapshotsList([], projectId);
      return;
    }

    try {
      const items = await backend.listSnapshots(projectId);
      renderSnapshotsList(items, projectId);
    } catch (err) {
      setModalStatus(`Failed to load snapshots: ${String(err)}`, true);
    }
  }

  async function refreshCloudList(): Promise<void> {
    if (!cloudAccountBarEl || !cloudListEl) return;
    cloudAccountBarEl.innerHTML = "";
    cloudListEl.innerHTML = "";

    const user = firebaseCloud.getCurrentCloudUser();
    if (!user && firebaseCloud.isCloudConfigured()) {
      const info = document.createElement("span");
      info.textContent = "Sign in to PhysPy Cloud to upload & import projects.";
      cloudAccountBarEl.appendChild(info);

      const authForm = document.createElement("form");
      authForm.className = "snapshots-cloud-auth-form";

      const emailInput = document.createElement("input");
      emailInput.type = "email";
      emailInput.placeholder = "PhysPy Cloud email";
      emailInput.autocomplete = "email";
      emailInput.required = true;

      const passInput = document.createElement("input");
      passInput.type = "password";
      passInput.placeholder = "Password";
      passInput.autocomplete = "current-password";
      passInput.required = true;

      const actions = document.createElement("div");
      actions.className = "snapshots-cloud-auth-actions";

      const signInBtn = document.createElement("button");
      signInBtn.type = "submit";
      signInBtn.className = "snapshot-import-btn";
      signInBtn.textContent = "Sign In";

      const signUpBtn = document.createElement("button");
      signUpBtn.type = "button";
      signUpBtn.className = "snapshot-upload-btn";
      signUpBtn.textContent = "Create Account";

      const doAuth = async (isSignup: boolean) => {
        const email = emailInput.value.trim();
        const pass = passInput.value;
        if (!email || !pass) {
          setModalStatus("Enter both email and password.", true);
          return;
        }
        setBusy(true);
        setModalStatus(isSignup ? "Creating PhysPy Cloud account…" : "Signing in…");
        try {
          if (isSignup) {
            await firebaseCloud.signUpCloud(email, pass);
          } else {
            await firebaseCloud.signInCloud(email, pass);
          }
          setModalStatus("");
          await refreshCloudList();
        } catch (err) {
          setModalStatus(`Authentication failed: ${String(err)}`, true);
        } finally {
          setBusy(false);
        }
      };

      authForm.addEventListener("submit", (e) => {
        e.preventDefault();
        if (!busy) void doAuth(false);
      });
      signUpBtn.addEventListener("click", () => {
        if (!busy) void doAuth(true);
      });

      actions.append(signInBtn, signUpBtn);
      authForm.append(emailInput, passInput, actions);
      cloudListEl.appendChild(authForm);
      return;
    }

    const access = await checkProAccess();
    if (!access.ok) {
      const msg = document.createElement("span");
      msg.textContent = access.reason ?? "Pro plan required.";
      const settingsBtn = document.createElement("button");
      settingsBtn.type = "button";
      settingsBtn.textContent = "Cloud Settings…";
      settingsBtn.addEventListener("click", () => {
        if (dialog?.open) dialog.close();
        deps.openCloudSettings();
      });
      cloudAccountBarEl.append(msg, settingsBtn);
      return;
    }

    const accountSpan = document.createElement("span");
    accountSpan.textContent = `Signed in as ${access.email ?? "Pro user"} · Plan: Pro`;
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.textContent = "↻ Refresh";
    refreshBtn.addEventListener("click", () => {
      if (!busy) void refreshCloudList();
    });
    cloudAccountBarEl.append(accountSpan, refreshBtn);

    try {
      const items = await firebaseCloud.listCloudProjectSnapshots();
      renderCloudSnapshotsList(items);
    } catch (err) {
      setModalStatus(`Failed to load cloud snapshots: ${String(err)}`, true);
    }
  }

  async function handleCreate(): Promise<void> {
    const { projectId, paths } = currentProjectContext();
    if (paths.length === 0) {
      setModalStatus("Open a folder, file, or project before creating a snapshot.", true);
      return;
    }

    const note = noteInputEl?.value.trim() || undefined;
    setBusy(true);
    setModalStatus("");
    setProgress("Saving local snapshot…", null);
    try {
      const res = await backend.createSnapshot(projectId, paths, note);
      if (noteInputEl) noteInputEl.value = "";
      const sizeStr = formatSnapshotBytes(res.total_bytes_processed);
      const summary = `Saved snapshot ${res.short_id} (${res.total_files_processed} files${sizeStr ? `, ${sizeStr}` : ""}).`;
      setModalStatus(summary);
      deps.setStatus(summary);
      await refreshList();
    } catch (err) {
      setModalStatus(`Failed to create snapshot: ${String(err)}`, true);
    } finally {
      clearProgress();
      setBusy(false);
    }
  }

  async function handleUploadToCloud(projectId: string, snap: backend.SnapshotInfo): Promise<void> {
    const access = await checkProAccess();
    if (!access.ok) {
      setModalStatus(access.reason ?? "Pro plan required for Cloud Upload.", true);
      return;
    }

    const { roots, displayName, openTabPaths } = currentProjectContext();
    if (roots.length === 0) {
      setModalStatus("Open a workspace or project before uploading to cloud.", true);
      return;
    }

    const rootInputs: backend.SnapshotRootInput[] = roots.map((r) => ({
      name: getWorkspaceRootDisplayName(r),
      kind: r.kind,
      original_path: r.path,
    }));

    setBusy(true);
    setModalStatus("");
    setProgress(`Packing snapshot ${snap.short_id} for Cloud upload…`, null);
    let tempArchivePath: string | null = null;
    try {
      const exported = await backend.exportSnapshotArchive({
        projectId,
        snapshotId: snap.id,
        projectName: displayName,
        roots: rootInputs,
        tabs: openTabPaths,
        activeTabPath: deps.getActiveTabPath(),
      });
      tempArchivePath = exported.archive_path;

      const maxBytes = 25 * 1024 * 1024;
      if (exported.size_bytes > maxBytes) {
        throw new Error(
          `Snapshot archive is ${formatSnapshotBytes(exported.size_bytes)}, exceeding the 25 MB Cloud limit.`,
        );
      }

      const totalStr = formatSnapshotBytes(exported.size_bytes);
      setProgress(`Uploading ${totalStr} to PhysPy Cloud…`, 0);
      const bytes = await backend.readBinaryFile(exported.archive_path, null);
      await firebaseCloud.uploadProjectSnapshot(
        {
          projectId,
          projectName: displayName,
          snapshotId: snap.id,
          note: snap.note,
          rootsCount: exported.roots_count,
          snapshotTime: snap.time,
        },
        new Uint8Array(bytes),
        (loaded, total) => {
          const pct = total > 0 ? (loaded / total) * 100 : null;
          setProgress(
            `Uploading ${formatSnapshotBytes(loaded)} / ${formatSnapshotBytes(total || exported.size_bytes)}…`,
            pct,
          );
        },
      );

      const msg = `Uploaded snapshot ${snap.short_id} (${totalStr}) to PhysPy Cloud.`;
      setModalStatus(msg);
      deps.setStatus(msg);
    } catch (err) {
      setModalStatus(`Cloud upload failed: ${String(err)}`, true);
    } finally {
      clearProgress();
      if (tempArchivePath) {
        await backend.removeTempSnapshotArchive(tempArchivePath).catch(() => {});
      }
      setBusy(false);
    }
  }

  async function handleImportFromCloud(item: firebaseCloud.CloudProjectSnapshotItem): Promise<void> {
    const targetDir = await backend.pickFolder();
    if (!targetDir) return;

    setBusy(true);
    setModalStatus("");
    setProgress(`Downloading "${item.projectName}" (${formatSnapshotBytes(item.sizeBytes)})…`, 0);
    try {
      const bytes = await firebaseCloud.downloadCloudProjectSnapshot(
        item.id,
        (loaded, total) => {
          const denom = total || item.sizeBytes;
          const pct = denom > 0 ? (loaded / denom) * 100 : null;
          setProgress(
            `Downloading ${formatSnapshotBytes(loaded)}${denom > 0 ? ` / ${formatSnapshotBytes(denom)}` : ""}…`,
            pct,
          );
        },
        item.sizeBytes,
      );
      setProgress("Extracting project and remapping workspace paths…", null);
      const imported = await backend.importSnapshotArchive(bytes, targetDir);
      if (dialog?.open) dialog.close();
      await deps.openProjectFile(imported.project_file_path);
      deps.setStatus(
        `Imported "${imported.project_name}" (${imported.roots_count} roots) to ${imported.target_dir}`,
      );
    } catch (err) {
      setModalStatus(`Cloud import failed: ${String(err)}`, true);
    } finally {
      clearProgress();
      setBusy(false);
    }
  }

  async function handleDeleteCloud(item: firebaseCloud.CloudProjectSnapshotItem): Promise<void> {
    const confirmed = await confirmAction({
      title: "Delete Cloud Snapshot",
      message: `Permanently delete cloud snapshot "${item.projectName}" (${item.note || item.snapshotId.slice(0, 8)})?`,
      confirmLabel: "Delete",
    });
    if (!confirmed) return;

    setBusy(true);
    setModalStatus("Deleting cloud snapshot…");
    try {
      await firebaseCloud.deleteCloudProjectSnapshot(item.id);
      setModalStatus("Deleted cloud snapshot.");
      await refreshCloudList();
    } catch (err) {
      setModalStatus(`Failed to delete cloud snapshot: ${String(err)}`, true);
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore(projectId: string, snap: backend.SnapshotInfo): Promise<void> {
    const label = snap.note ? `"${snap.note}" (${snap.short_id})` : snap.short_id;
    const confirmed = await confirmAction({
      title: "Restore Snapshot",
      message: `Restore files from snapshot ${label} (${formatSnapshotTime(snap.time)})? Current modified files in the snapshotted paths will be overwritten.`,
      confirmLabel: "Restore",
    });
    if (!confirmed) return;

    setBusy(true);
    setModalStatus("");
    setProgress(`Restoring snapshot ${snap.short_id}…`, null);
    try {
      const res = await backend.restoreSnapshot(projectId, snap.id);
      await deps.onAfterRestore();
      const msg = `Restored snapshot ${snap.short_id} (${res.files_restored} files).`;
      setModalStatus(msg);
      deps.setStatus(msg);
    } catch (err) {
      setModalStatus(`Failed to restore snapshot: ${String(err)}`, true);
    } finally {
      clearProgress();
      setBusy(false);
    }
  }

  async function handleDelete(projectId: string, snap: backend.SnapshotInfo): Promise<void> {
    const label = snap.note ? `"${snap.note}" (${snap.short_id})` : snap.short_id;
    const confirmed = await confirmAction({
      title: "Delete Snapshot",
      message: `Permanently delete snapshot ${label}? This cannot be undone.`,
      confirmLabel: "Delete",
    });
    if (!confirmed) return;

    setBusy(true);
    setModalStatus(`Deleting snapshot ${snap.short_id}…`);
    try {
      await backend.deleteSnapshot(projectId, snap.id);
      setModalStatus(`Deleted snapshot ${snap.short_id}.`);
      deps.setStatus(`Deleted snapshot ${snap.short_id}`);
      await refreshList();
    } catch (err) {
      setModalStatus(`Failed to delete snapshot: ${String(err)}`, true);
    } finally {
      setBusy(false);
    }
  }

  tabLocalBtn?.addEventListener("click", () => {
    if (!busy && activeTab !== "local") switchTab("local");
  });
  tabCloudBtn?.addEventListener("click", () => {
    if (!busy && activeTab !== "cloud") switchTab("cloud");
  });

  createBtn?.addEventListener("click", () => {
    if (!busy) void handleCreate();
  });

  noteInputEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!busy) void handleCreate();
    }
  });

  const closeModal = () => {
    if (dialog?.open) dialog.close();
  };
  closeBtn?.addEventListener("click", closeModal);
  closeIconBtn?.addEventListener("click", closeModal);

  async function openSnapshotsModal(): Promise<void> {
    if (!dialog) return;
    setModalStatus("");
    if (!dialog.open) {
      dialog.showModal();
    }
    if (activeTab === "local") {
      await refreshList();
      noteInputEl?.focus();
    } else {
      await refreshCloudList();
    }
  }

  return { openSnapshotsModal };
}
