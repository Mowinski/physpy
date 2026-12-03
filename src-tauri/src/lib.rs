//! Backend: file IO and running the Python transpiler (`python -m physpy`).
//!
//! Configuration (environment variables):
//! - `PHYSPY_PYTHON` - Python interpreter (default: `python3`, `python` on Windows)
//! - `PHYSPY_PATH`   - directory containing the `physpy` package
//!                     (default: bundled resource, falling back to `../transpiler/src` in dev)

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Mutex, OnceLock, TryLockError};

use serde::{Deserialize, Serialize};
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder};
use tauri::{Emitter, Manager};

#[derive(Serialize)]
pub struct RunOutput {
    stdout: String,
    stderr: String,
    code: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableColumn {
    name: String,
    unit: Option<String>,
    is_numeric: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableRow {
    index: String,
    cells: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableOutput {
    index_name: String,
    columns: Vec<TableColumn>,
    rows: Vec<TableRow>,
    total_rows: usize,
    truncated: bool,
    raw_text: String,
}

#[derive(Serialize, Deserialize)]
pub struct CompletionItemDto {
    label: String,
    kind: String,
    #[serde(default)]
    detail: String,
    #[serde(default)]
    doc: String,
}

#[derive(Serialize, Deserialize)]
pub struct SignatureParamDto {
    name: String,
    label: String,
}

#[derive(Serialize, Deserialize)]
pub struct SignatureHelpDto {
    name: String,
    signature: String,
    #[serde(default)]
    params: Vec<SignatureParamDto>,
    #[serde(default)]
    doc: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotSeriesMeta {
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotAxesMeta {
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
    pub xlim: [f64; 2],
    pub ylim: [f64; 2],
    #[serde(default)]
    pub xscale: String,
    #[serde(default)]
    pub yscale: String,
    #[serde(default)]
    pub xlabel: String,
    #[serde(default)]
    pub ylabel: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub grid: bool,
    #[serde(default)]
    pub legend: bool,
    #[serde(default)]
    pub fontsize: f64,
    #[serde(default)]
    pub series: Vec<PlotSeriesMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotMeta {
    #[serde(default)]
    pub plot_id: String,
    #[serde(default)]
    pub svg: String,
    #[serde(default)]
    pub pdf: String,
    #[serde(default)]
    pub axes: Vec<PlotAxesMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotReplResult {
    pub ok: bool,
    #[serde(default)]
    pub code: i32,
    #[serde(default)]
    pub stdout: String,
    #[serde(default)]
    pub stderr: String,
    #[serde(default)]
    pub png: String,
    #[serde(default)]
    pub plot_meta: Option<PlotMeta>,
    #[serde(default)]
    pub history: Vec<String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CellOutput {
    stdout: String,
    stderr: String,
    code: i32,
    exported: HashMap<String, String>,
    all_exports: HashMap<String, String>,
    #[serde(default)]
    plots: Vec<String>,
    #[serde(default)]
    plot_meta: Vec<PlotMeta>,
    #[serde(default)]
    latex: Option<String>,
    #[serde(default)]
    tables: Vec<TableOutput>,
    #[serde(default)]
    non_table_stdout: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DebugEvent {
    pub ok: bool,
    pub event: String,
    #[serde(default)]
    pub line: Option<usize>,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub cell_index: Option<usize>,
    #[serde(default)]
    pub locals: Option<HashMap<String, String>>,
    #[serde(default)]
    pub result: Option<CellOutput>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct DirEntryItem {
    name: String,
    path: String,
    is_dir: bool,
}

#[derive(Serialize, Clone)]
pub struct PythonInterpreterInfo {
    path: String,
    version: String,
    label: String,
}

#[derive(Serialize)]
pub struct PythonListResponse {
    current: String,
    interpreters: Vec<PythonInterpreterInfo>,
}

#[derive(Serialize, Clone)]
pub struct ManagedPythonStatus {
    ready: bool,
    venv_path: String,
    python_path: Option<String>,
    uv_available: bool,
}

#[derive(Serialize, Clone)]
pub struct ManagedPythonProgress {
    step: String,
    message: String,
    progress: u8,
    done: bool,
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct AiAssistResult {
    code: String,
    #[serde(default)]
    explanation: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    total_tokens: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AiChatMessageDto {
    pub role: String,
    pub content: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AiChatContextFileDto {
    pub path: String,
    pub content: String,
    #[serde(default)]
    pub editable: bool,
}

#[derive(Serialize, Deserialize)]
pub struct AiChatResult {
    pub reply: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub input_tokens: Option<u64>,
    #[serde(default)]
    pub output_tokens: Option<u64>,
    #[serde(default)]
    pub total_tokens: Option<u64>,
}

#[derive(Serialize, Deserialize)]
pub struct GeminiModelInfo {
    id: String,
    display_name: String,
}

fn default_true() -> bool {
    true
}

fn default_indent_type() -> String {
    "spaces".to_string()
}

fn default_tab_size() -> u32 {
    4
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AppConfig {
    pub font_family: String,
    pub font_size: f64,
    pub matrix_font_size: f64,
    pub line_numbers: bool,
    #[serde(default = "default_true")]
    pub format_on_save: bool,
    #[serde(default = "default_true")]
    pub trim_trailing_whitespace: bool,
    #[serde(default)]
    pub hide_unsupported_files: bool,
    #[serde(default = "default_indent_type")]
    pub indent_type: String,
    #[serde(default = "default_tab_size")]
    pub tab_size: u32,
    pub python_path: String,
    pub startup_dir: String,
    /// `restore` | `empty` | `demo` | `file`
    pub startup_mode: String,
    pub startup_file: String,
    /// `off` | `afterDelay` | `onFocusChange` | `onWindowChange`
    pub auto_save: String,
    pub auto_save_delay: u64,
    pub ai_provider: String,
    pub ai_model: String,
    pub ai_api_key: String,
    pub ai_system_prompt: String,
    #[serde(default)]
    pub constants: HashMap<String, f64>,
    pub resolved_startup_dir: String,
    pub global_config_path: String,
    pub workspace_config_path: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ConfigScopeData {
    pub scope: String,
    pub file_path: String,
    pub exists: bool,
    pub raw_yaml: String,
    pub parsed: AppConfig,
    pub effective: AppConfig,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct InstallResult {
    pub success: bool,
    pub log: String,
    pub requirements_file_written: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LatexBuildResult {
    pub success: bool,
    pub code: Option<i32>,
    pub log: String,
    pub pdf_path: Option<String>,
    pub resolved_target: String,
}

struct WorkerProcess {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl WorkerProcess {
    fn spawn() -> Result<Self, String> {
        let python = python_exe();
        let mut child = Command::new(&python)
            .arg("-m")
            .arg("physpy")
            .arg("worker")
            .env("PYTHONPATH", transpiler_path())
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUNBUFFERED", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|e| format!("Cannot start Python ('{python}'): {e}. Set PHYSPY_PYTHON."))?;

        let stdin = child.stdin.take().expect("stdin is piped");
        let stdout = BufReader::new(child.stdout.take().expect("stdout is piped"));
        Ok(Self {
            child,
            stdin,
            stdout,
        })
    }

    fn send(&mut self, req: &serde_json::Value) -> Result<serde_json::Value, String> {
        let mut line = serde_json::to_string(req).map_err(|e| e.to_string())?;
        line.push('\n');
        self.stdin
            .write_all(line.as_bytes())
            .and_then(|_| self.stdin.flush())
            .map_err(|e| e.to_string())?;

        let mut resp_line = String::new();
        const RPC_PREFIX: &str = "__PHYSPY_RPC_RES__:";
        loop {
            resp_line.clear();
            let n = self
                .stdout
                .read_line(&mut resp_line)
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err("Python worker exited unexpectedly".into());
            }
            let trimmed = resp_line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(json_payload) = trimmed.strip_prefix(RPC_PREFIX) {
                return serde_json::from_str(json_payload).map_err(|e| {
                    format!("Malformed RPC JSON response: {e}\nRaw: {json_payload}")
                });
            }
            // Fallback for backwards compatibility if no prefix
            if trimmed.starts_with('{') && trimmed.ends_with('}') {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
                    if val.get("ok").is_some() {
                        return Ok(val);
                    }
                }
            }
            // Non-RPC output (stray prints, C-library messages, background thread logs)
            eprintln!("[Python worker log] {trimmed}");
        }
    }
}

impl Drop for WorkerProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
    }
}

/// Directory put on PYTHONPATH (must contain the `physpy` package). Resolved once at startup.
static TRANSPILER_PATH: OnceLock<PathBuf> = OnceLock::new();
static WORKER: OnceLock<Mutex<Option<WorkerProcess>>> = OnceLock::new();
static SELECTED_PYTHON: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn selected_python_mutex() -> &'static Mutex<Option<String>> {
    SELECTED_PYTHON.get_or_init(|| Mutex::new(None))
}

static ACTIVE_CONSTANTS: OnceLock<Mutex<HashMap<String, f64>>> = OnceLock::new();

fn active_constants_mutex() -> &'static Mutex<HashMap<String, f64>> {
    ACTIVE_CONSTANTS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn get_active_constants() -> HashMap<String, f64> {
    active_constants_mutex()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

fn set_active_constants(map: HashMap<String, f64>) {
    if let Ok(mut g) = active_constants_mutex().lock() {
        *g = map;
    }
}

fn worker_mutex() -> &'static Mutex<Option<WorkerProcess>> {
    WORKER.get_or_init(|| Mutex::new(None))
}

fn with_worker<T>(f: impl FnOnce(&mut WorkerProcess) -> Result<T, String>) -> Result<T, String> {
    let mut guard = worker_mutex().lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        *guard = Some(WorkerProcess::spawn()?);
    }
    let res = f(guard.as_mut().unwrap());
    if res.is_err() {
        // Respawn on next call if the worker died
        *guard = None;
    }
    res
}

fn try_with_worker<T>(
    f: impl FnOnce(&mut WorkerProcess) -> Result<T, String>,
) -> Result<Option<T>, String> {
    let mut guard = match worker_mutex().try_lock() {
        Ok(g) => g,
        Err(TryLockError::WouldBlock) => return Ok(None),
        Err(TryLockError::Poisoned(p)) => p.into_inner(),
    };
    if guard.is_none() {
        *guard = Some(WorkerProcess::spawn()?);
    }
    let res = f(guard.as_mut().unwrap());
    if res.is_err() {
        *guard = None;
    }
    res.map(Some)
}

fn python_exe() -> String {
    if let Ok(guard) = selected_python_mutex().lock() {
        if let Some(chosen) = guard.as_ref() {
            return chosen.clone();
        }
    }
    if let Ok(p) = std::env::var("PHYSPY_PYTHON") {
        return p;
    }
    if let Some(managed_py) = managed_python_exe() {
        return managed_py.to_string_lossy().into_owned();
    }
    if cfg!(windows) {
        return "python".to_string();
    }
    // Prefer the project venv or standard macOS/Linux Python installations with scientific packages
    // over Xcode's minimal `/usr/bin/python3` when launched from Finder.
    let venv_py = Path::new(env!("CARGO_MANIFEST_DIR")).join("../transpiler/.venv/bin/python3");
    for candidate in [
        venv_py.as_path(),
        Path::new("/usr/local/bin/python3"),
        Path::new("/opt/homebrew/bin/python3"),
    ] {
        if candidate.is_file() {
            return candidate.to_string_lossy().into_owned();
        }
    }
    "python3".to_string()
}

fn normalize_interpreter_path(path: &Path) -> PathBuf {
    if let Ok(canon_parent) = std::fs::canonicalize(path.parent().unwrap_or(Path::new("."))) {
        if let Some(file_name) = path.file_name() {
            return canon_parent.join(file_name);
        }
    }
    path.to_path_buf()
}

fn probe_python(path: &str) -> Result<PythonInterpreterInfo, String> {
    let out = Command::new(path)
        .arg("-c")
        .arg("import sys; print(sys.version.split()[0])")
        .output()
        .map_err(|e| format!("Cannot execute '{path}': {e}"))?;
    if !out.status.success() {
        return Err(format!("'{path}' exited with status {}", out.status));
    }
    let version = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let norm_path = normalize_interpreter_path(Path::new(path)).to_string_lossy().into_owned();
    let is_managed = managed_venv_dir()
        .map(|d| norm_path.starts_with(&*d.to_string_lossy()) || path.contains(".physpy/runtime/.venv") || path.contains(".physpy\\runtime\\.venv"))
        .unwrap_or(false);
    let label = if is_managed {
        format!("Python {version} (PhysPy Built-in)")
    } else if path.contains(".venv") || path.contains("/venv/") || path.contains("\\venv\\") {
        format!("Python {version} (venv)")
    } else if path.contains("homebrew") {
        format!("Python {version} (Homebrew)")
    } else if path.contains("conda") || path.contains("miniforge") {
        format!("Python {version} (Conda)")
    } else {
        format!("Python {version}")
    };
    Ok(PythonInterpreterInfo {
        path: norm_path,
        version,
        label,
    })
}

/// `PHYSPY_PATH` > bundled resource (`<resources>/physpy`) > source tree (dev).
fn resolve_transpiler_path(app: &tauri::App) -> PathBuf {
    if let Some(p) = std::env::var_os("PHYSPY_PATH") {
        return PathBuf::from(p);
    }
    if let Ok(dir) = app.path().resource_dir() {
        if dir.join("physpy").join("__init__.py").is_file() {
            return dir;
        }
    }
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../transpiler/src")
}

fn transpiler_path() -> &'static Path {
    TRANSPILER_PATH.get().expect("initialized in setup()")
}

/// Runs `python -m physpy <args>` with `stdin` piped in.
fn physpy(args: &[String], stdin: &str, cwd: Option<&Path>) -> Result<RunOutput, String> {
    let python = python_exe();
    let mut cmd = Command::new(&python);
    cmd.arg("-m")
        .arg("physpy")
        .args(args)
        .env("PYTHONPATH", transpiler_path())
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Cannot start Python ('{python}'): {e}. Set PHYSPY_PYTHON."))?;

    child
        .stdin
        .take()
        .expect("stdin is piped")
        .write_all(stdin.as_bytes())
        .map_err(|e| e.to_string())?;

    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    Ok(RunOutput {
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        code: out.status.code(),
    })
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn run_cell(
    source: String,
    path: Option<String>,
    cwd: Option<String>,
    cell_index: usize,
    doc_source: Option<String>,
) -> Result<CellOutput, String> {
    blocking(move || {
        with_worker(|w| {
            let constants = get_active_constants();
            let resp = w.send(&serde_json::json!({
                "cmd": "run_cell",
                "source": source,
                "path": path,
                "cwd": cwd,
                "cell_index": cell_index,
                "doc_source": doc_source.unwrap_or_default(),
                "constants": constants,
            }))?;
            if resp.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                return Err(resp
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("worker error")
                    .to_string());
            }
            serde_json::from_value(resp).map_err(|e| e.to_string())
        })
    })
    .await
}

#[tauri::command]
async fn debug_start_cell(
    source: String,
    path: Option<String>,
    cwd: Option<String>,
    cell_index: usize,
    doc_source: Option<String>,
) -> Result<DebugEvent, String> {
    blocking(move || {
        with_worker(|w| {
            let constants = get_active_constants();
            let resp = w.send(&serde_json::json!({
                "cmd": "debug_start",
                "source": source,
                "path": path,
                "cwd": cwd,
                "cell_index": cell_index,
                "doc_source": doc_source.unwrap_or_default(),
                "constants": constants,
            }))?;
            serde_json::from_value(resp).map_err(|e| e.to_string())
        })
    })
    .await
}

#[tauri::command]
async fn debug_action(action: String) -> Result<DebugEvent, String> {
    blocking(move || {
        with_worker(|w| {
            let resp = w.send(&serde_json::json!({
                "action": action,
            }))?;
            serde_json::from_value(resp).map_err(|e| e.to_string())
        })
    })
    .await
}

#[tauri::command]
async fn set_constant_overrides(constants: HashMap<String, f64>) -> Result<(), String> {
    let clean: HashMap<String, f64> = constants
        .into_iter()
        .filter(|(k, v)| !k.trim().is_empty() && v.is_finite())
        .collect();
    set_active_constants(clean.clone());
    blocking(move || {
        let maybe = try_with_worker(|w| {
            w.send(&serde_json::json!({
                "cmd": "set_constants",
                "constants": clean,
            }))?;
            Ok(())
        })?;
        let _ = maybe;
        Ok(())
    })
    .await
}

#[tauri::command]
async fn reset_session() -> Result<(), String> {
    blocking(move || {
        with_worker(|w| {
            w.send(&serde_json::json!({ "cmd": "reset" }))?;
            Ok(())
        })
    })
    .await
}

#[tauri::command]
async fn complete_python(
    prefix: String,
    attr_target: Option<String>,
    cell_source: String,
    doc_source: String,
) -> Result<Vec<CompletionItemDto>, String> {
    blocking(move || {
        let maybe = try_with_worker(|w| {
            let resp = w.send(&serde_json::json!({
                "cmd": "complete",
                "prefix": prefix,
                "attr_target": attr_target,
                "cell_source": cell_source,
                "doc_source": doc_source,
            }))?;
            if resp.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                return Ok(Vec::new());
            }
            let items = resp.get("items").cloned().unwrap_or(serde_json::Value::Array(Vec::new()));
            Ok(serde_json::from_value(items).unwrap_or_default())
        })?;
        Ok(maybe.unwrap_or_default())
    })
    .await
}

#[tauri::command]
async fn signature_python(
    expr: String,
    cell_source: String,
    doc_source: String,
) -> Result<Option<SignatureHelpDto>, String> {
    blocking(move || {
        let maybe = try_with_worker(|w| {
            let resp = w.send(&serde_json::json!({
                "cmd": "signature",
                "expr": expr,
                "cell_source": cell_source,
                "doc_source": doc_source,
            }))?;
            if resp.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                return Ok(None);
            }
            let sig = resp.get("signature").cloned().unwrap_or(serde_json::Value::Null);
            if sig.is_null() {
                return Ok(None);
            }
            Ok(serde_json::from_value(sig).ok())
        })?;
        Ok(maybe.flatten())
    })
    .await
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VariableInspectDto {
    name: String,
    #[serde(rename = "type")]
    var_type: String,
    value: String,
}

#[tauri::command]
async fn inspect_variable(name: String) -> Result<Option<VariableInspectDto>, String> {
    blocking(move || {
        let maybe = try_with_worker(|w| {
            let resp = w.send(&serde_json::json!({
                "cmd": "inspect_var",
                "name": name,
            }))?;
            if resp.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                return Ok(None);
            }
            let info = resp.get("info").cloned().unwrap_or(serde_json::Value::Null);
            if info.is_null() {
                return Ok(None);
            }
            Ok(serde_json::from_value(info).ok())
        })?;
        Ok(maybe.flatten())
    })
    .await
}

#[tauri::command]
async fn eval_plot_code(
    plot_id: String,
    source: String,
    doc_source: Option<String>,
) -> Result<PlotReplResult, String> {
    blocking(move || {
        with_worker(|w| {
            let resp = w.send(&serde_json::json!({
                "cmd": "eval_plot",
                "plot_id": plot_id,
                "source": source,
                "doc_source": doc_source.unwrap_or_default(),
            }))?;
            serde_json::from_value(resp).map_err(|e| e.to_string())
        })
    })
    .await
}

#[tauri::command]
async fn reset_plot(plot_id: String) -> Result<PlotReplResult, String> {
    blocking(move || {
        with_worker(|w| {
            let resp = w.send(&serde_json::json!({
                "cmd": "reset_plot",
                "plot_id": plot_id,
            }))?;
            serde_json::from_value(resp).map_err(|e| e.to_string())
        })
    })
    .await
}

#[tauri::command]
async fn check_plot_available(plot_id: String) -> Result<bool, String> {
    if plot_id.trim().is_empty() {
        return Ok(false);
    }
    blocking(move || {
        let maybe = try_with_worker(|w| {
            let resp = w.send(&serde_json::json!({
                "cmd": "check_plot",
                "plot_id": plot_id,
            }))?;
            Ok(resp.get("available").and_then(|v| v.as_bool()).unwrap_or(false))
        })?;
        Ok(maybe.unwrap_or(false))
    })
    .await
}

#[tauri::command]
async fn format_cells(cells: Vec<String>) -> Result<Vec<String>, String> {
    blocking(move || {
        let maybe = try_with_worker(|w| {
            let resp = w.send(&serde_json::json!({
                "cmd": "format_cells",
                "cells": cells,
            }))?;
            if resp.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                return Ok(Vec::new());
            }
            let res = resp.get("cells").cloned().unwrap_or(serde_json::Value::Array(Vec::new()));
            Ok(serde_json::from_value(res).unwrap_or_default())
        })?;
        Ok(maybe.unwrap_or_default())
    })
    .await
}

#[tauri::command]
async fn run_code(source: String, path: Option<String>) -> Result<RunOutput, String> {
    blocking(move || {
        let mut args = vec!["run".to_string(), "-".to_string()];
        let cwd = path
            .as_ref()
            .and_then(|p| Path::new(p).parent().map(Path::to_path_buf));
        if let Some(p) = &path {
            args.extend(["--filename".to_string(), p.clone()]);
        }
        physpy(&args, &source, cwd.as_deref())
    })
    .await
}

#[tauri::command]
async fn transpile(source: String) -> Result<String, String> {
    blocking(move || {
        let out = physpy(&["transpile".into(), "-".into()], &source, None)?;
        if out.code == Some(0) {
            Ok(out.stdout)
        } else {
            Err(out.stderr)
        }
    })
    .await
}

#[tauri::command]
async fn ai_assist(
    prompt: String,
    cell_source: String,
    context_before: String,
    exports: HashMap<String, String>,
    workspace_dir: Option<String>,
) -> Result<AiAssistResult, String> {
    blocking(move || {
        let cfg = resolve_hierarchical_config(workspace_dir);
        let payload = serde_json::json!({
            "provider": cfg.ai_provider,
            "model": cfg.ai_model,
            "api_key": cfg.ai_api_key,
            "custom_system_prompt": cfg.ai_system_prompt,
            "prompt": prompt,
            "cell_source": cell_source,
            "context_before": context_before,
            "exports": exports,
        });
        let out = physpy(&["ai".into()], &payload.to_string(), None)?;
        let raw = out.stdout.trim();
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) {
            if val.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                return serde_json::from_value(val).map_err(|e| e.to_string());
            }
            if let Some(err) = val.get("error").and_then(|v| v.as_str()) {
                return Err(err.to_string());
            }
        }
        if !out.stderr.trim().is_empty() {
            return Err(out.stderr.trim().to_string());
        }
        Err("AI request failed".to_string())
    })
    .await
}

#[tauri::command]
async fn ai_chat(
    messages: Vec<AiChatMessageDto>,
    notebook_source: String,
    exports: HashMap<String, String>,
    context_files: Option<Vec<AiChatContextFileDto>>,
    workspace_dir: Option<String>,
) -> Result<AiChatResult, String> {
    blocking(move || {
        let cfg = resolve_hierarchical_config(workspace_dir);
        let payload = serde_json::json!({
            "action": "chat",
            "provider": cfg.ai_provider,
            "model": cfg.ai_model,
            "api_key": cfg.ai_api_key,
            "custom_system_prompt": cfg.ai_system_prompt,
            "messages": messages,
            "notebook_source": notebook_source,
            "exports": exports,
            "context_files": context_files.unwrap_or_default(),
        });
        let out = physpy(&["ai".into()], &payload.to_string(), None)?;
        let raw = out.stdout.trim();
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) {
            if val.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                return serde_json::from_value(val).map_err(|e| e.to_string());
            }
            if let Some(err) = val.get("error").and_then(|v| v.as_str()) {
                return Err(err.to_string());
            }
        }
        if !out.stderr.trim().is_empty() {
            return Err(out.stderr.trim().to_string());
        }
        Err("AI chat request failed".to_string())
    })
    .await
}

#[tauri::command]
async fn list_ai_models(
    api_key: Option<String>,
    workspace_dir: Option<String>,
) -> Result<Vec<GeminiModelInfo>, String> {
    blocking(move || {
        let cfg = resolve_hierarchical_config(workspace_dir);
        let effective_key = api_key
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty())
            .unwrap_or(cfg.ai_api_key);
        let payload = serde_json::json!({
            "action": "list_models",
            "provider": cfg.ai_provider,
            "api_key": effective_key,
        });
        let out = physpy(&["ai".into()], &payload.to_string(), None)?;
        let raw = out.stdout.trim();
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) {
            if val.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                let models_val = val
                    .get("models")
                    .cloned()
                    .unwrap_or_else(|| serde_json::Value::Array(vec![]));
                return serde_json::from_value(models_val).map_err(|e| e.to_string());
            }
            if let Some(err) = val.get("error").and_then(|v| v.as_str()) {
                return Err(err.to_string());
            }
        }
        if !out.stderr.trim().is_empty() {
            return Err(out.stderr.trim().to_string());
        }
        Err("Failed to list Gemini models".to_string())
    })
    .await
}

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn read_binary_file(path: String, base_dir: Option<String>) -> Result<Vec<u8>, String> {
    let p = Path::new(&path);
    let resolved = if p.is_absolute() {
        p.to_path_buf()
    } else if let Some(base) = base_dir {
        Path::new(&base).join(p)
    } else {
        p.to_path_buf()
    };
    std::fs::read(&resolved).map_err(|e| format!("{}: {e}", resolved.display()))
}

#[tauri::command]
fn write_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn write_binary_file(path: String, bytes: Vec<u8>) -> Result<(), String> {
    std::fs::write(&path, bytes).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn create_dir(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn rename_path(from: String, to: String) -> Result<(), String> {
    std::fs::rename(&from, &to).map_err(|e| format!("{from} -> {to}: {e}"))?;
    let mut map = load_file_interpreters_map();
    if let Some(py) = map.remove(from.trim()) {
        map.insert(to.trim().to_string(), py);
        let _ = save_file_interpreters_map(&map);
    }
    Ok(())
}

#[tauri::command]
fn delete_path(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if p.is_dir() {
        std::fs::remove_dir_all(p).map_err(|e| format!("{path}: {e}"))?;
    } else {
        std::fs::remove_file(p).map_err(|e| format!("{path}: {e}"))?;
    }
    let mut map = load_file_interpreters_map();
    if map.remove(path.trim()).is_some() {
        let _ = save_file_interpreters_map(&map);
    }
    Ok(())
}

fn resolve_copy_destination(src: &Path, target_dir: &Path) -> Result<PathBuf, String> {
    if !src.exists() {
        return Err(format!("{}: source does not exist", src.display()));
    }
    if !target_dir.is_dir() {
        return Err(format!("{}: target is not a directory", target_dir.display()));
    }
    let file_name = src
        .file_name()
        .ok_or_else(|| format!("{}: invalid source path", src.display()))?;

    if src.is_dir() {
        let canon_src = std::fs::canonicalize(src).unwrap_or_else(|_| src.to_path_buf());
        let canon_target = std::fs::canonicalize(target_dir).unwrap_or_else(|_| target_dir.to_path_buf());
        if canon_target.starts_with(&canon_src) {
            return Err("Cannot copy a folder into itself".to_string());
        }
    }

    let first = target_dir.join(file_name);
    if !first.exists() {
        return Ok(first);
    }

    let (stem, ext) = if src.is_dir() {
        (file_name.to_string_lossy().into_owned(), String::new())
    } else {
        let s = src
            .file_stem()
            .map(|v| v.to_string_lossy().into_owned())
            .unwrap_or_else(|| file_name.to_string_lossy().into_owned());
        let e = src
            .extension()
            .map(|v| format!(".{}", v.to_string_lossy()))
            .unwrap_or_default();
        (s, e)
    };

    let copy_one = target_dir.join(format!("{stem} copy{ext}"));
    if !copy_one.exists() {
        return Ok(copy_one);
    }

    let mut idx = 2usize;
    loop {
        let candidate = target_dir.join(format!("{stem} copy {idx}{ext}"));
        if !candidate.exists() {
            return Ok(candidate);
        }
        idx += 1;
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("{}: {e}", dst.display()))?;
    let entries = std::fs::read_dir(src).map_err(|e| format!("{}: {e}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("{}: {e}", src.display()))?;
        let ty = entry
            .file_type()
            .map_err(|e| format!("{}: {e}", entry.path().display()))?;
        let dst_child = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &dst_child)?;
        } else {
            std::fs::copy(entry.path(), &dst_child)
                .map_err(|e| format!("{} -> {}: {e}", entry.path().display(), dst_child.display()))?;
        }
    }
    Ok(())
}

#[tauri::command]
fn copy_path(from: String, to_dir: String) -> Result<String, String> {
    let src = Path::new(&from);
    let target_dir = Path::new(&to_dir);
    let dest = resolve_copy_destination(src, target_dir)?;
    if src.is_dir() {
        copy_dir_recursive(src, &dest)?;
    } else {
        std::fs::copy(src, &dest).map_err(|e| format!("{from} -> {}: {e}", dest.display()))?;
    }
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
fn move_path(from: String, to_dir: String) -> Result<String, String> {
    let src = Path::new(&from);
    let target_dir = Path::new(&to_dir);
    if !src.exists() {
        return Err(format!("{from}: source does not exist"));
    }
    if !target_dir.is_dir() {
        return Err(format!("{to_dir}: target is not a directory"));
    }
    let file_name = src
        .file_name()
        .ok_or_else(|| format!("{from}: invalid source path"))?;

    let is_dir = src.is_dir();
    let canon_src = std::fs::canonicalize(src).unwrap_or_else(|_| src.to_path_buf());
    let canon_target = std::fs::canonicalize(target_dir).unwrap_or_else(|_| target_dir.to_path_buf());
    if is_dir && canon_target.starts_with(&canon_src) {
        return Err("Cannot move a folder into itself".to_string());
    }

    let dest = target_dir.join(file_name);
    if let Ok(canon_dest) = std::fs::canonicalize(&dest) {
        if canon_dest == canon_src {
            return Ok(from);
        }
        return Err(format!("Destination already exists: {}", dest.display()));
    }
    if dest.exists() {
        return Err(format!("Destination already exists: {}", dest.display()));
    }

    if let Err(err) = std::fs::rename(src, &dest) {
        // Fallback for cross-device moves (e.g. EXDEV = 18 on Unix)
        if err.raw_os_error() == Some(18) {
            if is_dir {
                copy_dir_recursive(src, &dest)?;
                std::fs::remove_dir_all(src).map_err(|e| format!("{from}: {e}"))?;
            } else {
                std::fs::copy(src, &dest)
                    .map_err(|e| format!("{from} -> {}: {e}", dest.display()))?;
                std::fs::remove_file(src).map_err(|e| format!("{from}: {e}"))?;
            }
        } else {
            return Err(format!("{from} -> {}: {err}", dest.display()));
        }
    }

    let dest_str = dest.to_string_lossy().into_owned();
    let from_trimmed = from.trim();
    let dest_trimmed = dest_str.trim();
    let mut map = load_file_interpreters_map();
    let mut map_changed = false;
    if let Some(py) = map.remove(from_trimmed) {
        map.insert(dest_trimmed.to_string(), py);
        map_changed = true;
    }
    if is_dir {
        let prefixes = [format!("{from_trimmed}/"), format!("{from_trimmed}\\")];
        let keys_to_move: Vec<String> = map
            .keys()
            .filter(|k| prefixes.iter().any(|p| k.starts_with(p)))
            .cloned()
            .collect();
        for old_key in keys_to_move {
            if let Some(py) = map.remove(&old_key) {
                let rel = &old_key[from_trimmed.len()..];
                map.insert(format!("{dest_trimmed}{rel}"), py);
                map_changed = true;
            }
        }
    }
    if map_changed {
        let _ = save_file_interpreters_map(&map);
    }

    Ok(dest_str)
}

#[tauri::command]
fn reveal_in_folder(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(format!("{path}: path does not exist"));
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map_err(|e| format!("Failed to reveal in Finder: {e}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{path}"))
            .spawn()
            .map_err(|e| format!("Failed to show in Explorer: {e}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        let target = if p.is_dir() {
            p.to_path_buf()
        } else {
            p.parent().unwrap_or(p).to_path_buf()
        };
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {e}"))?;
    }
    Ok(())
}

const DEFAULT_GLOBAL_CONFIG_YAML: &str = "\
# PhysPy Global Configuration (~/.physpy/config.yaml)
# Settings here can be overridden per workspace by creating `.physpy-config.yaml` in a folder.

# 1. Editor font family, size (px), and matrix KaTeX font size (%)
font_family: 'ui-monospace, \"SF Mono\", Menlo, Consolas, monospace'
font_size: 14.5
matrix_font_size: 135

# 2. Show line numbers in notebook cells (true / false)
line_numbers: true

# 3. Format code cells on save (true / false)
format_on_save: true
trim_trailing_whitespace: true

# 4. Indentation: spaces | tab, and spaces per Tab (tab_size)
indent_type: spaces
tab_size: 4

# 5. Default Python interpreter path (leave empty for automatic detection)
python_path: \"\"

# 4. Default directory where PhysPy opens on startup (~ expands to $HOME)
startup_dir: \"~\"

# 5. What to open on startup: restore (restore open tabs/folders) | empty (clean untitled notebook) | demo (demo.ppy) | file (specific file path)
startup_mode: restore
startup_file: \"\"

# 6. Auto Save: off (never) | afterDelay (every X ms) | onFocusChange | onWindowChange
auto_save: off
auto_save_delay: 1000

# 7. AI Cell Assistant (currently Gemini; set GEMINI_API_KEY env var or paste key below)
ai_provider: gemini
ai_model: gemini-3.8-flash
ai_api_key: \"\"
ai_system_prompt: \"\"
";

fn home_dir_path() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
}

fn expand_config_path(raw: &str, base_dir: Option<&Path>) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed == "~" {
        if let Some(h) = home_dir_path() {
            return h.to_string_lossy().into_owned();
        }
    } else if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        if let Some(h) = home_dir_path() {
            return h.join(rest).to_string_lossy().into_owned();
        }
    }
    if let Some(rest) = trimmed.strip_prefix("$HOME/").or_else(|| trimmed.strip_prefix("$HOME_DIR/")) {
        if let Some(h) = home_dir_path() {
            return h.join(rest).to_string_lossy().into_owned();
        }
    } else if trimmed == "$HOME" || trimmed == "$HOME_DIR" {
        if let Some(h) = home_dir_path() {
            return h.to_string_lossy().into_owned();
        }
    }
    let p = Path::new(trimmed);
    if !p.is_absolute() {
        if let Some(base) = base_dir {
            return base.join(p).to_string_lossy().into_owned();
        }
    }
    trimmed.to_string()
}

fn strip_yaml_inline_comment(val: &str) -> &str {
    let mut in_single = false;
    let mut in_double = false;
    let bytes = val.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        match b {
            b'\'' if !in_double => in_single = !in_single,
            b'"' if !in_single => in_double = !in_double,
            b'#' if !in_single && !in_double => {
                if i == 0 || bytes[i - 1].is_ascii_whitespace() {
                    return val[..i].trim();
                }
            }
            _ => {}
        }
    }
    val.trim()
}

fn unquote_yaml_scalar(raw: &str) -> String {
    let s = strip_yaml_inline_comment(raw).trim();
    if s.len() >= 2 {
        if (s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')) {
            let inner = &s[1..s.len() - 1];
            return inner.replace("\\\"", "\"").replace("''", "'");
        }
    }
    s.to_string()
}

fn parse_yaml_bool(val: &str) -> Option<bool> {
    match val.trim().to_ascii_lowercase().as_str() {
        "true" | "yes" | "on" | "1" => Some(true),
        "false" | "no" | "off" | "0" => Some(false),
        _ => None,
    }
}

fn apply_yaml_config_str(yaml_src: &str, base_dir: Option<&Path>, cfg: &mut AppConfig) {
    let mut current_section = String::new();
    for raw_line in yaml_src.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = raw_line.len() - raw_line.trim_start().len();
        if indent == 0 {
            current_section.clear();
        }
        let Some((k_raw, v_raw)) = trimmed.split_once(':') else {
            continue;
        };
        let key = k_raw.trim();
        let val_cleaned = strip_yaml_inline_comment(v_raw);
        if val_cleaned.is_empty() && indent == 0 {
            current_section = key.to_ascii_lowercase();
            continue;
        }
        let scalar = unquote_yaml_scalar(v_raw);
        let full_key = if indent > 0 && !current_section.is_empty() {
            format!("{}.{}", current_section, key)
        } else {
            key.to_string()
        };

        match full_key.as_str() {
            "font_family" | "fontFamily" | "editor.font_family" | "editor.fontFamily" => {
                if !scalar.is_empty() {
                    cfg.font_family = scalar;
                }
            }
            "font_size" | "fontSize" | "editor.font_size" | "editor.fontSize" => {
                let num_str = scalar.trim_end_matches("px").trim();
                if let Ok(sz) = num_str.parse::<f64>() {
                    if (8.0..=48.0).contains(&sz) {
                        cfg.font_size = sz;
                    }
                }
            }
            "matrix_font_size" | "matrixFontSize" | "editor.matrix_font_size" | "editor.matrixFontSize" => {
                let num_str = scalar.trim_end_matches('%').trim();
                if let Ok(sz) = num_str.parse::<f64>() {
                    if (50.0..=300.0).contains(&sz) {
                        cfg.matrix_font_size = sz;
                    }
                }
            }
            "line_numbers"
            | "lineNumbers"
            | "show_line_numbers"
            | "editor.line_numbers"
            | "editor.lineNumbers" => {
                if let Some(b) = parse_yaml_bool(&scalar) {
                    cfg.line_numbers = b;
                }
            }
            "format_on_save"
            | "formatOnSave"
            | "editor.format_on_save"
            | "editor.formatOnSave"
            | "linter_on_save" => {
                if let Some(b) = parse_yaml_bool(&scalar) {
                    cfg.format_on_save = b;
                }
            }
            "trim_trailing_whitespace"
            | "trimTrailingWhitespace"
            | "editor.trimTrailingWhitespace"
            | "files.trimTrailingWhitespace" => {
                if let Some(b) = parse_yaml_bool(&scalar) {
                    cfg.trim_trailing_whitespace = b;
                }
            }
            "hide_unsupported_files" | "hideUnsupportedFiles" => {
                if let Some(b) = parse_yaml_bool(&scalar) {
                    cfg.hide_unsupported_files = b;
                }
            }
            "indent_type" | "indentType" | "editor.indentType" | "tab_mode" | "tabMode" => {
                let m = scalar.trim().to_ascii_lowercase();
                if matches!(m.as_str(), "tab" | "tabs") {
                    cfg.indent_type = "tab".to_string();
                } else if matches!(m.as_str(), "space" | "spaces") {
                    cfg.indent_type = "spaces".to_string();
                }
            }
            "tab_size" | "tabSize" | "indent_size" | "indentSize" | "editor.tabSize" => {
                if let Ok(n) = scalar.trim().parse::<u32>() {
                    cfg.tab_size = n.clamp(1, 16);
                }
            }
            "python_path"
            | "pythonPath"
            | "default_python"
            | "python"
            | "python.path"
            | "python.python_path" => {
                cfg.python_path = expand_config_path(&scalar, base_dir);
            }
            "startup_dir"
            | "startupDir"
            | "default_dir"
            | "open_dir"
            | "workspace_dir"
            | "workspace.startup_dir"
            | "workspace.default_dir"
            | "workspace.path" => {
                if !scalar.is_empty() {
                    cfg.startup_dir = scalar.clone();
                    let expanded = expand_config_path(&scalar, base_dir);
                    if !expanded.is_empty() && Path::new(&expanded).is_dir() {
                        cfg.resolved_startup_dir = expanded;
                    }
                }
            }
            "startup_mode" | "startupMode" | "startup.mode" => {
                let m = scalar.trim().to_ascii_lowercase();
                if matches!(m.as_str(), "restore" | "empty" | "demo" | "file") {
                    cfg.startup_mode = m;
                }
            }
            "startup_file" | "startupFile" | "startup.file" => {
                cfg.startup_file = expand_config_path(&scalar, base_dir);
            }
            "auto_save" | "autoSave" | "autosave" | "files.autoSave" => {
                let m = scalar.trim().to_ascii_lowercase();
                let normalized = match m.as_str() {
                    "off" | "never" | "false" => "off",
                    "afterdelay" | "after_delay" | "delay" => "afterDelay",
                    "onfocuschange" | "on_focus_change" | "focus" => "onFocusChange",
                    "onwindowchange" | "on_window_change" | "window" => "onWindowChange",
                    _ => "off",
                };
                cfg.auto_save = normalized.to_string();
            }
            "auto_save_delay" | "autoSaveDelay" | "autosave_delay" | "files.autoSaveDelay" => {
                if let Ok(ms) = scalar.trim().parse::<u64>() {
                    cfg.auto_save_delay = ms.max(100);
                }
            }
            "ai_provider" | "aiProvider" | "ai.provider" => {
                if !scalar.is_empty() {
                    cfg.ai_provider = scalar.trim().to_ascii_lowercase();
                }
            }
            "ai_model" | "aiModel" | "ai.model" | "gemini_model" => {
                if !scalar.is_empty() {
                    cfg.ai_model = scalar;
                }
            }
            "ai_api_key" | "aiApiKey" | "ai.api_key" | "gemini_api_key" => {
                cfg.ai_api_key = scalar;
            }
            "ai_system_prompt" | "aiSystemPrompt" | "ai.system_prompt" => {
                cfg.ai_system_prompt = scalar;
            }
            _ if full_key.starts_with("constants.") => {
                let cname = &full_key["constants.".len()..];
                if !cname.is_empty() {
                    if let Ok(v) = scalar.trim().parse::<f64>() {
                        if v.is_finite() {
                            cfg.constants.insert(cname.to_string(), v);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn resolve_hierarchical_config(workspace_dir: Option<String>) -> AppConfig {
    let home = home_dir_path();
    let default_startup = home
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| ".".to_string());

    let global_config_file = home
        .as_ref()
        .map(|h| h.join(".physpy").join("config.yaml"))
        .unwrap_or_else(|| PathBuf::from(".physpy/config.yaml"));

    // Create default `$HOME/.physpy/config.yaml` on first run if missing
    if !global_config_file.exists() {
        if let Some(parent) = global_config_file.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&global_config_file, DEFAULT_GLOBAL_CONFIG_YAML);
    }

    let mut cfg = AppConfig {
        font_family: "ui-monospace, \"SF Mono\", Menlo, Consolas, monospace".to_string(),
        font_size: 14.5,
        matrix_font_size: 135.0,
        line_numbers: true,
        format_on_save: true,
        trim_trailing_whitespace: true,
        hide_unsupported_files: false,
        indent_type: "spaces".to_string(),
        tab_size: 4,
        python_path: String::new(),
        startup_dir: "~".to_string(),
        startup_mode: "restore".to_string(),
        startup_file: String::new(),
        auto_save: "off".to_string(),
        auto_save_delay: 1000,
        ai_provider: "gemini".to_string(),
        ai_model: "gemini-3.8-flash".to_string(),
        ai_api_key: String::new(),
        ai_system_prompt: String::new(),
        constants: HashMap::new(),
        resolved_startup_dir: default_startup,
        global_config_path: global_config_file.to_string_lossy().into_owned(),
        workspace_config_path: None,
    };

    // 1. Load global `$HOME/.physpy/config.yaml`
    if let Ok(global_text) = std::fs::read_to_string(&global_config_file) {
        apply_yaml_config_str(&global_text, home.as_deref(), &mut cfg);
    }

    // 2. Determine active folder to check for `.physpy-config.yaml`
    let active_dir = workspace_dir
        .filter(|s| !s.trim().is_empty())
        .map(|s| expand_config_path(&s, home.as_deref()))
        .unwrap_or_else(|| cfg.resolved_startup_dir.clone());

    let active_path = PathBuf::from(&active_dir);
    for candidate_name in [".physpy-config.yaml", ".physpy-config.yml"] {
        let ws_cfg_path = active_path.join(candidate_name);
        if ws_cfg_path.is_file() {
            if let Ok(ws_text) = std::fs::read_to_string(&ws_cfg_path) {
                apply_yaml_config_str(&ws_text, Some(&active_path), &mut cfg);
                cfg.workspace_config_path = Some(ws_cfg_path.to_string_lossy().into_owned());
            }
            break;
        }
    }

    cfg
}

#[tauri::command]
fn load_config(workspace_dir: Option<String>) -> Result<AppConfig, String> {
    let cfg = resolve_hierarchical_config(workspace_dir);
    set_active_constants(cfg.constants.clone());
    Ok(cfg)
}

fn format_config_yaml_template(scope_title: &str, cfg: &AppConfig) -> String {
    let escaped_font = cfg.font_family.replace('\'', "''");
    let escaped_py = cfg.python_path.replace('"', "\\\"");
    let escaped_dir = cfg.startup_dir.replace('"', "\\\"");
    let escaped_file = cfg.startup_file.replace('"', "\\\"");
    let escaped_model = cfg.ai_model.replace('"', "\\\"");
    let escaped_sys = cfg.ai_system_prompt.replace('"', "\\\"");
    let mut out = format!(
        "# {scope_title}\n\n\
# 1. Editor font family, size (px), and matrix KaTeX font size (%)\n\
font_family: '{escaped_font}'\n\
font_size: {}\n\
matrix_font_size: {}\n\n\
# 2. Show line numbers in notebook cells (true / false)\n\
line_numbers: {}\n\n\
# 3. Default Python interpreter path (leave empty for automatic detection)\n\
python_path: \"{escaped_py}\"\n\n\
# 4. Default directory where PhysPy opens on startup (~ expands to $HOME)\n\
startup_dir: \"{escaped_dir}\"\n\n\
# 5. What to open on startup: restore (previous session) | empty (nothing) | demo (demo.ppy) | file (startup_file)\n\
startup_mode: {}\n\
startup_file: \"{escaped_file}\"\n\n\
# 6. Auto Save: off (never) | afterDelay (every X ms) | onFocusChange | onWindowChange\n\
auto_save: {}\n\
auto_save_delay: {}\n\n\
# 7. AI Cell Assistant (keep ai_api_key in global ~/.physpy/config.yaml)\n\
ai_provider: {}\n\
ai_model: \"{escaped_model}\"\n\
ai_system_prompt: \"{escaped_sys}\"\n",
        cfg.font_size,
        cfg.matrix_font_size,
        cfg.line_numbers,
        cfg.startup_mode,
        cfg.auto_save,
        cfg.auto_save_delay,
        cfg.ai_provider
    );
    if !cfg.constants.is_empty() {
        out.push_str("\n# 8. Physical Constants Overrides\nconstants:\n");
        let mut keys: Vec<&String> = cfg.constants.keys().collect();
        keys.sort();
        for k in keys {
            if let Some(v) = cfg.constants.get(k) {
                out.push_str(&format!("  {k}: {v}\n"));
            }
        }
    }
    out
}

#[tauri::command]
fn read_config_scope(
    scope: String,
    workspace_dir: Option<String>,
) -> Result<ConfigScopeData, String> {
    let effective = resolve_hierarchical_config(workspace_dir.clone());
    let home = home_dir_path();

    if scope == "workspace" {
        let active_dir = workspace_dir
            .filter(|s| !s.trim().is_empty())
            .map(|s| expand_config_path(&s, home.as_deref()))
            .unwrap_or_else(|| effective.resolved_startup_dir.clone());
        let active_path = PathBuf::from(&active_dir);
        let yml_alt = active_path.join(".physpy-config.yml");
        let target_path = if yml_alt.is_file() {
            yml_alt
        } else {
            active_path.join(".physpy-config.yaml")
        };
        let exists = target_path.is_file();
        let raw_yaml = if exists {
            std::fs::read_to_string(&target_path).unwrap_or_default()
        } else {
            format_config_yaml_template(
                "PhysPy Workspace Configuration (.physpy-config.yaml)",
                &effective,
            )
        };
        let mut parsed = effective.clone();
        apply_yaml_config_str(&raw_yaml, Some(&active_path), &mut parsed);
        Ok(ConfigScopeData {
            scope: "workspace".to_string(),
            file_path: target_path.to_string_lossy().into_owned(),
            exists,
            raw_yaml,
            parsed,
            effective,
        })
    } else {
        let global_path = PathBuf::from(&effective.global_config_path);
        let exists = global_path.is_file();
        let raw_yaml = if exists {
            std::fs::read_to_string(&global_path)
                .unwrap_or_else(|_| DEFAULT_GLOBAL_CONFIG_YAML.to_string())
        } else {
            DEFAULT_GLOBAL_CONFIG_YAML.to_string()
        };
        let mut parsed = AppConfig {
            font_family: "ui-monospace, \"SF Mono\", Menlo, Consolas, monospace".to_string(),
            font_size: 14.5,
            matrix_font_size: 135.0,
            line_numbers: true,
            format_on_save: true,
            trim_trailing_whitespace: true,
            hide_unsupported_files: false,
            indent_type: "spaces".to_string(),
            tab_size: 4,
            python_path: String::new(),
            startup_dir: "~".to_string(),
            startup_mode: "restore".to_string(),
            startup_file: String::new(),
            auto_save: "off".to_string(),
            auto_save_delay: 1000,
            ai_provider: "gemini".to_string(),
            ai_model: "gemini-3.8-flash".to_string(),
            ai_api_key: String::new(),
            ai_system_prompt: String::new(),
            constants: HashMap::new(),
            resolved_startup_dir: effective.resolved_startup_dir.clone(),
            global_config_path: effective.global_config_path.clone(),
            workspace_config_path: effective.workspace_config_path.clone(),
        };
        apply_yaml_config_str(&raw_yaml, home.as_deref(), &mut parsed);
        Ok(ConfigScopeData {
            scope: "global".to_string(),
            file_path: global_path.to_string_lossy().into_owned(),
            exists,
            raw_yaml,
            parsed,
            effective,
        })
    }
}

#[tauri::command]
fn save_config_scope(
    scope: String,
    workspace_dir: Option<String>,
    raw_yaml: String,
) -> Result<ConfigScopeData, String> {
    let current_eff = resolve_hierarchical_config(workspace_dir.clone());
    let home = home_dir_path();

    let target_path = if scope == "workspace" {
        let active_dir = workspace_dir
            .clone()
            .filter(|s| !s.trim().is_empty())
            .map(|s| expand_config_path(&s, home.as_deref()))
            .unwrap_or_else(|| current_eff.resolved_startup_dir.clone());
        let active_path = PathBuf::from(&active_dir);
        let yml_alt = active_path.join(".physpy-config.yml");
        if yml_alt.is_file() {
            yml_alt
        } else {
            active_path.join(".physpy-config.yaml")
        }
    } else {
        PathBuf::from(&current_eff.global_config_path)
    };

    if let Some(parent) = target_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    std::fs::write(&target_path, &raw_yaml)
        .map_err(|e| format!("{}: {e}", target_path.display()))?;

    read_config_scope(scope, workspace_dir)
}

#[tauri::command]
async fn pick_file_with_hidden(default_dir: Option<String>) -> Result<Option<String>, String> {
    blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let start_dir = default_dir
                .filter(|s| !s.trim().is_empty())
                .map(|s| expand_config_path(&s, home_dir_path().as_deref()))
                .filter(|s| Path::new(s).is_dir())
                .or_else(|| home_dir_path().map(|p| p.to_string_lossy().into_owned()));

            let script = if let Some(dir) = start_dir {
                let escaped = dir.replace('\\', "\\\\").replace('"', "\\\"");
                format!(
                    "POSIX path of (choose file with prompt \"Select File (hidden folders like .venv are visible)\" default location (POSIX file \"{escaped}\") with invisibles and showing package contents)"
                )
            } else {
                "POSIX path of (choose file with prompt \"Select File (hidden folders like .venv are visible)\" with invisibles and showing package contents)".to_string()
            };

            let out = Command::new("osascript").arg("-e").arg(&script).output();
            if let Ok(res) = out {
                if res.status.success() {
                    let chosen = String::from_utf8_lossy(&res.stdout).trim().to_string();
                    if !chosen.is_empty() {
                        return Ok(Some(chosen));
                    }
                } else {
                    // User cancelled (-128)
                    return Ok(None);
                }
            }
        }
        Ok(None)
    })
    .await
}

#[tauri::command]
async fn pick_folder_with_hidden(default_dir: Option<String>) -> Result<Option<String>, String> {
    blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let start_dir = default_dir
                .filter(|s| !s.trim().is_empty())
                .map(|s| expand_config_path(&s, home_dir_path().as_deref()))
                .filter(|s| Path::new(s).is_dir())
                .or_else(|| home_dir_path().map(|p| p.to_string_lossy().into_owned()));

            let script = if let Some(dir) = start_dir {
                let escaped = dir.replace('\\', "\\\\").replace('"', "\\\"");
                format!(
                    "POSIX path of (choose folder with prompt \"Select Folder (hidden folders are visible)\" default location (POSIX file \"{escaped}\") with invisibles and showing package contents)"
                )
            } else {
                "POSIX path of (choose folder with prompt \"Select Folder (hidden folders are visible)\" with invisibles and showing package contents)".to_string()
            };

            let out = Command::new("osascript").arg("-e").arg(&script).output();
            if let Ok(res) = out {
                if res.status.success() {
                    let mut chosen = String::from_utf8_lossy(&res.stdout).trim().to_string();
                    if chosen.len() > 1 && chosen.ends_with('/') {
                        chosen.pop();
                    }
                    if !chosen.is_empty() {
                        return Ok(Some(chosen));
                    }
                } else {
                    return Ok(None);
                }
            }
        }
        Ok(None)
    })
    .await
}

#[tauri::command]
fn initial_root_dir() -> Result<String, String> {
    let cfg = resolve_hierarchical_config(None);
    if Path::new(&cfg.resolved_startup_dir).is_dir() {
        return Ok(cfg.resolved_startup_dir);
    }
    if let Some(home) = home_dir_path() {
        return Ok(home.to_string_lossy().into_owned());
    }
    if let Ok(cwd) = std::env::current_dir() {
        let s = cwd.to_string_lossy();
        // macOS sets cwd to "/" when launching a `.app` bundle from Finder.
        if cwd != Path::new("/") && !s.contains(".app/Contents") {
            return Ok(s.into_owned());
        }
    }
    Ok(".".to_string())
}

const IGNORED_NAMES: &[&str] = &[
    ".git",
    ".DS_Store",
    "node_modules",
    "target",
    ".venv",
    "__pycache__",
    ".pytest_cache",
];

#[tauri::command]
fn list_dir(path: String) -> Result<Vec<DirEntryItem>, String> {
    let entries = std::fs::read_dir(&path).map_err(|e| format!("{path}: {e}"))?;
    let mut items: Vec<DirEntryItem> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if IGNORED_NAMES.contains(&name.as_str())
            || (name.starts_with('.') && name.ends_with(".ppyout"))
        {
            continue;
        }
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        items.push(DirEntryItem {
            name,
            path: entry.path().to_string_lossy().into_owned(),
            is_dir,
        });
    }
    items.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(items)
}

#[tauri::command]
async fn list_python_interpreters(
    workspace_dir: Option<String>,
) -> Result<PythonListResponse, String> {
    blocking(move || {
        let current = python_exe();
        let mut candidates: Vec<PathBuf> = Vec::new();

        candidates.push(PathBuf::from(&current));
        if let Some(managed_py) = managed_python_exe() {
            candidates.push(managed_py);
        }
        if let Some(ws) = workspace_dir {
            let ws_path = PathBuf::from(ws);
            candidates.push(ws_path.join(".venv/bin/python3"));
            candidates.push(ws_path.join("venv/bin/python3"));
            candidates.push(ws_path.join("transpiler/.venv/bin/python3"));
            if cfg!(windows) {
                candidates.push(ws_path.join(".venv/Scripts/python.exe"));
                candidates.push(ws_path.join("venv/Scripts/python.exe"));
            }
        }
        candidates.push(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../transpiler/.venv/bin/python3"),
        );
        for std_path in [
            "/usr/local/bin/python3",
            "/opt/homebrew/bin/python3",
            "/Library/Frameworks/Python.framework/Versions/Current/bin/python3",
            "/usr/bin/python3",
        ] {
            candidates.push(PathBuf::from(std_path));
        }

        if let Some(home) = std::env::var_os("HOME") {
            let home_path = PathBuf::from(home);
            for base in ["miniconda3/envs", "miniforge3/envs", "anaconda3/envs", ".pyenv/versions"]
            {
                if let Ok(entries) = std::fs::read_dir(home_path.join(base)) {
                    for e in entries.flatten() {
                        candidates.push(e.path().join("bin/python3"));
                    }
                }
            }
        }

        // Also include any virtual environments bound to specific `.ppy` files in `~/.physpy/file_interpreters.json`
        for bound_py in load_file_interpreters_map().into_values() {
            candidates.push(PathBuf::from(bound_py));
        }

        let mut seen = std::collections::HashSet::new();
        let mut interpreters = Vec::new();
        for cand in candidates {
            let s = cand.to_string_lossy().into_owned();
            if !cand.is_file() && s != current {
                continue;
            }
            // Deduplicate by exact path string so venv symlinks remain distinct from system python
            let norm = if cand.exists() {
                normalize_interpreter_path(&cand).to_string_lossy().into_owned()
            } else {
                s.clone()
            };
            if !seen.insert(norm.clone()) {
                continue;
            }
            if let Ok(info) = probe_python(&norm) {
                interpreters.push(info);
            }
        }

        let active_norm = normalize_interpreter_path(Path::new(&current))
            .to_string_lossy()
            .into_owned();

        if !interpreters.iter().any(|i| i.path == active_norm) {
            if let Ok(info) = probe_python(&active_norm) {
                interpreters.insert(0, info);
            }
        }

        Ok(PythonListResponse {
            current: active_norm,
            interpreters,
        })
    })
    .await
}

fn activate_python_interpreter_path(trimmed: &str) -> Result<PythonInterpreterInfo, String> {
    if trimmed.is_empty() {
        return Err("Python path cannot be empty".into());
    }
    let info = probe_python(trimmed)?;
    let mut changed = false;
    {
        let mut sel = selected_python_mutex().lock().map_err(|e| e.to_string())?;
        if sel.as_deref() != Some(info.path.as_str()) {
            *sel = Some(info.path.clone());
            changed = true;
        }
    }
    if changed {
        // Restart the persistent worker so it runs on the newly chosen interpreter
        let mut guard = worker_mutex().lock().map_err(|e| e.to_string())?;
        *guard = None;
    }
    Ok(info)
}

fn file_interpreters_path() -> PathBuf {
    home_dir_path()
        .map(|h| h.join(".physpy").join("file_interpreters.json"))
        .unwrap_or_else(|| PathBuf::from(".physpy/file_interpreters.json"))
}

fn load_file_interpreters_map() -> HashMap<String, String> {
    let path = file_interpreters_path();
    let Ok(raw) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    serde_json::from_str::<HashMap<String, String>>(&raw).unwrap_or_default()
}

fn save_file_interpreters_map(map: &HashMap<String, String>) -> Result<(), String> {
    let path = file_interpreters_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    std::fs::write(&path, format!("{json}\n")).map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_python_interpreter(path: String) -> Result<PythonInterpreterInfo, String> {
    blocking(move || activate_python_interpreter_path(path.trim())).await
}

#[tauri::command]
async fn get_file_interpreter(
    file_path: String,
    activate: bool,
) -> Result<Option<PythonInterpreterInfo>, String> {
    blocking(move || {
        let key = file_path.trim();
        if key.is_empty() {
            return Ok(None);
        }
        let map = load_file_interpreters_map();
        let Some(py_path) = map.get(key) else {
            return Ok(None);
        };
        if activate {
            match activate_python_interpreter_path(py_path.trim()) {
                Ok(info) => Ok(Some(info)),
                Err(_) => Ok(None),
            }
        } else {
            Ok(probe_python(py_path.trim()).ok())
        }
    })
    .await
}

#[tauri::command]
async fn set_file_interpreter(
    file_path: String,
    python_path: Option<String>,
) -> Result<Option<PythonInterpreterInfo>, String> {
    blocking(move || {
        let key = file_path.trim().to_string();
        if key.is_empty() {
            return Err("File path cannot be empty".into());
        }
        let mut map = load_file_interpreters_map();
        let py_trimmed = python_path.as_deref().map(str::trim).unwrap_or("");
        if py_trimmed.is_empty() {
            map.remove(&key);
            save_file_interpreters_map(&map)?;
            return Ok(None);
        }
        let info = activate_python_interpreter_path(py_trimmed)?;
        map.insert(key, info.path.clone());
        save_file_interpreters_map(&map)?;
        Ok(Some(info))
    })
    .await
}

const MANAGED_PYTHON_VERSION: &str = "3.12";
const MANAGED_BASE_PACKAGES: &[&str] = &[
    "numpy>=2.2.6",
    "matplotlib>=3.10.9",
    "pint>=0.24.4",
    "black>=24.0.0",
];

fn managed_runtime_dir() -> Option<PathBuf> {
    home_dir_path().map(|h| h.join(".physpy").join("runtime"))
}

fn managed_venv_dir() -> Option<PathBuf> {
    managed_runtime_dir().map(|d| d.join(".venv"))
}

fn managed_python_install_dir() -> Option<PathBuf> {
    managed_runtime_dir().map(|d| d.join("python"))
}

fn managed_ready_marker() -> Option<PathBuf> {
    managed_runtime_dir().map(|d| d.join(".ready"))
}

fn managed_python_exe() -> Option<PathBuf> {
    let venv = managed_venv_dir()?;
    get_python_exe_in_venv(&venv)
}

fn find_uv_exe() -> Option<PathBuf> {
    // 1. Tauri bundled externalBin sidecar next to the current executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar_name = if cfg!(windows) { "uv.exe" } else { "uv" };
            let sidecar = dir.join(sidecar_name);
            if sidecar.is_file() {
                return Some(sidecar);
            }
        }
    }
    // 2. Development sidecar in src-tauri/binaries/uv-<target>
    let binaries_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries");
    if let Ok(entries) = std::fs::read_dir(&binaries_dir) {
        let target_os = if cfg!(target_os = "macos") {
            "apple-darwin"
        } else if cfg!(target_os = "windows") {
            "pc-windows"
        } else {
            "unknown-linux"
        };
        let target_arch = if cfg!(target_arch = "aarch64") {
            "aarch64"
        } else {
            "x86_64"
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with(&format!("uv-{target_arch}-{target_os}")) {
                        return Some(path);
                    }
                }
            }
        }
    }
    // 3. System uv on PATH or standard install locations
    if let Ok(out) = Command::new("uv").arg("--version").output() {
        if out.status.success() {
            return Some(PathBuf::from("uv"));
        }
    }
    let mut candidates = Vec::new();
    if let Some(home) = home_dir_path() {
        if cfg!(windows) {
            candidates.push(home.join(".local\\bin\\uv.exe"));
            candidates.push(home.join(".cargo\\bin\\uv.exe"));
        } else {
            candidates.push(home.join(".local/bin/uv"));
            candidates.push(home.join(".cargo/bin/uv"));
        }
    }
    if !cfg!(windows) {
        candidates.push(PathBuf::from("/usr/local/bin/uv"));
        candidates.push(PathBuf::from("/opt/homebrew/bin/uv"));
    }
    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    None
}

fn emit_managed_progress(
    app: &tauri::AppHandle,
    step: &str,
    message: &str,
    progress: u8,
    done: bool,
    error: Option<String>,
) {
    let _ = app.emit(
        "managed-python-progress",
        ManagedPythonProgress {
            step: step.to_string(),
            message: message.to_string(),
            progress,
            done,
            error,
        },
    );
}

#[tauri::command]
async fn check_managed_python_status() -> Result<ManagedPythonStatus, String> {
    blocking(move || {
        let venv_dir = managed_venv_dir()
            .ok_or_else(|| "Cannot determine home directory for ~/.physpy/runtime".to_string())?;
        let py_exe = managed_python_exe();
        let marker_ok = managed_ready_marker().map(|m| m.is_file()).unwrap_or(false);
        let ready = py_exe.is_some() && marker_ok;
        Ok(ManagedPythonStatus {
            ready,
            venv_path: venv_dir.to_string_lossy().into_owned(),
            python_path: py_exe.map(|p| p.to_string_lossy().into_owned()),
            uv_available: find_uv_exe().is_some(),
        })
    })
    .await
}

#[tauri::command]
async fn setup_managed_python(
    app: tauri::AppHandle,
    reset: Option<bool>,
) -> Result<PythonInterpreterInfo, String> {
    let do_reset = reset.unwrap_or(false);
    blocking(move || {
        let fail = |step: &str, msg: String| -> String {
            emit_managed_progress(&app, step, &msg, 0, true, Some(msg.clone()));
            msg
        };

        emit_managed_progress(&app, "uv", "Locating bundled uv runtime…", 10, false, None);
        let uv = find_uv_exe().ok_or_else(|| {
            fail(
                "uv",
                "Could not find bundled or system `uv` executable.".to_string(),
            )
        })?;

        let runtime_dir = managed_runtime_dir().ok_or_else(|| {
            fail("prepare", "Cannot determine home directory.".to_string())
        })?;
        let venv_dir = managed_venv_dir().unwrap();
        let py_install_dir = managed_python_install_dir().unwrap();
        let ready_marker = managed_ready_marker().unwrap();

        if do_reset {
            emit_managed_progress(
                &app,
                "prepare",
                "Resetting ~/.physpy/runtime/.venv…",
                15,
                false,
                None,
            );
            let _ = std::fs::remove_file(&ready_marker);
            if venv_dir.exists() {
                std::fs::remove_dir_all(&venv_dir).map_err(|e| {
                    fail(
                        "prepare",
                        format!("Failed to remove {}: {e}", venv_dir.display()),
                    )
                })?;
            }
        }

        std::fs::create_dir_all(&runtime_dir).map_err(|e| {
            fail(
                "prepare",
                format!("Failed to create {}: {e}", runtime_dir.display()),
            )
        })?;
        std::fs::create_dir_all(&py_install_dir).map_err(|e| {
            fail(
                "prepare",
                format!("Failed to create {}: {e}", py_install_dir.display()),
            )
        })?;

        emit_managed_progress(
            &app,
            "python",
            &format!("Installing Python {MANAGED_PYTHON_VERSION} via uv…"),
            30,
            false,
            None,
        );
        let py_out = Command::new(&uv)
            .arg("python")
            .arg("install")
            .arg(MANAGED_PYTHON_VERSION)
            .env("UV_PYTHON_INSTALL_DIR", &py_install_dir)
            .output()
            .map_err(|e| fail("python", format!("Failed to run `uv python install`: {e}")))?;
        if !py_out.status.success() {
            let stderr = String::from_utf8_lossy(&py_out.stderr);
            return Err(fail(
                "python",
                format!("`uv python install {MANAGED_PYTHON_VERSION}` failed: {stderr}"),
            ));
        }

        emit_managed_progress(
            &app,
            "venv",
            "Creating virtual environment (~/.physpy/runtime/.venv)…",
            55,
            false,
            None,
        );
        if !venv_dir.exists() || get_python_exe_in_venv(&venv_dir).is_none() {
            let venv_out = Command::new(&uv)
                .arg("venv")
                .arg(&venv_dir)
                .arg("--python")
                .arg(MANAGED_PYTHON_VERSION)
                .arg("--clear")
                .env("UV_PYTHON_INSTALL_DIR", &py_install_dir)
                .output()
                .map_err(|e| fail("venv", format!("Failed to run `uv venv`: {e}")))?;
            if !venv_out.status.success() {
                let stderr = String::from_utf8_lossy(&venv_out.stderr);
                return Err(fail("venv", format!("`uv venv` failed: {stderr}")));
            }
        }

        let venv_py = get_python_exe_in_venv(&venv_dir).ok_or_else(|| {
            fail(
                "venv",
                format!(
                    "Created venv at {}, but Python executable was not found.",
                    venv_dir.display()
                ),
            )
        })?;

        emit_managed_progress(
            &app,
            "packages",
            "Installing scientific packages (numpy, matplotlib, pint, black)…",
            75,
            false,
            None,
        );
        let mut pip_cmd = Command::new(&uv);
        pip_cmd
            .arg("pip")
            .arg("install")
            .arg("--python")
            .arg(&venv_py);
        for pkg in MANAGED_BASE_PACKAGES {
            pip_cmd.arg(pkg);
        }
        let pip_out = pip_cmd
            .output()
            .map_err(|e| fail("packages", format!("Failed to run `uv pip install`: {e}")))?;
        if !pip_out.status.success() {
            let stderr = String::from_utf8_lossy(&pip_out.stderr);
            return Err(fail(
                "packages",
                format!("Package installation failed: {stderr}"),
            ));
        }

        emit_managed_progress(&app, "verify", "Verifying built-in Python…", 95, false, None);
        std::fs::write(&ready_marker, format!("{MANAGED_PYTHON_VERSION}\n")).map_err(|e| {
            fail("verify", format!("Failed to write ready marker: {e}"))
        })?;

        let info = probe_python(&venv_py.to_string_lossy())
            .map_err(|e| fail("verify", format!("Failed to verify built-in Python: {e}")))?;

        {
            let mut sel = selected_python_mutex().lock().map_err(|e| e.to_string())?;
            *sel = Some(info.path.clone());
        }
        {
            let mut guard = worker_mutex().lock().map_err(|e| e.to_string())?;
            *guard = None;
        }

        emit_managed_progress(
            &app,
            "done",
            "Built-in Python environment is ready.",
            100,
            true,
            None,
        );
        Ok(info)
    })
    .await
}

fn get_python_exe_in_venv(venv_dir: &Path) -> Option<PathBuf> {
    let unix_candidates = [
        venv_dir.join("bin/python3"),
        venv_dir.join("bin/python"),
    ];
    for c in unix_candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    let win_candidates = [
        venv_dir.join("Scripts/python.exe"),
        venv_dir.join("python.exe"),
    ];
    for c in win_candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    None
}

fn relative_path(from: &Path, to: &Path) -> PathBuf {
    if let Ok(rel) = to.strip_prefix(from) {
        if rel.as_os_str().is_empty() {
            PathBuf::from(".")
        } else {
            rel.to_path_buf()
        }
    } else {
        let from_components: Vec<_> = from.components().collect();
        let to_components: Vec<_> = to.components().collect();
        let mut common = 0;
        while common < from_components.len()
            && common < to_components.len()
            && from_components[common] == to_components[common]
        {
            common += 1;
        }
        let mut rel = PathBuf::new();
        for _ in common..from_components.len() {
            rel.push("..");
        }
        for c in &to_components[common..] {
            rel.push(c.as_os_str());
        }
        if rel.as_os_str().is_empty() {
            PathBuf::from(".")
        } else {
            rel
        }
    }
}

#[tauri::command]
async fn create_venv(
    base_dir: String,
    name: Option<String>,
) -> Result<PythonInterpreterInfo, String> {
    blocking(move || {
        let base = Path::new(&base_dir);
        if !base.is_dir() {
            return Err(format!("Base directory does not exist: {base_dir}"));
        }
        let venv_name = name.unwrap_or_else(|| ".venv".to_string());
        let target_dir = base.join(&venv_name);

        let uv_opt = find_uv_exe();
        let output = if let Some(ref uv) = uv_opt {
            Command::new(uv)
                .arg("venv")
                .arg(&target_dir)
                .current_dir(base)
                .output()
                .map_err(|e| format!("Failed to run uv venv: {e}"))?
        } else {
            let base_py = python_exe();
            Command::new(base_py)
                .arg("-m")
                .arg("venv")
                .arg(&target_dir)
                .current_dir(base)
                .output()
                .map_err(|e| format!("Failed to run python -m venv: {e}"))?
        };

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Failed to create virtualenv: {stderr}"));
        }

        let py_exe = get_python_exe_in_venv(&target_dir)
            .ok_or_else(|| format!("Created venv but python executable not found in {}", target_dir.display()))?;

        let info = probe_python(&py_exe.to_string_lossy())?;

        // Switch active interpreter to this new venv
        {
            let mut sel = selected_python_mutex().lock().map_err(|e| e.to_string())?;
            *sel = Some(info.path.clone());
        }
        {
            let mut guard = worker_mutex().lock().map_err(|e| e.to_string())?;
            *guard = None;
        }

        Ok(info)
    })
    .await
}

#[tauri::command]
async fn install_requirements(
    python_path: String,
    requirements: String,
    base_dir: Option<String>,
    sync_file: bool,
) -> Result<InstallResult, String> {
    blocking(move || {
        let req_content = requirements.trim().to_string();
        let mut req_file_written = false;

        let req_path = if let Some(ref dir) = base_dir {
            let p = Path::new(dir).join("requirements.txt");
            if sync_file {
                std::fs::write(&p, format!("{req_content}\n"))
                    .map_err(|e| format!("Failed to write requirements.txt: {e}"))?;
                req_file_written = true;
            }
            p
        } else {
            let temp_dir = std::env::temp_dir();
            let p = temp_dir.join(format!("physpy_reqs_{}.txt", std::process::id()));
            std::fs::write(&p, format!("{req_content}\n"))
                .map_err(|e| format!("Failed to write temp requirements: {e}"))?;
            p
        };

        let uv_opt = find_uv_exe();
        let (output, engine_name) = if let Some(ref uv) = uv_opt {
            let mut cmd = Command::new(uv);
            cmd.arg("pip")
                .arg("install")
                .arg("--python")
                .arg(&python_path)
                .arg("-r")
                .arg(&req_path);
            if let Some(ref dir) = base_dir {
                cmd.current_dir(dir);
            }
            (cmd.output().map_err(|e| format!("uv pip install failed: {e}"))?, "uv")
        } else {
            let mut cmd = Command::new(&python_path);
            cmd.arg("-m")
                .arg("pip")
                .arg("install")
                .arg("-r")
                .arg(&req_path);
            if let Some(ref dir) = base_dir {
                cmd.current_dir(dir);
            }
            (cmd.output().map_err(|e| format!("pip install failed: {e}"))?, "pip")
        };

        if base_dir.is_none() {
            let _ = std::fs::remove_file(&req_path);
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let success = output.status.success();

        let log = format!(
            "[{engine_name}] {}\n{}{}",
            if success { "Installation completed successfully." } else { "Installation failed." },
            stdout,
            if !stderr.is_empty() { format!("\nOutput:\n{stderr}") } else { String::new() }
        );

        // Restart worker so newly installed packages are immediately importable
        {
            let mut guard = worker_mutex().lock().map_err(|e| e.to_string())?;
            *guard = None;
        }

        Ok(InstallResult {
            success,
            log,
            requirements_file_written: req_file_written,
        })
    })
    .await
}

#[tauri::command]
async fn resolve_venv(
    base_dir: String,
    venv_rel: String,
) -> Result<Option<PythonInterpreterInfo>, String> {
    blocking(move || {
        let base = Path::new(&base_dir);
        let trimmed = venv_rel.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let venv_path = if Path::new(trimmed).is_absolute() {
            PathBuf::from(trimmed)
        } else {
            base.join(trimmed)
        };

        if let Some(py_exe) = get_python_exe_in_venv(&venv_path) {
            if let Ok(info) = probe_python(&py_exe.to_string_lossy()) {
                return Ok(Some(info));
            }
        }
        if venv_path.is_file() {
            if let Ok(info) = probe_python(&venv_path.to_string_lossy()) {
                return Ok(Some(info));
            }
        }
        Ok(None)
    })
    .await
}

#[tauri::command]
fn compute_relative_path(base_dir: String, target_path: String) -> Result<String, String> {
    let from = Path::new(&base_dir);
    let to = Path::new(&target_path);
    let rel = relative_path(from, to);
    Ok(rel.to_string_lossy().into_owned())
}

fn resolve_latex_binary(engine: &str) -> PathBuf {
    let search_dirs = [
        "/Library/TeX/texbin",
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
    ];
    for dir in search_dirs {
        let candidate = Path::new(dir).join(engine);
        if candidate.is_file() {
            return candidate;
        }
    }
    PathBuf::from(engine)
}

#[derive(Serialize)]
struct LatexCleanResult {
    removed: Vec<String>,
    resolved_target: String,
}

fn resolve_latex_target(
    target_path: &str,
    base_dir: Option<&str>,
) -> Result<(PathBuf, PathBuf, String), String> {
    let raw_target = Path::new(target_path.trim());
    let resolved = if raw_target.is_absolute() {
        raw_target.to_path_buf()
    } else if let Some(base) = base_dir {
        Path::new(base).join(raw_target)
    } else {
        raw_target.to_path_buf()
    };

    if !resolved.is_file() {
        return Err(format!(
            "LaTeX target file not found: {}",
            resolved.display()
        ));
    }

    let work_dir = resolved
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    let file_name = resolved
        .file_name()
        .ok_or_else(|| "Invalid LaTeX filename".to_string())?
        .to_string_lossy()
        .into_owned();

    Ok((resolved, work_dir, file_name))
}

fn has_save_error_files(work_dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(work_dir) else {
        return false;
    };
    entries
        .flatten()
        .any(|e| e.file_name().to_string_lossy().ends_with("-SAVE-ERROR"))
}

fn resolve_latex_jobname(output_name: Option<&str>) -> Option<String> {
    let trimmed = output_name.map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        return None;
    }
    let without_ext = if trimmed.len() > 4 && trimmed[trimmed.len() - 4..].eq_ignore_ascii_case(".pdf") {
        &trimmed[..trimmed.len() - 4]
    } else {
        trimmed
    };
    let clean_name = Path::new(without_ext)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let clean_trimmed = clean_name.trim();
    if clean_trimmed.is_empty() {
        None
    } else {
        Some(clean_trimmed.to_string())
    }
}

/// Remove LaTeX/latexmk/biber auxiliary and stale error files in `work_dir` for `target_file`
/// (or custom `output_name`), preserving `.tex`, `.bib`, and `.pdf` files.
fn clean_latex_aux_files(work_dir: &Path, target_file: &Path, output_name: Option<&str>) -> Vec<String> {
    let mut removed = Vec::new();
    let stem = resolve_latex_jobname(output_name).unwrap_or_else(|| {
        target_file
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default()
    });

    if !stem.is_empty() {
        let aux_exts = [
            "aux",
            "bbl",
            "bcf",
            "blg",
            "fdb_latexmk",
            "fls",
            "log",
            "out",
            "run.xml",
            "synctex.gz",
            "toc",
            "lof",
            "lot",
            "nav",
            "snm",
            "vrb",
        ];
        for ext in aux_exts {
            let candidate = work_dir.join(format!("{stem}.{ext}"));
            if candidate.is_file() && std::fs::remove_file(&candidate).is_ok() {
                if let Some(name) = candidate.file_name() {
                    removed.push(name.to_string_lossy().into_owned());
                }
            }
        }
    }

    if let Ok(entries) = std::fs::read_dir(work_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.ends_with("-SAVE-ERROR")
                && entry.path().is_file()
                && std::fs::remove_file(entry.path()).is_ok()
            {
                removed.push(name);
            }
        }
    }

    removed
}

fn should_retry_latexmk_after_clean(work_dir: &Path, stdout: &str, stderr: &str) -> bool {
    let combined = format!("{stdout}\n{stderr}");
    if combined.contains("gave an error in previous invocation of latexmk") {
        return true;
    }
    if has_save_error_files(work_dir) {
        return true;
    }
    // Recover from truncated/corrupted .aux file (e.g. from an interrupted build)
    combined.contains(".aux") && combined.contains("\n! ")
}

fn build_latex_command(
    bin_path: &Path,
    work_dir: &Path,
    augmented_path: &str,
    chosen_engine: &str,
    file_name: &str,
    jobname: Option<&str>,
) -> Command {
    let mut cmd = Command::new(bin_path);
    cmd.current_dir(work_dir).env("PATH", augmented_path);

    if chosen_engine == "latexmk" {
        cmd.arg("-pdf")
            .arg("-synctex=1")
            .arg("-interaction=nonstopmode")
            .arg("-halt-on-error")
            .arg("-file-line-error");
    } else {
        cmd.arg("-synctex=1")
            .arg("-interaction=nonstopmode")
            .arg("-halt-on-error")
            .arg("-file-line-error");
    }
    if let Some(name) = jobname {
        cmd.arg(format!("-jobname={name}"));
    }
    cmd.arg(file_name);
    cmd
}

#[tauri::command]
async fn clean_latex(
    target_path: String,
    base_dir: Option<String>,
    output_name: Option<String>,
) -> Result<LatexCleanResult, String> {
    blocking(move || {
        let (resolved, work_dir, _) = resolve_latex_target(&target_path, base_dir.as_deref())?;
        let removed = clean_latex_aux_files(&work_dir, &resolved, output_name.as_deref());
        Ok(LatexCleanResult {
            removed,
            resolved_target: resolved.to_string_lossy().into_owned(),
        })
    })
    .await
}

#[tauri::command]
async fn build_latex(
    target_path: String,
    base_dir: Option<String>,
    engine: Option<String>,
    output_name: Option<String>,
) -> Result<LatexBuildResult, String> {
    blocking(move || {
        let (resolved, work_dir, file_name) =
            resolve_latex_target(&target_path, base_dir.as_deref())?;
        let custom_jobname = resolve_latex_jobname(output_name.as_deref());

        let chosen_engine = engine
            .as_deref()
            .map(str::trim)
            .filter(|s| matches!(*s, "pdflatex" | "xelatex" | "lualatex" | "latexmk"))
            .unwrap_or("pdflatex");

        let bin_path = resolve_latex_binary(chosen_engine);
        let current_path_env = std::env::var("PATH").unwrap_or_default();
        let augmented_path = format!(
            "/opt/homebrew/bin:/usr/local/bin:/Library/TeX/texbin:{current_path_env}"
        );

        let mut output = build_latex_command(
            &bin_path,
            &work_dir,
            &augmented_path,
            chosen_engine,
            &file_name,
            custom_jobname.as_deref(),
        )
        .output()
        .map_err(|e| {
            format!(
                "Failed to run '{chosen_engine}' ({}): {e}. Make sure MacTeX / TeX Live is installed.",
                bin_path.display()
            )
        })?;

        let mut auto_cleaned_note = String::new();
        if chosen_engine == "latexmk" && !output.status.success() {
            let stdout_initial = String::from_utf8_lossy(&output.stdout);
            let stderr_initial = String::from_utf8_lossy(&output.stderr);
            if should_retry_latexmk_after_clean(&work_dir, &stdout_initial, &stderr_initial) {
                let removed = clean_latex_aux_files(&work_dir, &resolved, custom_jobname.as_deref());
                auto_cleaned_note = format!(
                    "[{chosen_engine}] Detected stale/corrupted auxiliary files (removed {} file(s)); retried clean build.\n",
                    removed.len()
                );
                output = build_latex_command(
                    &bin_path,
                    &work_dir,
                    &augmented_path,
                    chosen_engine,
                    &file_name,
                    custom_jobname.as_deref(),
                )
                .output()
                .map_err(|e| {
                    format!(
                        "Failed to run '{chosen_engine}' ({}): {e}. Make sure MacTeX / TeX Live is installed.",
                        bin_path.display()
                    )
                })?;
            }
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let success = output.status.success();
        let pdf_candidate = match custom_jobname {
            Some(ref job) => work_dir.join(format!("{job}.pdf")),
            None => resolved.with_extension("pdf"),
        };
        let pdf_path = if pdf_candidate.is_file() {
            Some(pdf_candidate.to_string_lossy().into_owned())
        } else {
            None
        };

        let mut log = format!(
            "[{chosen_engine}] Target: {}\n{auto_cleaned_note}",
            resolved.display()
        );
        if !stdout.trim().is_empty() {
            log.push_str(&stdout);
        }
        if !stderr.trim().is_empty() {
            if !log.ends_with('\n') {
                log.push('\n');
            }
            log.push_str(&stderr);
        }

        Ok(LatexBuildResult {
            success,
            code: output.status.code(),
            log,
            pdf_path,
            resolved_target: resolved.to_string_lossy().into_owned(),
        })
    })
    .await
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct SynctexInverseResult {
    tex_file: String,
    line: u32,
    column: i32,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct SynctexForwardResult {
    page: u32,
    x: f64,
    y: f64,
    h: f64,
    v: f64,
    width: f64,
    height: f64,
}

fn normalize_lexical_path(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !matches!(out.components().next_back(), Some(Component::RootDir | Component::Prefix(_))) {
                    out.pop();
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn normalize_synctex_input_path(raw: &str, work_dir: &Path) -> String {
    let p = Path::new(raw.trim());
    let joined = if p.is_absolute() {
        p.to_path_buf()
    } else {
        work_dir.join(p)
    };
    let cleaned = normalize_lexical_path(&joined);
    let cleaned_str = cleaned.to_string_lossy().into_owned();
    #[cfg(target_os = "macos")]
    {
        let wd_str = work_dir.to_string_lossy();
        if wd_str.starts_with("/var/") && cleaned_str.starts_with("/private/var/") {
            return cleaned_str.replacen("/private", "", 1);
        }
        if wd_str.starts_with("/tmp/") && cleaned_str.starts_with("/private/tmp/") {
            return cleaned_str.replacen("/private", "", 1);
        }
    }
    cleaned_str
}

fn parse_synctex_edit_output(stdout: &str, work_dir: &Path) -> Option<SynctexInverseResult> {
    let mut in_block = false;
    let mut input: Option<String> = None;
    let mut line: Option<u32> = None;
    let mut column: i32 = -1;

    for raw_line in stdout.lines() {
        let trimmed = raw_line.trim();
        if trimmed == "SyncTeX result begin" {
            in_block = true;
            continue;
        }
        if trimmed == "SyncTeX result end" {
            break;
        }
        if !in_block {
            continue;
        }
        if let Some(val) = trimmed.strip_prefix("Input:") {
            let v = val.trim();
            if !v.is_empty() {
                input = Some(normalize_synctex_input_path(v, work_dir));
            }
        } else if let Some(val) = trimmed.strip_prefix("Line:") {
            if let Ok(n) = val.trim().parse::<u32>() {
                if n > 0 {
                    line = Some(n);
                }
            }
        } else if let Some(val) = trimmed.strip_prefix("Column:") {
            if let Ok(c) = val.trim().parse::<i32>() {
                column = c;
            }
        }
    }

    Some(SynctexInverseResult {
        tex_file: input?,
        line: line?,
        column,
    })
}

fn parse_synctex_view_output(stdout: &str) -> Option<SynctexForwardResult> {
    let mut in_block = false;
    let mut page: Option<u32> = None;
    let mut x: Option<f64> = None;
    let mut y: Option<f64> = None;
    let mut h: Option<f64> = None;
    let mut v: Option<f64> = None;
    let mut width: Option<f64> = None;
    let mut height: Option<f64> = None;

    for raw_line in stdout.lines() {
        let trimmed = raw_line.trim();
        if trimmed == "SyncTeX result begin" {
            in_block = true;
            continue;
        }
        if trimmed == "SyncTeX result end" {
            break;
        }
        if !in_block {
            continue;
        }
        if let Some(val) = trimmed.strip_prefix("Page:") {
            // If we already parsed a complete first record, stop at the second record
            if page.is_some() && x.is_some() && y.is_some() {
                break;
            }
            page = val.trim().parse::<u32>().ok().filter(|&p| p > 0);
        } else if let Some(val) = trimmed.strip_prefix("x:") {
            x = val.trim().parse::<f64>().ok();
        } else if let Some(val) = trimmed.strip_prefix("y:") {
            y = val.trim().parse::<f64>().ok();
        } else if let Some(val) = trimmed.strip_prefix("h:") {
            h = val.trim().parse::<f64>().ok();
        } else if let Some(val) = trimmed.strip_prefix("v:") {
            v = val.trim().parse::<f64>().ok();
        } else if let Some(val) = trimmed.strip_prefix("W:") {
            width = val.trim().parse::<f64>().ok();
        } else if let Some(val) = trimmed.strip_prefix("H:") {
            height = val.trim().parse::<f64>().ok();
        }
    }

    let px = x?;
    let py = y?;
    Some(SynctexForwardResult {
        page: page?,
        x: px,
        y: py,
        h: h.unwrap_or(px),
        v: v.unwrap_or(py),
        width: width.unwrap_or(0.0),
        height: height.unwrap_or(0.0),
    })
}

fn has_synctex_file_for_pdf(pdf_path: &Path) -> bool {
    let synctex_gz = pdf_path.with_extension("synctex.gz");
    let synctex_plain = pdf_path.with_extension("synctex");
    synctex_gz.is_file() || synctex_plain.is_file()
}

fn synctex_augmented_path() -> String {
    let current_path_env = std::env::var("PATH").unwrap_or_default();
    format!("/opt/homebrew/bin:/usr/local/bin:/Library/TeX/texbin:{current_path_env}")
}

fn resolve_synctex_pdf_path(pdf_path: &str, base_dir: Option<&str>) -> PathBuf {
    let raw = Path::new(pdf_path.trim());
    if raw.is_absolute() {
        raw.to_path_buf()
    } else if let Some(base) = base_dir.map(str::trim).filter(|s| !s.is_empty()) {
        Path::new(base).join(raw)
    } else {
        raw.to_path_buf()
    }
}

#[tauri::command]
async fn synctex_inverse_search(
    pdf_path: String,
    page: u32,
    x: f64,
    y: f64,
    base_dir: Option<String>,
) -> Result<Option<SynctexInverseResult>, String> {
    blocking(move || {
        let pdf = resolve_synctex_pdf_path(&pdf_path, base_dir.as_deref());
        if !pdf.is_file() {
            return Err(format!("PDF file not found: {}", pdf.display()));
        }
        if !has_synctex_file_for_pdf(&pdf) {
            return Err(format!(
                "No .synctex.gz file found for {} — rebuild PDF with SyncTeX enabled.",
                pdf.file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| pdf.display().to_string())
            ));
        }
        let work_dir = pdf
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let bin_path = resolve_latex_binary("synctex");
        let spec = format!("{}:{:.2}:{:.2}:{}", page.max(1), x, y, pdf.display());
        let output = Command::new(&bin_path)
            .arg("edit")
            .arg("-o")
            .arg(&spec)
            .current_dir(&work_dir)
            .env("PATH", synctex_augmented_path())
            .output()
            .map_err(|e| format!("Failed to run 'synctex' ({}): {e}", bin_path.display()))?;
        if !output.status.success() {
            return Ok(None);
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        Ok(parse_synctex_edit_output(&stdout, &work_dir))
    })
    .await
}

#[tauri::command]
async fn synctex_forward_search(
    pdf_path: String,
    tex_file: String,
    line: u32,
    column: Option<u32>,
    page_hint: Option<u32>,
    base_dir: Option<String>,
) -> Result<Option<SynctexForwardResult>, String> {
    blocking(move || {
        let pdf = resolve_synctex_pdf_path(&pdf_path, base_dir.as_deref());
        if !pdf.is_file() {
            return Err(format!("PDF file not found: {}", pdf.display()));
        }
        if !has_synctex_file_for_pdf(&pdf) {
            return Err(format!(
                "No .synctex.gz file found for {} — rebuild PDF with SyncTeX enabled.",
                pdf.file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| pdf.display().to_string())
            ));
        }
        let work_dir = pdf
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let bin_path = resolve_latex_binary("synctex");
        let col = column.unwrap_or(0);
        let input_spec = match page_hint.filter(|&p| p > 0) {
            Some(p) => format!("{}:{}:{}:{}", line.max(1), col, p, tex_file.trim()),
            None => format!("{}:{}:{}", line.max(1), col, tex_file.trim()),
        };
        let output = Command::new(&bin_path)
            .arg("view")
            .arg("-i")
            .arg(&input_spec)
            .arg("-o")
            .arg(&pdf)
            .current_dir(&work_dir)
            .env("PATH", synctex_augmented_path())
            .output()
            .map_err(|e| format!("Failed to run 'synctex' ({}): {e}", bin_path.display()))?;
        if !output.status.success() {
            return Ok(None);
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        Ok(parse_synctex_view_output(&stdout))
    })
    .await
}

static RECENT_SUBMENU: OnceLock<Mutex<Option<Submenu<tauri::Wry>>>> = OnceLock::new();
static RECENT_FOLDERS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
static RECENT_PROJECTS_SUBMENU: OnceLock<Mutex<Option<Submenu<tauri::Wry>>>> = OnceLock::new();
static RECENT_PROJECTS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

fn recent_submenu_mutex() -> &'static Mutex<Option<Submenu<tauri::Wry>>> {
    RECENT_SUBMENU.get_or_init(|| Mutex::new(None))
}

fn recent_folders_mutex() -> &'static Mutex<Vec<String>> {
    RECENT_FOLDERS.get_or_init(|| Mutex::new(Vec::new()))
}

fn recent_projects_submenu_mutex() -> &'static Mutex<Option<Submenu<tauri::Wry>>> {
    RECENT_PROJECTS_SUBMENU.get_or_init(|| Mutex::new(None))
}

fn recent_projects_mutex() -> &'static Mutex<Vec<String>> {
    RECENT_PROJECTS.get_or_init(|| Mutex::new(Vec::new()))
}

fn rebuild_recent_paths_submenu(
    app: &tauri::AppHandle,
    submenu_mutex: &Mutex<Option<Submenu<tauri::Wry>>>,
    list_mutex: &Mutex<Vec<String>>,
    paths: &[String],
    empty_id: &str,
    empty_label: &str,
    item_prefix: &str,
    clear_id: &str,
    clear_label: &str,
) -> Result<(), String> {
    if let Ok(mut list_guard) = list_mutex.lock() {
        *list_guard = paths.to_vec();
    }
    let guard = submenu_mutex.lock().map_err(|e| e.to_string())?;
    let Some(ref submenu) = *guard else {
        return Ok(());
    };
    if let Ok(items) = submenu.items() {
        for item in items {
            let _ = submenu.remove(&item);
        }
    }
    if paths.is_empty() {
        let empty_item = MenuItemBuilder::with_id(empty_id, empty_label)
            .enabled(false)
            .build(app)
            .map_err(|e| e.to_string())?;
        let _ = submenu.append(&empty_item);
        return Ok(());
    }
    let home = home_dir_path();
    for (idx, p) in paths.iter().enumerate() {
        let item_name = Path::new(p)
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| p.clone());
        let display_path = if let Some(ref h) = home {
            if let Ok(rel) = Path::new(p).strip_prefix(h) {
                if rel.as_os_str().is_empty() {
                    "~".to_string()
                } else {
                    format!("~/{}", rel.to_string_lossy())
                }
            } else {
                p.clone()
            }
        } else {
            p.clone()
        };
        let label = format!("{item_name} — {display_path}");
        let item = MenuItemBuilder::with_id(format!("{item_prefix}{idx}"), label)
            .build(app)
            .map_err(|e| e.to_string())?;
        let _ = submenu.append(&item);
    }
    if let Ok(sep) = PredefinedMenuItem::separator(app) {
        let _ = submenu.append(&sep);
    }
    let clear_item = MenuItemBuilder::with_id(clear_id, clear_label)
        .build(app)
        .map_err(|e| e.to_string())?;
    let _ = submenu.append(&clear_item);
    Ok(())
}

fn rebuild_recent_submenu(app: &tauri::AppHandle, folders: &[String]) -> Result<(), String> {
    rebuild_recent_paths_submenu(
        app,
        recent_submenu_mutex(),
        recent_folders_mutex(),
        folders,
        "menu_recent_empty",
        "No Recent Folders",
        "menu_recent_folder_",
        "menu_clear_recent_folders",
        "Clear Recently Opened",
    )
}

fn rebuild_recent_projects_submenu(
    app: &tauri::AppHandle,
    projects: &[String],
) -> Result<(), String> {
    rebuild_recent_paths_submenu(
        app,
        recent_projects_submenu_mutex(),
        recent_projects_mutex(),
        projects,
        "menu_recent_projects_empty",
        "No Recent Projects",
        "menu_recent_project_",
        "menu_clear_recent_projects",
        "Clear Recent Projects",
    )
}

#[tauri::command]
fn set_recent_folders(app: tauri::AppHandle, folders: Vec<String>) -> Result<(), String> {
    rebuild_recent_submenu(&app, &folders)
}

#[tauri::command]
fn set_recent_projects(app: tauri::AppHandle, projects: Vec<String>) -> Result<(), String> {
    rebuild_recent_projects_submenu(&app, &projects)
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
struct WindowState {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

static LAST_WINDOW_STATE: std::sync::Mutex<Option<(WindowState, std::time::Instant)>> =
    std::sync::Mutex::new(None);

fn window_state_path() -> Option<PathBuf> {
    Some(home_dir_path()?.join(".physpy").join("window_state.json"))
}

fn load_window_state() -> Option<WindowState> {
    let path = window_state_path()?;
    let data = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&data).ok()
}

fn save_window_state(state: &WindowState) {
    let Some(path) = window_state_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(state) {
        let _ = std::fs::write(path, json);
    }
}

fn window_intersects_monitors(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    monitors: &[tauri::Monitor],
) -> bool {
    if monitors.is_empty() {
        return true;
    }
    let wx2 = x.saturating_add(width as i32);
    let wy2 = y.saturating_add(height as i32);
    monitors.iter().any(|m| {
        let mx1 = m.position().x;
        let my1 = m.position().y;
        let mx2 = mx1.saturating_add(m.size().width as i32);
        let my2 = my1.saturating_add(m.size().height as i32);
        let ox = wx2.min(mx2).saturating_sub(x.max(mx1));
        let oy = wy2.min(my2).saturating_sub(y.max(my1));
        ox >= 80 && oy >= 60
    })
}

fn restore_main_window_state(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(state) = load_window_state() else {
        return;
    };
    if state.width < 300 || state.height < 250 {
        return;
    }
    let monitors = window.available_monitors().unwrap_or_default();
    if !window_intersects_monitors(state.x, state.y, state.width, state.height, &monitors) {
        return;
    }
    if let Ok(mut guard) = LAST_WINDOW_STATE.lock() {
        *guard = Some((state, std::time::Instant::now()));
    }
    let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
        state.width,
        state.height,
    )));
    let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
        state.x,
        state.y,
    )));
    if state.maximized {
        let _ = window.maximize();
    }
}

fn capture_and_save_window_state(window: &tauri::Window, force_flush: bool) {
    if window.label() != "main" {
        return;
    }
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let mut guard = match LAST_WINDOW_STATE.lock() {
        Ok(g) => g,
        Err(_) => return,
    };

    let next_state = if maximized {
        if let Some((prev, _)) = *guard {
            WindowState {
                maximized: true,
                ..prev
            }
        } else {
            let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) else {
                return;
            };
            if size.width < 300 || size.height < 250 {
                return;
            }
            WindowState {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
                maximized: true,
            }
        }
    } else {
        let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) else {
            return;
        };
        if size.width < 300 || size.height < 250 {
            return;
        }
        WindowState {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            maximized: false,
        }
    };

    let now = std::time::Instant::now();
    let should_write = force_flush
        || guard
            .map(|(prev, last)| {
                prev != next_state
                    && now.duration_since(last) >= std::time::Duration::from_millis(400)
            })
            .unwrap_or(true);

    if should_write {
        *guard = Some((next_state, now));
        drop(guard);
        save_window_state(&next_state);
    } else if let Some((_, last)) = *guard {
        *guard = Some((next_state, last));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("Only http(s) URLs are allowed".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalSttResult {
    pub transcript: String,
    pub engine: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalSttStatus {
    pub available: bool,
    pub engine: Option<String>,
    pub model_path: Option<String>,
    pub ffmpeg_available: bool,
    pub reason: Option<String>,
}

fn build_whisper_prompt_hint(dictionary_terms: &[String]) -> String {
    let mut unique: Vec<&str> = Vec::new();
    for term in dictionary_terms {
        let trimmed = term.trim();
        if !trimmed.is_empty() && !unique.contains(&trimmed) {
            unique.push(trimmed);
        }
    }
    let mut joined = String::new();
    for term in unique {
        if !joined.is_empty() {
            if joined.len() + 2 + term.len() > 480 {
                break;
            }
            joined.push_str(", ");
        } else if term.len() > 480 {
            break;
        }
        joined.push_str(term);
    }
    joined
}

fn extension_for_mime(mime_type: &str) -> &'static str {
    let lower = mime_type.to_lowercase();
    if lower.contains("wav") {
        "wav"
    } else if lower.contains("mp4") || lower.contains("m4a") || lower.contains("aac") {
        "m4a"
    } else if lower.contains("ogg") {
        "ogg"
    } else {
        "webm"
    }
}

fn find_whisper_model_path(explicit: Option<&str>) -> Option<PathBuf> {
    if let Some(p) = explicit {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            let pb = PathBuf::from(trimmed);
            if pb.is_file() {
                return Some(pb);
            }
        }
    }
    if let Ok(env_model) = std::env::var("PHYSPY_WHISPER_MODEL") {
        let pb = PathBuf::from(env_model.trim());
        if pb.is_file() {
            return Some(pb);
        }
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let models_dir = PathBuf::from(home).join(".physpy").join("models");
        if let Ok(entries) = std::fs::read_dir(&models_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                        if name.starts_with("ggml-") && name.ends_with(".bin") {
                            return Some(p);
                        }
                    }
                }
            }
        }
    }
    None
}

fn find_executable_in_path(candidates: &[&str]) -> Option<String> {
    for bin in candidates {
        let check = Command::new(bin)
            .arg("--help")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if check.is_ok() {
            return Some((*bin).to_string());
        }
    }
    None
}

struct TempPathGuard(Vec<PathBuf>);
impl Drop for TempPathGuard {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

fn physpy_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(|h| PathBuf::from(h).join(".physpy"))
}

fn physpy_whisper_venv_dir() -> Option<PathBuf> {
    physpy_home_dir().map(|d| d.join("whisper-venv"))
}

fn physpy_whisper_models_dir() -> Option<PathBuf> {
    physpy_home_dir().map(|d| d.join("whisper-models"))
}

fn physpy_whisper_venv_python() -> Option<PathBuf> {
    let venv = physpy_whisper_venv_dir()?;
    #[cfg(target_os = "windows")]
    let py = venv.join("Scripts").join("python.exe");
    #[cfg(not(target_os = "windows"))]
    let py = venv.join("bin").join("python");
    if py.is_file() {
        Some(py)
    } else {
        None
    }
}

fn check_faster_whisper_installed(py: &Path) -> bool {
    Command::new(py)
        .args(["-c", "import faster_whisper"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[tauri::command]
fn check_local_stt_status(whisper_model_path: Option<String>) -> LocalSttStatus {
    let model_path = find_whisper_model_path(whisper_model_path.as_deref());
    let whisper_cpp_bin = find_executable_in_path(&["whisper-cli", "whisper-cpp", "main"]);
    let ffmpeg_available = find_executable_in_path(&["ffmpeg"]).is_some();

    if let (Some(bin), Some(model)) = (&whisper_cpp_bin, &model_path) {
        if ffmpeg_available {
            return LocalSttStatus {
                available: true,
                engine: Some(format!("whisper.cpp ({bin})")),
                model_path: Some(model.to_string_lossy().into_owned()),
                ffmpeg_available: true,
                reason: None,
            };
        }
        return LocalSttStatus {
            available: false,
            engine: Some(format!("whisper.cpp ({bin})")),
            model_path: Some(model.to_string_lossy().into_owned()),
            ffmpeg_available: false,
            reason: Some("ffmpeg not found in PATH (needed to convert audio for whisper.cpp).".to_string()),
        };
    }

    if let Some(venv_py) = physpy_whisper_venv_python() {
        if check_faster_whisper_installed(&venv_py) {
            return LocalSttStatus {
                available: true,
                engine: Some("faster-whisper (local)".to_string()),
                model_path: physpy_whisper_models_dir().map(|p| p.to_string_lossy().into_owned()),
                ffmpeg_available,
                reason: None,
            };
        }
    }

    if let Some(py_bin) = find_executable_in_path(&["whisper"]) {
        return LocalSttStatus {
            available: true,
            engine: Some(py_bin),
            model_path: model_path.map(|p| p.to_string_lossy().into_owned()),
            ffmpeg_available,
            reason: None,
        };
    }

    let reason = if whisper_cpp_bin.is_some() && model_path.is_none() {
        "whisper.cpp found, but no ggml-*.bin model in ~/.physpy/models/ or voice_whisper_model."
    } else if model_path.is_some() && whisper_cpp_bin.is_none() {
        "Whisper model found, but whisper-cli / whisper is not in PATH."
    } else {
        "Local Whisper is not installed yet."
    };

    LocalSttStatus {
        available: false,
        engine: None,
        model_path: model_path.map(|p| p.to_string_lossy().into_owned()),
        ffmpeg_available,
        reason: Some(reason.to_string()),
    }
}

#[tauri::command]
async fn install_local_stt(model_size: Option<String>) -> Result<LocalSttStatus, String> {
    blocking(move || {
        let size = match model_size.as_deref().map(|s| s.trim().to_lowercase()).as_deref() {
            Some("tiny") => "tiny",
            Some("small") => "small",
            _ => "base",
        };

        let venv_dir = physpy_whisper_venv_dir()
            .ok_or_else(|| "Could not determine user home directory.".to_string())?;
        let models_dir = physpy_whisper_models_dir()
            .ok_or_else(|| "Could not determine models directory.".to_string())?;
        std::fs::create_dir_all(&models_dir)
            .map_err(|e| format!("Failed to create models directory: {e}"))?;

        let uv_bin = find_executable_in_path(&["uv"]);

        if physpy_whisper_venv_python().is_none() {
            if let Some(uv) = &uv_bin {
                let out = Command::new(uv)
                    .args(["venv", venv_dir.to_string_lossy().as_ref()])
                    .output()
                    .map_err(|e| format!("Failed to create Whisper venv with uv: {e}"))?;
                if !out.status.success() {
                    return Err(format!(
                        "Failed to create Whisper venv: {}",
                        String::from_utf8_lossy(&out.stderr).trim()
                    ));
                }
            } else {
                let py_sys = find_executable_in_path(&["python3", "python"])
                    .ok_or_else(|| "Neither uv nor python3 was found in PATH to install local Whisper.".to_string())?;
                let out = Command::new(&py_sys)
                    .args(["-m", "venv", venv_dir.to_string_lossy().as_ref()])
                    .output()
                    .map_err(|e| format!("Failed to create Whisper venv: {e}"))?;
                if !out.status.success() {
                    return Err(format!(
                        "Failed to create Whisper venv: {}",
                        String::from_utf8_lossy(&out.stderr).trim()
                    ));
                }
            }
        }

        let venv_py = physpy_whisper_venv_python()
            .ok_or_else(|| "Whisper virtualenv Python binary was not created.".to_string())?;

        if !check_faster_whisper_installed(&venv_py) {
            if let Some(uv) = &uv_bin {
                let out = Command::new(uv)
                    .args([
                        "pip",
                        "install",
                        "--python",
                        venv_py.to_string_lossy().as_ref(),
                        "faster-whisper",
                    ])
                    .output()
                    .map_err(|e| format!("Failed to install faster-whisper with uv: {e}"))?;
                if !out.status.success() {
                    return Err(format!(
                        "Failed to install faster-whisper: {}",
                        String::from_utf8_lossy(&out.stderr).trim()
                    ));
                }
            } else {
                let out = Command::new(&venv_py)
                    .args(["-m", "pip", "install", "--upgrade", "faster-whisper"])
                    .output()
                    .map_err(|e| format!("Failed to install faster-whisper with pip: {e}"))?;
                if !out.status.success() {
                    return Err(format!(
                        "Failed to install faster-whisper: {}",
                        String::from_utf8_lossy(&out.stderr).trim()
                    ));
                }
            }
        }

        let warmup_script = "import sys; from faster_whisper import WhisperModel; WhisperModel(sys.argv[1], device='cpu', compute_type='int8', download_root=sys.argv[2])";
        let warm_out = Command::new(&venv_py)
            .args(["-c", warmup_script, size, models_dir.to_string_lossy().as_ref()])
            .output()
            .map_err(|e| format!("Failed to download Whisper '{size}' model: {e}"))?;
        if !warm_out.status.success() {
            return Err(format!(
                "Failed to download Whisper '{size}' model: {}",
                String::from_utf8_lossy(&warm_out.stderr).trim()
            ));
        }

        Ok(check_local_stt_status(None))
    })
    .await
}

#[tauri::command]
fn transcribe_audio_local(
    audio_bytes: Vec<u8>,
    mime_type: String,
    dictionary_terms: Vec<String>,
    whisper_model_path: Option<String>,
) -> Result<LocalSttResult, String> {
    if audio_bytes.is_empty() {
        return Err("EMPTY_AUDIO: No audio data captured.".to_string());
    }
    const MAX_AUDIO_BYTES: usize = 25 * 1024 * 1024;
    if audio_bytes.len() > MAX_AUDIO_BYTES {
        return Err("AUDIO_TOO_LARGE: Recording exceeds 25 MB limit.".to_string());
    }

    let unique_id = format!(
        "physpy_ptt_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    );
    let ext = extension_for_mime(&mime_type);
    let tmp_dir = std::env::temp_dir();
    let raw_path = tmp_dir.join(format!("{unique_id}.{ext}"));
    let wav_path = tmp_dir.join(format!("{unique_id}.wav"));
    let _cleanup = TempPathGuard(vec![raw_path.clone(), wav_path.clone()]);

    std::fs::write(&raw_path, &audio_bytes)
        .map_err(|e| format!("Failed to write temporary audio file: {e}"))?;

    let prompt_hint = build_whisper_prompt_hint(&dictionary_terms);

    // 1. Try whisper.cpp CLI if a model file is available
    if let Some(model_path) = find_whisper_model_path(whisper_model_path.as_deref()) {
        if let Some(whisper_bin) = find_executable_in_path(&["whisper-cli", "whisper-cpp", "main"]) {
            let input_for_whisper = if ext == "wav" {
                raw_path.clone()
            } else {
                let ffmpeg_status = Command::new("ffmpeg")
                    .args([
                        "-y",
                        "-i",
                        raw_path.to_string_lossy().as_ref(),
                        "-ar",
                        "16000",
                        "-ac",
                        "1",
                        "-c:a",
                        "pcm_s16le",
                        wav_path.to_string_lossy().as_ref(),
                    ])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                match ffmpeg_status {
                    Ok(st) if st.success() && wav_path.is_file() => wav_path.clone(),
                    _ => {
                        return Err(
                            "LOCAL_STT_FFMPEG_MISSING: ffmpeg is required to convert recorded audio for whisper.cpp."
                                .to_string(),
                        )
                    }
                }
            };

            let mut cmd = Command::new(&whisper_bin);
            cmd.args([
                "-m",
                model_path.to_string_lossy().as_ref(),
                "-f",
                input_for_whisper.to_string_lossy().as_ref(),
                "-nt",
                "--no-prints",
            ]);
            if !prompt_hint.is_empty() {
                cmd.args(["--prompt", &prompt_hint]);
            }
            let out = cmd
                .output()
                .map_err(|e| format!("Failed to run {whisper_bin}: {e}"))?;
            if out.status.success() {
                let transcript = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !transcript.is_empty() {
                    return Ok(LocalSttResult {
                        transcript,
                        engine: format!("whisper.cpp ({whisper_bin})"),
                    });
                }
            }
        }
    }

    // 2. Try faster-whisper in ~/.physpy/whisper-venv (cross-platform, no ffmpeg required)
    if let Some(venv_py) = physpy_whisper_venv_python() {
        if check_faster_whisper_installed(&venv_py) {
            let models_dir = physpy_whisper_models_dir()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            let fw_script = [
                "import sys",
                "from faster_whisper import WhisperModel",
                "model = WhisperModel('base', device='cpu', compute_type='int8', download_root=sys.argv[2] or None)",
                "segs, _ = model.transcribe(sys.argv[1], initial_prompt=sys.argv[3] or None, vad_filter=True)",
                "print(' '.join(s.text.strip() for s in segs).strip())",
            ]
            .join("\n");
            let out = Command::new(&venv_py)
                .args([
                    "-c",
                    &fw_script,
                    raw_path.to_string_lossy().as_ref(),
                    &models_dir,
                    &prompt_hint,
                ])
                .output()
                .map_err(|e| format!("Failed to run faster-whisper: {e}"))?;
            if out.status.success() {
                let transcript = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !transcript.is_empty() {
                    return Ok(LocalSttResult {
                        transcript,
                        engine: "faster-whisper (local)".to_string(),
                    });
                }
            }
        }
    }

    // 3. Fallback: OpenAI Whisper CLI (`whisper`) if installed in PATH
    if let Some(whisper_py_bin) = find_executable_in_path(&["whisper"]) {
        let mut cmd = Command::new(&whisper_py_bin);
        cmd.args([
            raw_path.to_string_lossy().as_ref(),
            "--output_format",
            "txt",
            "--output_dir",
            tmp_dir.to_string_lossy().as_ref(),
            "--fp16",
            "False",
        ]);
        if !prompt_hint.is_empty() {
            cmd.args(["--initial_prompt", &prompt_hint]);
        }
        let out = cmd
            .output()
            .map_err(|e| format!("Failed to run whisper CLI: {e}"))?;
        if out.status.success() {
            let txt_path = tmp_dir.join(format!("{unique_id}.txt"));
            let transcript = std::fs::read_to_string(&txt_path)
                .unwrap_or_else(|_| String::from_utf8_lossy(&out.stdout).to_string())
                .trim()
                .to_string();
            let _ = std::fs::remove_file(&txt_path);
            if !transcript.is_empty() {
                return Ok(LocalSttResult {
                    transcript,
                    engine: "whisper-cli".to_string(),
                });
            }
        }
    }

    Err("LOCAL_STT_UNAVAILABLE: No local Whisper binary/model found. Configure a local whisper.cpp model (~/.physpy/models/ggml-*.bin) or enable Cloud STT fallback.".to_string())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            TRANSPILER_PATH.get_or_init(|| resolve_transpiler_path(app));

            // Build native system menu with Settings... (Cmd+, / Ctrl+,)
            let settings_item = MenuItemBuilder::with_id("open_settings", "Settings…")
                .accelerator("CmdOrCtrl+,")
                .build(app)?;
            let app_submenu = SubmenuBuilder::new(app, "PhysPy")
                .about(None)
                .separator()
                .item(&settings_item)
                .separator()
                .services()
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator()
                .quit()
                .build()?;
            let new_tab_item = MenuItemBuilder::with_id("menu_new_tab", "New Tab")
                .accelerator("CmdOrCtrl+N")
                .build(app)?;
            let open_file_item = MenuItemBuilder::with_id("menu_open_file", "Open File…")
                .accelerator("CmdOrCtrl+O")
                .build(app)?;
            let open_folder_item = MenuItemBuilder::with_id("menu_open_folder", "Open Folder…")
                .accelerator("CmdOrCtrl+Shift+O")
                .build(app)?;
            let recent_submenu = SubmenuBuilder::new(app, "Open Recent").build()?;
            if let Ok(mut guard) = recent_submenu_mutex().lock() {
                *guard = Some(recent_submenu.clone());
            }
            let _ = rebuild_recent_submenu(app.handle(), &[]);
            let open_project_item = MenuItemBuilder::with_id("menu_open_project", "Open Project…")
                .build(app)?;
            let recent_projects_submenu = SubmenuBuilder::new(app, "Recent Projects").build()?;
            if let Ok(mut guard) = recent_projects_submenu_mutex().lock() {
                *guard = Some(recent_projects_submenu.clone());
            }
            let _ = rebuild_recent_projects_submenu(app.handle(), &[]);
            let save_project_item = MenuItemBuilder::with_id(
                "menu_save_project",
                "Save Workspace as Project (.physpy-proj)…",
            )
            .build(app)?;
            let save_item = MenuItemBuilder::with_id("menu_save", "Save")
                .accelerator("CmdOrCtrl+S")
                .build(app)?;
            let export_html_item = MenuItemBuilder::with_id("menu_export_html", "Export to HTML…")
                .accelerator("CmdOrCtrl+Shift+E")
                .build(app)?;
            let close_tab_item = MenuItemBuilder::with_id("menu_close_tab", "Close Tab")
                .accelerator("CmdOrCtrl+W")
                .build(app)?;

            let file_submenu = SubmenuBuilder::new(app, "File")
                .item(&new_tab_item)
                .separator()
                .item(&open_file_item)
                .item(&open_folder_item)
                .item(&recent_submenu)
                .separator()
                .item(&open_project_item)
                .item(&recent_projects_submenu)
                .item(&save_project_item)
                .separator()
                .item(&save_item)
                .item(&export_html_item)
                .separator()
                .item(&close_tab_item)
                .build()?;

            let format_document_item = MenuItemBuilder::with_id("menu_format_document", "Format Notebook Cells")
                .accelerator("Shift+Alt+F")
                .build(app)?;

            let edit_submenu = SubmenuBuilder::new(app, "Edit")
                .undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .separator()
                .item(&format_document_item)
                .build()?;

            let toggle_collapse_item =
                MenuItemBuilder::with_id("menu_toggle_collapse_all", "Toggle Collapse All")
                    .accelerator("CmdOrCtrl+Alt+\\")
                    .build(app)?;
            let report_view_item = MenuItemBuilder::with_id("menu_report_view", "Report View")
                .accelerator("CmdOrCtrl+Shift+R")
                .build(app)?;
            let toggle_variables_item =
                MenuItemBuilder::with_id("menu_variables", "Variables Panel")
                    .accelerator("CmdOrCtrl+J")
                    .build(app)?;
            let toggle_warnings_item = MenuItemBuilder::with_id("menu_warnings", "Warnings Panel")
                .accelerator("CmdOrCtrl+Shift+J")
                .build(app)?;
            let toggle_constants_item =
                MenuItemBuilder::with_id("menu_constants", "Constants Panel")
                    .build(app)?;
            let toggle_code_item =
                MenuItemBuilder::with_id("menu_python_code", "Generated Python Code")
                    .accelerator("CmdOrCtrl+P")
                    .build(app)?;
            let toggle_sidebar_item =
                MenuItemBuilder::with_id("menu_toggle_sidebar", "Toggle File Explorer")
                    .accelerator("CmdOrCtrl+B")
                    .build(app)?;

            let view_submenu = SubmenuBuilder::new(app, "View")
                .item(&toggle_collapse_item)
                .item(&report_view_item)
                .separator()
                .item(&toggle_variables_item)
                .item(&toggle_warnings_item)
                .item(&toggle_constants_item)
                .item(&toggle_code_item)
                .separator()
                .item(&toggle_sidebar_item)
                .build()?;

            let run_cell_item = MenuItemBuilder::with_id("menu_run_cell", "Run Cell")
                .accelerator("CmdOrCtrl+Enter")
                .build(app)?;
            let run_all_item = MenuItemBuilder::with_id("menu_run_all", "Run All Cells")
                .accelerator("CmdOrCtrl+Shift+Enter")
                .build(app)?;
            let debug_cell_item = MenuItemBuilder::with_id("menu_debug_cell", "Debug Cell…")
                .accelerator("CmdOrCtrl+Shift+D")
                .build(app)?;
            let reset_session_item =
                MenuItemBuilder::with_id("menu_reset_session", "Reset Python Session")
                    .build(app)?;

            let run_submenu = SubmenuBuilder::new(app, "Run")
                .item(&run_cell_item)
                .item(&run_all_item)
                .item(&debug_cell_item)
                .separator()
                .item(&reset_session_item)
                .build()?;

            let window_submenu = SubmenuBuilder::new(app, "Window")
                .minimize()
                .maximize()
                .separator()
                .close_window()
                .build()?;
            let menu = MenuBuilder::new(app)
                .items(&[
                    &app_submenu,
                    &file_submenu,
                    &edit_submenu,
                    &view_submenu,
                    &run_submenu,
                    &window_submenu,
                ])
                .build()?;
            app.set_menu(menu)?;
            restore_main_window_state(app.handle());

            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                capture_and_save_window_state(window, false);
            }
            tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed => {
                capture_and_save_window_state(window, true);
            }
            _ => {}
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == "open_settings" {
                let _ = app.emit("menu-open-settings", ());
            } else if let Some(idx_str) = id.strip_prefix("menu_recent_folder_") {
                if let Ok(idx) = idx_str.parse::<usize>() {
                    if let Ok(guard) = recent_folders_mutex().lock() {
                        if let Some(folder) = guard.get(idx) {
                            let _ = app.emit("menu-open-recent-folder", folder.clone());
                        }
                    }
                }
            } else if let Some(idx_str) = id.strip_prefix("menu_recent_project_") {
                if let Ok(idx) = idx_str.parse::<usize>() {
                    if let Ok(guard) = recent_projects_mutex().lock() {
                        if let Some(project) = guard.get(idx) {
                            let _ = app.emit("menu-open-recent-project", project.clone());
                        }
                    }
                }
            }
            let _ = app.emit("menu-action", id.to_string());
        })
        .invoke_handler(tauri::generate_handler![
            open_external_url,
            set_recent_folders,
            set_recent_projects,
            format_cells,
            run_cell,
            debug_start_cell,
            debug_action,
            reset_session,
            set_constant_overrides,
            complete_python,
            signature_python,
            inspect_variable,
            eval_plot_code,
            reset_plot,
            check_plot_available,
            run_code,
            transpile,
            ai_assist,
            ai_chat,
            list_ai_models,
            check_local_stt_status,
            install_local_stt,
            transcribe_audio_local,
            read_file,
            read_binary_file,
            write_file,
            write_binary_file,
            create_dir,
            rename_path,
            delete_path,
            copy_path,
            move_path,
            reveal_in_folder,
            load_config,
            read_config_scope,
            save_config_scope,
            pick_file_with_hidden,
            pick_folder_with_hidden,
            initial_root_dir,
            list_dir,
            list_python_interpreters,
            set_python_interpreter,
            get_file_interpreter,
            set_file_interpreter,
            check_managed_python_status,
            setup_managed_python,
            create_venv,
            install_requirements,
            resolve_venv,
            compute_relative_path,
            build_latex,
            clean_latex,
            synctex_inverse_search,
            synctex_forward_search
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dummy_config() -> AppConfig {
        AppConfig {
            font_family: "monospace".to_string(),
            font_size: 14.5,
            matrix_font_size: 135.0,
            line_numbers: true,
            format_on_save: true,
            trim_trailing_whitespace: true,
            hide_unsupported_files: false,
            indent_type: "spaces".to_string(),
            tab_size: 4,
            python_path: String::new(),
            startup_dir: "~".to_string(),
            startup_mode: "restore".to_string(),
            startup_file: String::new(),
            auto_save: "off".to_string(),
            auto_save_delay: 1000,
            ai_provider: "gemini".to_string(),
            ai_model: "gemini-3.8-flash".to_string(),
            ai_api_key: String::new(),
            ai_system_prompt: String::new(),
            constants: HashMap::new(),
            resolved_startup_dir: "/tmp".to_string(),
            global_config_path: "/tmp/config.yaml".to_string(),
            workspace_config_path: None,
        }
    }

    #[test]
    fn test_flat_yaml_override() {
        let mut cfg = dummy_config();
        let global_yaml = r#"
font_family: "JetBrains Mono, monospace"
font_size: 15
line_numbers: true
python_path: "/usr/local/bin/python3"
startup_dir: "/tmp"
"#;
        apply_yaml_config_str(global_yaml, None, &mut cfg);
        assert_eq!(cfg.font_family, "JetBrains Mono, monospace");
        assert_eq!(cfg.font_size, 15.0);
        assert!(cfg.line_numbers);
        assert_eq!(cfg.python_path, "/usr/local/bin/python3");

        let workspace_yaml = r#"
# Project override (.physpy-config.yaml)
font_size: 17.5
line_numbers: false # hide line numbers in this project
python_path: ".venv/bin/python3"
constants:
  g: 9.8123
  G: 6.674e-11
"#;
        apply_yaml_config_str(workspace_yaml, Some(Path::new("/tmp/myproj")), &mut cfg);
        assert_eq!(cfg.font_family, "JetBrains Mono, monospace");
        assert_eq!(cfg.font_size, 17.5);
        assert!(!cfg.line_numbers);
        assert_eq!(cfg.python_path, "/tmp/myproj/.venv/bin/python3");
        assert_eq!(cfg.constants.get("g"), Some(&9.8123));
        assert_eq!(cfg.constants.get("G"), Some(&6.674e-11));
        let rendered = format_config_yaml_template("Test", &cfg);
        assert!(rendered.contains("constants:\n"));
        assert!(rendered.contains("  g: 9.8123\n"));
    }

    #[test]
    fn test_nested_yaml_sections() {
        let mut cfg = dummy_config();
        let nested = r#"
editor:
  font_family: 'Fira Code, monospace'
  font_size: 16px
  matrix_font_size: 150%
  line_numbers: off
  format_on_save: false
  indentType: tab
  tabSize: 2
python:
  path: /opt/homebrew/bin/python3
workspace:
  startup_dir: /tmp
startup:
  mode: demo
  file: ~/test.ppy
files:
  autoSave: after_delay
  autoSaveDelay: 2500
ai:
  provider: Gemini
  model: gemini-2.5-pro
  api_key: "secret-key"
  system_prompt: "Answer in Polish"
"#;
        apply_yaml_config_str(nested, None, &mut cfg);
        assert_eq!(cfg.font_family, "Fira Code, monospace");
        assert_eq!(cfg.font_size, 16.0);
        assert_eq!(cfg.matrix_font_size, 150.0);
        assert!(!cfg.line_numbers);
        assert!(!cfg.format_on_save);
        assert_eq!(cfg.indent_type, "tab");
        assert_eq!(cfg.tab_size, 2);
        assert_eq!(cfg.python_path, "/opt/homebrew/bin/python3");
        assert_eq!(cfg.startup_mode, "demo");
        assert_eq!(cfg.auto_save, "afterDelay");
        assert_eq!(cfg.auto_save_delay, 2500);
        assert_eq!(cfg.ai_provider, "gemini");
        assert_eq!(cfg.ai_model, "gemini-2.5-pro");
        assert_eq!(cfg.ai_api_key, "secret-key");
        assert_eq!(cfg.ai_system_prompt, "Answer in Polish");
    }

    #[test]
    fn test_yaml_helpers_and_quoting() {
        assert_eq!(strip_yaml_inline_comment("15 # comment"), "15");
        assert_eq!(strip_yaml_inline_comment("'#not a comment' # real comment"), "'#not a comment'");
        assert_eq!(strip_yaml_inline_comment("\"#also not\" # comment"), "\"#also not\"");
        assert_eq!(unquote_yaml_scalar("'Fira ''Code''' # font"), "Fira 'Code'");
        assert_eq!(unquote_yaml_scalar("\"JetBrains \\\"Mono\\\"\""), "JetBrains \"Mono\"");

        assert_eq!(parse_yaml_bool("true"), Some(true));
        assert_eq!(parse_yaml_bool("YES"), Some(true));
        assert_eq!(parse_yaml_bool("on"), Some(true));
        assert_eq!(parse_yaml_bool("1"), Some(true));
        assert_eq!(parse_yaml_bool("false"), Some(false));
        assert_eq!(parse_yaml_bool("No"), Some(false));
        assert_eq!(parse_yaml_bool("OFF"), Some(false));
        assert_eq!(parse_yaml_bool("0"), Some(false));
        assert_eq!(parse_yaml_bool("invalid"), None);
    }

    #[test]
    fn test_expand_config_path_and_relative_path() {
        assert_eq!(expand_config_path("", None), "");
        assert_eq!(
            expand_config_path(".venv/bin/python3", Some(Path::new("/workspace/proj"))),
            "/workspace/proj/.venv/bin/python3"
        );
        assert_eq!(
            expand_config_path("/abs/path/python3", Some(Path::new("/workspace/proj"))),
            "/abs/path/python3"
        );
        if let Some(home) = home_dir_path() {
            let h = home.to_string_lossy();
            assert_eq!(expand_config_path("~", None), h);
            assert_eq!(expand_config_path("~/notes.ppy", None), format!("{h}/notes.ppy"));
            assert_eq!(expand_config_path("$HOME/notes.ppy", None), format!("{h}/notes.ppy"));
        }

        assert_eq!(
            relative_path(Path::new("/a/b"), Path::new("/a/b")),
            PathBuf::from(".")
        );
        assert_eq!(
            relative_path(Path::new("/a/b"), Path::new("/a/b/c/file.tex")),
            PathBuf::from("c/file.tex")
        );
        assert_eq!(
            relative_path(Path::new("/a/b/c"), Path::new("/a/b/d/main.tex")),
            PathBuf::from("../d/main.tex")
        );
        assert_eq!(
            compute_relative_path("/a/b".into(), "/a/b/sub/test.ppy".into()).unwrap(),
            "sub/test.ppy"
        );
    }

    #[test]
    fn test_filesystem_commands_and_list_dir_filtering() {
        let tmp = std::env::temp_dir().join(format!("physpy_rust_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        create_dir(tmp.to_string_lossy().into_owned()).unwrap();

        // Create visible files, directories, and ignored files (.git, .DS_Store, .foo.ppyout)
        let sub_dir = tmp.join("alpha_dir");
        create_dir(sub_dir.to_string_lossy().into_owned()).unwrap();
        create_dir(tmp.join(".git").to_string_lossy().into_owned()).unwrap();
        create_dir(tmp.join("node_modules").to_string_lossy().into_owned()).unwrap();

        let file_a = tmp.join("b_script.ppy");
        let file_b = tmp.join("a_notes.tex");
        let file_ignored = tmp.join(".b_script.ppy.ppyout");
        let file_ds = tmp.join(".DS_Store");

        write_file(file_a.to_string_lossy().into_owned(), "x = 1\n".into()).unwrap();
        write_file(file_b.to_string_lossy().into_owned(), "\\section{Hi}\n".into()).unwrap();
        write_file(file_ignored.to_string_lossy().into_owned(), "{}".into()).unwrap();
        write_file(file_ds.to_string_lossy().into_owned(), "".into()).unwrap();

        assert_eq!(read_file(file_a.to_string_lossy().into_owned()).unwrap(), "x = 1\n");

        // Binary file read/write (absolute and relative to base_dir)
        let bin_path = tmp.join("plot.png");
        write_binary_file(bin_path.to_string_lossy().into_owned(), vec![137, 80, 78, 71]).unwrap();
        assert_eq!(
            read_binary_file("plot.png".into(), Some(tmp.to_string_lossy().into_owned())).unwrap(),
            vec![137, 80, 78, 71]
        );

        // list_dir should sort directories first, then alphabetically, and omit ignored entries
        let items = list_dir(tmp.to_string_lossy().into_owned()).unwrap();
        let names: Vec<String> = items.iter().map(|i| i.name.clone()).collect();
        assert_eq!(names, vec!["alpha_dir", "a_notes.tex", "b_script.ppy", "plot.png"]);
        assert!(items[0].is_dir);
        assert!(!items[1].is_dir);

        // rename_path & delete_path
        let renamed = tmp.join("c_renamed.ppy");
        rename_path(
            file_a.to_string_lossy().into_owned(),
            renamed.to_string_lossy().into_owned(),
        )
        .unwrap();
        assert!(!file_a.exists());
        assert!(renamed.exists());

        delete_path(renamed.to_string_lossy().into_owned()).unwrap();
        assert!(!renamed.exists());

        delete_path(tmp.to_string_lossy().into_owned()).unwrap();
        assert!(!tmp.exists());
    }

    #[test]
    fn test_workspace_config_scope_read_and_save() {
        let tmp = std::env::temp_dir().join(format!("physpy_cfg_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let ws_str = tmp.to_string_lossy().into_owned();

        // Initially workspace config does not exist
        let scope_init = read_config_scope("workspace".into(), Some(ws_str.clone())).unwrap();
        assert_eq!(scope_init.scope, "workspace");
        assert!(!scope_init.exists);

        // Save custom workspace YAML
        let custom_yaml = "font_size: 19.5\nline_numbers: false\nindent_type: tab\ntab_size: 8\n";
        let scope_saved = save_config_scope(
            "workspace".into(),
            Some(ws_str.clone()),
            custom_yaml.into(),
        )
        .unwrap();
        assert!(scope_saved.exists);
        assert_eq!(scope_saved.effective.font_size, 19.5);
        assert!(!scope_saved.effective.line_numbers);
        assert_eq!(scope_saved.effective.indent_type, "tab");
        assert_eq!(scope_saved.effective.tab_size, 8);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_whisper_prompt_hint_dedup_and_cap() {
        let terms = vec![
            "g".to_string(),
            "rho".to_string(),
            "g".to_string(),
            "   ".to_string(),
            "delta_x".to_string(),
        ];
        assert_eq!(build_whisper_prompt_hint(&terms), "g, rho, delta_x");
        assert_eq!(extension_for_mime("audio/webm;codecs=opus"), "webm");
        assert_eq!(extension_for_mime("audio/mp4"), "m4a");
        assert_eq!(extension_for_mime("audio/wav"), "wav");
    }

    #[test]
    fn test_transcribe_audio_local_rejects_empty_audio() {
        let err = transcribe_audio_local(vec![], "audio/webm".to_string(), vec![], None).unwrap_err();
        assert!(err.starts_with("EMPTY_AUDIO:"));
    }

    #[test]
    fn test_check_local_stt_status_returns_valid_struct() {
        let status = check_local_stt_status(Some("/nonexistent/ggml-missing.bin".to_string()));
        if !status.available {
            assert!(status.reason.is_some());
        }
    }

    #[test]
    fn test_managed_python_paths_and_uv_sidecar() {
        let runtime_dir = managed_runtime_dir().expect("home dir should exist");
        assert!(runtime_dir.ends_with(".physpy/runtime") || runtime_dir.ends_with(".physpy\\runtime"));
        let venv_dir = managed_venv_dir().unwrap();
        assert_eq!(venv_dir, runtime_dir.join(".venv"));
        let uv = find_uv_exe();
        assert!(uv.is_some(), "uv sidecar or system uv should be found");
    }

    #[test]
    fn test_copy_move_and_reveal_commands() {
        let tmp = std::env::temp_dir().join(format!("physpy_file_ops_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("src_dir/nested")).unwrap();
        std::fs::create_dir_all(tmp.join("dest_dir")).unwrap();

        let src_file = tmp.join("src_dir/note.ppy");
        std::fs::write(&src_file, "a = 42\n").unwrap();
        let nested_file = tmp.join("src_dir/nested/data.csv");
        std::fs::write(&nested_file, "x,y\n1,2\n").unwrap();

        // Copy file into same directory -> collision naming
        let copy1 = copy_path(
            src_file.to_string_lossy().into_owned(),
            tmp.join("src_dir").to_string_lossy().into_owned(),
        )
        .unwrap();
        assert!(copy1.ends_with("note copy.ppy"));
        assert_eq!(std::fs::read_to_string(&copy1).unwrap(), "a = 42\n");

        let copy2 = copy_path(
            src_file.to_string_lossy().into_owned(),
            tmp.join("src_dir").to_string_lossy().into_owned(),
        )
        .unwrap();
        assert!(copy2.ends_with("note copy 2.ppy"));

        // Copy directory recursively into dest_dir, then collide
        let copied_dir1 = copy_path(
            tmp.join("src_dir").to_string_lossy().into_owned(),
            tmp.join("dest_dir").to_string_lossy().into_owned(),
        )
        .unwrap();
        assert!(Path::new(&copied_dir1).join("nested/data.csv").exists());

        let copied_dir2 = copy_path(
            tmp.join("src_dir").to_string_lossy().into_owned(),
            tmp.join("dest_dir").to_string_lossy().into_owned(),
        )
        .unwrap();
        assert!(copied_dir2.ends_with("src_dir copy"));

        // Reject copying directory into itself
        assert!(copy_path(
            tmp.join("src_dir").to_string_lossy().into_owned(),
            tmp.join("src_dir/nested").to_string_lossy().into_owned(),
        )
        .is_err());

        // Move file to dest_dir
        let moved_file = move_path(
            copy2.clone(),
            tmp.join("dest_dir").to_string_lossy().into_owned(),
        )
        .unwrap();
        assert!(!Path::new(&copy2).exists());
        assert!(Path::new(&moved_file).exists());

        // Reject moving directory into itself
        assert!(move_path(
            tmp.join("src_dir").to_string_lossy().into_owned(),
            tmp.join("src_dir/nested").to_string_lossy().into_owned(),
        )
        .is_err());

        // Reveal nonexistent path returns error
        assert!(reveal_in_folder(tmp.join("does_not_exist.ppy").to_string_lossy().into_owned()).is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn build_latex_command_includes_synctex_flag() {
        for engine in ["pdflatex", "xelatex", "lualatex", "latexmk"] {
            let cmd = build_latex_command(
                Path::new(engine),
                Path::new("/tmp"),
                "/usr/bin",
                engine,
                "main.tex",
                None,
            );
            let args: Vec<String> = cmd
                .get_args()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            assert!(
                args.contains(&"-synctex=1".to_string()),
                "engine {engine} missing -synctex=1: {args:?}"
            );
        }
    }

    #[test]
    fn parse_synctex_edit_output_parses_and_normalizes_paths() {
        let work_dir = Path::new("/Users/test/project");
        let stdout = "\
This is SyncTeX command line utility, version 1.5
SyncTeX result begin
Output:/Users/test/project/main.pdf
Input:/Users/test/project/./chapters/intro.tex
Line:42
Column:7
Offset:0
Context:
SyncTeX result end
";
        let res = parse_synctex_edit_output(stdout, work_dir).expect("should parse");
        assert_eq!(res.tex_file, "/Users/test/project/chapters/intro.tex");
        assert_eq!(res.line, 42);
        assert_eq!(res.column, 7);

        // Relative path is resolved against work_dir
        let rel_stdout = "\
SyncTeX result begin
Input:sub.tex
Line:10
Column:-1
SyncTeX result end
";
        let rel_res = parse_synctex_edit_output(rel_stdout, work_dir).expect("should parse rel");
        assert_eq!(rel_res.tex_file, "/Users/test/project/sub.tex");
        assert_eq!(rel_res.line, 10);
        assert_eq!(rel_res.column, -1);

        // Empty or missing result returns None
        assert!(parse_synctex_edit_output("SyncTeX result begin\nSyncTeX result end\n", work_dir).is_none());
    }

    #[test]
    fn parse_synctex_view_output_parses_first_record() {
        let stdout = "\
This is SyncTeX command line utility, version 1.5
SyncTeX result begin
Output:/Users/test/project/main.pdf
Page:3
x:171.125
y:245.5
h:133.75
v:245.5
W:343.7
H:12.4
Page:4
x:100.0
y:100.0
SyncTeX result end
";
        let res = parse_synctex_view_output(stdout).expect("should parse");
        assert_eq!(res.page, 3);
        assert!((res.x - 171.125).abs() < 1e-6);
        assert!((res.y - 245.5).abs() < 1e-6);
        assert!((res.h - 133.75).abs() < 1e-6);
        assert!((res.v - 245.5).abs() < 1e-6);
        assert!((res.width - 343.7).abs() < 1e-6);
        assert!((res.height - 12.4).abs() < 1e-6);

        assert!(parse_synctex_view_output("SyncTeX result begin\nSyncTeX result end\n").is_none());
    }
}
