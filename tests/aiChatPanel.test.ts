// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAiChatPanelController } from "../src/ui/aiChatPanel";
import type { TabDoc } from "../src/types";

const aiChatMock = vi.fn();

vi.mock("../src/backend", () => ({
  inTauri: false,
  aiChat: (...args: unknown[]) => aiChatMock(...args),
  listDir: vi.fn(async () => []),
  readFileByPath: vi.fn(async () => ""),
  writeFileByPath: vi.fn(async () => {}),
  pickContextFiles: vi.fn(async () => []),
}));

vi.mock("../src/firebaseCloud", () => ({
  callCloudAiChat: vi.fn(),
}));

const SAMPLE_PPY = [
  "# %% Pomiary",
  "export m = 2 [kg]",
  "",
  "# %% [markdown] Notatka",
  "# Opis eksperymentu",
  "",
  "# %% Obliczenia",
  "v = 3 [m/s]",
  "E = 0.5 * m * v^2",
  "",
].join("\n");

function mountAiChatDom(): void {
  document.body.innerHTML = `
    <button id="btn-ai-chat" aria-expanded="false"></button>
    <aside id="ai-chat-pane" hidden>
      <div id="ai-chat-resizer"></div>
      <button id="btn-ai-new-session"></button>
      <button id="btn-ai-delete-session"></button>
      <button id="btn-close-ai-chat"></button>
      <button id="btn-ai-history-toggle" aria-expanded="false">
        <span id="ai-chat-active-title"></span>
        <span id="ai-chat-session-count">1</span>
      </button>
      <input id="ai-chat-active-rename-input" hidden />
      <button id="btn-ai-rename-active"></button>
      <button id="btn-ai-pin-active"></button>
      <div id="ai-chat-history-panel" hidden>
        <input id="ai-chat-session-search" />
        <button id="btn-ai-history-close"></button>
        <div id="ai-chat-history-list"></div>
      </div>
      <div id="ai-chat-messages"></div>
      <div id="ai-chat-attachments" hidden></div>
      <button id="btn-ai-chat-attach">📎 Files</button>
      <span id="ai-chat-token-est">~0 tok</span>
      <div id="ai-chat-file-picker" hidden>
        <input id="ai-chat-file-filter" />
        <button id="btn-ai-chat-browse">Browse…</button>
        <button id="btn-ai-chat-close-picker">✕</button>
        <div id="ai-chat-file-picker-list"></div>
      </div>
      <textarea id="ai-chat-input"></textarea>
      <span id="ai-chat-status"></span>
      <button id="btn-ai-chat-voice"></button>
      <button id="btn-ai-chat-send"></button>
    </aside>
    <dialog id="ai-delete-session-dialog">
      <p id="ai-delete-session-desc"></p>
      <button id="btn-ai-delete-cancel"></button>
      <button id="btn-ai-delete-confirm"></button>
    </dialog>
  `;
}

describe("aiChatPanel file & .ppy cell context", () => {
  beforeEach(() => {
    localStorage.clear();
    aiChatMock.mockReset();
    aiChatMock.mockResolvedValue({ reply: "OK", model: "gemini-3.8-flash" });
    mountAiChatDom();
  });

  function setupController(tabs: TabDoc[]) {
    return createAiChatPanelController({
      getCells: () => [],
      getTabs: () => tabs,
      getActiveTabId: () => tabs[0]?.id ?? 1,
      getRootDir: () => "/ws",
      getWorkspaceRoots: () => [],
      getExcludedWorkspacePaths: () => [],
      getActiveConfig: () => null,
      getSessionRuntimeExports: () => ({ m: "2 kg" }),
      getActiveAiProvider: () => "gemini",
      getActiveAiSystemPrompt: () => "",
      getActiveTabSerializedContent: () => tabs[0]?.content ?? "",
      getCsvEditor: () => ({ load: vi.fn() } as never),
      getLatexEditor: () => ({ load: vi.fn() } as never),
      loadDocumentIntoCells: vi.fn(),
      createCellCard: vi.fn() as never,
      renderTabsBar: vi.fn(),
      isSupportedFilePath: () => true,
      requireTauri: () => true,
      setDirty: vi.fn(),
      updateTitle: vi.fn(),
      markDirty: vi.fn(),
      setStatus: vi.fn(),
      refreshFileTree: vi.fn(async () => {}),
      transcribePromptDictation: vi.fn() as never,
      getVoiceSttModeSummary: () => ({ shortBadge: "Local", detail: "Local" } as never),
    });
  }

  it("does not implicitly send notebook context when no files are attached", async () => {
    const tab: TabDoc = {
      id: 1,
      kind: "notebook",
      path: "/ws/lab.ppy",
      untitledName: "Untitled-1.ppy",
      content: SAMPLE_PPY,
      dirty: false,
    };
    const ctrl = setupController([tab]);
    ctrl.toggle();

    expect(document.getElementById("ai-chat-include-ctx")).toBeNull();

    const input = document.getElementById("ai-chat-input") as HTMLTextAreaElement;
    input.value = "Hej";
    document.getElementById("btn-ai-chat-send")!.click();
    await vi.waitFor(() => expect(aiChatMock).toHaveBeenCalledTimes(1));

    const payload = aiChatMock.mock.calls[0][0];
    expect(payload.notebookSource).toBe("");
    expect(payload.exports).toEqual({});
    expect(payload.contextFiles).toEqual([]);
  });

  it("sends full .ppy file by default and supports selecting specific cells", async () => {
    const tab: TabDoc = {
      id: 1,
      kind: "notebook",
      path: "/ws/lab.ppy",
      untitledName: "Untitled-1.ppy",
      content: SAMPLE_PPY,
      dirty: false,
    };
    const ctrl = setupController([tab]);
    ctrl.toggle();

    // Open Files picker and attach lab.ppy
    document.getElementById("btn-ai-chat-attach")!.click();
    await vi.waitFor(() =>
      expect(document.querySelectorAll("#ai-chat-file-picker-list input[type=checkbox]").length).toBe(1),
    );
    const fileCb = document.querySelector("#ai-chat-file-picker-list input[type=checkbox]") as HTMLInputElement;
    fileCb.click();

    // Chip should default to "All cells ▾"
    const chipCellsBtn = document.querySelector(".ai-chat-file-chip-cells-btn") as HTMLButtonElement;
    expect(chipCellsBtn).not.toBeNull();
    expect(chipCellsBtn.textContent).toContain("All cells");

    // Sending with default selection sends full raw .ppy file + active runtime exports
    const input = document.getElementById("ai-chat-input") as HTMLTextAreaElement;
    input.value = "Sprawdź cały plik";
    document.getElementById("btn-ai-chat-send")!.click();
    await vi.waitFor(() => expect(aiChatMock).toHaveBeenCalledTimes(1));

    const fullCall = aiChatMock.mock.calls[0][0];
    expect(fullCall.notebookSource).toBe("");
    expect(fullCall.exports).toEqual({ m: "2 kg" });
    expect(fullCall.contextFiles).toEqual([
      { path: "lab.ppy", content: SAMPLE_PPY, editable: true },
    ]);

    // Expand cell selector via chip button and uncheck cell #2
    (document.querySelector(".ai-chat-file-chip-cells-btn") as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(document.querySelectorAll(".ai-chat-cell-picker-item input[type=checkbox]").length).toBe(3),
    );
    const cellCheckboxes = Array.from(
      document.querySelectorAll(".ai-chat-cell-picker-item input[type=checkbox]"),
    ) as HTMLInputElement[];
    cellCheckboxes[1].click(); // uncheck cell #2 (Notatka)

    expect(document.querySelector(".ai-chat-file-chip-cells-btn")!.textContent).toContain("2/3 cells");

    // Send again -> should only include cells 1 and 3 as non-editable partial excerpt
    input.value = "Sprawdź komórki 1 i 3";
    document.getElementById("btn-ai-chat-send")!.click();
    await vi.waitFor(() => expect(aiChatMock).toHaveBeenCalledTimes(2));

    const partialCall = aiChatMock.mock.calls[1][0];
    expect(partialCall.contextFiles).toHaveLength(1);
    expect(partialCall.contextFiles[0].path).toBe("lab.ppy (cells 1, 3)");
    expect(partialCall.contextFiles[0].editable).toBe(false);
    expect(partialCall.contextFiles[0].content).toContain("export m = 2 [kg]");
    expect(partialCall.contextFiles[0].content).toContain("E = 0.5 * m * v^2");
    expect(partialCall.contextFiles[0].content).not.toContain("Opis eksperymentu");

    // Clicking "All" restores full-file mode
    const allBtn = Array.from(document.querySelectorAll(".ai-chat-cell-picker-action")).find(
      (b) => b.textContent === "All",
    ) as HTMLButtonElement;
    allBtn.click();
    expect(document.querySelector(".ai-chat-file-chip-cells-btn")!.textContent).toContain("All cells");
  });

  it("resets Files, cell selections, and picker state on new session and on file/tab switch", async () => {
    const tab: TabDoc = {
      id: 1,
      kind: "notebook",
      path: "/ws/lab.ppy",
      untitledName: "Untitled-1.ppy",
      content: SAMPLE_PPY,
      dirty: false,
    };
    const ctrl = setupController([tab]);
    ctrl.toggle();

    // Open picker, filter, attach file, select a subset of cells
    document.getElementById("btn-ai-chat-attach")!.click();
    const filterInput = document.getElementById("ai-chat-file-filter") as HTMLInputElement;
    filterInput.value = "lab";
    await vi.waitFor(() =>
      expect(document.querySelectorAll("#ai-chat-file-picker-list input[type=checkbox]").length).toBe(1),
    );
    (document.querySelector("#ai-chat-file-picker-list input[type=checkbox]") as HTMLInputElement).click();
    expect(document.getElementById("btn-ai-chat-attach")!.textContent).toBe("📎 Files (1)");
    expect((document.getElementById("ai-chat-attachments") as HTMLElement).hidden).toBe(false);

    // 1. Start a new session while picker is open -> Files & picker must reset cleanly
    document.getElementById("btn-ai-new-session")!.click();
    expect(document.getElementById("btn-ai-chat-attach")!.textContent).toBe("📎 Files");
    expect((document.getElementById("ai-chat-attachments") as HTMLElement).hidden).toBe(true);
    expect((document.getElementById("ai-chat-file-picker") as HTMLElement).hidden).toBe(true);
    expect(filterInput.value).toBe("");

    // Reopen picker -> checkbox must be unchecked
    document.getElementById("btn-ai-chat-attach")!.click();
    await vi.waitFor(() =>
      expect(document.querySelectorAll("#ai-chat-file-picker-list input[type=checkbox]").length).toBe(1),
    );
    const reopenedCb = document.querySelector("#ai-chat-file-picker-list input[type=checkbox]") as HTMLInputElement;
    expect(reopenedCb.checked).toBe(false);

    // Attach again, filter to 1 cell, then simulate switching to another file via clearAttachedFiles()
    reopenedCb.click();
    (document.querySelector(".ai-chat-file-chip-cells-btn") as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(document.querySelectorAll(".ai-chat-cell-picker-item input[type=checkbox]").length).toBe(3),
    );
    (document.querySelectorAll(".ai-chat-cell-picker-item input[type=checkbox]")[0] as HTMLInputElement).click();
    expect(document.getElementById("btn-ai-chat-attach")!.textContent).toBe("📎 Files (1)");

    ctrl.clearAttachedFiles();
    expect(document.getElementById("btn-ai-chat-attach")!.textContent).toBe("📎 Files");
    expect((document.getElementById("ai-chat-attachments") as HTMLElement).hidden).toBe(true);
    expect((document.getElementById("ai-chat-file-picker") as HTMLElement).hidden).toBe(true);

    // Sending a message now sends no attached files and no runtime exports
    const input = document.getElementById("ai-chat-input") as HTMLTextAreaElement;
    input.value = "Pytanie w nowym pliku";
    document.getElementById("btn-ai-chat-send")!.click();
    await vi.waitFor(() => expect(aiChatMock).toHaveBeenCalledTimes(1));
    expect(aiChatMock.mock.calls[0][0].contextFiles).toEqual([]);
    expect(aiChatMock.mock.calls[0][0].exports).toEqual({});
  });

  it("shows an in-chat thinking spinner bubble while waiting for AI response and removes it when done", async () => {
    let resolveAi!: (val: { reply: string; model: string }) => void;
    aiChatMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAi = resolve;
        }),
    );

    const ctrl = setupController([]);
    ctrl.toggle();

    const input = document.getElementById("ai-chat-input") as HTMLTextAreaElement;
    input.value = "Przeanalizujesz?";
    document.getElementById("btn-ai-chat-send")!.click();

    await vi.waitFor(() => {
      const thinkingEl = document.querySelector("#ai-chat-messages .ai-chat-msg-thinking");
      expect(thinkingEl).not.toBeNull();
      expect(thinkingEl!.querySelector(".ai-chat-spinner")).not.toBeNull();
      expect(thinkingEl!.textContent).toContain("Thinking…");
    });

    resolveAi({ reply: "Znalazłem błąd!", model: "gemini-3.8-flash" });

    await vi.waitFor(() => {
      expect(document.querySelector("#ai-chat-messages .ai-chat-msg-thinking")).toBeNull();
      expect(document.getElementById("ai-chat-messages")!.textContent).toContain("Znalazłem błąd!");
    });
  });

  it("resizes the AI Chat panel via left-edge handle, persists width, and resets on double-click", () => {
    Object.defineProperty(window, "innerWidth", { value: 1400, configurable: true });
    const ctrl = setupController([]);
    ctrl.toggle();

    const pane = document.getElementById("ai-chat-pane") as HTMLElement;
    const resizer = document.getElementById("ai-chat-resizer") as HTMLElement;
    pane.style.width = "390px";

    // Drag left by 160px -> width increases from 390px to 550px
    resizer.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: 900, bubbles: true }));
    expect(document.body.classList.contains("is-resizing-ai-chat")).toBe(true);
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 740, bubbles: true }));
    expect(pane.style.width).toBe("550px");
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(document.body.classList.contains("is-resizing-ai-chat")).toBe(false);
    expect(localStorage.getItem("physpy_ai_chat_width_v1")).toBe("550");

    // Drag right aggressively -> clamps to minimum 280px
    resizer.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: 740, bubbles: true }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 1300, bubbles: true }));
    expect(pane.style.width).toBe("280px");
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

    // Double-click resets to default 390px
    resizer.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(pane.style.width).toBe("390px");
    expect(localStorage.getItem("physpy_ai_chat_width_v1")).toBe("390");
  });
});
