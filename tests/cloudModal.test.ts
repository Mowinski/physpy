// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const firebaseMocks = vi.hoisted(() => ({
  getCurrentCloudUser: vi.fn(() => ({ uid: "u1", email: "phys@example.com" })),
  onCloudAuthChange: vi.fn((cb: (u: any) => void) => {
    cb({ uid: "u1", email: "phys@example.com" });
    return () => {};
  }),
  listMyPublishedReports: vi.fn(),
  publishHtmlReport: vi.fn(),
  deletePublishedReport: vi.fn(),
  getCloudAccountStatus: vi.fn(async () => ({
    uid: "u1",
    email: "phys@example.com",
    plan: "pro",
    aiRequestsToday: 1,
    aiDailyLimit: 100,
  })),
  signInCloud: vi.fn(),
  signUpCloud: vi.fn(),
  signOutCloud: vi.fn(),
}));

vi.mock("../src/firebaseCloud", () => firebaseMocks);

import { createCloudModalController } from "../src/ui/cloudModal";

function mountCloudModalDom(): void {
  document.body.innerHTML = `
    <dialog id="export-html-dialog">
      <form id="export-html-form">
        <input id="export-html-doc-title" />
        <select id="export-html-code-mode"><option value="folded">folded</option></select>
        <div id="export-html-cell-list"></div>
        <button type="button" id="btn-export-select-all"></button>
        <button type="button" id="btn-export-deselect-all"></button>
        <button type="button" id="btn-export-select-outputs"></button>
        <button type="button" id="btn-cancel-export-html"></button>
        <button type="button" id="btn-publish-html-cloud"></button>
      </form>
    </dialog>

    <dialog id="publish-cloud-dialog">
      <span id="cloud-user-badge"></span>
      <form id="cloud-auth-form">
        <input id="cloud-auth-email" />
        <input id="cloud-auth-password" />
        <p id="cloud-auth-error" hidden></p>
        <button type="button" id="btn-cloud-close-auth">Close</button>
        <button type="button" id="btn-cloud-signup">Create Account</button>
        <button type="submit" id="btn-cloud-signin">Sign In</button>
      </form>
      <div id="cloud-publish-view">
        <span id="cloud-quota-text"></span>
        <button type="button" id="btn-cloud-signout">Sign Out</button>
        <div id="cloud-result-box" hidden>
          <input id="cloud-result-url" readonly />
          <button type="button" id="btn-cloud-copy-url">Copy</button>
          <a id="cloud-result-open" href="#">Open</a>
        </div>
        <p id="cloud-publish-error" hidden></p>
        <button type="button" id="btn-cloud-refresh">Refresh</button>
        <div id="cloud-reports-list"></div>
        <button type="button" id="btn-cloud-close">Close</button>
        <button type="button" id="btn-cloud-publish-now">Publish Current Report</button>
      </div>
    </dialog>

    <select id="cfg-ai-provider"><option value="physpy_cloud">cloud</option></select>
    <div id="cfg-ai-cloud-panel">
      <div id="cfg-cloud-signed-out"></div>
      <div id="cfg-cloud-signed-in"></div>
      <input id="cfg-cloud-email" />
      <input id="cfg-cloud-password" />
      <p id="cfg-cloud-auth-error" hidden></p>
      <button type="button" id="btn-cfg-cloud-signin">Sign In</button>
      <button type="button" id="btn-cfg-cloud-signup">Create Account</button>
      <span id="cfg-cloud-user-info"></span>
      <button type="button" id="btn-cfg-cloud-signout">Sign Out</button>
    </div>
    <div id="cfg-ai-local-model-row"></div>
    <div id="cfg-ai-api-key-row"></div>
  `;

  for (const dlg of document.querySelectorAll<HTMLDialogElement>("dialog")) {
    dlg.showModal = vi.fn(() => {
      dlg.setAttribute("open", "");
    });
    dlg.close = vi.fn(() => {
      dlg.removeAttribute("open");
    });
  }
}

describe("cloudModal loading spinners and busy control locking", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mountCloudModalDom();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("shows spinners while loading reports and locks all controls + Escape while publishing", async () => {
    let resolveList!: (v: any) => void;
    firebaseMocks.listMyPublishedReports.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveList = r;
        }),
    );

    let resolvePublish!: (v: any) => void;
    firebaseMocks.publishHtmlReport.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolvePublish = r;
        }),
    );

    const mockCell = {
      id: 1,
      kind: "markdown",
      title: "Intro",
      view: { state: { doc: { toString: () => "# Hello", sliceString: () => "# Hello" } } },
      lastPlots: [],
      lastTables: [],
      lastFullStdout: "",
      lastNonTableStdout: "",
      lastLatex: null,
      lastStderr: "",
    } as any;

    const ctrl = createCloudModalController({
      getActiveTab: () => ({ kind: "python", untitledName: "report.ppy" }) as any,
      getCurrentPath: () => "/tmp/report.ppy",
      getCells: () => [mockCell],
      setStatus: vi.fn(),
      attachDialogLightDismiss: vi.fn(),
    });

    ctrl.openExportHtmlDialog();
    document.getElementById("btn-publish-html-cloud")!.click();

    // 1. While initial reports list is loading: spinner visible in list, quota, and refresh button
    const reportsList = document.getElementById("cloud-reports-list")!;
    const quotaText = document.getElementById("cloud-quota-text")!;
    const refreshBtn = document.getElementById("btn-cloud-refresh") as HTMLButtonElement;
    expect(reportsList.querySelector("progress.loading-spinner")).not.toBeNull();
    expect(quotaText.querySelector("progress.loading-spinner")).not.toBeNull();
    expect(refreshBtn.disabled).toBe(true);

    resolveList({
      plan: "pro",
      reportsCount: 0,
      maxReports: 50,
      reports: [],
    });
    await vi.waitFor(() => {
      expect(refreshBtn.disabled).toBe(false);
    });
    expect(reportsList.querySelector("progress.loading-spinner")).toBeNull();
    expect(quotaText.textContent).toContain("0 / 50 reports");

    // 2. Start publishing: all modal buttons & Escape cancel must be locked, publish button shows spinner
    firebaseMocks.listMyPublishedReports.mockResolvedValueOnce({
      plan: "pro",
      reportsCount: 1,
      maxReports: 50,
      reports: [
        {
          reportId: "abc123",
          title: "report",
          notebookName: "report.ppy",
          sizeBytes: 2048,
          views: 0,
          url: "https://physpy.app/r/abc123",
        },
      ],
    });

    const publishDialog = document.getElementById("publish-cloud-dialog") as HTMLDialogElement;
    const publishBtn = document.getElementById("btn-cloud-publish-now") as HTMLButtonElement;
    const closeBtn = document.getElementById("btn-cloud-close") as HTMLButtonElement;
    const signoutBtn = document.getElementById("btn-cloud-signout") as HTMLButtonElement;

    publishBtn.click();

    expect(publishDialog.dataset.busy).toBe("true");
    expect(publishBtn.disabled).toBe(true);
    expect(closeBtn.disabled).toBe(true);
    expect(signoutBtn.disabled).toBe(true);
    expect(refreshBtn.disabled).toBe(true);
    expect(publishBtn.querySelector("progress.loading-spinner")).not.toBeNull();
    expect(publishBtn.textContent).toContain("Publishing…");

    // Native Escape `cancel` event is prevented while busy
    const cancelEv = new Event("cancel", { cancelable: true });
    publishDialog.dispatchEvent(cancelEv);
    expect(cancelEv.defaultPrevented).toBe(true);

    // Clicking close while busy does NOT close dialog
    closeBtn.click();
    expect(publishDialog.close).not.toHaveBeenCalled();

    // 3. Complete publish: controls unlock, spinner clears, report link & list populate
    resolvePublish({ url: "https://physpy.app/r/abc123" });
    await vi.waitFor(() => {
      expect(publishDialog.dataset.busy).toBe("false");
    });

    expect(publishBtn.disabled).toBe(false);
    expect(closeBtn.disabled).toBe(false);
    expect(signoutBtn.disabled).toBe(false);
    expect(refreshBtn.disabled).toBe(false);
    expect(publishBtn.querySelector("progress.loading-spinner")).toBeNull();
    expect((document.getElementById("cloud-result-url") as HTMLInputElement).value).toBe(
      "https://physpy.app/r/abc123",
    );
    expect(reportsList.textContent).toContain("/r/abc123");
  });
});
