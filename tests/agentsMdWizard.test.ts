// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCallCloudAiChat, mockAiChat, mockReadFileByPath, mockWriteFileByPath, mockListDir } =
  vi.hoisted(() => ({
    mockCallCloudAiChat: vi.fn(),
    mockAiChat: vi.fn(),
    mockReadFileByPath: vi.fn(),
    mockWriteFileByPath: vi.fn(),
    mockListDir: vi.fn(),
  }));

vi.mock("../src/firebaseCloud", () => ({
  callCloudAiChat: mockCallCloudAiChat,
}));

vi.mock("../src/backend", () => ({
  inTauri: true,
  aiChat: mockAiChat,
  readFileByPath: mockReadFileByPath,
  writeFileByPath: mockWriteFileByPath,
  listDir: mockListDir,
}));

import {
  buildAgentsMdGenerationPrompt,
  buildDefaultAgentsMdTemplate,
  createAgentsMdWizardController,
  hasAgentsMdBeenPrompted,
  markAgentsMdPrompted,
  stripMarkdownCodeFence,
} from "../src/ui/agentsMdWizard";

function setupDialogDom() {
  document.body.innerHTML = `
    <dialog id="agents-md-wizard-dialog">
      <form id="agents-md-wizard-form">
        <p id="agents-wizard-target"></p>
        <textarea id="agents-wizard-goal"></textarea>
        <div id="agents-wizard-preview-wrap" hidden>
          <textarea id="agents-wizard-preview"></textarea>
        </div>
        <p id="agents-wizard-status"></p>
        <button type="button" id="btn-agents-wizard-skip"></button>
        <button type="button" id="btn-agents-wizard-template"></button>
        <button type="button" id="btn-agents-wizard-generate"></button>
        <button type="submit" id="btn-agents-wizard-save" hidden></button>
      </form>
    </dialog>
  `;

  const dialog = document.getElementById("agents-md-wizard-dialog") as HTMLDialogElement;
  dialog.showModal = vi.fn(() => {
    dialog.setAttribute("open", "");
  });
  dialog.close = vi.fn(() => {
    dialog.removeAttribute("open");
  });

  const refreshFileTree = vi.fn(async () => {});
  const openFileByPath = vi.fn(async () => {});
  const setStatus = vi.fn();

  const ctrl = createAgentsMdWizardController({
    dialog,
    form: document.getElementById("agents-md-wizard-form") as HTMLFormElement,
    targetEl: document.getElementById("agents-wizard-target") as HTMLParagraphElement,
    goalInput: document.getElementById("agents-wizard-goal") as HTMLTextAreaElement,
    previewWrap: document.getElementById("agents-wizard-preview-wrap") as HTMLDivElement,
    previewInput: document.getElementById("agents-wizard-preview") as HTMLTextAreaElement,
    statusEl: document.getElementById("agents-wizard-status") as HTMLParagraphElement,
    btnSkip: document.getElementById("btn-agents-wizard-skip") as HTMLButtonElement,
    btnTemplate: document.getElementById("btn-agents-wizard-template") as HTMLButtonElement,
    btnGenerate: document.getElementById("btn-agents-wizard-generate") as HTMLButtonElement,
    btnSave: document.getElementById("btn-agents-wizard-save") as HTMLButtonElement,
    getActiveAiProvider: () => "physpy_cloud",
    requireTauri: () => true,
    refreshFileTree,
    openFileByPath,
    setStatus,
  });

  return { dialog, ctrl, refreshFileTree, openFileByPath, setStatus };
}

describe("agentsMdWizard helpers", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("tracks prompted folder/project keys in storage", () => {
    expect(hasAgentsMdBeenPrompted("/proj/lab1")).toBe(false);
    markAgentsMdPrompted(["/proj/lab1/"]);
    expect(hasAgentsMdBeenPrompted("/proj/lab1")).toBe(true);
  });

  it("strips optional markdown code fences", () => {
    expect(stripMarkdownCodeFence("```markdown\n# AGENTS.md\n- Rule\n```")).toBe(
      "# AGENTS.md\n- Rule",
    );
    expect(stripMarkdownCodeFence("# AGENTS.md\n- Plain")).toBe("# AGENTS.md\n- Plain");
  });

  it("builds default template and generation prompt", () => {
    const tpl = buildDefaultAgentsMdTemplate("Optyka", "Analiza soczewek");
    expect(tpl).toContain("# AGENTS.md — Optyka");
    expect(tpl).toContain("Analiza soczewek");

    const prompt = buildAgentsMdGenerationPrompt("Optyka", "Symulacje falowe", ["main.ppy", "data/"]);
    expect(prompt).toContain("Optyka");
    expect(prompt).toContain("Symulacje falowe");
    expect(prompt).toContain("- main.ppy");
  });
});

describe("createAgentsMdWizardController", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("skips prompting if AGENTS.md already exists on disk", async () => {
    const { dialog, ctrl } = setupDialogDom();
    mockReadFileByPath.mockResolvedValueOnce("# Existing AGENTS.md");

    await ctrl.maybePromptForFolderOrProject({
      kind: "folder",
      folderPath: "/proj/existing",
      displayName: "existing",
      key: "/proj/existing",
    });

    expect(dialog.showModal).not.toHaveBeenCalled();
    expect(hasAgentsMdBeenPrompted("/proj/existing")).toBe(true);
  });

  it("opens wizard on first open when AGENTS.md is missing, generates via AI, and saves", async () => {
    const { dialog, ctrl, refreshFileTree, openFileByPath } = setupDialogDom();
    mockReadFileByPath.mockRejectedValueOnce(new Error("ENOENT"));
    mockListDir.mockResolvedValueOnce([{ name: "lab.ppy", path: "/proj/new/lab.ppy", is_dir: false }]);
    mockCallCloudAiChat.mockResolvedValueOnce({
      reply: "```markdown\n# AGENTS.md\n- Używaj SI\n```",
      model: "gemini-2.5-flash",
    });
    mockWriteFileByPath.mockResolvedValueOnce(undefined);

    await ctrl.maybePromptForFolderOrProject({
      kind: "folder",
      folderPath: "/proj/new",
      displayName: "new",
      key: "/proj/new",
    });

    expect(dialog.showModal).toHaveBeenCalledTimes(1);

    // Second open of the same folder should not prompt again
    await ctrl.maybePromptForFolderOrProject({
      kind: "folder",
      folderPath: "/proj/new",
      displayName: "new",
      key: "/proj/new",
    });
    expect(dialog.showModal).toHaveBeenCalledTimes(1);

    const goalInput = document.getElementById("agents-wizard-goal") as HTMLTextAreaElement;
    goalInput.value = "Obliczenia w SI po polsku";
    (document.getElementById("btn-agents-wizard-generate") as HTMLButtonElement).click();

    await vi.waitFor(() => {
      expect(mockCallCloudAiChat).toHaveBeenCalledTimes(1);
    });

    const previewWrap = document.getElementById("agents-wizard-preview-wrap") as HTMLDivElement;
    const previewInput = document.getElementById("agents-wizard-preview") as HTMLTextAreaElement;
    expect(previewWrap.hidden).toBe(false);
    expect(previewInput.value).toBe("# AGENTS.md\n- Używaj SI");

    const form = document.getElementById("agents-md-wizard-form") as HTMLFormElement;
    form.dispatchEvent(new Event("submit", { cancelable: true }));

    await vi.waitFor(() => {
      expect(mockWriteFileByPath).toHaveBeenCalledWith(
        "/proj/new/AGENTS.md",
        "# AGENTS.md\n- Używaj SI\n",
      );
      expect(refreshFileTree).toHaveBeenCalledTimes(1);
      expect(openFileByPath).toHaveBeenCalledWith("/proj/new/AGENTS.md");
    });
  });

  it("opens in regenerate mode with existing AGENTS.md content and updates it via AI", async () => {
    const { dialog, ctrl } = setupDialogDom();
    mockReadFileByPath.mockResolvedValueOnce("# Existing\n- Old rule");
    mockListDir.mockResolvedValueOnce([]);
    mockCallCloudAiChat.mockResolvedValueOnce({
      reply: "# Updated\n- New rule",
      model: "gemini-2.5-flash",
    });

    await ctrl.openForPathOrFolder("/proj/existing/AGENTS.md");

    expect(dialog.showModal).toHaveBeenCalledTimes(1);
    const previewWrap = document.getElementById("agents-wizard-preview-wrap") as HTMLDivElement;
    const previewInput = document.getElementById("agents-wizard-preview") as HTMLTextAreaElement;
    const btnGen = document.getElementById("btn-agents-wizard-generate") as HTMLButtonElement;
    expect(previewWrap.hidden).toBe(false);
    expect(previewInput.value).toBe("# Existing\n- Old rule");
    expect(btnGen.textContent).toBe("Przegeneruj z AI ✨");

    const goalInput = document.getElementById("agents-wizard-goal") as HTMLTextAreaElement;
    goalInput.value = "Dodaj regułę o jednostkach CGS";
    btnGen.click();

    await vi.waitFor(() => {
      expect(mockCallCloudAiChat).toHaveBeenCalledTimes(1);
    });
    const sentPrompt = mockCallCloudAiChat.mock.calls[0][0].messages[0].content as string;
    expect(sentPrompt).toContain("# Existing\n- Old rule");
    expect(sentPrompt).toContain("Dodaj regułę o jednostkach CGS");
    expect(previewInput.value).toBe("# Updated\n- New rule");
  });
});
