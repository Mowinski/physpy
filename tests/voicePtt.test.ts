// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import * as backend from "../src/backend";
import * as firebaseCloud from "../src/firebaseCloud";
import {
  MAX_PTT_DURATION_MS,
  describeVoiceSttMode,
  extractNotebookDictionary,
  formatMicrophoneError,
  transcribeAndRefineVoice,
  transcribeAudioToText,
  type RecordedAudio,
} from "../src/voicePtt";

describe("voicePtt helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces 60s max Push-to-Talk duration constant", () => {
    expect(MAX_PTT_DURATION_MS).toBe(60_000);
  });

  it("extracts deduplicated symbols and variables from .ppy cells and exports", () => {
    const cells = [
      `export const g = 9.81 [m/s^2]\nrho_fluid = 1000 [kg/m^3]\ni = 5\n`,
      `import numpy as np\ndef calc_density(mass, vol):\n    return mass / vol\n`,
    ];
    const dict = extractNotebookDictionary(cells, ["g", "delta_x"]);
    expect(dict).toContain("g");
    expect(dict).toContain("delta_x");
    expect(dict).toContain("rho_fluid");
    expect(dict).toContain("np");
    expect(dict).toContain("calc_density");
    expect(dict).not.toContain("i"); // non-physics single char ignored
    expect(dict).not.toContain("return");
    expect(dict.filter((x) => x === "g")).toHaveLength(1);
  });

  it("formats microphone permission and device errors clearly", () => {
    const denied = new Error("Permission denied");
    denied.name = "NotAllowedError";
    expect(formatMicrophoneError(denied)).toContain("System Settings");

    const missing = new Error("Requested device not found");
    missing.name = "NotFoundError";
    expect(formatMicrophoneError(missing)).toContain("No microphone found");
  });

  it("uses local STT then Stage 1 Cloud Refiner in auto mode when local succeeds", async () => {
    const localSpy = vi.spyOn(backend, "transcribeAudioLocal").mockResolvedValue({
      transcript: "teraz oblicz gęstość rho",
      engine: "whisper.cpp (whisper-cli)",
    });
    const cloudSpy = vi.spyOn(firebaseCloud, "callCloudVoiceRefine").mockResolvedValue({
      transcript: "teraz oblicz gęstość rho",
      refinedPrompt: "Oblicz gęstość rho na podstawie masy i objętości.",
      target: "new_cell",
      useContext: true,
      input_tokens: 42,
      output_tokens: 18,
      total_tokens: 60,
    });

    const audio: RecordedAudio = {
      blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" }),
      mimeType: "audio/webm",
      durationMs: 1200,
    };

    const res = await transcribeAndRefineVoice({
      audio,
      sttEngine: "auto",
      cloudFallback: true,
      dictionaryTerms: ["rho", "g"],
      hasActiveCell: true,
    });

    expect(localSpy).toHaveBeenCalledOnce();
    expect(cloudSpy).toHaveBeenCalledWith({
      transcript: "teraz oblicz gęstość rho",
      dictionaryTerms: ["rho", "g"],
      hasActiveCell: true,
      activeCellPreview: undefined,
    });
    expect(res.sttEngineUsed).toBe("whisper.cpp (whisper-cli)");
    expect(res.target).toBe("new_cell");
    expect(res.useContext).toBe(true);
    expect(res.totalTokens).toBe(60);
  });

  it("falls back to Cloud STT when local STT is unavailable in auto mode", async () => {
    vi.spyOn(backend, "transcribeAudioLocal").mockRejectedValue(
      new Error("LOCAL_STT_UNAVAILABLE: No local Whisper binary found."),
    );
    const cloudSpy = vi.spyOn(firebaseCloud, "callCloudVoiceRefine").mockResolvedValue({
      transcript: "popraw pochodną w tej komórce",
      refinedPrompt: "Popraw obliczenia i sprawdź pochodną w obecnej komórce.",
      target: "current_cell",
      useContext: true,
      input_tokens: 120,
      output_tokens: 22,
      total_tokens: 142,
    });

    const audio: RecordedAudio = {
      blob: new Blob([new Uint8Array([10, 20, 30, 40])], { type: "audio/webm" }),
      mimeType: "audio/webm",
      durationMs: 1800,
    };

    const res = await transcribeAndRefineVoice({
      audio,
      sttEngine: "auto",
      cloudFallback: true,
      dictionaryTerms: ["dx"],
      hasActiveCell: true,
    });

    expect(cloudSpy).toHaveBeenCalledOnce();
    const callArg = cloudSpy.mock.calls[0][0];
    expect(callArg.audioBase64).toBeTypeOf("string");
    expect(callArg.audioBase64!.length).toBeGreaterThan(0);
    expect(res.sttEngineUsed).toBe("cloud (Gemini)");
    expect(res.target).toBe("current_cell");
  });

  it("throws when sttEngine is local and cloudFallback is disabled", async () => {
    vi.spyOn(backend, "transcribeAudioLocal").mockRejectedValue(
      new Error("LOCAL_STT_UNAVAILABLE"),
    );
    const cloudSpy = vi.spyOn(firebaseCloud, "callCloudVoiceRefine");

    const audio: RecordedAudio = {
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" }),
      mimeType: "audio/webm",
      durationMs: 900,
    };

    await expect(
      transcribeAndRefineVoice({
        audio,
        sttEngine: "local",
        cloudFallback: false,
        dictionaryTerms: [],
        hasActiveCell: false,
      }),
    ).rejects.toThrow("LOCAL_STT_UNAVAILABLE");
    expect(cloudSpy).not.toHaveBeenCalled();
  });

  it("wraps opaque Load failed fetch errors with actionable Cloud details", async () => {
    vi.spyOn(firebaseCloud, "callCloudVoiceRefine").mockRejectedValueOnce(
      new Error(
        "Cannot reach PhysPy Cloud (cloudVoiceRefine at https://us-central1-physpy-307b4.cloudfunctions.net/cloudVoiceRefine): Load failed. Check your internet connection or ensure the Cloud Function is deployed.",
      ),
    );
    const audio: RecordedAudio = {
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" }),
      mimeType: "audio/webm",
      durationMs: 900,
    };
    await expect(
      transcribeAndRefineVoice({
        audio,
        sttEngine: "cloud",
        cloudFallback: true,
        dictionaryTerms: [],
        hasActiveCell: true,
      }),
    ).rejects.toThrow(/Cannot reach PhysPy Cloud.*cloudVoiceRefine/);
  });

  it("transcribeAudioToText uses local STT without calling Cloud when local succeeds", async () => {
    const localSpy = vi.spyOn(backend, "transcribeAudioLocal").mockResolvedValue({
      transcript: "oblicz lepkość cieczy",
      engine: "whisper.cpp (whisper-cli)",
    });
    const cloudSpy = vi.spyOn(firebaseCloud, "callCloudVoiceRefine");

    const audio: RecordedAudio = {
      blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" }),
      mimeType: "audio/webm",
      durationMs: 1000,
    };

    const res = await transcribeAudioToText({
      audio,
      sttEngine: "auto",
      cloudFallback: true,
      dictionaryTerms: ["eta"],
      hasActiveCell: true,
    });

    expect(localSpy).toHaveBeenCalledOnce();
    expect(cloudSpy).not.toHaveBeenCalled();
    expect(res.transcript).toBe("oblicz lepkość cieczy");
    expect(res.sttEngineUsed).toBe("whisper.cpp (whisper-cli)");
  });

  it("describeVoiceSttMode clearly distinguishes local vs cloud token usage", () => {
    const localReady = describeVoiceSttMode(
      {
        available: true,
        engine: "whisper.cpp (whisper-cli)",
        model_path: "/Users/test/.physpy/models/ggml-base.bin",
        ffmpeg_available: true,
        reason: null,
      },
      "auto",
      true,
    );
    expect(localReady.mode).toBe("local");
    expect(localReady.shortBadge).toContain("tokens only for prompt");

    const cloudFallback = describeVoiceSttMode(
      {
        available: false,
        engine: null,
        model_path: null,
        ffmpeg_available: false,
        reason: "No local Whisper CLI found",
      },
      "auto",
      true,
    );
    expect(cloudFallback.mode).toBe("cloud");
    expect(cloudFallback.shortBadge).toContain("audio + prompt use tokens");

    const localMissing = describeVoiceSttMode(
      {
        available: false,
        engine: null,
        model_path: null,
        ffmpeg_available: false,
        reason: "No local Whisper CLI found",
      },
      "local",
      false,
    );
    expect(localMissing.mode).toBe("unavailable");
  });
});
