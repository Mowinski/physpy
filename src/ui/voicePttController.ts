import { sanitizePhyspySubscripts } from "../aiCodeSanitizer";
import * as backend from "../backend";
import { callCloudAiAssist, getCurrentCloudUser, type VoiceTargetCell } from "../firebaseCloud";
import type { CellState, ParsedCell, TabDoc } from "../types";
import {
  MAX_PTT_DURATION_MS,
  PushToTalkRecorder,
  describeVoiceSttMode,
  extractNotebookDictionary,
  transcribeAndRefineVoice,
  transcribeAudioToText,
  type RecordedAudio,
  type VoiceDictateResult,
  type VoiceSttEngine,
  type VoiceSttModeSummary,
} from "../voicePtt";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface VoicePttDeps {
  getCells: () => CellState[];
  getLastFocusedCell: () => CellState | null;
  getFocusedOrActiveCell: () => CellState | undefined;
  getActiveTab: () => TabDoc | undefined;
  getCurrentConfig: () => backend.AppConfig | null;
  getSessionRuntimeExports: () => Record<string, string>;
  getRootDir: () => string | null;
  getActiveAiProvider: () => string;
  getActiveAiSystemPrompt: () => string | Promise<string>;
  openSettingsTab: (initialScope?: "global" | "workspace") => boolean;
  serializeDocument: () => string;
  createCellCard: (initial: ParsedCell, insertAt?: number) => CellState;
  renumberCells: () => void;
  renderOutline: () => void;
  renderSessionExports: (allExports?: Record<string, string>) => void;
  runSingleCell: (cell: CellState, advanceFocus: boolean) => Promise<boolean>;
  markDirty: () => void;
  setStatus: (text: string) => void;
}

export interface VoicePttController {
  getVoiceSttModeSummary: () => VoiceSttModeSummary;
  transcribePromptDictation: (
    audio: RecordedAudio,
    hasActiveCell: boolean,
    activeCellPreview?: string,
  ) => Promise<VoiceDictateResult>;
  startVoicePushToTalk: (fromShortcut?: boolean) => Promise<void>;
}

export function createVoicePttController(deps: VoicePttDeps): VoicePttController {
  const cfgVoiceSttEngineSelect = $<HTMLSelectElement>("cfg-voice-stt-engine");
  const cfgVoiceCloudFallbackCheck = $<HTMLInputElement>("cfg-voice-cloud-fallback");
  const cfgVoiceWhisperModelInput = $<HTMLInputElement>("cfg-voice-whisper-model");
  const btnCfgVoiceCheckStt = $<HTMLButtonElement>("btn-cfg-voice-check-stt");
  const cfgVoiceWhisperSizeSelect = $<HTMLSelectElement>("cfg-voice-whisper-size");
  const btnCfgVoiceInstallStt = $<HTMLButtonElement>("btn-cfg-voice-install-stt");
  const cfgVoiceSttStatusEl = $<HTMLSpanElement>("cfg-voice-stt-status");
  const btnVoicePtt = $<HTMLButtonElement>("btn-voice-ptt");
  const voicePttBar = $<HTMLDivElement>("voice-ptt-bar");
  const voicePttIndicator = $<HTMLSpanElement>("voice-ptt-indicator");
  const voicePttStatusText = $<HTMLSpanElement>("voice-ptt-status-text");
  const voicePttMeta = $<HTMLSpanElement>("voice-ptt-meta");
  const btnVoiceClose = $<HTMLButtonElement>("btn-voice-close");
  const voicePttPreviewRow = $<HTMLDivElement>("voice-ptt-preview-row");
  const voicePttPrompt = $<HTMLTextAreaElement>("voice-ptt-prompt");
  const btnVoiceTargetNew = $<HTMLButtonElement>("btn-voice-target-new");
  const btnVoiceTargetCurrent = $<HTMLButtonElement>("btn-voice-target-current");
  const voicePttContextCheck = $<HTMLInputElement>("voice-ptt-context");
  const btnVoiceRun = $<HTMLButtonElement>("btn-voice-run");

  const voiceRecorder = new PushToTalkRecorder();
  let cachedLocalSttStatus: backend.LocalSttStatus | null = null;

  function getVoiceSttModeSummary() {
    const sttEngine = (cfgVoiceSttEngineSelect.value || "auto") as VoiceSttEngine;
    const cloudFallback = cfgVoiceCloudFallbackCheck.checked;
    return describeVoiceSttMode(cachedLocalSttStatus, sttEngine, cloudFallback);
  }

  async function transcribePromptDictation(
    audio: { blob: Blob; mimeType: string; durationMs: number },
    hasActiveCell: boolean,
    activeCellPreview?: string,
  ) {
    const sttEngine = (cfgVoiceSttEngineSelect.value || "auto") as VoiceSttEngine;
    const cloudFallback = cfgVoiceCloudFallbackCheck.checked;
    const whisperModelPath = cfgVoiceWhisperModelInput.value.trim() || undefined;
    const codeSources = deps.getCells()
      .filter((c) => c.kind === "code")
      .map((c) => c.view.state.doc.toString());
    const dictionaryTerms = extractNotebookDictionary(
      codeSources,
      Object.keys(deps.getSessionRuntimeExports()),
    );
    return transcribeAudioToText({
      audio,
      sttEngine,
      cloudFallback,
      whisperModelPath,
      dictionaryTerms,
      hasActiveCell,
      activeCellPreview,
    });
  }

  function updateVoiceSttModeUi(): void {
    const summary = getVoiceSttModeSummary();
    cfgVoiceSttStatusEl.textContent = summary.detailMessage;
    cfgVoiceSttStatusEl.className = `voice-stt-status-hint is-${summary.mode}`;
    btnVoicePtt.title = `Push-to-Talk (Hold button or Alt+Space, max 60s)\n${summary.detailMessage}`;
  }

  async function refreshLocalSttStatus(): Promise<void> {
    cfgVoiceSttStatusEl.textContent = "Checking local Whisper…";
    cfgVoiceSttStatusEl.className = "voice-stt-status-hint";
    try {
      cachedLocalSttStatus = await backend.checkLocalSttStatus(
        cfgVoiceWhisperModelInput.value.trim() || undefined,
      );
    } catch {
      cachedLocalSttStatus = null;
    }
    updateVoiceSttModeUi();
  }

  btnCfgVoiceCheckStt.addEventListener("click", () => {
    void refreshLocalSttStatus();
  });
  btnCfgVoiceInstallStt.addEventListener("click", async () => {
    const size = (cfgVoiceWhisperSizeSelect.value || "base") as "tiny" | "base" | "small";
    btnCfgVoiceInstallStt.disabled = true;
    btnCfgVoiceCheckStt.disabled = true;
    btnCfgVoiceInstallStt.textContent = "Installing…";
    cfgVoiceSttStatusEl.textContent = `Installing faster-whisper (${size} model) into ~/.physpy/whisper-venv… this may take a minute.`;
    cfgVoiceSttStatusEl.className = "voice-stt-status-hint";
    try {
      cachedLocalSttStatus = await backend.installLocalStt(size);
      updateVoiceSttModeUi();
    } catch (err) {
      cfgVoiceSttStatusEl.textContent = `Installation failed: ${err instanceof Error ? err.message : String(err)}`;
      cfgVoiceSttStatusEl.className = "voice-stt-status-hint is-unavailable";
    } finally {
      btnCfgVoiceInstallStt.disabled = false;
      btnCfgVoiceCheckStt.disabled = false;
      btnCfgVoiceInstallStt.textContent = "⬇ Install Local Whisper";
    }
  });
  cfgVoiceSttEngineSelect.addEventListener("change", () => updateVoiceSttModeUi());
  cfgVoiceCloudFallbackCheck.addEventListener("change", () => updateVoiceSttModeUi());
  cfgVoiceWhisperModelInput.addEventListener("change", () => {
    void refreshLocalSttStatus();
  });
  void refreshLocalSttStatus();

  let voicePttBusy = false;
  let voiceShortcutHeld = false;
  let voiceTimerInterval: ReturnType<typeof setInterval> | null = null;
  let voiceRecordStartMs = 0;
  let voiceSelectedTarget: VoiceTargetCell = "new_cell";
  let voiceTargetCellRef: CellState | null = null;

  function getVoiceActiveCodeCell(): CellState | null {
    const focused = deps.getCells().find((c) => c.view.hasFocus && c.kind === "code");
    if (focused) return focused;
    const lastFocused = deps.getLastFocusedCell();
    if (lastFocused && deps.getCells().includes(lastFocused) && lastFocused.kind === "code") {
      return lastFocused;
    }
    const fallback = deps.getFocusedOrActiveCell();
    return fallback && fallback.kind === "code" ? fallback : null;
  }

  function setVoiceTarget(target: VoiceTargetCell): void {
    const hasCurrent = voiceTargetCellRef !== null && deps.getCells().includes(voiceTargetCellRef);
    const effective: VoiceTargetCell = target === "current_cell" && hasCurrent ? "current_cell" : "new_cell";
    voiceSelectedTarget = effective;
    btnVoiceTargetNew.classList.toggle("active", effective === "new_cell");
    btnVoiceTargetCurrent.classList.toggle("active", effective === "current_cell");
    btnVoiceTargetCurrent.disabled = !hasCurrent;
  }

  function setVoiceUiStatus(mode: "recording" | "loading" | "ready" | "error", text: string, meta = ""): void {
    voicePttBar.hidden = false;
    voicePttIndicator.className = `voice-ptt-indicator ${mode === "loading" ? "" : mode}`;
    voicePttStatusText.textContent = text;
    voicePttMeta.textContent = meta;
  }

  function closeVoicePttBar(): void {
    if (voiceTimerInterval) {
      clearInterval(voiceTimerInterval);
      voiceTimerInterval = null;
    }
    if (voiceRecorder.isRecording) {
      voiceRecorder.cancel();
    }
    btnVoicePtt.classList.remove("recording");
    btnVoicePtt.setAttribute("aria-pressed", "false");
    voicePttBar.hidden = true;
    voicePttPreviewRow.hidden = true;
    voiceShortcutHeld = false;
  }

  async function startVoicePushToTalk(fromShortcut = false): Promise<void> {
    if (voicePttBusy || voiceRecorder.isRecording) return;
    if (fromShortcut) voiceShortcutHeld = true;

    voiceTargetCellRef = getVoiceActiveCodeCell();
    voicePttPreviewRow.hidden = true;
    btnVoicePtt.classList.add("recording");
    btnVoicePtt.setAttribute("aria-pressed", "true");
    voiceRecordStartMs = Date.now();
    const maxSec = Math.round(MAX_PTT_DURATION_MS / 1000);
    const sttSummary = getVoiceSttModeSummary();
    setVoiceUiStatus(
      "recording",
      `Listening… 00s / ${maxSec}s (release to transcribe)`,
      sttSummary.shortBadge,
    );

    if (voiceTimerInterval) clearInterval(voiceTimerInterval);
    voiceTimerInterval = setInterval(() => {
      const elapsed = Math.min(maxSec, Math.floor((Date.now() - voiceRecordStartMs) / 1000));
      const padded = String(elapsed).padStart(2, "0");
      voicePttStatusText.textContent = `Listening… ${padded}s / ${maxSec}s (release to transcribe)`;
    }, 250);

    try {
      await voiceRecorder.start(() => {
        void stopVoicePushToTalkAndRefine();
      });
    } catch (err) {
      if (voiceTimerInterval) {
        clearInterval(voiceTimerInterval);
        voiceTimerInterval = null;
      }
      btnVoicePtt.classList.remove("recording");
      btnVoicePtt.setAttribute("aria-pressed", "false");
      voiceShortcutHeld = false;
      setVoiceUiStatus("error", err instanceof Error ? err.message : String(err));
    }
  }

  async function stopVoicePushToTalkAndRefine(): Promise<void> {
    if (voiceTimerInterval) {
      clearInterval(voiceTimerInterval);
      voiceTimerInterval = null;
    }
    voiceShortcutHeld = false;
    btnVoicePtt.classList.remove("recording");
    btnVoicePtt.setAttribute("aria-pressed", "false");

    if (!voiceRecorder.isRecording) return;

    voicePttBusy = true;
    btnVoicePtt.disabled = true;
    setVoiceUiStatus("loading", "Transcribing & refining prompt (Stage 1)…");

    try {
      const audio = await voiceRecorder.stop();
      if (audio.blob.size < 128) {
        setVoiceUiStatus("error", "Recording was too short. Hold the button or Alt+Space while speaking.");
        return;
      }

      const sttEngine = (cfgVoiceSttEngineSelect.value || "auto") as VoiceSttEngine;
      const cloudFallback = cfgVoiceCloudFallbackCheck.checked;
      const whisperModelPath = cfgVoiceWhisperModelInput.value.trim() || undefined;
      const codeSources = deps.getCells()
        .filter((c) => c.kind === "code")
        .map((c) => c.view.state.doc.toString());
      const dictionaryTerms = extractNotebookDictionary(
        codeSources,
        Object.keys(deps.getSessionRuntimeExports()),
      );
      const activePreview = voiceTargetCellRef
        ? voiceTargetCellRef.view.state.doc.toString().slice(0, 400)
        : "";

      const refined = await transcribeAndRefineVoice({
        audio,
        sttEngine,
        cloudFallback,
        whisperModelPath,
        dictionaryTerms,
        hasActiveCell: voiceTargetCellRef !== null,
        activeCellPreview: activePreview,
      });

      voicePttPrompt.value = refined.refinedPrompt;
      setVoiceTarget(refined.target);
      voicePttContextCheck.checked = refined.useContext;
      voicePttPreviewRow.hidden = false;

      const tokParts: string[] = [`STT: ${refined.sttEngineUsed}`];
      if (typeof refined.inputTokens === "number") tokParts.push(`↑ ${refined.inputTokens}`);
      if (typeof refined.outputTokens === "number") tokParts.push(`↓ ${refined.outputTokens} tok`);
      setVoiceUiStatus(
        "ready",
        `Transcript: “${refined.transcript}”`,
        tokParts.join(" · "),
      );
      voicePttPrompt.focus();
      voicePttPrompt.select();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== "RECORDING_CANCELLED") {
        setVoiceUiStatus("error", msg);
        if (/sign in to physpy cloud|pro plan|cloud/i.test(msg)) {
          const btnCfg = document.createElement("button");
          btnCfg.type = "button";
          btnCfg.className = "cell-ai-settings-link";
          btnCfg.textContent = "Open Settings →";
          btnCfg.addEventListener("click", () => deps.openSettingsTab("global"));
          voicePttStatusText.append(" ", btnCfg);
        }
      }
    } finally {
      voicePttBusy = false;
      btnVoicePtt.disabled = false;
    }
  }

  async function runVoiceStage2Generate(): Promise<void> {
    if (voicePttBusy) return;
    const promptText = voicePttPrompt.value.trim();
    if (!promptText) {
      setVoiceUiStatus("error", "Prompt cannot be empty.");
      voicePttPrompt.focus();
      return;
    }

    voicePttBusy = true;
    btnVoiceRun.disabled = true;
    setVoiceUiStatus("loading", "Generating PhysPy code (Stage 2)…");

    try {
      const useContext = voicePttContextCheck.checked;
      const refCell =
        voiceTargetCellRef && deps.getCells().includes(voiceTargetCellRef)
          ? voiceTargetCellRef
          : getVoiceActiveCodeCell();

      let contextBefore = "";
      let exportsCtx: Record<string, string> = {};
      let cellSource = "";

      if (useContext) {
        const refIdx = refCell ? deps.getCells().indexOf(refCell) : deps.getCells().length;
        const limitIdx =
          voiceSelectedTarget === "new_cell" ? refIdx + 1 : Math.max(0, refIdx);
        contextBefore = deps.getCells()
          .slice(0, limitIdx)
          .filter((c) => c.kind === "code" && c.view.state.doc.toString().trim().length > 0)
          .map(
            (c, i) =>
              `# --- Cell ${i + 1}${c.title ? `: ${c.title}` : ""} ---\n${c.view.state.doc.toString()}`,
          )
          .join("\n\n");
        exportsCtx = { ...deps.getSessionRuntimeExports() };
        if (voiceSelectedTarget === "current_cell" && refCell) {
          cellSource = refCell.view.state.doc.toString();
        }
      }

      const activeProvider = deps.getActiveAiProvider();
      const extraSystemPrompt = await deps.getActiveAiSystemPrompt();

      const res =
        activeProvider === "physpy_cloud" || getCurrentCloudUser() !== null
          ? await callCloudAiAssist({
              prompt: promptText,
              cellSource,
              contextBefore,
              exports: exportsCtx,
              extraSystemPrompt,
            })
          : await backend.aiAssist({
              prompt: promptText,
              cellSource,
              contextBefore,
              exports: exportsCtx,
              workspaceDir: deps.getRootDir(),
              extraSystemPrompt,
            });

      let targetCell: CellState;
      if (voiceSelectedTarget === "current_cell" && refCell) {
        targetCell = refCell;
      } else {
        const insertAt = refCell ? deps.getCells().indexOf(refCell) + 1 : deps.getCells().length;
        targetCell = deps.createCellCard({ kind: "code", title: "", source: "" }, insertAt);
      }

      targetCell.view.dispatch({
        changes: {
          from: 0,
          to: targetCell.view.state.doc.length,
          insert: sanitizePhyspySubscripts(res.code),
        },
      });
      deps.markDirty();
      targetCell.el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      targetCell.view.focus();

      const tokParts: string[] = [];
      if (typeof res.input_tokens === "number") tokParts.push(`↑ ${res.input_tokens}`);
      if (typeof res.output_tokens === "number") tokParts.push(`↓ ${res.output_tokens} tok`);
      setVoiceUiStatus(
        "ready",
        res.explanation || "Code inserted into cell.",
        tokParts.length > 0 ? tokParts.join(" · ") : "",
      );
      voicePttPrompt.value = "";
      voicePttPreviewRow.hidden = true;
    } catch (err) {
      setVoiceUiStatus("error", err instanceof Error ? err.message : String(err));
    } finally {
      voicePttBusy = false;
      btnVoiceRun.disabled = false;
    }
  }

  btnVoicePtt.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    void startVoicePushToTalk(false);
  });

  const handleVoicePointerRelease = () => {
    if (voiceRecorder.isRecording) {
      void stopVoicePushToTalkAndRefine();
    }
  };
  btnVoicePtt.addEventListener("pointerup", handleVoicePointerRelease);
  btnVoicePtt.addEventListener("pointercancel", handleVoicePointerRelease);

  window.addEventListener("keyup", (e) => {
    if (voiceShortcutHeld && (e.code === "Space" || e.key === "Alt")) {
      void stopVoicePushToTalkAndRefine();
    }
  });

  window.addEventListener("blur", () => {
    if (voiceRecorder.isRecording) {
      void stopVoicePushToTalkAndRefine();
    }
  });

  btnVoiceTargetNew.addEventListener("click", () => setVoiceTarget("new_cell"));
  btnVoiceTargetCurrent.addEventListener("click", () => setVoiceTarget("current_cell"));
  btnVoiceRun.addEventListener("click", () => void runVoiceStage2Generate());
  btnVoiceClose.addEventListener("click", () => closeVoicePttBar());
  voicePttPrompt.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void runVoiceStage2Generate();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeVoicePttBar();
    }
  });

  return {
    getVoiceSttModeSummary,
    transcribePromptDictation,
    startVoicePushToTalk,
  };
}
