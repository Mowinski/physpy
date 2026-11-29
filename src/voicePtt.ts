import { type LocalSttStatus, transcribeAudioLocal } from "./backend";
import { callCloudVoiceRefine, type VoiceTargetCell } from "./firebaseCloud";

export interface VoiceSttModeSummary {
  mode: "local" | "cloud" | "unavailable";
  shortBadge: string;
  detailMessage: string;
}

/**
 * Computes a user-facing summary of whether audio will be transcribed locally
 * (tokens used only for prompt) or sent to Cloud STT (audio + prompt use tokens).
 */
export function describeVoiceSttMode(
  status: LocalSttStatus | null,
  sttEngine: VoiceSttEngine,
  cloudFallback: boolean,
): VoiceSttModeSummary {
  if (sttEngine === "cloud") {
    return {
      mode: "cloud",
      shortBadge: "Cloud STT · audio + prompt use tokens",
      detailMessage:
        "☁ Cloud STT selected — recorded audio is sent to PhysPy Cloud and billed against your token quota.",
    };
  }

  if (status?.available && status.engine) {
    return {
      mode: "local",
      shortBadge: `Local STT (${status.engine}) · tokens only for prompt`,
      detailMessage: `✓ Local STT ready (${status.engine}) — voice is transcribed on-device; tokens are used only for prompt refinement / code generation.`,
    };
  }

  const reason = status?.reason || "Local Whisper not detected";
  if (sttEngine === "local" && !cloudFallback) {
    return {
      mode: "unavailable",
      shortBadge: "Local STT unavailable",
      detailMessage: `⚠ Local STT unavailable (${reason}). Install whisper-cli + ggml model (or whisper) or enable Cloud STT fallback.`,
    };
  }

  return {
    mode: "cloud",
    shortBadge: "Cloud STT fallback · audio + prompt use tokens",
    detailMessage: `☁ Local STT not found (${reason}) — using Cloud STT fallback (audio + prompt will use your token quota).`,
  };
}

export const MAX_PTT_DURATION_MS = 60_000;

export type VoiceSttEngine = "auto" | "local" | "cloud";

const PYTHON_KEYWORDS = new Set([
  "False",
  "None",
  "True",
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "try",
  "while",
  "with",
  "yield",
  "export",
  "const",
  "print",
  "len",
  "range",
  "float",
  "int",
  "str",
  "list",
  "dict",
  "set",
  "tuple",
]);

const PHYSICS_SINGLE_CHAR_SYMBOLS = new Set([
  "g",
  "c",
  "h",
  "m",
  "v",
  "t",
  "x",
  "y",
  "z",
  "F",
  "E",
  "P",
  "T",
  "R",
  "k",
  "q",
  "n",
  "I",
  "V",
  "A",
  "B",
  "L",
  "M",
  "G",
]);

/**
 * Extracts a deduplicated dictionary of variable/symbol/function names from
 * the current .ppy notebook cells and exported constants to bias STT.
 */
export function extractNotebookDictionary(
  cellSources: string[],
  exportedNames: string[],
  maxTerms = 80,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const pushTerm = (term: string) => {
    const clean = term.trim();
    if (!clean || PYTHON_KEYWORDS.has(clean) || seen.has(clean)) return;
    if (clean.length === 1 && !PHYSICS_SINGLE_CHAR_SYMBOLS.has(clean)) return;
    if (seen.size >= maxTerms) return;
    seen.add(clean);
    result.push(clean);
  };

  for (const name of exportedNames) {
    pushTerm(name);
  }

  const assignRe = /(?:^|\n)\s*(?:export\s+const\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=\n]+)?=/g;
  const defRe = /(?:^|\n)\s*(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/g;
  const importAsRe = /\bimport\s+[A-Za-z0-9_.]+\s+as\s+([A-Za-z_][A-Za-z0-9_]*)/g;

  for (const src of cellSources) {
    for (const re of [assignRe, defRe, importAsRe]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src)) !== null) {
        pushTerm(m[1]);
        if (result.length >= maxTerms) return result;
      }
    }
  }

  return result;
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = res.indexOf(",");
      resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read audio blob."));
    reader.readAsDataURL(blob);
  });
}

export interface RecordedAudio {
  blob: Blob;
  mimeType: string;
  durationMs: number;
}

export function formatMicrophoneError(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  const msg = err instanceof Error ? err.message : String(err);
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || /permission/i.test(msg)) {
    return "Microphone access denied. Allow microphone permissions for PhysPy in System Settings → Privacy & Security → Microphone.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone found. Connect a microphone and try again.";
  }
  return msg || "Could not access microphone.";
}

export class PushToTalkRecorder {
  private mediaRecorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: BlobPart[] = [];
  private startedAt = 0;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private stopPromise: Promise<RecordedAudio> | null = null;
  private resolveStop: ((audio: RecordedAudio) => void) | null = null;
  private rejectStop: ((err: Error) => void) | null = null;
  private cancelled = false;

  get isRecording(): boolean {
    return this.mediaRecorder !== null && this.mediaRecorder.state === "recording";
  }

  async start(onMaxDuration?: () => void): Promise<void> {
    if (this.isRecording) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone recording is not supported in this environment.");
    }

    this.cancelled = false;
    this.chunks = [];

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      throw new Error(formatMicrophoneError(err));
    }

    if (this.cancelled) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    this.stream = stream;
    const preferredTypes = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus",
    ];
    const supportedType =
      typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function"
        ? preferredTypes.find((t) => MediaRecorder.isTypeSupported(t))
        : undefined;

    const recorder = supportedType
      ? new MediaRecorder(stream, { mimeType: supportedType })
      : new MediaRecorder(stream);

    this.mediaRecorder = recorder;
    this.startedAt = Date.now();

    this.stopPromise = new Promise<RecordedAudio>((resolve, reject) => {
      this.resolveStop = resolve;
      this.rejectStop = reject;
    });

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    recorder.onerror = () => {
      this.cleanupTracks();
      this.rejectStop?.(new Error("Audio recording failed."));
      this.resetHandlers();
    };

    recorder.onstop = () => {
      const durationMs = Math.max(0, Date.now() - this.startedAt);
      const mimeType = recorder.mimeType || supportedType || "audio/webm";
      const blob = new Blob(this.chunks, { type: mimeType });
      this.cleanupTracks();
      if (this.cancelled) {
        this.rejectStop?.(new Error("RECORDING_CANCELLED"));
      } else {
        this.resolveStop?.({ blob, mimeType, durationMs });
      }
      this.resetHandlers();
    };

    recorder.start(200);
    this.maxTimer = setTimeout(() => {
      if (this.isRecording) {
        onMaxDuration?.();
      }
    }, MAX_PTT_DURATION_MS);
  }

  async stop(): Promise<RecordedAudio> {
    if (!this.mediaRecorder || !this.stopPromise) {
      throw new Error("Recorder is not active.");
    }
    if (this.maxTimer) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    if (this.mediaRecorder.state === "recording") {
      this.mediaRecorder.stop();
    }
    return this.stopPromise;
  }

  cancel(): void {
    this.cancelled = true;
    if (this.maxTimer) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
      this.mediaRecorder.stop();
    } else {
      this.cleanupTracks();
      this.resetHandlers();
    }
  }

  private cleanupTracks(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.mediaRecorder = null;
  }

  private resetHandlers(): void {
    this.resolveStop = null;
    this.rejectStop = null;
    this.stopPromise = null;
    this.chunks = [];
  }
}

export interface VoiceRefinePipelineParams {
  audio: RecordedAudio;
  sttEngine: VoiceSttEngine;
  cloudFallback: boolean;
  whisperModelPath?: string;
  dictionaryTerms: string[];
  hasActiveCell: boolean;
  activeCellPreview?: string;
}

export interface VoiceRefinePipelineResult {
  transcript: string;
  refinedPrompt: string;
  target: VoiceTargetCell;
  useContext: boolean;
  sttEngineUsed: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

export interface VoiceDictateResult {
  transcript: string;
  sttEngineUsed: string;
}

/**
 * Transcribes recorded audio to text for direct insertion into a prompt input.
 * Uses local STT first when configured (`local` or `auto`), falling back to
 * Cloud STT (`callCloudVoiceRefine`) only if local STT is unavailable and fallback is enabled.
 */
export async function transcribeAudioToText(params: {
  audio: RecordedAudio;
  sttEngine: VoiceSttEngine;
  cloudFallback: boolean;
  whisperModelPath?: string;
  dictionaryTerms: string[];
  hasActiveCell: boolean;
  activeCellPreview?: string;
}): Promise<VoiceDictateResult> {
  const { audio, sttEngine, cloudFallback, whisperModelPath, dictionaryTerms, hasActiveCell, activeCellPreview } =
    params;

  let localErr: unknown = null;

  if (sttEngine === "local" || sttEngine === "auto") {
    try {
      const buf = new Uint8Array(await audio.blob.arrayBuffer());
      const localRes = await transcribeAudioLocal({
        audioBytes: buf,
        mimeType: audio.mimeType,
        dictionaryTerms,
        whisperModelPath,
      });
      if (localRes.transcript.trim()) {
        return {
          transcript: localRes.transcript.trim(),
          sttEngineUsed: localRes.engine,
        };
      }
    } catch (err) {
      localErr = err;
      if (sttEngine === "local" && !cloudFallback) {
        throw err instanceof Error ? err : new Error(String(err));
      }
    }
  }

  if (sttEngine === "local" && !cloudFallback) {
    throw localErr instanceof Error
      ? localErr
      : new Error("Local STT did not return a transcript.");
  }

  const audioBase64 = await blobToBase64(audio.blob);
  const refined = await callCloudVoiceRefine({
    audioBase64,
    audioMimeType: audio.mimeType,
    dictionaryTerms,
    hasActiveCell,
    activeCellPreview,
  });

  return {
    transcript: refined.refinedPrompt || refined.transcript,
    sttEngineUsed: "cloud (Gemini)",
  };
}

export async function transcribeAndRefineVoice(
  params: VoiceRefinePipelineParams,
): Promise<VoiceRefinePipelineResult> {
  const { audio, sttEngine, cloudFallback, whisperModelPath, dictionaryTerms, hasActiveCell, activeCellPreview } =
    params;

  let localTranscript: string | null = null;
  let sttEngineUsed = "cloud";
  let localErr: unknown = null;

  if (sttEngine === "local" || sttEngine === "auto") {
    try {
      const buf = new Uint8Array(await audio.blob.arrayBuffer());
      const localRes = await transcribeAudioLocal({
        audioBytes: buf,
        mimeType: audio.mimeType,
        dictionaryTerms,
        whisperModelPath,
      });
      if (localRes.transcript.trim()) {
        localTranscript = localRes.transcript.trim();
        sttEngineUsed = localRes.engine;
      }
    } catch (err) {
      localErr = err;
      if (sttEngine === "local" && !cloudFallback) {
        throw err instanceof Error ? err : new Error(String(err));
      }
    }
  }

  if (localTranscript) {
    const refined = await callCloudVoiceRefine({
      transcript: localTranscript,
      dictionaryTerms,
      hasActiveCell,
      activeCellPreview,
    });
    return {
      transcript: refined.transcript || localTranscript,
      refinedPrompt: refined.refinedPrompt,
      target: refined.target,
      useContext: refined.useContext,
      sttEngineUsed,
      inputTokens: refined.input_tokens ?? null,
      outputTokens: refined.output_tokens ?? null,
      totalTokens: refined.total_tokens ?? null,
    };
  }

  if (sttEngine === "local" && !cloudFallback) {
    throw localErr instanceof Error
      ? localErr
      : new Error("Local STT did not return a transcript.");
  }

  const audioBase64 = await blobToBase64(audio.blob);
  const refined = await callCloudVoiceRefine({
    audioBase64,
    audioMimeType: audio.mimeType,
    dictionaryTerms,
    hasActiveCell,
    activeCellPreview,
  });

  return {
    transcript: refined.transcript,
    refinedPrompt: refined.refinedPrompt,
    target: refined.target,
    useContext: refined.useContext,
    sttEngineUsed: "cloud (Gemini)",
    inputTokens: refined.input_tokens ?? null,
    outputTokens: refined.output_tokens ?? null,
    totalTokens: refined.total_tokens ?? null,
  };
}
