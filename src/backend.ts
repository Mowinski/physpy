/** Thin wrapper around Tauri commands (see src-tauri/src/lib.rs). */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";

export interface RunOutput {
  stdout: string;
  stderr: string;
  code: number | null;
}

export interface TableColumn {
  name: string;
  unit?: string | null;
  is_numeric: boolean;
}

export interface TableRow {
  index: string;
  cells: string[];
}

export interface TableOutput {
  index_name: string;
  columns: TableColumn[];
  rows: TableRow[];
  total_rows: number;
  truncated: boolean;
  raw_text: string;
}

export interface PlotSeriesMeta {
  target: string;
  name: string;
  label: string;
}

export interface PlotAxesMeta {
  left: number;
  right: number;
  top: number;
  bottom: number;
  xlim: [number, number];
  ylim: [number, number];
  xscale: string;
  yscale: string;
  xlabel: string;
  ylabel: string;
  title?: string;
  grid?: boolean;
  legend?: boolean;
  fontsize?: number;
  series?: PlotSeriesMeta[];
}

export interface PlotMeta {
  plot_id?: string;
  svg: string;
  pdf: string;
  axes: PlotAxesMeta[];
}

export interface PlotReplResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  png: string;
  plot_meta?: PlotMeta | null;
  history: string[];
  error?: string | null;
}

export interface CellOutput {
  stdout: string;
  stderr: string;
  code: number;
  exported: Record<string, string>;
  all_exports: Record<string, string>;
  plots: string[];
  plot_meta?: PlotMeta[];
  latex?: string | null;
  tables?: TableOutput[];
  non_table_stdout?: string | null;
}

export interface DebugEvent {
  ok: boolean;
  event: "paused" | "finished" | "error";
  line?: number;
  filename?: string;
  cell_index?: number;
  locals?: Record<string, string>;
  result?: CellOutput;
  error?: string;
}

export type DebugAction = "step_over" | "step_into" | "step_out" | "continue" | "stop";

export interface DirEntryItem {
  name: string;
  path: string;
  is_dir: boolean;
}

export interface PythonInterpreterInfo {
  path: string;
  version: string;
  label: string;
}

export interface PythonListResponse {
  current: string;
  interpreters: PythonInterpreterInfo[];
}

export interface ManagedPythonStatus {
  ready: boolean;
  venv_path: string;
  python_path: string | null;
  uv_available: boolean;
}

export interface ManagedPythonProgress {
  step: string;
  message: string;
  progress: number;
  done: boolean;
  error: string | null;
}

export interface InstallResult {
  success: boolean;
  log: string;
  requirements_file_written: boolean;
}

export interface LatexBuildResult {
  success: boolean;
  code: number | null;
  log: string;
  pdf_path: string | null;
  resolved_target: string;
}

export interface LatexCleanResult {
  removed: string[];
  resolved_target: string;
}

export interface SynctexInverseResult {
  texFile: string;
  line: number;
  column: number;
}

export interface SynctexForwardResult {
  page: number;
  x: number;
  y: number;
  h: number;
  v: number;
  width: number;
  height: number;
}

export interface AiAssistResult {
  code: string;
  explanation?: string;
  model?: string;
  input_tokens?: number | null;
  output_tokens?: number | null;
  total_tokens?: number | null;
}

export interface AiChatMessage {
  role: "user" | "assistant";
  content: string;
  attachedFiles?: string[];
  input_tokens?: number | null;
  output_tokens?: number | null;
  model?: string;
}

export interface AiChatResult {
  reply: string;
  model?: string;
  input_tokens?: number | null;
  output_tokens?: number | null;
  total_tokens?: number | null;
}

export interface GeminiModelInfo {
  id: string;
  display_name: string;
}

export interface PythonCompletionItem {
  label: string;
  kind: string;
  detail?: string;
  doc?: string;
}

export interface SignatureParamInfo {
  name: string;
  label: string;
}

export interface SignatureHelpInfo {
  name: string;
  signature: string;
  params: SignatureParamInfo[];
  doc?: string;
}

export interface AppConfig {
  font_family: string;
  font_size: number;
  matrix_font_size?: number;
  line_numbers: boolean;
  format_on_save?: boolean;
  trim_trailing_whitespace?: boolean;
  hide_unsupported_files?: boolean;
  indent_type?: "spaces" | "tab" | string;
  tab_size?: number;
  python_path: string;
  startup_dir: string;
  startup_mode: "restore" | "empty" | "demo" | "file";
  startup_file: string;
  auto_save: "off" | "afterDelay" | "onFocusChange" | "onWindowChange" | string;
  auto_save_delay: number;
  ai_provider?: string;
  ai_model?: string;
  ai_api_key?: string;
  ai_system_prompt?: string;
  constants?: Record<string, number>;
  keybindings?: Record<string, string>;
  resolved_startup_dir: string;
  global_config_path: string;
  workspace_config_path: string | null;
}

export interface ConfigScopeData {
  scope: "global" | "workspace";
  file_path: string;
  exists: boolean;
  raw_yaml: string;
  parsed: AppConfig;
  effective: AppConfig;
}

/** False when the frontend runs in a plain browser (`npm run dev`). */
export const inTauri = "__TAURI_INTERNALS__" in window;

const FILTERS = [
  {
    name: "PhysPy, LaTeX, PDF, Data & Images",
    extensions: ["ppy", "py", "tex", "bib", "sty", "cls", "pdf", "csv", "tsv", "png", "jpg", "jpeg", "webp", "svg", "gif", "bmp", "ico"],
  },
  { name: "PDF Document", extensions: ["pdf"] },
  { name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "svg", "gif", "bmp", "ico"] },
  { name: "LaTeX Document", extensions: ["tex", "bib", "sty", "cls"] },
  { name: "CSV / TSV", extensions: ["csv", "tsv"] },
  { name: "PhysPy Notebook", extensions: ["ppy", "py"] },
];

export const loadConfig = (workspaceDir: string | null) =>
  invoke<AppConfig>("load_config", { workspaceDir });

export const readConfigScope = (
  scope: "global" | "workspace",
  workspaceDir: string | null,
) => invoke<ConfigScopeData>("read_config_scope", { scope, workspaceDir });

export const saveConfigScope = (
  scope: "global" | "workspace",
  workspaceDir: string | null,
  rawYaml: string,
) => invoke<ConfigScopeData>("save_config_scope", { scope, workspaceDir, rawYaml });

export const setConstantOverrides = (constants: Record<string, number>) =>
  invoke<void>("set_constant_overrides", { constants });

export function onMenuOpenSettings(handler: () => void): void {
  if (!inTauri) return;
  void listen("menu-open-settings", () => handler());
}

export function onMenuAction(handler: (actionId: string) => void): void {
  if (!inTauri) return;
  void listen<string>("menu-action", (event) => {
    if (event.payload) handler(event.payload);
  });
}

export function onMenuOpenRecentFolder(handler: (folderPath: string) => void): void {
  if (!inTauri) return;
  void listen<string>("menu-open-recent-folder", (event) => {
    if (event.payload) handler(event.payload);
  });
}

export async function setRecentFolders(folders: string[]): Promise<void> {
  if (!inTauri) return;
  try {
    await invoke("set_recent_folders", { folders });
  } catch (err) {
    console.warn("set_recent_folders failed:", err);
  }
}

export function onMenuOpenRecentProject(handler: (projectPath: string) => void): void {
  if (!inTauri) return;
  void listen<string>("menu-open-recent-project", (event) => {
    if (event.payload) handler(event.payload);
  });
}

export async function setRecentProjects(projects: string[]): Promise<void> {
  if (!inTauri) return;
  try {
    await invoke("set_recent_projects", { projects });
  } catch (err) {
    console.warn("set_recent_projects failed:", err);
  }
}

export async function pickProjectFile(defaultDir: string | null = null): Promise<string | null> {
  if (!inTauri) return null;
  const picked = await open({
    multiple: false,
    directory: false,
    defaultPath: defaultDir ?? undefined,
    filters: [{ name: "PhysPy Project", extensions: ["physpy-proj"] }],
  });
  return typeof picked === "string" ? picked : null;
}

export async function pickProjectSavePath(
  defaultDir: string | null = null,
  defaultName = "workspace.physpy-proj",
): Promise<string | null> {
  if (!inTauri) return null;
  const baseDir = defaultDir?.trim();
  const defaultPath = baseDir ? `${baseDir.replace(/[\\/]+$/, "")}/${defaultName}` : defaultName;
  const picked = await save({
    defaultPath,
    filters: [{ name: "PhysPy Project", extensions: ["physpy-proj"] }],
  });
  return typeof picked === "string" ? picked : null;
}

export const runCell = (
  source: string,
  path: string | null,
  cwd: string | null,
  cellIndex: number,
  docSource: string,
) => invoke<CellOutput>("run_cell", { source, path, cwd, cellIndex, docSource });

export const resetSession = () => invoke<void>("reset_session");

export const completePython = (params: {
  prefix: string;
  attrTarget: string | null;
  cellSource: string;
  docSource: string;
}) =>
  invoke<PythonCompletionItem[]>("complete_python", {
    prefix: params.prefix,
    attrTarget: params.attrTarget,
    cellSource: params.cellSource,
    docSource: params.docSource,
  });

export const signaturePython = (params: {
  expr: string;
  cellSource: string;
  docSource: string;
}) =>
  invoke<SignatureHelpInfo | null>("signature_python", {
    expr: params.expr,
    cellSource: params.cellSource,
    docSource: params.docSource,
  });

export interface VariableInspectInfo {
  name: string;
  type: string;
  value: string;
}

export const inspectVariable = (name: string) =>
  invoke<VariableInspectInfo | null>("inspect_variable", { name });

export const evalPlotCode = (plotId: string, source: string, docSource: string) =>
  invoke<PlotReplResult>("eval_plot_code", { plotId, source, docSource });

export const resetPlot = (plotId: string) =>
  invoke<PlotReplResult>("reset_plot", { plotId });

export const checkPlotAvailable = (plotId: string) =>
  invoke<boolean>("check_plot_available", { plotId });

export const runCode = (source: string, path: string | null) =>
  invoke<RunOutput>("run_code", { source, path });

export const transpile = (source: string) => invoke<string>("transpile", { source });

export const aiAssist = (params: {
  prompt: string;
  cellSource: string;
  contextBefore: string;
  exports: Record<string, string>;
  workspaceDir: string | null;
  extraSystemPrompt?: string;
}) => invoke<AiAssistResult>("ai_assist", params);

export interface AiChatContextFile {
  path: string;
  content: string;
  editable?: boolean;
}

export const aiChat = (params: {
  messages: { role: string; content: string }[];
  notebookSource: string;
  exports: Record<string, string>;
  contextFiles?: AiChatContextFile[];
  workspaceDir: string | null;
  extraSystemPrompt?: string;
}) => invoke<AiChatResult>("ai_chat", params);

export const listAiModels = (apiKey: string | null, workspaceDir: string | null) =>
  invoke<GeminiModelInfo[]>("list_ai_models", { apiKey, workspaceDir });

export const initialRootDir = () => invoke<string>("initial_root_dir");

export const listDir = (path: string) => invoke<DirEntryItem[]>("list_dir", { path });

export const readFileByPath = (path: string) => invoke<string>("read_file", { path });

export const readBinaryFile = (path: string, baseDir: string | null) =>
  invoke<number[]>("read_binary_file", { path, baseDir });

export async function pickMediaFile(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    directory: false,
    filters: [
      {
        name: "PDF & Images",
        extensions: ["pdf", "png", "jpg", "jpeg", "webp", "svg", "gif"],
      },
    ],
  });
  return typeof picked === "string" ? picked : null;
}

export const writeFileByPath = (path: string, contents: string) =>
  invoke<void>("write_file", { path, contents });

export const createDir = (path: string) => invoke<void>("create_dir", { path });

export const renamePath = (from: string, to: string) => invoke<void>("rename_path", { from, to });

export const deletePath = (path: string) => invoke<void>("delete_path", { path });

export const copyPath = (from: string, toDir: string) =>
  invoke<string>("copy_path", { from, toDir });

export const movePath = (from: string, toDir: string) =>
  invoke<string>("move_path", { from, toDir });

export const revealInFolder = (path: string) =>
  invoke<void>("reveal_in_folder", { path });

export const listPythonInterpreters = (workspaceDir: string | null) =>
  invoke<PythonListResponse>("list_python_interpreters", { workspaceDir });

export const setPythonInterpreter = (path: string) =>
  invoke<PythonInterpreterInfo>("set_python_interpreter", { path });

export const getFileInterpreter = (filePath: string, activate = true) =>
  invoke<PythonInterpreterInfo | null>("get_file_interpreter", { filePath, activate });

export const setFileInterpreter = (filePath: string, pythonPath: string | null) =>
  invoke<PythonInterpreterInfo | null>("set_file_interpreter", { filePath, pythonPath });

export const checkManagedPythonStatus = () =>
  invoke<ManagedPythonStatus>("check_managed_python_status");

export const setupManagedPython = (reset = false) =>
  invoke<PythonInterpreterInfo>("setup_managed_python", { reset });

export const onManagedPythonProgress = async (
  cb: (p: ManagedPythonProgress) => void,
): Promise<UnlistenFn> => {
  if (!inTauri) return () => {};
  return listen<ManagedPythonProgress>("managed-python-progress", (e) => cb(e.payload));
};

export async function pickPythonBinary(defaultDir: string | null = null): Promise<string | null> {
  try {
    const picked = await invoke<string | null>("pick_file_with_hidden", { defaultDir });
    if (picked !== undefined) return picked;
  } catch {
    // fallback below
  }
  const file = await open({ multiple: false, directory: false, defaultPath: defaultDir ?? undefined });
  return typeof file === "string" ? file : null;
}

export async function pickFolder(defaultDir: string | null = null): Promise<string | null> {
  try {
    const picked = await invoke<string | null>("pick_folder_with_hidden", { defaultDir });
    if (picked !== undefined) return picked;
  } catch {
    // fallback below
  }
  const dir = await open({ multiple: false, directory: true, defaultPath: defaultDir ?? undefined });
  return typeof dir === "string" ? dir : null;
}

export async function pickWorkspaceFolders(defaultDir: string | null = null): Promise<string[]> {
  if (!inTauri) return [];
  const picked = await open({
    multiple: true,
    directory: true,
    defaultPath: defaultDir ?? undefined,
  });
  if (Array.isArray(picked)) return picked.filter((p): p is string => typeof p === "string");
  return typeof picked === "string" ? [picked] : [];
}

export async function pickWorkspaceFiles(defaultDir: string | null = null): Promise<string[]> {
  if (!inTauri) return [];
  const picked = await open({
    multiple: true,
    directory: false,
    defaultPath: defaultDir ?? undefined,
  });
  if (Array.isArray(picked)) return picked.filter((p): p is string => typeof p === "string");
  return typeof picked === "string" ? [picked] : [];
}

export async function pickContextFiles(): Promise<string[]> {
  if (!inTauri) return [];
  const picked = await open({
    multiple: true,
    directory: false,
    filters: [
      {
        name: "Text, Code, LaTeX & Data Files",
        extensions: [
          "ppy",
          "py",
          "ipynb",
          "tex",
          "bib",
          "sty",
          "cls",
          "csv",
          "tsv",
          "md",
          "txt",
          "json",
          "toml",
          "yaml",
          "yml",
        ],
      },
    ],
  });
  if (Array.isArray(picked)) return picked.filter((p): p is string => typeof p === "string");
  if (typeof picked === "string") return [picked];
  return [];
}

export async function openFile(): Promise<{ path: string; contents: string } | null> {
  const path = await open({ multiple: false, directory: false, filters: FILTERS });
  if (typeof path !== "string") return null;
  if (/\.(png|jpe?g|webp|svg|gif|bmp|ico|pdf)$/i.test(path)) {
    return { path, contents: "" };
  }
  return { path, contents: await invoke<string>("read_file", { path }) };
}

export async function saveFile(contents: string, path: string | null): Promise<string | null> {
  const target = path ?? (await save({ filters: FILTERS, defaultPath: "untitled.ppy" }));
  if (!target) return null;
  await invoke("write_file", { path: target, contents });
  return target;
}

export async function pickSavePpyPath(defaultPath: string): Promise<string | null> {
  const target = await save({
    filters: [{ name: "PhysPy Notebook", extensions: ["ppy"] }],
    defaultPath,
  });
  return typeof target === "string" ? target : null;
}

export async function savePlotPng(base64Png: string, defaultPath: string): Promise<string | null> {
  const target = await save({
    filters: [{ name: "PNG Image", extensions: ["png"] }],
    defaultPath,
  });
  if (typeof target !== "string" || !target) return null;
  const binStr = atob(base64Png);
  const bytes = new Array<number>(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  await invoke("write_binary_file", { path: target, bytes });
  return target;
}

export async function savePlotSvg(svgText: string, defaultPath: string): Promise<string | null> {
  const target = await save({
    filters: [{ name: "SVG Vector Image", extensions: ["svg"] }],
    defaultPath,
  });
  if (typeof target !== "string" || !target) return null;
  await writeFileByPath(target, svgText);
  return target;
}

export async function savePlotPdf(base64Pdf: string, defaultPath: string): Promise<string | null> {
  const target = await save({
    filters: [{ name: "PDF Document", extensions: ["pdf"] }],
    defaultPath,
  });
  if (typeof target !== "string" || !target) return null;
  const binStr = atob(base64Pdf);
  const bytes = new Array<number>(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  await invoke("write_binary_file", { path: target, bytes });
  return target;
}

export async function exportHtmlFile(htmlContent: string, defaultPath: string): Promise<string | null> {
  const target = await save({
    filters: [{ name: "HTML Document", extensions: ["html", "htm"] }],
    defaultPath,
  });
  if (typeof target !== "string" || !target) return null;
  await writeFileByPath(target, htmlContent);
  return target;
}

export const createVenv = (baseDir: string, name?: string) =>
  invoke<PythonInterpreterInfo>("create_venv", { baseDir, name });

export const installRequirements = (
  pythonPath: string,
  requirements: string,
  baseDir?: string | null,
  syncFile = true,
) =>
  invoke<InstallResult>("install_requirements", {
    pythonPath,
    requirements,
    baseDir: baseDir ?? null,
    syncFile,
  });

export const resolveVenv = (baseDir: string, venvRel: string) =>
  invoke<PythonInterpreterInfo | null>("resolve_venv", { baseDir, venvRel });

export const computeRelativePath = (baseDir: string, targetPath: string) =>
  invoke<string>("compute_relative_path", { baseDir, targetPath });

export const debugStartCell = (
  source: string,
  path?: string | null,
  cwd?: string | null,
  cellIndex: number = 1,
  docSource?: string,
) =>
  invoke<DebugEvent>("debug_start_cell", {
    source,
    path: path ?? null,
    cwd: cwd ?? null,
    cellIndex,
    docSource,
  });

export const debugAction = (action: DebugAction) =>
  invoke<DebugEvent>("debug_action", { action });

export async function formatCells(cells: string[]): Promise<string[]> {
  if (!inTauri) return cells;
  try {
    return await invoke<string[]>("format_cells", { cells });
  } catch (err) {
    console.warn("format_cells failed:", err);
    return cells;
  }
}

export const buildLatex = (
  targetPath: string,
  baseDir?: string | null,
  engine?: string,
  outputName?: string | null,
) =>
  invoke<LatexBuildResult>("build_latex", {
    targetPath,
    baseDir: baseDir ?? null,
    engine: engine ?? "pdflatex",
    outputName: outputName?.trim() || null,
  });

export const cleanLatex = (
  targetPath: string,
  baseDir?: string | null,
  outputName?: string | null,
) =>
  invoke<LatexCleanResult>("clean_latex", {
    targetPath,
    baseDir: baseDir ?? null,
    outputName: outputName?.trim() || null,
  });

export const synctexInverseSearch = (
  pdfPath: string,
  page: number,
  x: number,
  y: number,
  baseDir?: string | null,
) =>
  invoke<SynctexInverseResult | null>("synctex_inverse_search", {
    pdfPath,
    page,
    x,
    y,
    baseDir: baseDir ?? null,
  });

export const synctexForwardSearch = (
  pdfPath: string,
  texFile: string,
  line: number,
  column?: number,
  pageHint?: number,
  baseDir?: string | null,
) =>
  invoke<SynctexForwardResult | null>("synctex_forward_search", {
    pdfPath,
    texFile,
    line,
    column: column ?? null,
    pageHint: pageHint ?? null,
    baseDir: baseDir ?? null,
  });

export async function pickLatexTargetFile(defaultDir?: string | null): Promise<string | null> {
  const picked = await open({
    multiple: false,
    directory: false,
    defaultPath: defaultDir ?? undefined,
    filters: [{ name: "LaTeX Document", extensions: ["tex"] }],
  });
  return typeof picked === "string" ? picked : null;
}


export interface LocalSttResult {
  transcript: string;
  engine: string;
}

export interface LocalSttStatus {
  available: boolean;
  engine: string | null;
  model_path: string | null;
  ffmpeg_available: boolean;
  reason: string | null;
}

export async function checkLocalSttStatus(whisperModelPath?: string): Promise<LocalSttStatus> {
  if (!inTauri) {
    return {
      available: false,
      engine: null,
      model_path: null,
      ffmpeg_available: false,
      reason: "Browser mode (local Whisper requires desktop Tauri runtime).",
    };
  }
  return invoke<LocalSttStatus>("check_local_stt_status", {
    whisperModelPath: whisperModelPath ?? null,
  });
}

export async function installLocalStt(modelSize: "tiny" | "base" | "small" = "base"): Promise<LocalSttStatus> {
  if (!inTauri) {
    throw new Error("Local Whisper installation requires the desktop Tauri runtime.");
  }
  return invoke<LocalSttStatus>("install_local_stt", {
    modelSize,
  });
}

export async function transcribeAudioLocal(params: {
  audioBytes: Uint8Array;
  mimeType: string;
  dictionaryTerms: string[];
  whisperModelPath?: string;
}): Promise<LocalSttResult> {
  if (!inTauri) {
    throw new Error("LOCAL_STT_UNAVAILABLE: Local STT requires the desktop Tauri runtime.");
  }
  return invoke<LocalSttResult>("transcribe_audio_local", {
    audioBytes: Array.from(params.audioBytes),
    mimeType: params.mimeType,
    dictionaryTerms: params.dictionaryTerms,
    whisperModelPath: params.whisperModelPath ?? null,
  });
}

export async function openExternalUrl(url: string): Promise<void> {
  if (inTauri) {
    await invoke<void>("open_external_url", { url });
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export type BackendLogLevel = "error" | "warning" | "info" | "debug";

export async function logMessage(
  level: BackendLogLevel,
  source: string,
  message: string,
  details?: string,
): Promise<void> {
  if (!inTauri) {
    return;
  }
  await invoke<void>("log_message", {
    level,
    source,
    message,
    details: details ?? null,
  });
}

export async function getLogFilePath(): Promise<string | null> {
  if (!inTauri) {
    return null;
  }
  return invoke<string>("get_log_file_path");
}

export async function getLogLevel(): Promise<string> {
  if (!inTauri) {
    return import.meta.env?.PROD ? "info" : "debug";
  }
  return invoke<string>("get_log_level");
}

export interface SnapshotInfo {
  id: string;
  short_id: string;
  time: string;
  note: string;
  tags: string[];
  paths: string[];
  total_files?: number | null;
  total_bytes?: number | null;
}

export interface CreateSnapshotResult {
  snapshot_id: string;
  short_id: string;
  note: string;
  files_new: number;
  files_changed: number;
  files_unmodified: number;
  total_files_processed: number;
  total_bytes_processed: number;
}

export interface RestoreSnapshotResult {
  snapshot_id: string;
  target: string;
  files_restored: number;
  total_bytes: number;
}

export async function createSnapshot(
  projectId: string,
  paths: string[],
  note?: string,
): Promise<CreateSnapshotResult> {
  if (!inTauri) {
    throw new Error("Snapshots require the desktop Tauri runtime.");
  }
  return invoke<CreateSnapshotResult>("create_snapshot", {
    projectId,
    paths,
    note: note ?? null,
  });
}

export async function listSnapshots(projectId: string): Promise<SnapshotInfo[]> {
  if (!inTauri) {
    return [];
  }
  return invoke<SnapshotInfo[]>("list_snapshots", { projectId });
}

export async function restoreSnapshot(
  projectId: string,
  snapshotId: string,
  target?: string,
  includePaths?: string[],
): Promise<RestoreSnapshotResult> {
  if (!inTauri) {
    throw new Error("Snapshots require the desktop Tauri runtime.");
  }
  return invoke<RestoreSnapshotResult>("restore_snapshot", {
    projectId,
    snapshotId,
    target: target ?? null,
    includePaths: includePaths ?? null,
  });
}

export async function deleteSnapshot(
  projectId: string,
  snapshotId: string,
): Promise<void> {
  if (!inTauri) {
    throw new Error("Snapshots require the desktop Tauri runtime.");
  }
  await invoke<void>("delete_snapshot", { projectId, snapshotId });
}

export interface SnapshotRootInput {
  name: string;
  kind: "folder" | "file";
  original_path: string;
}

export interface ExportedArchiveResult {
  archive_path: string;
  size_bytes: number;
  roots_count: number;
}

export interface ImportedProjectResult {
  project_file_path: string;
  target_dir: string;
  project_name: string;
  roots_count: number;
}

export async function exportSnapshotArchive(params: {
  projectId: string;
  snapshotId: string;
  projectName: string;
  roots: SnapshotRootInput[];
  tabs: string[];
  activeTabPath?: string | null;
}): Promise<ExportedArchiveResult> {
  if (!inTauri) {
    throw new Error("Snapshots require the desktop Tauri runtime.");
  }
  return invoke<ExportedArchiveResult>("export_snapshot_archive", {
    projectId: params.projectId,
    snapshotId: params.snapshotId,
    projectName: params.projectName,
    roots: params.roots,
    tabs: params.tabs,
    activeTabPath: params.activeTabPath ?? null,
  });
}

export async function removeTempSnapshotArchive(archivePath: string): Promise<void> {
  if (!inTauri) return;
  await invoke<void>("remove_temp_snapshot_archive", { archivePath });
}

export async function importSnapshotArchive(
  archiveBytes: Uint8Array,
  targetDir: string,
): Promise<ImportedProjectResult> {
  if (!inTauri) {
    throw new Error("Project import requires the desktop Tauri runtime.");
  }
  return invoke<ImportedProjectResult>("import_snapshot_archive", {
    archiveBytes: Array.from(archiveBytes),
    targetDir,
  });
}
