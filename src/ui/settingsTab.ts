import * as backend from "../backend";
import { refreshMathSymbolsEffect } from "../editor/mathSymbols";
import {
  PHYSICAL_CONSTANTS,
  getConstantOverrides,
  setConstantOverrides,
} from "../editor/symbols";
import {
  KEYBINDING_ACTIONS,
  UNBOUND_KEY,
  eventToKeybinding,
  findAllKeybindingConflicts,
  formatKeybindingBadge,
  formatKeybindingLabel,
  getKeybindingOverrides,
  isUnboundKey,
  isValidActionId,
  normalizeKeybinding,
  saveKeybindingsToStorage,
  setKeybindingOverrides,
  type KeybindingActionId,
} from "../keybindingsRegistry";
import type { CellState, TabDoc } from "../types";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const DEFAULT_AI_MODEL = "gemini-3.8-flash";
export const CONSTANTS_STORAGE_KEY = "physpy.constants.v1";

import type { WorkspaceRoot } from "../workspaceRoots";

export interface SettingsTabDeps {
  getCells: () => CellState[];
  getTabs: () => TabDoc[];
  getActiveTab: () => TabDoc | undefined;
  getRootDir: () => string | null;
  getCurrentPath: () => string | null;
  getCurrentConfig: () => backend.AppConfig | null;
  getActiveInterpreterPath: () => string | null;
  getActiveInterpreterInfo: () => backend.PythonInterpreterInfo | null;
  getSessionRuntimeExports: () => Record<string, string>;
  getWorkspaceRoots: () => WorkspaceRoot[];
  setWorkspaceRoots: (roots: WorkspaceRoot[]) => void;
  syncRootDirFromWorkspace: () => void;
  resetSession: (quiet?: boolean) => Promise<boolean>;
  setStatus: (text: string) => void;
  requireTauri: () => boolean;
  applyHierarchicalConfig: (workspaceDir: string | null, isInitialBoot?: boolean) => Promise<backend.AppConfig | null>;
  renderTabsBar: () => void;
  updateTitle: () => void;
  renderDrawerConstantsTable: () => void;
  setConstantsCountBadge: (count: number) => void;
  updateAiProviderRowsVisibility: () => void;
  updateActiveInterpreterUI: (info: backend.PythonInterpreterInfo, fileBound?: boolean) => void;
  renderSessionExports: (allExports?: Record<string, string>) => void;
  refreshFileTree: () => Promise<void>;
  openFileByPath: (path: string) => Promise<void>;
  saveSessionState: () => void;
  attachDialogLightDismiss: (dialog: HTMLDialogElement) => void;
}

export interface SettingsTabController {
  parseFiniteConstantValue: (raw: string) => number | null;
  applyConstantOverridesEverywhere: (overrides: Record<string, number>, syncWorker?: boolean) => void;
  loadSettingsScope: (scope: "global" | "workspace") => Promise<void>;
  saveSettingsScope: () => Promise<void>;
  refreshInterpreterBadge: () => Promise<void>;
  autoSelectWorkspacePython: (folderPath: string) => Promise<void>;
  openPythonDialog: () => Promise<boolean>;
  runManagedPythonSetup: (reset: boolean) => Promise<void>;
  getActiveSettingsScope: () => "global" | "workspace";
  setActiveSettingsScope: (scope: "global" | "workspace") => void;
}

export function createSettingsTabController(deps: SettingsTabDeps): SettingsTabController {
  let activeSettingsScope: "global" | "workspace" = "global";
  let fetchedAiModels: backend.GeminiModelInfo[] = [];

  const btnCfgScopeGlobal = $<HTMLButtonElement>("btn-cfg-scope-global");
  const btnCfgScopeWorkspace = $<HTMLButtonElement>("btn-cfg-scope-workspace");
  const cfgFilePathEl = $<HTMLElement>("cfg-file-path");
  const cfgFileBadgeEl = $<HTMLSpanElement>("cfg-file-badge");
  const cfgFontFamilyInput = $<HTMLInputElement>("cfg-font-family");
  const cfgFontSizeInput = $<HTMLInputElement>("cfg-font-size");
  const cfgMatrixFontSizeInput = $<HTMLInputElement>("cfg-matrix-font-size");
  const cfgLineNumbersInput = $<HTMLInputElement>("cfg-line-numbers");
  const cfgFormatOnSaveInput = $<HTMLInputElement>("cfg-format-on-save");
  const cfgTrimTrailingWhitespaceInput = $<HTMLInputElement>("cfg-trim-trailing-whitespace");
  const cfgHideUnsupportedFilesInput = $<HTMLInputElement>("cfg-hide-unsupported-files");
  const cfgIndentTypeSelect = $<HTMLSelectElement>("cfg-indent-type");
  const cfgTabSizeInput = $<HTMLInputElement>("cfg-tab-size");
  const cfgTabSizeRow = $<HTMLDivElement>("cfg-tab-size-row");
  const cfgPythonPathInput = $<HTMLInputElement>("cfg-python-path");
  const cfgStartupDirInput = $<HTMLInputElement>("cfg-startup-dir");
  const cfgStartupModeSelect = $<HTMLSelectElement>("cfg-startup-mode");
  const cfgStartupFileInput = $<HTMLInputElement>("cfg-startup-file");
  const cfgStartupFileRow = $<HTMLDivElement>("cfg-startup-file-row");
  const cfgAutoSaveSelect = $<HTMLSelectElement>("cfg-auto-save");
  const cfgAutoSaveDelayInput = $<HTMLInputElement>("cfg-auto-save-delay");
  const cfgAutoSaveDelayRow = $<HTMLDivElement>("cfg-auto-save-delay-row");
  const cfgAiProviderSelect = $<HTMLSelectElement>("cfg-ai-provider");
  const cfgAiModelSelect = $<HTMLSelectElement>("cfg-ai-model");
  const cfgAiModelInput = $<HTMLInputElement>("cfg-ai-model");
  const btnCfgAiRefreshModels = $<HTMLButtonElement>("btn-cfg-ai-refresh-models");
  const cfgAiModelsStatus = $<HTMLSpanElement>("cfg-ai-models-status");
  const cfgAiApiKeyInput = $<HTMLInputElement>("cfg-ai-api-key");
  const btnCfgAiToggleKey = $<HTMLButtonElement>("btn-cfg-ai-toggle-key");
  const cfgAiSystemPromptInput = $<HTMLInputElement>("cfg-ai-system-prompt");
  const cfgVoiceSttEngineSelect = $<HTMLSelectElement>("cfg-voice-stt-engine");
  const cfgVoiceCloudFallbackCheck = $<HTMLInputElement>("cfg-voice-cloud-fallback");
  const cfgVoiceWhisperModelInput = $<HTMLInputElement>("cfg-voice-whisper-model");
  const cfgConstantsFilterInput = $<HTMLInputElement>("cfg-constants-filter");
  const cfgConstantsListEl = $<HTMLDivElement>("cfg-constants-list");
  const btnCfgResetAllConstants = $<HTMLButtonElement>("btn-cfg-reset-all-constants");
  const tabCfgGeneral = $<HTMLButtonElement>("tab-cfg-general");
  const tabCfgKeybindings = $<HTMLButtonElement>("tab-cfg-keybindings");
  const settingsPaneGeneral = $<HTMLDivElement>("settings-pane-general");
  const settingsPaneKeybindings = $<HTMLDivElement>("settings-pane-keybindings");
  const cfgKbFilterInput = $<HTMLInputElement>("cfg-kb-filter");
  const cfgKbCategorySelect = $<HTMLSelectElement>("cfg-kb-category");
  const btnCfgResetAllKb = $<HTMLButtonElement>("btn-cfg-reset-all-kb");
  const cfgKbConflictsBanner = $<HTMLDivElement>("cfg-kb-conflicts-banner");
  const cfgKbListEl = $<HTMLDivElement>("cfg-kb-list");
  const cfgRawYamlInput = $<HTMLTextAreaElement>("cfg-raw-yaml");
  const pythonDialog = $<HTMLDialogElement>("python-dialog");
  const pythonListEl = $<HTMLDivElement>("python-list");
  const pythonCustomInput = $<HTMLInputElement>("python-custom-input");
  const pythonDialogError = $<HTMLParagraphElement>("python-dialog-error");
  deps.attachDialogLightDismiss(pythonDialog);


  function markSettingsTabDirty(isDirty: boolean) {
    const sTab = deps.getTabs().find((t) => t.kind === "settings");
    if (sTab) {
      sTab.dirty = isDirty;
      deps.updateTitle();
    }
  }

  function updateStartupFileRowVisibility() {
    if (cfgStartupFileRow) {
      cfgStartupFileRow.style.display =
        cfgStartupModeSelect.value === "file" ? "flex" : "none";
    }
  }

  function updateAutoSaveDelayRowVisibility() {
    if (cfgAutoSaveDelayRow) {
      cfgAutoSaveDelayRow.style.display =
        cfgAutoSaveSelect.value === "afterDelay" ? "flex" : "none";
    }
  }

  function updateTabSizeRowVisibility() {
    if (cfgTabSizeRow) {
      cfgTabSizeRow.style.display =
        cfgIndentTypeSelect.value === "spaces" ? "flex" : "none";
    }
  }

  const CONSTANTS_STORAGE_KEY = "physpy_constant_overrides_v1";
  let settingsConstantOverrides: Record<string, number> = {};

  function parseFiniteConstantValue(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }

  function applyConstantOverridesEverywhere(
    overrides: Record<string, number>,
    syncWorker = true,
  ) {
    setConstantOverrides(overrides);
    const active = getConstantOverrides();
    const count = Object.keys(active).length;
    deps.setConstantsCountBadge(count);

    for (const c of deps.getCells()) {
      c.view.dispatch({ effects: refreshMathSymbolsEffect.of(null) });
    }
    deps.renderDrawerConstantsTable();

    if (syncWorker && backend.inTauri) {
      void backend.setConstantOverrides(active);
    } else if (!backend.inTauri) {
      try {
        if (count > 0) {
          localStorage.setItem(CONSTANTS_STORAGE_KEY, JSON.stringify(active));
        } else {
          localStorage.removeItem(CONSTANTS_STORAGE_KEY);
        }
      } catch {
        // ignore storage errors
      }
    }
  }

  function renderSettingsConstantsTable() {
    if (!cfgConstantsListEl) return;
    const filter = (cfgConstantsFilterInput?.value ?? "").trim().toLowerCase();
    const table = document.createElement("table");
    table.className = "constants-table";
    table.innerHTML = `
      <thead>
        <tr>
          <th style="width: 120px;">Constant</th>
          <th>Description</th>
          <th style="width: 110px;">Unit</th>
          <th style="width: 145px;">Default</th>
          <th style="width: 220px;">Override Value</th>
        </tr>
      </thead>
    `;
    const tbody = document.createElement("tbody");
    for (const [name, info] of Object.entries(PHYSICAL_CONSTANTS)) {
      if (
        filter &&
        !name.toLowerCase().includes(filter) &&
        !info.label.toLowerCase().includes(filter) &&
        !info.unit.toLowerCase().includes(filter)
      ) {
        continue;
      }
      const hasOverride = Object.prototype.hasOwnProperty.call(settingsConstantOverrides, name);
      const tr = document.createElement("tr");
      if (hasOverride) tr.classList.add("is-overridden");

      const tdName = document.createElement("td");
      const code = document.createElement("code");
      code.textContent = `\\const{${name}}`;
      tdName.append(code);

      const tdLabel = document.createElement("td");
      tdLabel.textContent = info.label;

      const tdUnit = document.createElement("td");
      const unitCode = document.createElement("code");
      unitCode.textContent = info.unit;
      tdUnit.append(unitCode);

      const tdDefault = document.createElement("td");
      const defCode = document.createElement("code");
      defCode.textContent = String(info.value);
      tdDefault.append(defCode);

      const tdVal = document.createElement("td");
      const group = document.createElement("div");
      group.className = "constants-val-group";

      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "decimal";
      input.className = "constants-val-input";
      if (hasOverride) input.classList.add("is-overridden");
      input.placeholder = String(info.value);
      input.value = hasOverride ? String(settingsConstantOverrides[name]) : "";
      input.setAttribute("aria-label", `Override value for ${name}`);

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "constants-reset-btn";
      resetBtn.textContent = "↺";
      resetBtn.title = `Reset ${name} to ${info.value}`;
      resetBtn.disabled = !hasOverride;

      input.addEventListener("input", () => {
        const raw = input.value.trim();
        if (!raw) {
          delete settingsConstantOverrides[name];
          input.classList.remove("is-invalid", "is-overridden");
          tr.classList.remove("is-overridden");
          resetBtn.disabled = true;
          cfgRawYamlInput.value = buildYamlFromSettingsForm();
          markSettingsTabDirty(true);
          return;
        }
        const parsed = parseFiniteConstantValue(raw);
        if (parsed === null) {
          input.classList.add("is-invalid");
          return;
        }
        input.classList.remove("is-invalid");
        input.classList.add("is-overridden");
        tr.classList.add("is-overridden");
        resetBtn.disabled = false;
        settingsConstantOverrides[name] = parsed;
        cfgRawYamlInput.value = buildYamlFromSettingsForm();
        markSettingsTabDirty(true);
      });

      resetBtn.addEventListener("click", () => {
        delete settingsConstantOverrides[name];
        input.value = "";
        input.classList.remove("is-invalid", "is-overridden");
        tr.classList.remove("is-overridden");
        resetBtn.disabled = true;
        cfgRawYamlInput.value = buildYamlFromSettingsForm();
        markSettingsTabDirty(true);
      });

      group.append(input, resetBtn);
      tdVal.append(group);
      tr.append(tdName, tdLabel, tdUnit, tdDefault, tdVal);
      tbody.append(tr);
    }
    table.append(tbody);
    cfgConstantsListEl.innerHTML = "";
    cfgConstantsListEl.append(table);
  }

  function buildYamlFromSettingsForm(): string {
    const scopeTitle =
      activeSettingsScope === "workspace"
        ? "PhysPy Workspace Configuration (.physpy-config.yaml)"
        : "PhysPy Global Configuration (~/.physpy/config.yaml)";
    const fontFam = cfgFontFamilyInput.value.trim().replace(/'/g, "''");
    const fontSize = Number(cfgFontSizeInput.value) || 14.5;
    const matrixSize = Number(cfgMatrixFontSizeInput.value) || 135;
    const lineNums = cfgLineNumbersInput.checked;
    const formatOnSave = cfgFormatOnSaveInput.checked;
    const trimTrailingWhitespace = cfgTrimTrailingWhitespaceInput.checked;
    const hideUnsupported = cfgHideUnsupportedFilesInput.checked;
    const indentType = cfgIndentTypeSelect.value === "tab" ? "tab" : "spaces";
    const tabSize = Math.max(1, Math.min(16, Math.round(Number(cfgTabSizeInput.value) || 4)));
    const pyPath = cfgPythonPathInput.value.trim().replace(/"/g, '\\"');
    const startDir = (cfgStartupDirInput.value.trim() || "~").replace(/"/g, '\\"');
    const startMode = cfgStartupModeSelect.value || "restore";
    const startFile = cfgStartupFileInput.value.trim().replace(/"/g, '\\"');
    const autoSave = cfgAutoSaveSelect.value || "off";
    const autoSaveDelay = Number(cfgAutoSaveDelayInput.value) || 1000;
    const aiProvider = (cfgAiProviderSelect.value || "gemini").trim();
    const aiModel = (cfgAiModelInput.value.trim() || DEFAULT_AI_MODEL).replace(/"/g, '\\"');
    const aiApiKey = cfgAiApiKeyInput.value.trim().replace(/"/g, '\\"');
    const aiSystemPrompt = cfgAiSystemPromptInput.value.trim().replace(/"/g, '\\"');

    const lines = [
      `# ${scopeTitle}`,
      "",
      "# 1. Editor font family, size (px), and matrix KaTeX font size (%)",
      `font_family: '${fontFam}'`,
      `font_size: ${fontSize}`,
      `matrix_font_size: ${matrixSize}`,
      "",
      "# 2. Show line numbers in notebook deps.getCells() (true / false)",
      `line_numbers: ${lineNums}`,
      "",
      "# 3. Format code deps.getCells() on save (true / false)",
      `format_on_save: ${formatOnSave}`,
      `trim_trailing_whitespace: ${trimTrailingWhitespace}`,
      "",
      "# 3b. Hide unsupported file types from file explorer (true / false)",
      `hide_unsupported_files: ${hideUnsupported}`,
      "",
      "# 4. Indentation: spaces | tab, and spaces per Tab",
      `indent_type: ${indentType}`,
      `tab_size: ${tabSize}`,
      "",
      "# 5. Default Python interpreter path (leave empty for automatic detection)",
      `python_path: "${pyPath}"`,
      "",
      "# 4. Default directory where PhysPy opens on startup (~ expands to $HOME)",
      `startup_dir: "${startDir}"`,
      "",
      "# 5. What to open on startup: restore (previous session) | empty (nothing) | demo (demo.ppy) | file (startup_file)",
      `startup_mode: ${startMode}`,
      `startup_file: "${startFile}"`,
      "",
      "# 6. Auto Save: off (never) | afterDelay (every X ms) | onFocusChange | onWindowChange",
      `auto_save: ${autoSave}`,
      `auto_save_delay: ${autoSaveDelay}`,
      "",
      "# 7. AI Cell Assistant (Gemini)",
      `ai_provider: ${aiProvider}`,
      `ai_model: "${aiModel}"`,
    ];
    if (activeSettingsScope === "global" || aiApiKey) {
      lines.push(`ai_api_key: "${aiApiKey}"`);
    }
    const voiceSttEngine = (cfgVoiceSttEngineSelect.value || "auto").trim();
    const voiceCloudFallback = cfgVoiceCloudFallbackCheck.checked;
    const voiceWhisperModel = cfgVoiceWhisperModelInput.value
      .trim()
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"');
    lines.push(
      `ai_system_prompt: "${aiSystemPrompt}"`,
      `voice_stt_engine: ${voiceSttEngine}`,
      `voice_cloud_fallback: ${voiceCloudFallback}`,
      `voice_whisper_model: "${voiceWhisperModel}"`,
      "",
    );
    const constKeys = Object.keys(settingsConstantOverrides).sort();
    if (constKeys.length > 0) {
      lines.push("# 8. Physical Constants Overrides", "constants:");
      for (const k of constKeys) {
        lines.push(`  ${k}: ${settingsConstantOverrides[k]}`);
      }
      lines.push("");
    }
    const kbKeys = Object.keys(settingsKeybindingOverrides).sort();
    if (kbKeys.length > 0) {
      lines.push("# 9. Keybindings Overrides", "keybindings:");
      for (const k of kbKeys) {
        const escaped = settingsKeybindingOverrides[k].replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        lines.push(`  ${k}: "${escaped}"`);
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  function renderAiModelSelectOptions(selectedModel: string) {
    const target = selectedModel.trim() || DEFAULT_AI_MODEL;
    cfgAiModelInput.value = target;
    cfgAiModelSelect.innerHTML = "";

    const candidates: { id: string; label: string }[] =
      fetchedAiModels.length > 0
        ? fetchedAiModels.map((m) => ({
            id: m.id,
            label: m.display_name && m.display_name !== m.id ? `${m.id} — ${m.display_name}` : m.id,
          }))
        : [{ id: DEFAULT_AI_MODEL, label: `${DEFAULT_AI_MODEL} (Default)` }];

    const hasTarget = candidates.some((c) => c.id === target);
    if (!hasTarget && fetchedAiModels.length === 0) {
      candidates.unshift({ id: target, label: target });
    }

    for (const item of candidates) {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = item.label;
      cfgAiModelSelect.append(opt);
    }

    const customOpt = document.createElement("option");
    customOpt.value = "__custom__";
    customOpt.textContent = "Custom model ID…";
    cfgAiModelSelect.append(customOpt);

    if (candidates.some((c) => c.id === target)) {
      cfgAiModelSelect.value = target;
      cfgAiModelInput.hidden = true;
    } else {
      cfgAiModelSelect.value = "__custom__";
      cfgAiModelInput.hidden = false;
    }
  }

  async function refreshAiModelsList(silent = false) {
    if (!backend.inTauri) return;
    const currentModel = cfgAiModelInput.value.trim() || DEFAULT_AI_MODEL;
    const typedKey = cfgAiApiKeyInput.value.trim() || null;

    btnCfgAiRefreshModels.disabled = true;
    btnCfgAiRefreshModels.textContent = "Loading…";
    if (!silent) {
      cfgAiModelsStatus.textContent = "Fetching available models from Gemini API…";
      cfgAiModelsStatus.style.color = "";
    }
    try {
      const models = await backend.listAiModels(typedKey, deps.getRootDir());
      fetchedAiModels = models;
      renderAiModelSelectOptions(currentModel);
      cfgAiModelsStatus.textContent = `✓ Loaded ${models.length} models from Gemini API`;
      cfgAiModelsStatus.style.color = "#98c379";
    } catch (err) {
      if (!silent) {
        cfgAiModelsStatus.textContent = String(err);
        cfgAiModelsStatus.style.color = "#e06c75";
      }
    } finally {
      btnCfgAiRefreshModels.disabled = false;
      btnCfgAiRefreshModels.textContent = "↻ Fetch Models";
    }
  }

  function syncSettingsFormFromYamlText(yamlText: string) {
    let inConstantsSection = false;
    let inKeybindingsSection = false;
    const parsedConstants: Record<string, number> = {};
    const parsedKeybindings: Record<string, string> = {};
    for (const rawLine of yamlText.split("\n")) {
      const indent = rawLine.length - rawLine.trimStart().length;
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      if (indent === 0) {
        inConstantsSection = false;
        inKeybindingsSection = false;
      }
      const colonIdx = line.indexOf(":");
      if (colonIdx < 0) continue;
      const key = line.slice(0, colonIdx).trim();
      let val = line.slice(colonIdx + 1).trim();
      // Strip inline comment outside quotes
      if (!val.startsWith('"') && !val.startsWith("'")) {
        val = val.replace(/\s+#.*$/, "").trim();
      }
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1).replace(/\\"/g, '"').replace(/''/g, "'");
      }
      if (indent === 0 && key === "constants" && !val) {
        inConstantsSection = true;
        continue;
      }
      if (indent === 0 && key === "keybindings" && !val) {
        inKeybindingsSection = true;
        continue;
      }
      if (inConstantsSection && indent > 0) {
        if (key in PHYSICAL_CONSTANTS) {
          const num = parseFiniteConstantValue(val);
          if (num !== null) parsedConstants[key] = num;
        }
        continue;
      }
      if (inKeybindingsSection && indent > 0) {
        if (isValidActionId(key)) {
          if (isUnboundKey(val)) {
            parsedKeybindings[key] = UNBOUND_KEY;
          } else {
            const norm = normalizeKeybinding(val);
            if (norm) parsedKeybindings[key] = norm;
          }
        }
        continue;
      }
      if (key === "font_family" || key === "fontFamily") {
        cfgFontFamilyInput.value = val;
      } else if (key === "font_size" || key === "fontSize") {
        const n = parseFloat(val);
        if (!Number.isNaN(n)) cfgFontSizeInput.value = String(n);
      } else if (key === "matrix_font_size" || key === "matrixFontSize") {
        const n = parseFloat(val.replace("%", ""));
        if (!Number.isNaN(n)) cfgMatrixFontSizeInput.value = String(n);
      } else if (key === "line_numbers" || key === "lineNumbers") {
        cfgLineNumbersInput.checked = /^(true|yes|on|1)$/i.test(val);
      } else if (key === "format_on_save" || key === "formatOnSave" || key === "linter_on_save") {
        cfgFormatOnSaveInput.checked = /^(true|yes|on|1)$/i.test(val);
      } else if (
        key === "trim_trailing_whitespace" ||
        key === "trimTrailingWhitespace" ||
        key === "editor.trimTrailingWhitespace" ||
        key === "files.trimTrailingWhitespace"
      ) {
        cfgTrimTrailingWhitespaceInput.checked = /^(true|yes|on|1)$/i.test(val);
      } else if (key === "hide_unsupported_files" || key === "hideUnsupportedFiles") {
        cfgHideUnsupportedFilesInput.checked = /^(true|yes|on|1)$/i.test(val);
      } else if (key === "indent_type" || key === "indentType" || key === "tab_mode" || key === "tabMode") {
        const m = val.toLowerCase();
        cfgIndentTypeSelect.value = m === "tab" || m === "deps.getTabs()" ? "tab" : "spaces";
      } else if (key === "tab_size" || key === "tabSize" || key === "indent_size" || key === "indentSize") {
        const n = parseInt(val, 10);
        if (!Number.isNaN(n)) cfgTabSizeInput.value = String(Math.max(1, Math.min(16, n)));
      } else if (key === "python_path" || key === "pythonPath") {
        cfgPythonPathInput.value = val;
      } else if (key === "startup_dir" || key === "startupDir" || key === "default_dir") {
        cfgStartupDirInput.value = val;
      } else if (key === "startup_mode" || key === "startupMode") {
        const m = val.toLowerCase();
        if (["restore", "empty", "demo", "file"].includes(m)) {
          cfgStartupModeSelect.value = m;
        }
      } else if (key === "startup_file" || key === "startupFile") {
        cfgStartupFileInput.value = val;
      } else if (
        key === "auto_save" ||
        key === "autoSave" ||
        key === "files.autoSave" ||
        key === "autosave"
      ) {
        const m = val.toLowerCase();
        if (["off", "afterdelay", "onfocuschange", "onwindowchange"].includes(m)) {
          cfgAutoSaveSelect.value =
            m === "afterdelay"
              ? "afterDelay"
              : m === "onfocuschange"
                ? "onFocusChange"
                : m === "onwindowchange"
                  ? "onWindowChange"
                  : "off";
        }
      } else if (
        key === "auto_save_delay" ||
        key === "autoSaveDelay" ||
        key === "autosave_delay"
      ) {
        const n = parseInt(val, 10);
        if (!Number.isNaN(n)) cfgAutoSaveDelayInput.value = String(n);
      } else if (key === "ai_provider" || key === "aiProvider" || key === "ai.provider") {
        const p = val.toLowerCase();
        if (p === "gemini" || p === "physpy_cloud") {
          cfgAiProviderSelect.value = p;
        }
      } else if (key === "ai_model" || key === "aiModel" || key === "ai.model" || key === "gemini_model") {
        renderAiModelSelectOptions(val || DEFAULT_AI_MODEL);
      } else if (key === "ai_api_key" || key === "aiApiKey" || key === "ai.api_key" || key === "gemini_api_key") {
        cfgAiApiKeyInput.value = val;
      } else if (key === "ai_system_prompt" || key === "aiSystemPrompt" || key === "ai.system_prompt") {
        cfgAiSystemPromptInput.value = val;
      } else if (key === "voice_stt_engine" || key === "voiceSttEngine") {
        const eng = val.toLowerCase();
        if (eng === "auto" || eng === "local" || eng === "cloud") {
          cfgVoiceSttEngineSelect.value = eng;
        }
      } else if (key === "voice_cloud_fallback" || key === "voiceCloudFallback") {
        cfgVoiceCloudFallbackCheck.checked = !["false", "0", "no"].includes(val.toLowerCase());
      } else if (key === "voice_whisper_model" || key === "voiceWhisperModel") {
        cfgVoiceWhisperModelInput.value = val;
      }
    }
    updateStartupFileRowVisibility();
    updateAutoSaveDelayRowVisibility();
    updateTabSizeRowVisibility();
    deps.updateAiProviderRowsVisibility();
    settingsConstantOverrides = parsedConstants;
    renderSettingsConstantsTable();
    settingsKeybindingOverrides = parsedKeybindings;
    renderSettingsKeybindingsTable();
  }

  async function loadSettingsScope(scope: "global" | "workspace") {
    activeSettingsScope = scope;
    btnCfgScopeGlobal.classList.toggle("active", scope === "global");
    btnCfgScopeWorkspace.classList.toggle("active", scope === "workspace");

    if (!backend.inTauri) {
      cfgFilePathEl.textContent =
        scope === "global" ? "~/.physpy/config.yaml" : ".physpy-config.yaml";
      cfgFileBadgeEl.textContent = "Browser mode";
      return;
    }

    try {
      const data = await backend.readConfigScope(scope, deps.getRootDir());
      cfgFilePathEl.textContent = data.file_path;
      if (data.exists) {
        cfgFileBadgeEl.className = "settings-badge";
        cfgFileBadgeEl.textContent = "Active file on disk";
      } else {
        cfgFileBadgeEl.className = "settings-badge missing";
        cfgFileBadgeEl.textContent = "Will be created on Save";
      }

      cfgFontFamilyInput.value = data.parsed.font_family;
      cfgFontSizeInput.value = String(data.parsed.font_size);
      cfgMatrixFontSizeInput.value = String(data.parsed.matrix_font_size || 135);
      cfgLineNumbersInput.checked = data.parsed.line_numbers;
      cfgFormatOnSaveInput.checked = data.parsed.format_on_save !== false;
      cfgTrimTrailingWhitespaceInput.checked = data.parsed.trim_trailing_whitespace !== false;
      cfgHideUnsupportedFilesInput.checked = Boolean(data.parsed.hide_unsupported_files);
      cfgIndentTypeSelect.value = data.parsed.indent_type === "tab" ? "tab" : "spaces";
      cfgTabSizeInput.value = String(data.parsed.tab_size || 4);
      cfgPythonPathInput.value = data.parsed.python_path;
      cfgStartupDirInput.value = data.parsed.startup_dir;
      cfgStartupModeSelect.value = data.parsed.startup_mode || "restore";
      cfgStartupFileInput.value = data.parsed.startup_file || "";
      cfgAutoSaveSelect.value = (data.parsed.auto_save as any) || "off";
      cfgAutoSaveDelayInput.value = String(data.parsed.auto_save_delay || 1000);
      cfgAiProviderSelect.value = data.parsed.ai_provider || "gemini";
      renderAiModelSelectOptions(data.parsed.ai_model || DEFAULT_AI_MODEL);
      cfgAiApiKeyInput.value = scope === "global" ? data.parsed.ai_api_key || "" : "";
      cfgAiSystemPromptInput.value = data.parsed.ai_system_prompt || "";
      settingsConstantOverrides = { ...(data.parsed.constants ?? {}) };
      settingsKeybindingOverrides = { ...(data.parsed.keybindings ?? {}) };
      cfgRawYamlInput.value = data.raw_yaml;
      syncSettingsFormFromYamlText(data.raw_yaml);
      renderSettingsConstantsTable();
      renderSettingsKeybindingsTable();
      updateStartupFileRowVisibility();
      updateAutoSaveDelayRowVisibility();
      updateTabSizeRowVisibility();
      markSettingsTabDirty(false);
      if (data.effective.ai_api_key || cfgAiApiKeyInput.value.trim()) {
        void refreshAiModelsList(true);
      }
    } catch (e) {
      deps.setStatus(`Failed to read config: ${String(e)}`);
    }
  }

  async function saveSettingsScope() {
    if (!deps.requireTauri()) return;
    try {
      const prevStartup = deps.getRootDir();
      const saved = await backend.saveConfigScope(
        activeSettingsScope,
        deps.getRootDir(),
        cfgRawYamlInput.value,
      );
      cfgFilePathEl.textContent = saved.file_path;
      cfgFileBadgeEl.className = "settings-badge";
      cfgFileBadgeEl.textContent = "Saved";
      markSettingsTabDirty(false);

      const eff = await deps.applyHierarchicalConfig(deps.getRootDir());
      if (eff && eff.resolved_startup_dir && eff.resolved_startup_dir !== prevStartup && activeSettingsScope === "global") {
        const curRoots = deps.getWorkspaceRoots();
        if (curRoots.length <= 1 && curRoots[0]?.kind !== "file") {
          deps.setWorkspaceRoots([{ path: eff.resolved_startup_dir, kind: "folder" }]);
          deps.syncRootDirFromWorkspace();
        }
      }
      await deps.refreshFileTree();
      deps.setStatus(`Saved & applied ${saved.file_path}`);
    } catch (e) {
      deps.setStatus(`Failed to save config: ${String(e)}`);
    }
  }

  for (const inputEl of [
    cfgFontFamilyInput,
    cfgFontSizeInput,
    cfgMatrixFontSizeInput,
    cfgLineNumbersInput,
    cfgFormatOnSaveInput,
    cfgHideUnsupportedFilesInput,
    cfgTabSizeInput,
    cfgPythonPathInput,
    cfgStartupDirInput,
    cfgStartupFileInput,
    cfgAutoSaveDelayInput,
    cfgAiProviderSelect,
    cfgAiModelInput,
    cfgAiApiKeyInput,
    cfgAiSystemPromptInput,
  ]) {
    inputEl.addEventListener("input", () => {
      cfgRawYamlInput.value = buildYamlFromSettingsForm();
      markSettingsTabDirty(true);
    });
    inputEl.addEventListener("change", () => {
      cfgRawYamlInput.value = buildYamlFromSettingsForm();
      markSettingsTabDirty(true);
    });
  }

  cfgMatrixFontSizeInput.addEventListener("input", () => {
    const val = Number(cfgMatrixFontSizeInput.value);
    if (val >= 50 && val <= 300) {
      document.documentElement.style.setProperty("--editor-matrix-font-size", `${val}%`);
    }
  });

  cfgAiModelSelect.addEventListener("change", () => {
    if (cfgAiModelSelect.value === "__custom__") {
      cfgAiModelInput.hidden = false;
      cfgAiModelInput.focus();
    } else {
      cfgAiModelInput.hidden = true;
      cfgAiModelInput.value = cfgAiModelSelect.value || DEFAULT_AI_MODEL;
    }
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  });

  btnCfgAiRefreshModels.addEventListener("click", () => void refreshAiModelsList(false));

  cfgAiApiKeyInput.addEventListener("change", () => {
    if (cfgAiApiKeyInput.value.trim()) {
      void refreshAiModelsList(true);
    }
  });

  btnCfgAiToggleKey.addEventListener("click", () => {
    const isHidden = cfgAiApiKeyInput.type === "password";
    cfgAiApiKeyInput.type = isHidden ? "text" : "password";
    btnCfgAiToggleKey.textContent = isHidden ? "Hide" : "Show";
  });

  cfgStartupModeSelect.addEventListener("change", () => {
    updateStartupFileRowVisibility();
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  });

  cfgAutoSaveSelect.addEventListener("change", () => {
    updateAutoSaveDelayRowVisibility();
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  });

  cfgIndentTypeSelect.addEventListener("change", () => {
    updateTabSizeRowVisibility();
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  });

  cfgRawYamlInput.addEventListener("input", () => {
    syncSettingsFormFromYamlText(cfgRawYamlInput.value);
    markSettingsTabDirty(true);
  });

  btnCfgScopeGlobal.addEventListener("click", () => void loadSettingsScope("global"));
  btnCfgScopeWorkspace.addEventListener("click", () => void loadSettingsScope("workspace"));
  $("btn-cfg-reload").addEventListener("click", () => void loadSettingsScope(activeSettingsScope));
  $("btn-cfg-save").addEventListener("click", () => void saveSettingsScope());

  cfgConstantsFilterInput?.addEventListener("input", () => {
    renderSettingsConstantsTable();
  });

  btnCfgResetAllConstants?.addEventListener("click", () => {
    settingsConstantOverrides = {};
    renderSettingsConstantsTable();
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  });

  let settingsKeybindingOverrides: Record<string, string> = getKeybindingOverrides();
  let recordingActionId: KeybindingActionId | null = null;

  function applySettingsKeybindingsLive() {
    setKeybindingOverrides(settingsKeybindingOverrides);
    if (!backend.inTauri) {
      saveKeybindingsToStorage(getKeybindingOverrides());
    }
    cfgRawYamlInput.value = buildYamlFromSettingsForm();
    markSettingsTabDirty(true);
  }

  function renderSettingsKeybindingsTable() {
    if (!cfgKbListEl) return;
    const query = (cfgKbFilterInput?.value ?? "").trim().toLowerCase();
    const categoryFilter = cfgKbCategorySelect?.value ?? "all";
    const conflictsMap = findAllKeybindingConflicts(settingsKeybindingOverrides);

    if (cfgKbConflictsBanner) {
      if (conflictsMap.size > 0) {
        const conflictNames = [...conflictsMap.keys()]
          .map((id) => KEYBINDING_ACTIONS.find((a) => a.id === id)?.label ?? id)
          .slice(0, 4);
        const extra = conflictsMap.size > 4 ? ` (+${conflictsMap.size - 4} more)` : "";
        cfgKbConflictsBanner.textContent = `⚠ Shortcut conflict detected for: ${conflictNames.join(", ")}${extra}. Change one of the conflicting shortcuts or reset to default.`;
        cfgKbConflictsBanner.hidden = false;
      } else {
        cfgKbConflictsBanner.hidden = true;
        cfgKbConflictsBanner.textContent = "";
      }
    }

    const items = KEYBINDING_ACTIONS.filter((a) => {
      if (categoryFilter !== "all" && a.category !== categoryFilter) return false;
      if (!query) return true;
      const rawOverride = settingsKeybindingOverrides[a.id];
      const curKey = rawOverride === UNBOUND_KEY ? "" : (rawOverride ?? a.defaultKey);
      const badge = curKey ? formatKeybindingBadge(curKey).toLowerCase() : "disabled";
      const labelStr = curKey ? formatKeybindingLabel(curKey).toLowerCase() : "disabled";
      return (
        a.label.toLowerCase().includes(query) ||
        a.description.toLowerCase().includes(query) ||
        a.id.toLowerCase().includes(query) ||
        curKey.toLowerCase().includes(query) ||
        badge.includes(query) ||
        labelStr.includes(query)
      );
    });

    const table = document.createElement("table");
    table.className = "constants-table";
    const thead = document.createElement("thead");
    thead.innerHTML = `
      <tr>
        <th scope="col">Action</th>
        <th scope="col" style="width: 130px;">Category</th>
        <th scope="col" style="width: 260px;">Shortcut</th>
        <th scope="col" style="width: 96px;">Actions</th>
      </tr>
    `;
    table.append(thead);

    const tbody = document.createElement("tbody");
    if (items.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.className = "kb-empty-row";
      td.textContent = "No matching keyboard shortcuts.";
      tr.append(td);
      tbody.append(tr);
    }

    for (const action of items) {
      const rawOverride = settingsKeybindingOverrides[action.id];
      const isDisabled = isUnboundKey(rawOverride);
      const currentKey = isDisabled ? "" : (rawOverride ?? action.defaultKey);
      const isOverridden =
        isDisabled ||
        Boolean(
          rawOverride &&
            normalizeKeybinding(rawOverride) !== normalizeKeybinding(action.defaultKey),
        );
      const conflicts = conflictsMap.get(action.id) ?? [];
      const isRecording = recordingActionId === action.id;

      const tr = document.createElement("tr");
      if (isOverridden) tr.classList.add("is-overridden");

      const tdAction = document.createElement("td");
      const titleDiv = document.createElement("div");
      titleDiv.className = "kb-action-title";
      titleDiv.textContent = action.label;
      const descDiv = document.createElement("div");
      descDiv.className = "kb-action-desc";
      descDiv.textContent = action.description;
      tdAction.append(titleDiv, descDiv);

      const tdCat = document.createElement("td");
      const catBadge = document.createElement("span");
      catBadge.className = "kb-category-badge";
      catBadge.textContent = action.category;
      tdCat.append(catBadge);

      const tdShortcut = document.createElement("td");
      const cellWrap = document.createElement("div");
      cellWrap.className = "kb-shortcut-cell";

      const recordBtn = document.createElement("button");
      recordBtn.type = "button";
      recordBtn.className = "kb-record-btn";
      if (isOverridden) recordBtn.classList.add("is-overridden");
      if (isDisabled && !isRecording) recordBtn.classList.add("is-unbound");
      if (isRecording) {
        recordBtn.classList.add("is-recording");
        recordBtn.setAttribute("data-kb-recording", "true");
        recordBtn.textContent = "Press keys… (Esc)";
      } else if (isDisabled) {
        recordBtn.textContent = "Disabled";
        recordBtn.title = "Shortcut disabled — Click to record a new shortcut";
      } else {
        const badgeText = formatKeybindingBadge(currentKey);
        const humanLabel = formatKeybindingLabel(currentKey);
        recordBtn.textContent = badgeText || "Disabled";
        recordBtn.title = `${humanLabel} — Click to record a new shortcut`;
      }
      if (conflicts.length > 0 && !isRecording) {
        recordBtn.classList.add("has-conflict");
      }
      recordBtn.setAttribute("aria-label", `Change shortcut for ${action.label}`);

      recordBtn.addEventListener("click", () => {
        recordingActionId = action.id;
        renderSettingsKeybindingsTable();
        const activeBtn = cfgKbListEl.querySelector<HTMLButtonElement>('[data-kb-recording="true"]');
        activeBtn?.focus();
      });

      recordBtn.addEventListener("keydown", (e) => {
        if (recordingActionId !== action.id) return;
        e.preventDefault();
        e.stopPropagation();

        if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          recordingActionId = null;
          renderSettingsKeybindingsTable();
          return;
        }

        const recorded = eventToKeybinding(e);
        if (!recorded) return;

        recordingActionId = null;
        if (normalizeKeybinding(recorded) === normalizeKeybinding(action.defaultKey)) {
          delete settingsKeybindingOverrides[action.id];
        } else {
          settingsKeybindingOverrides[action.id] = recorded;
        }
        applySettingsKeybindingsLive();
        renderSettingsKeybindingsTable();
      });

      recordBtn.addEventListener("blur", () => {
        if (recordingActionId === action.id) {
          recordingActionId = null;
          renderSettingsKeybindingsTable();
        }
      });

      cellWrap.append(recordBtn);

      if (conflicts.length > 0) {
        const warn = document.createElement("span");
        warn.className = "kb-conflict-badge";
        warn.textContent = `Conflicts with: ${conflicts.map((c) => c.label).join(", ")}`;
        cellWrap.append(warn);
      }
      tdShortcut.append(cellWrap);

      const tdActions = document.createElement("td");
      const actionsGroup = document.createElement("div");
      actionsGroup.className = "kb-row-actions";

      const disableBtn = document.createElement("button");
      disableBtn.type = "button";
      disableBtn.className = "constants-reset-btn kb-disable-btn";
      disableBtn.textContent = "✕";
      disableBtn.title = `Disable shortcut for ${action.label}`;
      disableBtn.setAttribute("aria-label", `Disable shortcut for ${action.label}`);
      disableBtn.disabled = isDisabled;
      disableBtn.addEventListener("click", () => {
        recordingActionId = null;
        settingsKeybindingOverrides[action.id] = UNBOUND_KEY;
        applySettingsKeybindingsLive();
        renderSettingsKeybindingsTable();
      });

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "constants-reset-btn";
      resetBtn.textContent = "↺";
      resetBtn.title = `Reset ${action.label} to ${formatKeybindingLabel(action.defaultKey)}`;
      resetBtn.setAttribute("aria-label", `Reset shortcut for ${action.label} to default`);
      resetBtn.disabled = !isOverridden;
      resetBtn.addEventListener("click", () => {
        delete settingsKeybindingOverrides[action.id];
        applySettingsKeybindingsLive();
        renderSettingsKeybindingsTable();
      });
      actionsGroup.append(disableBtn, resetBtn);
      tdActions.append(actionsGroup);

      tr.append(tdAction, tdCat, tdShortcut, tdActions);
      tbody.append(tr);
    }

    table.append(tbody);
    cfgKbListEl.innerHTML = "";
    cfgKbListEl.append(table);
  }

  function switchSettingsSectionTab(section: "general" | "keybindings", focusTab = false) {
    const isGeneral = section === "general";
    tabCfgGeneral.classList.toggle("active", isGeneral);
    tabCfgGeneral.setAttribute("aria-selected", String(isGeneral));
    tabCfgGeneral.tabIndex = isGeneral ? 0 : -1;
    tabCfgKeybindings.classList.toggle("active", !isGeneral);
    tabCfgKeybindings.setAttribute("aria-selected", String(!isGeneral));
    tabCfgKeybindings.tabIndex = !isGeneral ? 0 : -1;
    settingsPaneGeneral.hidden = !isGeneral;
    settingsPaneKeybindings.hidden = isGeneral;
    if (!isGeneral) {
      renderSettingsKeybindingsTable();
    }
    if (focusTab) {
      (isGeneral ? tabCfgGeneral : tabCfgKeybindings).focus();
    }
  }

  tabCfgGeneral?.addEventListener("click", () => switchSettingsSectionTab("general"));
  tabCfgKeybindings?.addEventListener("click", () => switchSettingsSectionTab("keybindings"));
  [tabCfgGeneral, tabCfgKeybindings].forEach((tabEl) => {
    tabEl?.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const next = tabEl === tabCfgGeneral ? "keybindings" : "general";
        switchSettingsSectionTab(next, true);
      }
    });
  });

  cfgKbFilterInput?.addEventListener("input", () => renderSettingsKeybindingsTable());
  cfgKbCategorySelect?.addEventListener("change", () => renderSettingsKeybindingsTable());
  btnCfgResetAllKb?.addEventListener("click", () => {
    settingsKeybindingOverrides = {};
    recordingActionId = null;
    applySettingsKeybindingsLive();
    renderSettingsKeybindingsTable();
  });

  renderSettingsKeybindingsTable();

  $("btn-cfg-browse-python").addEventListener("click", async () => {
    if (!deps.requireTauri()) return;
    const picked = await backend.pickPythonBinary(deps.getRootDir());
    if (picked) {
      cfgPythonPathInput.value = picked;
      cfgRawYamlInput.value = buildYamlFromSettingsForm();
      markSettingsTabDirty(true);
    }
  });

  $("btn-cfg-browse-dir").addEventListener("click", async () => {
    if (!deps.requireTauri()) return;
    const picked = await backend.pickFolder(deps.getRootDir());
    if (picked) {
      cfgStartupDirInput.value = picked;
      cfgRawYamlInput.value = buildYamlFromSettingsForm();
      markSettingsTabDirty(true);
    }
  });

  $("btn-cfg-browse-startup-file")?.addEventListener("click", async () => {
    if (!deps.requireTauri()) return;
    const picked = await backend.pickPythonBinary(deps.getRootDir());
    if (picked) {
      cfgStartupFileInput.value = picked;
      cfgRawYamlInput.value = buildYamlFromSettingsForm();
      markSettingsTabDirty(true);
    }
  });

  async function refreshInterpreterBadge() {
    if (!backend.inTauri) return;
    try {
      const res = await backend.listPythonInterpreters(deps.getRootDir());
      const active =
        (deps.getActiveInterpreterPath() ? res.interpreters.find((i) => i.path === deps.getActiveInterpreterPath()) : null) ??
        res.interpreters.find((i) => i.path === res.current);
      if (active) {
        deps.updateActiveInterpreterUI(active);
      }
    } catch {
      // ignore at startup
    }
  }

  async function autoSelectWorkspacePython(folderPath: string) {
    if (!backend.inTauri) return;
    try {
      const res = await backend.listPythonInterpreters(folderPath);
      const wsVenv = res.interpreters.find((i) => i.label.includes("(workspace "));
      if (wsVenv && wsVenv.path !== res.current) {
        const info = await backend.setPythonInterpreter(wsVenv.path);
        deps.updateActiveInterpreterUI(info);
        await deps.resetSession(true);
        deps.setStatus(`Opened folder ${folderPath} · Switched Python to ${info.label}`);
      } else {
        await refreshInterpreterBadge();
      }
    } catch {
      // ignore
    }
  }

  async function openPythonDialog(): Promise<boolean> {
    if (!deps.requireTauri()) return true;
    pythonDialogError.hidden = true;
    pythonListEl.innerHTML = `<div class="tree-empty">Scanning Python environments…</div>`;
    pythonDialog.returnValue = "";

    const bindCheck = $<HTMLInputElement>("python-bind-to-file");
    const bindLabel = $("python-bind-file-label");
    const btnUnbind = $<HTMLButtonElement>("btn-unbind-file-python");
    const cur = deps.getActiveTab();
    const isNotebookTab = !cur || !cur.kind || cur.kind === "notebook";
    $("python-file-bind-row").hidden = !isNotebookTab;
    bindCheck.checked = true;

    if (deps.getCurrentPath() && isNotebookTab) {
      const curP = deps.getCurrentPath() ?? '';
      const shortName = curP.split(/[\\/]/).pop() ?? curP;
      bindLabel.innerHTML = `Assign interpreter to <strong>${shortName}</strong> (stored in <code>~/.physpy/file_interpreters.json</code>, not inside the <code>.ppy</code> file)`;
      btnUnbind.hidden = !cur?.fileBoundInterpreter;
    } else if (isNotebookTab) {
      bindLabel.innerHTML = `Assign interpreter to this tab (saved to <code>~/.physpy/file_interpreters.json</code> when the file is saved)`;
      btnUnbind.hidden = true;
    } else {
      btnUnbind.hidden = true;
    }

    pythonDialog.showModal();

    try {
      const res = await backend.listPythonInterpreters(deps.getRootDir());
      pythonCustomInput.value = res.current;
      pythonListEl.innerHTML = "";
      for (const item of res.interpreters) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "python-option" + (item.path === res.current ? " selected" : "");
        btn.innerHTML = `<span class="py-opt-label"></span><code class="py-opt-path"></code>`;
        btn.querySelector(".py-opt-label")!.textContent = item.label;
        btn.querySelector(".py-opt-path")!.textContent = item.path;
        btn.addEventListener("click", () => {
          pythonCustomInput.value = item.path;
          for (const el of pythonListEl.querySelectorAll(".python-option")) {
            el.classList.toggle("selected", el === btn);
          }
        });
        btn.addEventListener("dblclick", () => {
          pythonCustomInput.value = item.path;
          void applyPythonSelection();
        });
        pythonListEl.append(btn);
      }
    } catch (e) {
      pythonListEl.innerHTML = `<div class="tree-empty">${String(e)}</div>`;
    }
    return true;
  }

  async function applyPythonSelection() {
    const chosen = pythonCustomInput.value.trim();
    if (!chosen) return;
    const bindCheck = $<HTMLInputElement>("python-bind-to-file");
    const cur = deps.getActiveTab();
    const isNotebookTab = !cur || !cur.kind || cur.kind === "notebook";
    const shouldBind = Boolean(isNotebookTab && bindCheck.checked);

    try {
      let info: backend.PythonInterpreterInfo;
      if (shouldBind && deps.getCurrentPath()) {
        const bound = await backend.setFileInterpreter(deps.getCurrentPath()!, chosen);
        info = bound ?? (await backend.setPythonInterpreter(chosen));
        deps.updateActiveInterpreterUI(info, true);
      } else {
        info = await backend.setPythonInterpreter(chosen);
        deps.updateActiveInterpreterUI(info, shouldBind);
      }
      await deps.resetSession(true);
      const curP2 = deps.getCurrentPath();
      const shortFile = curP2 ? curP2.split(/[\\/]/).pop() : null;
      deps.setStatus(
        shouldBind && shortFile
          ? `Assigned ${info.label} (${info.path}) to ${shortFile} in ~/.physpy/file_interpreters.json`
          : `Switched Python interpreter to ${info.label} (${info.path})`,
      );
      pythonDialog.close();
    } catch (e) {
      pythonDialogError.hidden = false;
      pythonDialogError.textContent = String(e);
    }
  }

  $("btn-unbind-file-python").addEventListener("click", async () => {
    if (!deps.getCurrentPath()) return;
    try {
      await backend.setFileInterpreter(deps.getCurrentPath()!, null);
      const cur = deps.getActiveTab();
      if (cur) cur.fileBoundInterpreter = false;
      const curInfo = deps.getActiveInterpreterInfo();
      if (curInfo) {
        deps.updateActiveInterpreterUI(curInfo, false);
      }
      const curP3 = deps.getCurrentPath() ?? '';
      const shortFile = curP3.split(/[\\/]/).pop() ?? curP3;
      deps.setStatus(`Removed custom interpreter binding for ${shortFile}`);
      pythonDialog.close();
    } catch (e) {
      pythonDialogError.hidden = false;
      pythonDialogError.textContent = String(e);
    }
  });

  pythonDialog.addEventListener("close", () => {
    pythonDialog.returnValue = "";
  });

  $<HTMLFormElement>("python-dialog-form").addEventListener("submit", (e) => {
    const submitter = e.submitter as HTMLButtonElement | null;
    if (submitter?.value === "apply") {
      e.preventDefault();
      void applyPythonSelection();
    }
  });

  let managedPythonSetupRunning = false;

  async function runManagedPythonSetup(reset: boolean): Promise<void> {
    if (!backend.inTauri || managedPythonSetupRunning) return;
    managedPythonSetupRunning = true;

    const setupDialog = $<HTMLDialogElement>("python-setup-dialog");
    const progressBar = $("python-setup-progress-bar");
    const statusEl = $("python-setup-status");
    const errorEl = $("python-setup-error");
    const closeBtn = $<HTMLButtonElement>("btn-python-setup-close");
    const retryBtn = $<HTMLButtonElement>("btn-python-setup-retry");

    progressBar.style.width = "5%";
    statusEl.textContent = reset
      ? "Resetting built-in Python environment…"
      : "Preparing built-in Python environment…";
    errorEl.hidden = true;
    errorEl.textContent = "";
    closeBtn.hidden = true;
    retryBtn.hidden = true;

    if (!setupDialog.open) {
      setupDialog.showModal();
    }

    const unlisten = await backend.onManagedPythonProgress((p) => {
      progressBar.style.width = `${Math.max(5, Math.min(100, p.progress))}%`;
      statusEl.textContent = p.message;
      if (p.error) {
        errorEl.hidden = false;
        errorEl.textContent = p.error;
      }
    });

    try {
      const info = await backend.setupManagedPython(reset);
      deps.updateActiveInterpreterUI(info);
      await deps.resetSession(true);
      deps.setStatus(`Built-in Python ${info.version} is ready (${info.path})`);
      if (setupDialog.open) setupDialog.close();
    } catch (e) {
      errorEl.hidden = false;
      errorEl.textContent = String(e);
      closeBtn.hidden = false;
      retryBtn.hidden = false;
    } finally {
      unlisten();
      managedPythonSetupRunning = false;
    }
  }

  $("btn-reset-managed-python").addEventListener("click", () => {
    if (pythonDialog.open) pythonDialog.close();
    void runManagedPythonSetup(true);
  });

  $("btn-python-setup-close").addEventListener("click", () => {
    const setupDialog = $<HTMLDialogElement>("python-setup-dialog");
    if (setupDialog.open) setupDialog.close();
  });

  $("btn-python-setup-retry").addEventListener("click", () => {
    void runManagedPythonSetup(true);
  });

  $("btn-browse-python").addEventListener("click", async () => {
    const picked = await backend.pickPythonBinary(deps.getRootDir());
    if (picked) {
      pythonCustomInput.value = picked;
    }
  });


  return {
    parseFiniteConstantValue,
    applyConstantOverridesEverywhere,
    loadSettingsScope,
    saveSettingsScope,
    refreshInterpreterBadge,
    autoSelectWorkspacePython,
    openPythonDialog,
    runManagedPythonSetup,
    getActiveSettingsScope: () => activeSettingsScope,
    setActiveSettingsScope: (scope) => { activeSettingsScope = scope; },
  };
}
