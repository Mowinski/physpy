use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::Command;

use serde::Serialize;

use crate::config::{expand_config_path, home_dir_path, resolve_hierarchical_config};
use crate::python_worker::blocking;
use crate::venv_manager::{load_file_interpreters_map, save_file_interpreters_map};

#[derive(Serialize)]
pub struct DirEntryItem {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) is_dir: bool,
}

#[tauri::command]
pub(crate) fn read_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
pub(crate) fn read_binary_file(path: String, base_dir: Option<String>) -> Result<Vec<u8>, String> {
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
pub(crate) fn write_file(path: String, contents: String) -> Result<(), String> {
    crate::logger::debug("fs", &format!("Writing file: {path} ({} bytes)", contents.len()));
    std::fs::write(&path, contents).map_err(|e| {
        let msg = format!("{path}: {e}");
        crate::logger::error("fs", &format!("Failed to write file: {msg}"));
        msg
    })
}

#[tauri::command]
pub(crate) fn write_binary_file(path: String, bytes: Vec<u8>) -> Result<(), String> {
    crate::logger::debug("fs", &format!("Writing binary file: {path} ({} bytes)", bytes.len()));
    std::fs::write(&path, bytes).map_err(|e| {
        let msg = format!("{path}: {e}");
        crate::logger::error("fs", &format!("Failed to write binary file: {msg}"));
        msg
    })
}

#[tauri::command]
pub(crate) fn create_dir(path: String) -> Result<(), String> {
    crate::logger::info("fs", &format!("Creating directory: {path}"));
    std::fs::create_dir_all(&path).map_err(|e| {
        let msg = format!("{path}: {e}");
        crate::logger::error("fs", &format!("Failed to create directory: {msg}"));
        msg
    })
}

#[tauri::command]
pub(crate) fn rename_path(from: String, to: String) -> Result<(), String> {
    crate::logger::info("fs", &format!("Renaming path: {from} -> {to}"));
    std::fs::rename(&from, &to).map_err(|e| {
        let msg = format!("{from} -> {to}: {e}");
        crate::logger::error("fs", &format!("Failed to rename path: {msg}"));
        msg
    })?;
    let mut map = load_file_interpreters_map();
    if let Some(py) = map.remove(from.trim()) {
        map.insert(to.trim().to_string(), py);
        let _ = save_file_interpreters_map(&map);
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn delete_path(path: String) -> Result<(), String> {
    crate::logger::info("fs", &format!("Deleting path: {path}"));
    let p = Path::new(&path);
    if p.is_dir() {
        std::fs::remove_dir_all(p).map_err(|e| {
            let msg = format!("{path}: {e}");
            crate::logger::error("fs", &format!("Failed to delete directory: {msg}"));
            msg
        })?;
    } else {
        std::fs::remove_file(p).map_err(|e| {
            let msg = format!("{path}: {e}");
            crate::logger::error("fs", &format!("Failed to delete file: {msg}"));
            msg
        })?;
    }
    let mut map = load_file_interpreters_map();
    if map.remove(path.trim()).is_some() {
        let _ = save_file_interpreters_map(&map);
    }
    Ok(())
}

pub(crate) fn resolve_copy_destination(src: &Path, target_dir: &Path) -> Result<PathBuf, String> {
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

pub(crate) fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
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
pub(crate) fn copy_path(from: String, to_dir: String) -> Result<String, String> {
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
pub(crate) fn move_path(from: String, to_dir: String) -> Result<String, String> {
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
pub(crate) fn reveal_in_folder(path: String) -> Result<(), String> {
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

#[tauri::command]
pub(crate) async fn pick_file_with_hidden(default_dir: Option<String>) -> Result<Option<String>, String> {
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
pub(crate) async fn pick_folder_with_hidden(default_dir: Option<String>) -> Result<Option<String>, String> {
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
pub(crate) fn initial_root_dir() -> Result<String, String> {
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
pub(crate) fn list_dir(path: String) -> Result<Vec<DirEntryItem>, String> {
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

pub(crate) fn relative_path(from: &Path, to: &Path) -> PathBuf {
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
pub(crate) fn compute_relative_path(base_dir: String, target_path: String) -> Result<String, String> {
    let from = Path::new(&base_dir);
    let to = Path::new(&target_path);
    let rel = relative_path(from, to);
    Ok(rel.to_string_lossy().into_owned())
}

