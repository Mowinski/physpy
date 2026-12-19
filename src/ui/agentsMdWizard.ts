import { AGENTS_MD_FILENAME } from "../agentsMd";
import * as backend from "../backend";
import { callCloudAiChat } from "../firebaseCloud";

const PROMPTED_STORAGE_KEY = "physpy_agents_md_prompted_v1";

export interface AgentsMdWizardTarget {
  kind: "folder" | "project";
  folderPath: string;
  displayName: string;
  key: string;
}

export interface AgentsMdWizardDeps {
  dialog: HTMLDialogElement;
  form: HTMLFormElement;
  targetEl: HTMLParagraphElement;
  goalInput: HTMLTextAreaElement;
  previewWrap: HTMLDivElement;
  previewInput: HTMLTextAreaElement;
  statusEl: HTMLParagraphElement;
  btnSkip: HTMLButtonElement;
  btnTemplate: HTMLButtonElement;
  btnGenerate: HTMLButtonElement;
  btnSave: HTMLButtonElement;
  getActiveAiProvider: () => string;
  requireTauri: () => boolean;
  refreshFileTree: () => Promise<void>;
  openFileByPath: (path: string) => Promise<void>;
  setStatus: (text: string) => void;
  attachDialogLightDismiss?: (dialog: HTMLDialogElement) => void;
  storage?: Storage;
}

export interface AgentsMdWizardController {
  maybePromptForFolderOrProject: (target: AgentsMdWizardTarget) => Promise<void>;
  openForTarget: (target: AgentsMdWizardTarget) => void;
}

function normalizeKey(value: string): string {
  const slashed = value.trim().replace(/\\/g, "/");
  if (slashed.length > 1 && !/^[A-Za-z]:\/$/.test(slashed)) {
    return slashed.replace(/\/+$/, "");
  }
  return slashed;
}

export function joinAgentsMdFilePath(folderPath: string): string {
  const trimmed = folderPath.trim();
  if (!trimmed) return AGENTS_MD_FILENAME;
  if (trimmed.endsWith("/") || trimmed.endsWith("\\")) {
    return `${trimmed}${AGENTS_MD_FILENAME}`;
  }
  const sep = trimmed.includes("\\") && !trimmed.includes("/") ? "\\" : "/";
  return `${trimmed}${sep}${AGENTS_MD_FILENAME}`;
}

export function loadPromptedAgentsMdKeys(storage: Storage = localStorage): Set<string> {
  try {
    const raw = storage.getItem(PROMPTED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map(normalizeKey),
    );
  } catch {
    return new Set();
  }
}

export function hasAgentsMdBeenPrompted(key: string, storage: Storage = localStorage): boolean {
  const norm = normalizeKey(key);
  if (!norm) return false;
  return loadPromptedAgentsMdKeys(storage).has(norm);
}

export function markAgentsMdPrompted(keys: string[], storage: Storage = localStorage): void {
  const set = loadPromptedAgentsMdKeys(storage);
  for (const k of keys) {
    const norm = normalizeKey(k);
    if (norm) set.add(norm);
  }
  try {
    storage.setItem(PROMPTED_STORAGE_KEY, JSON.stringify([...set]));
  } catch {
    // Ignore storage quota errors
  }
}

export function stripMarkdownCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i);
  return match ? match[1].trim() : trimmed;
}

export function buildDefaultAgentsMdTemplate(displayName: string, userGoal?: string): string {
  const cleanGoal = userGoal?.trim();
  const lines = [
    `# AGENTS.md — ${displayName}`,
    "",
    "## Cel projektu",
    cleanGoal || "Opisz tutaj główny cel projektu, eksperymentu lub obliczeń.",
    "",
    "## Konwencje i zasady dla AI",
    "- Używaj spójnego układu jednostek (domyślnie SI) oraz jawnie podawaj jednostki zmiennych.",
    "- W wykresach `matplotlib` dodawaj czytelne tytuły, opisy osi z jednostkami i siatkę.",
    "- Uwzględniaj niepewności pomiarowe tam, gdzie ma to zastosowanie.",
    "",
  ];
  return lines.join("\n");
}

export function buildAgentsMdGenerationPrompt(
  displayName: string,
  userGoal: string,
  topLevelFiles: string[],
): string {
  const filesSection =
    topLevelFiles.length > 0
      ? `Pliki i katalogi w folderze projektu:\n${topLevelFiles.slice(0, 25).map((f) => `- ${f}`).join("\n")}`
      : "Folder projektu nie zawiera jeszcze żadnych widocznych plików.";

  return [
    `Wygeneruj plik \`AGENTS.md\` dla projektu PhysPy o nazwie "${displayName}".`,
    `Plik \`AGENTS.md\` będzie automatycznie dołączany do instrukcji systemowych asystenta LLM podczas pracy w tym projekcie (analiza fizyczna, skrypty Python/PhysPy, wykresy, dokumentacja LaTeX/Markdown).`,
    "",
    "Opis od użytkownika (co chce robić w tym projekcie):",
    userGoal.trim(),
    "",
    filesSection,
    "",
    "Wymagania dotyczące wyniku:",
    "- Zwróć WYŁĄCZNIE gotową treść pliku `AGENTS.md` w formacie Markdown (bez komentarza przed ani po).",
    "- Użyj języka pasującego do opisu użytkownika.",
    "- Bądź zwięzły, konkretny i praktyczny (nagłówki + punktory z zasadami dla LLM: konwencje kodu/jednostek, wykresy, język, struktura obliczeń).",
  ].join("\n");
}

export function createAgentsMdWizardController(
  deps: AgentsMdWizardDeps,
): AgentsMdWizardController {
  const storage = deps.storage ?? localStorage;
  let activeTarget: AgentsMdWizardTarget | null = null;
  let activeAgentsPath = "";
  let busy = false;

  deps.attachDialogLightDismiss?.(deps.dialog);

  function setBusy(nextBusy: boolean, statusText = "", isError = false): void {
    busy = nextBusy;
    deps.goalInput.disabled = nextBusy;
    deps.previewInput.disabled = nextBusy;
    deps.btnSkip.disabled = nextBusy;
    deps.btnTemplate.disabled = nextBusy;
    deps.btnGenerate.disabled = nextBusy;
    deps.btnSave.disabled = nextBusy;
    deps.btnGenerate.textContent = nextBusy ? "Generowanie…" : "Wygeneruj z AI ✨";
    deps.statusEl.textContent = statusText;
    deps.statusEl.className = isError ? "dialog-error" : "dialog-hint";
  }

  function openForTarget(target: AgentsMdWizardTarget): void {
    activeTarget = target;
    activeAgentsPath = joinAgentsMdFilePath(target.folderPath);
    markAgentsMdPrompted([target.key, target.folderPath], storage);

    const kindLabel = target.kind === "project" ? "projekt" : "folder";
    deps.targetEl.textContent = `Otwarto nowy ${kindLabel}: ${target.displayName} (${activeAgentsPath})`;
    deps.goalInput.value = "";
    deps.previewInput.value = "";
    deps.previewWrap.hidden = true;
    deps.btnSave.hidden = true;
    setBusy(false, "");

    deps.dialog.returnValue = "";
    deps.dialog.showModal();
    deps.goalInput.focus();
  }

  async function maybePromptForFolderOrProject(target: AgentsMdWizardTarget): Promise<void> {
    if (!backend.inTauri) return;
    if (!target.folderPath.trim()) return;
    if (hasAgentsMdBeenPrompted(target.key, storage) || hasAgentsMdBeenPrompted(target.folderPath, storage)) {
      return;
    }

    const candidatePath = joinAgentsMdFilePath(target.folderPath);
    try {
      await backend.readFileByPath(candidatePath);
      // AGENTS.md already exists — remember so we don't prompt later.
      markAgentsMdPrompted([target.key, target.folderPath], storage);
      return;
    } catch {
      // File does not exist yet — prompt the user.
    }

    if (deps.dialog.open) return;
    openForTarget(target);
  }

  async function saveContentAndOpen(content: string): Promise<void> {
    if (!activeTarget || !activeAgentsPath) return;
    if (!deps.requireTauri()) return;
    const normalized = content.trimEnd() + "\n";
    try {
      await backend.writeFileByPath(activeAgentsPath, normalized);
      deps.dialog.close();
      await deps.refreshFileTree();
      await deps.openFileByPath(activeAgentsPath);
      deps.setStatus(`Utworzono ${activeAgentsPath}`);
    } catch (err) {
      setBusy(false, `Nie udało się zapisać pliku AGENTS.md: ${String(err)}`, true);
    }
  }

  async function generateWithAi(): Promise<void> {
    if (!activeTarget || busy) return;
    const goal = deps.goalInput.value.trim();
    if (!goal) {
      setBusy(false, "Opisz krótko, co chcesz robić w tym projekcie, lub wybierz „Pusty szablon”.", true);
      deps.goalInput.focus();
      return;
    }

    setBusy(true, "Generowanie AGENTS.md przez AI…", false);

    let topLevelFiles: string[] = [];
    try {
      const entries = await backend.listDir(activeTarget.folderPath);
      topLevelFiles = entries
        .filter((e) => !e.name.startsWith("."))
        .slice(0, 25)
        .map((e) => (e.is_dir ? `${e.name}/` : e.name));
    } catch {
      // Ignore directory listing failures
    }

    const prompt = buildAgentsMdGenerationPrompt(activeTarget.displayName, goal, topLevelFiles);
    const activeProvider = deps.getActiveAiProvider();

    try {
      const res =
        activeProvider === "physpy_cloud"
          ? await callCloudAiChat({
              messages: [{ role: "user", content: prompt }],
              notebookSource: "",
              exports: {},
              contextFiles: [],
              extraSystemPrompt: "",
            })
          : await backend.aiChat({
              messages: [{ role: "user", content: prompt }],
              notebookSource: "",
              exports: {},
              contextFiles: [],
              workspaceDir: activeTarget.folderPath,
              extraSystemPrompt: "",
            });

      const generated = stripMarkdownCodeFence(res.reply);
      deps.previewInput.value = generated || buildDefaultAgentsMdTemplate(activeTarget.displayName, goal);
      deps.previewWrap.hidden = false;
      deps.btnSave.hidden = false;
      setBusy(false, "Gotowe — możesz przejrzeć i edytować treść przed zapisem.", false);
      deps.previewInput.focus();
    } catch (err) {
      setBusy(false, `Błąd generowania AI: ${String(err)}`, true);
    }
  }

  deps.btnSkip.addEventListener("click", () => {
    if (!busy) deps.dialog.close();
  });

  deps.btnTemplate.addEventListener("click", () => {
    if (busy || !activeTarget) return;
    const content = buildDefaultAgentsMdTemplate(activeTarget.displayName, deps.goalInput.value);
    void saveContentAndOpen(content);
  });

  deps.btnGenerate.addEventListener("click", () => {
    void generateWithAi();
  });

  deps.form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy) return;
    if (!deps.previewWrap.hidden && deps.previewInput.value.trim()) {
      void saveContentAndOpen(deps.previewInput.value);
    } else {
      void generateWithAi();
    }
  });

  deps.dialog.addEventListener("close", () => {
    deps.dialog.returnValue = "";
  });

  return {
    maybePromptForFolderOrProject,
    openForTarget,
  };
}
