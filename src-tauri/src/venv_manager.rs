use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::Emitter;

use crate::config::home_dir_path;
use crate::python_worker::{blocking, worker_mutex};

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

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct InstallResult {
    pub success: bool,
    pub log: String,
    pub requirements_file_written: bool,
}

static SELECTED_PYTHON: OnceLock<Mutex<Option<String>>> = OnceLock::new();

pub(crate) fn selected_python_mutex() -> &'static Mutex<Option<String>> {
    SELECTED_PYTHON.get_or_init(|| Mutex::new(None))
}

pub(crate) fn python_exe() -> String {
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

pub(crate) fn normalize_interpreter_path(path: &Path) -> PathBuf {
    if let Ok(canon_parent) = std::fs::canonicalize(path.parent().unwrap_or(Path::new("."))) {
        if let Some(file_name) = path.file_name() {
            return canon_parent.join(file_name);
        }
    }
    path.to_path_buf()
}

pub(crate) fn probe_python(path: &str) -> Result<PythonInterpreterInfo, String> {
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

#[tauri::command]
pub(crate) async fn list_python_interpreters(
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

pub(crate) fn activate_python_interpreter_path(trimmed: &str) -> Result<PythonInterpreterInfo, String> {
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

pub(crate) fn load_file_interpreters_map() -> HashMap<String, String> {
    let path = file_interpreters_path();
    let Ok(raw) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    serde_json::from_str::<HashMap<String, String>>(&raw).unwrap_or_default()
}

pub(crate) fn save_file_interpreters_map(map: &HashMap<String, String>) -> Result<(), String> {
    let path = file_interpreters_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    std::fs::write(&path, format!("{json}\n")).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn set_python_interpreter(path: String) -> Result<PythonInterpreterInfo, String> {
    blocking(move || activate_python_interpreter_path(path.trim())).await
}

#[tauri::command]
pub(crate) async fn get_file_interpreter(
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
pub(crate) async fn set_file_interpreter(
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
pub(crate) const MANAGED_BASE_PACKAGES: &[&str] = &[
    "numpy>=2.2.6",
    "scipy>=1.15.0",
    "matplotlib>=3.10.9",
    "pint>=0.24.4",
    "sympy>=1.13.0",
    "lark>=1.1.9",
    "black>=24.0.0",
];

fn install_base_packages_into_venv(uv_opt: Option<&Path>, py_exe: &Path) -> Result<(), String> {
    let output = if let Some(uv) = uv_opt {
        let mut cmd = Command::new(uv);
        cmd.arg("pip").arg("install").arg("--python").arg(py_exe);
        for pkg in MANAGED_BASE_PACKAGES {
            cmd.arg(pkg);
        }
        cmd.output()
            .map_err(|e| format!("Failed to run `uv pip install`: {e}"))?
    } else {
        let mut cmd = Command::new(py_exe);
        cmd.arg("-m").arg("pip").arg("install");
        for pkg in MANAGED_BASE_PACKAGES {
            cmd.arg(pkg);
        }
        cmd.output()
            .map_err(|e| format!("Failed to run `pip install`: {e}"))?
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Base package installation failed: {stderr}"));
    }
    Ok(())
}

pub(crate) fn managed_runtime_dir() -> Option<PathBuf> {
    home_dir_path().map(|h| h.join(".physpy").join("runtime"))
}

pub(crate) fn managed_venv_dir() -> Option<PathBuf> {
    managed_runtime_dir().map(|d| d.join(".venv"))
}

pub(crate) fn managed_python_install_dir() -> Option<PathBuf> {
    managed_runtime_dir().map(|d| d.join("python"))
}

pub(crate) fn managed_ready_marker() -> Option<PathBuf> {
    managed_runtime_dir().map(|d| d.join(".ready"))
}

pub(crate) fn managed_ready_signature() -> String {
    format!(
        "{MANAGED_PYTHON_VERSION}\n{}\n",
        MANAGED_BASE_PACKAGES.join("\n")
    )
}

pub(crate) fn managed_python_exe() -> Option<PathBuf> {
    let venv = managed_venv_dir()?;
    get_python_exe_in_venv(&venv)
}

pub(crate) fn find_uv_exe() -> Option<PathBuf> {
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
pub(crate) async fn check_managed_python_status() -> Result<ManagedPythonStatus, String> {
    blocking(move || {
        let venv_dir = managed_venv_dir()
            .ok_or_else(|| "Cannot determine home directory for ~/.physpy/runtime".to_string())?;
        let py_exe = managed_python_exe();
        let expected_sig = managed_ready_signature();
        let marker_ok = managed_ready_marker()
            .and_then(|m| std::fs::read_to_string(m).ok())
            .map(|content| content == expected_sig)
            .unwrap_or(false);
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
pub(crate) async fn setup_managed_python(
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
            "Installing scientific packages (numpy, scipy, matplotlib, pint, sympy, lark, black)…",
            75,
            false,
            None,
        );
        install_base_packages_into_venv(Some(&uv), &venv_py)
            .map_err(|e| fail("packages", e))?;

        emit_managed_progress(&app, "verify", "Verifying built-in Python…", 95, false, None);
        std::fs::write(&ready_marker, managed_ready_signature()).map_err(|e| {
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

pub(crate) fn get_python_exe_in_venv(venv_dir: &Path) -> Option<PathBuf> {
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

#[tauri::command]
pub(crate) async fn create_venv(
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
        crate::logger::info(
            "venv",
            &format!("Creating virtual environment at {}", target_dir.display()),
        );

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

        crate::logger::info(
            "venv",
            &format!(
                "Installing PhysPy base packages into {}",
                target_dir.display()
            ),
        );
        install_base_packages_into_venv(uv_opt.as_deref(), &py_exe)?;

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
pub(crate) async fn install_requirements(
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
pub(crate) async fn resolve_venv(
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

