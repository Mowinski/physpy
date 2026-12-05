use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Mutex, OnceLock, TryLockError};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::venv_manager::python_exe;

pub(crate) fn init_transpiler_path(app: &tauri::App) {
    TRANSPILER_PATH.get_or_init(|| resolve_transpiler_path(app));
}

#[derive(Serialize)]
pub struct RunOutput {
    pub(crate) stdout: String,
    pub(crate) stderr: String,
    pub(crate) code: Option<i32>,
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

pub(crate) struct WorkerProcess {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl WorkerProcess {
    fn spawn() -> Result<Self, String> {
        let python = python_exe();
        crate::logger::info(
            "python_worker",
            &format!("Spawning Python worker (python={python})"),
        );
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
            .map_err(|e| {
                let msg = format!("Cannot start Python ('{python}'): {e}. Set PHYSPY_PYTHON.");
                crate::logger::error("python_worker", &msg);
                msg
            })?;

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
                crate::logger::error("python_worker", "Python worker exited unexpectedly");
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
            crate::logger::debug("python_worker", &format!("Worker stdout: {trimmed}"));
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

static ACTIVE_CONSTANTS: OnceLock<Mutex<HashMap<String, f64>>> = OnceLock::new();

fn active_constants_mutex() -> &'static Mutex<HashMap<String, f64>> {
    ACTIVE_CONSTANTS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn get_active_constants() -> HashMap<String, f64> {
    active_constants_mutex()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

pub(crate) fn set_active_constants(map: HashMap<String, f64>) {
    if let Ok(mut g) = active_constants_mutex().lock() {
        *g = map;
    }
}

pub(crate) fn worker_mutex() -> &'static Mutex<Option<WorkerProcess>> {
    WORKER.get_or_init(|| Mutex::new(None))
}

pub(crate) fn with_worker<T>(f: impl FnOnce(&mut WorkerProcess) -> Result<T, String>) -> Result<T, String> {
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

pub(crate) fn try_with_worker<T>(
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

/// `PHYSPY_PATH` > bundled resource (`<resources>/physpy`) > source tree (dev).
pub(crate) fn resolve_transpiler_path(app: &tauri::App) -> PathBuf {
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

pub(crate) fn transpiler_path() -> &'static Path {
    TRANSPILER_PATH.get().expect("initialized in setup()")
}

/// Runs `python -m physpy <args>` with `stdin` piped in.
pub(crate) fn physpy(args: &[String], stdin: &str, cwd: Option<&Path>) -> Result<RunOutput, String> {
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

pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn run_cell(
    source: String,
    path: Option<String>,
    cwd: Option<String>,
    cell_index: usize,
    doc_source: Option<String>,
) -> Result<CellOutput, String> {
    blocking(move || {
        crate::logger::debug(
            "python_worker",
            &format!(
                "Executing cell #{cell_index} (path={})",
                path.as_deref().unwrap_or("<unsaved>")
            ),
        );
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
                let err = resp
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("worker error")
                    .to_string();
                crate::logger::error(
                    "python_worker",
                    &format!("Cell #{cell_index} failed: {err}"),
                );
                return Err(err);
            }
            let out: CellOutput = serde_json::from_value(resp).map_err(|e| e.to_string())?;
            if out.code != 0 {
                crate::logger::warn(
                    "python_worker",
                    &format!("Cell #{cell_index} exited with non-zero code {}", out.code),
                );
            }
            Ok(out)
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn debug_start_cell(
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
pub(crate) async fn debug_action(action: String) -> Result<DebugEvent, String> {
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
pub(crate) async fn set_constant_overrides(constants: HashMap<String, f64>) -> Result<(), String> {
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
pub(crate) async fn reset_session() -> Result<(), String> {
    blocking(move || {
        crate::logger::info("python_worker", "Resetting Python worker session");
        with_worker(|w| {
            w.send(&serde_json::json!({ "cmd": "reset" }))?;
            Ok(())
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn complete_python(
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
pub(crate) async fn signature_python(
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
pub(crate) struct VariableInspectDto {
    name: String,
    #[serde(rename = "type")]
    var_type: String,
    value: String,
}

#[tauri::command]
pub(crate) async fn inspect_variable(name: String) -> Result<Option<VariableInspectDto>, String> {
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
pub(crate) async fn eval_plot_code(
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
pub(crate) async fn reset_plot(plot_id: String) -> Result<PlotReplResult, String> {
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
pub(crate) async fn check_plot_available(plot_id: String) -> Result<bool, String> {
    if plot_id.trim().is_empty() {
        return Ok(false);
    }
    blocking(move || {
        let mut guard = worker_mutex().lock().map_err(|e| e.to_string())?;
        let Some(w) = guard.as_mut() else {
            return Ok(false);
        };
        let res = w.send(&serde_json::json!({
            "cmd": "check_plot",
            "plot_id": plot_id,
        }));
        match res {
            Ok(resp) => Ok(resp.get("available").and_then(|v| v.as_bool()).unwrap_or(false)),
            Err(e) => {
                *guard = None;
                Err(e)
            }
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn format_cells(cells: Vec<String>) -> Result<Vec<String>, String> {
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
pub(crate) async fn run_code(source: String, path: Option<String>) -> Result<RunOutput, String> {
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
pub(crate) async fn transpile(source: String) -> Result<String, String> {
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

