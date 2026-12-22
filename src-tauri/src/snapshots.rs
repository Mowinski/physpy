use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::config::home_dir_path;

const RESTIC_LOCAL_PASSWORD: &str = "physpy-local-snapshot-repo";

const DEFAULT_EXCLUDES: &[&str] = &[
    ".venv",
    "node_modules",
    "__pycache__",
    "*.synctex.gz",
    ".synctex.gz",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotInfo {
    pub id: String,
    pub short_id: String,
    pub time: String,
    pub note: String,
    pub tags: Vec<String>,
    pub paths: Vec<String>,
    pub total_files: Option<u64>,
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateSnapshotResult {
    pub snapshot_id: String,
    pub short_id: String,
    pub note: String,
    pub files_new: u64,
    pub files_changed: u64,
    pub files_unmodified: u64,
    pub total_files_processed: u64,
    pub total_bytes_processed: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RestoreSnapshotResult {
    pub snapshot_id: String,
    pub target: String,
    pub files_restored: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotRootInput {
    pub name: String,
    pub kind: String,
    pub original_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotManifestRoot {
    pub index: usize,
    pub name: String,
    pub kind: String,
    pub bundle_path: String,
    pub original_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotArchiveManifest {
    pub version: u32,
    pub project_name: String,
    pub project_id: String,
    pub snapshot_id: String,
    pub roots: Vec<SnapshotManifestRoot>,
    #[serde(default)]
    pub tabs: Vec<String>,
    pub active_tab_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedArchiveResult {
    pub archive_path: String,
    pub size_bytes: u64,
    pub roots_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportedProjectResult {
    pub project_file_path: String,
    pub target_dir: String,
    pub project_name: String,
    pub roots_count: usize,
}

#[derive(Debug, Deserialize)]
struct ResticSnapshotSummary {
    total_files_processed: Option<u64>,
    total_bytes_processed: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct ResticSnapshotRaw {
    id: String,
    short_id: String,
    time: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    paths: Vec<String>,
    summary: Option<ResticSnapshotSummary>,
}

#[derive(Debug, Deserialize)]
struct ResticBackupSummaryLine {
    message_type: Option<String>,
    snapshot_id: Option<String>,
    files_new: Option<u64>,
    files_changed: Option<u64>,
    files_unmodified: Option<u64>,
    total_files_processed: Option<u64>,
    total_bytes_processed: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct ResticRestoreSummaryLine {
    message_type: Option<String>,
    files_restored: Option<u64>,
    total_bytes: Option<u64>,
}

/// Locate the bundled `restic` sidecar or a system `restic` binary.
pub(crate) fn find_restic_exe() -> Option<PathBuf> {
    // 1. Tauri bundled externalBin sidecar next to the current executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar_name = if cfg!(windows) { "restic.exe" } else { "restic" };
            let sidecar = dir.join(sidecar_name);
            if sidecar.is_file() {
                return Some(sidecar);
            }
        }
    }

    // 2. Development sidecar in src-tauri/binaries/restic-<target>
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
                    if name.starts_with(&format!("restic-{target_arch}-{target_os}")) {
                        return Some(path);
                    }
                }
            }
        }
    }

    // 3. System restic on PATH or standard install locations
    if let Ok(out) = Command::new("restic").arg("version").output() {
        if out.status.success() {
            return Some(PathBuf::from("restic"));
        }
    }
    let mut candidates = Vec::new();
    if let Some(home) = home_dir_path() {
        if cfg!(windows) {
            candidates.push(home.join(".local\\bin\\restic.exe"));
        } else {
            candidates.push(home.join(".local/bin/restic"));
        }
    }
    if !cfg!(windows) {
        candidates.push(PathBuf::from("/usr/local/bin/restic"));
        candidates.push(PathBuf::from("/opt/homebrew/bin/restic"));
    }
    candidates.into_iter().find(|c| c.is_file())
}

pub fn sanitize_project_id(project_id: &str) -> String {
    let trimmed = project_id.trim();
    if trimmed.is_empty() {
        return "default-workspace".to_string();
    }
    let mut out = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    let cleaned = out.trim_matches('.').to_string();
    if cleaned.is_empty() {
        "default-workspace".to_string()
    } else {
        cleaned
    }
}

pub fn snapshot_repo_dir(project_id: &str) -> Result<PathBuf, String> {
    let home = home_dir_path().ok_or_else(|| "Could not determine home directory".to_string())?;
    Ok(home
        .join(".physpy")
        .join("snapshots")
        .join(sanitize_project_id(project_id)))
}

fn restic_command(restic: &Path, repo_dir: &Path) -> Command {
    let mut cmd = Command::new(restic);
    cmd.arg("-r").arg(repo_dir);
    cmd.env("RESTIC_PASSWORD", RESTIC_LOCAL_PASSWORD);
    cmd.env("RESTIC_PROGRESS_FPS", "0");
    cmd
}

fn ensure_repo_initialized(restic: &Path, repo_dir: &Path) -> Result<(), String> {
    if repo_dir.join("config").is_file() {
        return Ok(());
    }
    std::fs::create_dir_all(repo_dir)
        .map_err(|e| format!("Failed to create snapshot repo directory: {e}"))?;

    let output = restic_command(restic, repo_dir)
        .arg("init")
        .output()
        .map_err(|e| format!("Failed to run restic init: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if !repo_dir.join("config").is_file() {
            return Err(format!("restic init failed: {}", stderr.trim()));
        }
    }
    Ok(())
}

fn parse_backup_summary(stdout: &str, note: &str) -> Result<CreateSnapshotResult, String> {
    for line in stdout.lines().rev() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(parsed) = serde_json::from_str::<ResticBackupSummaryLine>(trimmed) {
            if parsed.message_type.as_deref() == Some("summary") {
                let snapshot_id = parsed
                    .snapshot_id
                    .ok_or_else(|| "restic backup summary missing snapshot_id".to_string())?;
                let short_id: String = snapshot_id.chars().take(8).collect();
                return Ok(CreateSnapshotResult {
                    snapshot_id,
                    short_id,
                    note: note.to_string(),
                    files_new: parsed.files_new.unwrap_or(0),
                    files_changed: parsed.files_changed.unwrap_or(0),
                    files_unmodified: parsed.files_unmodified.unwrap_or(0),
                    total_files_processed: parsed.total_files_processed.unwrap_or(0),
                    total_bytes_processed: parsed.total_bytes_processed.unwrap_or(0),
                });
            }
        }
    }
    Err("Failed to parse restic backup summary output".to_string())
}

fn parse_snapshots_list(stdout: &str) -> Result<Vec<SnapshotInfo>, String> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() || trimmed == "null" {
        return Ok(Vec::new());
    }
    let raw: Vec<ResticSnapshotRaw> = serde_json::from_str(trimmed)
        .map_err(|e| format!("Failed to parse restic snapshots JSON: {e}"))?;

    let mut list: Vec<SnapshotInfo> = raw
        .into_iter()
        .map(|s| {
            let note = s.tags.join(", ");
            SnapshotInfo {
                id: s.id,
                short_id: s.short_id,
                time: s.time,
                note,
                tags: s.tags,
                paths: s.paths,
                total_files: s.summary.as_ref().and_then(|sum| sum.total_files_processed),
                total_bytes: s.summary.as_ref().and_then(|sum| sum.total_bytes_processed),
            }
        })
        .collect();

    list.sort_by(|a, b| b.time.cmp(&a.time));
    Ok(list)
}

fn parse_restore_summary(stdout: &str, snapshot_id: &str, target: &str) -> RestoreSnapshotResult {
    for line in stdout.lines().rev() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(parsed) = serde_json::from_str::<ResticRestoreSummaryLine>(trimmed) {
            if parsed.message_type.as_deref() == Some("summary") {
                return RestoreSnapshotResult {
                    snapshot_id: snapshot_id.to_string(),
                    target: target.to_string(),
                    files_restored: parsed.files_restored.unwrap_or(0),
                    total_bytes: parsed.total_bytes.unwrap_or(0),
                };
            }
        }
    }
    RestoreSnapshotResult {
        snapshot_id: snapshot_id.to_string(),
        target: target.to_string(),
        files_restored: 0,
        total_bytes: 0,
    }
}

fn normalize_snapshot_path(p: &Path) -> String {
    let resolved = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = resolved.to_string_lossy().to_string();
    #[cfg(windows)]
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }
    s
}

pub fn create_snapshot_in_repo(
    restic: &Path,
    repo_dir: &Path,
    paths: Vec<String>,
    note: Option<String>,
) -> Result<CreateSnapshotResult, String> {
    let valid_paths: Vec<String> = paths
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty() && Path::new(p).exists())
        .map(|p| normalize_snapshot_path(Path::new(&p)))
        .collect();

    if valid_paths.is_empty() {
        return Err("No existing workspace paths provided for snapshot.".to_string());
    }

    ensure_repo_initialized(restic, repo_dir)?;

    let files_from_path = std::env::temp_dir().join(format!(
        "physpy_restic_files_{}_{}.txt",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));

    let files_from_content = valid_paths.join("\n") + "\n";
    std::fs::write(&files_from_path, files_from_content)
        .map_err(|e| format!("Failed to write temporary files-from list: {e}"))?;

    let trimmed_note = note.unwrap_or_default().trim().to_string();

    let mut cmd = restic_command(restic, repo_dir);
    cmd.arg("backup")
        .arg("--files-from")
        .arg(&files_from_path)
        .arg("--json");

    for pattern in DEFAULT_EXCLUDES {
        cmd.arg("--exclude").arg(pattern);
    }

    if !trimmed_note.is_empty() {
        cmd.arg("--tag").arg(&trimmed_note);
    }

    let output = cmd.output();
    let _ = std::fs::remove_file(&files_from_path);

    let output = output.map_err(|e| format!("Failed to run restic backup: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let detail = if stderr.trim().is_empty() {
            stdout.trim()
        } else {
            stderr.trim()
        };
        return Err(format!("restic backup failed: {detail}"));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_backup_summary(&stdout, &trimmed_note)
}

pub fn list_snapshots_in_repo(restic: &Path, repo_dir: &Path) -> Result<Vec<SnapshotInfo>, String> {
    if !repo_dir.join("config").is_file() {
        return Ok(Vec::new());
    }
    let output = restic_command(restic, repo_dir)
        .arg("snapshots")
        .arg("--json")
        .output()
        .map_err(|e| format!("Failed to run restic snapshots: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("restic snapshots failed: {}", stderr.trim()));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_snapshots_list(&stdout)
}

pub fn restore_snapshot_in_repo(
    restic: &Path,
    repo_dir: &Path,
    snapshot_id: &str,
    target: Option<String>,
    include_paths: Option<Vec<String>>,
) -> Result<RestoreSnapshotResult, String> {
    let trimmed_id = snapshot_id.trim();
    if trimmed_id.is_empty() {
        return Err("Snapshot ID cannot be empty.".to_string());
    }
    if !repo_dir.join("config").is_file() {
        return Err("Snapshot repository does not exist.".to_string());
    }

    let target_dir = target
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "/".to_string());

    if target_dir != "/" {
        std::fs::create_dir_all(&target_dir)
            .map_err(|e| format!("Failed to create restore target directory: {e}"))?;
    }

    let mut cmd = restic_command(restic, repo_dir);
    cmd.arg("restore")
        .arg(trimmed_id)
        .arg("--target")
        .arg(&target_dir)
        .arg("--json");

    if let Some(includes) = include_paths {
        for p in includes {
            let trimmed = p.trim();
            if !trimmed.is_empty() {
                cmd.arg("--include").arg(trimmed);
            }
        }
    }

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to run restic restore: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("restic restore failed: {}", stderr.trim()));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_restore_summary(&stdout, trimmed_id, &target_dir))
}

pub fn delete_snapshot_in_repo(
    restic: &Path,
    repo_dir: &Path,
    snapshot_id: &str,
) -> Result<(), String> {
    let trimmed_id = snapshot_id.trim();
    if trimmed_id.is_empty() {
        return Err("Snapshot ID cannot be empty.".to_string());
    }
    if !repo_dir.join("config").is_file() {
        return Err("Snapshot repository does not exist.".to_string());
    }

    let output = restic_command(restic, repo_dir)
        .arg("forget")
        .arg(trimmed_id)
        .arg("--prune")
        .output()
        .map_err(|e| format!("Failed to run restic forget: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("restic forget failed: {}", stderr.trim()));
    }
    Ok(())
}

#[tauri::command]
pub fn create_snapshot(
    project_id: String,
    paths: Vec<String>,
    note: Option<String>,
) -> Result<CreateSnapshotResult, String> {
    let restic = find_restic_exe()
        .ok_or_else(|| "Could not find bundled or system `restic` executable.".to_string())?;
    let repo_dir = snapshot_repo_dir(&project_id)?;
    create_snapshot_in_repo(&restic, &repo_dir, paths, note)
}

#[tauri::command]
pub fn list_snapshots(project_id: String) -> Result<Vec<SnapshotInfo>, String> {
    let restic = find_restic_exe()
        .ok_or_else(|| "Could not find bundled or system `restic` executable.".to_string())?;
    let repo_dir = snapshot_repo_dir(&project_id)?;
    list_snapshots_in_repo(&restic, &repo_dir)
}

#[tauri::command]
pub fn restore_snapshot(
    project_id: String,
    snapshot_id: String,
    target: Option<String>,
    include_paths: Option<Vec<String>>,
) -> Result<RestoreSnapshotResult, String> {
    let restic = find_restic_exe()
        .ok_or_else(|| "Could not find bundled or system `restic` executable.".to_string())?;
    let repo_dir = snapshot_repo_dir(&project_id)?;
    restore_snapshot_in_repo(&restic, &repo_dir, &snapshot_id, target, include_paths)
}

#[tauri::command]
pub fn delete_snapshot(project_id: String, snapshot_id: String) -> Result<(), String> {
    let restic = find_restic_exe()
        .ok_or_else(|| "Could not find bundled or system `restic` executable.".to_string())?;
    let repo_dir = snapshot_repo_dir(&project_id)?;
    delete_snapshot_in_repo(&restic, &repo_dir, &snapshot_id)
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst)
        .map_err(|e| format!("Failed to create directory {}: {e}", dst.display()))?;
    let entries = std::fs::read_dir(src)
        .map_err(|e| format!("Failed to read directory {}: {e}", src.display()))?;
    for entry in entries.flatten() {
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if src_path.is_file() {
            std::fs::copy(&src_path, &dst_path)
                .map_err(|e| format!("Failed to copy {}: {e}", src_path.display()))?;
        }
    }
    Ok(())
}

fn copy_entry_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_dir() {
        copy_dir_recursive(src, dst)
    } else if src.is_file() {
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create parent dir {}: {e}", parent.display()))?;
        }
        std::fs::copy(src, dst)
            .map_err(|e| format!("Failed to copy {}: {e}", src.display()))?;
        Ok(())
    } else {
        Err(format!("Restored path does not exist: {}", src.display()))
    }
}

fn resolve_restored_subpath(restored_root: &Path, original_path: &str) -> PathBuf {
    let normalized = normalize_snapshot_path(Path::new(original_path));
    let candidates = [normalized.as_str(), original_path.trim()];
    for cand in candidates {
        let trimmed = cand.replace('\\', "/");
        let rel = if let Some(rest) = trimmed.strip_prefix('/') {
            rest.to_string()
        } else if trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':' {
            let drive = &trimmed[0..1];
            let after = trimmed[2..].trim_start_matches('/');
            format!("{drive}/{after}")
        } else {
            trimmed
        };
        let p = restored_root.join(&rel);
        if p.exists() {
            return p;
        }
    }
    restored_root.join(original_path.trim_start_matches('/'))
}

fn remap_path_with_roots(path: &str, mappings: &[(String, String)]) -> Option<String> {
    let norm = path.replace('\\', "/");
    for (old_p, new_p) in mappings {
        let old_norm = old_p.replace('\\', "/").trim_end_matches('/').to_string();
        let new_norm = new_p.replace('\\', "/").trim_end_matches('/').to_string();
        if norm == old_norm {
            return Some(new_norm);
        }
        let prefix = format!("{old_norm}/");
        if let Some(rel) = norm.strip_prefix(&prefix) {
            return Some(format!("{new_norm}/{rel}"));
        }
    }
    None
}

pub fn export_snapshot_archive_in_repo(
    restic: &Path,
    repo_dir: &Path,
    project_id: &str,
    snapshot_id: &str,
    project_name: &str,
    roots: Vec<SnapshotRootInput>,
    tabs: Vec<String>,
    active_tab_path: Option<String>,
) -> Result<ExportedArchiveResult, String> {
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let stage_dir = std::env::temp_dir().join(format!(
        "physpy_snap_export_{}_{}",
        std::process::id(),
        unique
    ));
    let restored_dir = stage_dir.join("restored");
    let bundle_dir = stage_dir.join("bundle");
    let roots_bundle_dir = bundle_dir.join("roots");
    let archive_path = std::env::temp_dir().join(format!(
        "physpy_snap_archive_{}_{}.tar.gz",
        std::process::id(),
        unique
    ));

    let res = (|| -> Result<ExportedArchiveResult, String> {
        restore_snapshot_in_repo(
            restic,
            repo_dir,
            snapshot_id,
            Some(restored_dir.to_string_lossy().to_string()),
            None,
        )?;

        std::fs::create_dir_all(&roots_bundle_dir)
            .map_err(|e| format!("Failed to create bundle dir: {e}"))?;

        let mut manifest_roots = Vec::new();
        for (idx, root) in roots.iter().enumerate() {
            let src = resolve_restored_subpath(&restored_dir, &root.original_path);
            if !src.exists() {
                continue;
            }
            let safe_name = sanitize_project_id(&root.name);
            let bundle_rel = format!("roots/{idx}_{safe_name}");
            let dst = bundle_dir.join(&bundle_rel);
            copy_entry_recursive(&src, &dst)?;
            manifest_roots.push(SnapshotManifestRoot {
                index: idx,
                name: root.name.clone(),
                kind: root.kind.clone(),
                bundle_path: bundle_rel,
                original_path: normalize_snapshot_path(Path::new(&root.original_path)),
            });
        }

        if manifest_roots.is_empty() {
            return Err("No workspace roots found inside snapshot to export.".to_string());
        }

        let normalized_tabs: Vec<String> = tabs
            .into_iter()
            .map(|t| normalize_snapshot_path(Path::new(&t)))
            .collect();
        let normalized_active = active_tab_path
            .map(|t| normalize_snapshot_path(Path::new(&t)));

        let manifest = SnapshotArchiveManifest {
            version: 1,
            project_name: project_name.trim().to_string(),
            project_id: project_id.to_string(),
            snapshot_id: snapshot_id.to_string(),
            roots: manifest_roots.clone(),
            tabs: normalized_tabs,
            active_tab_path: normalized_active,
        };
        let manifest_json = serde_json::to_string_pretty(&manifest)
            .map_err(|e| format!("Failed to serialize snapshot manifest: {e}"))?;
        std::fs::write(bundle_dir.join("physpy-snapshot-manifest.json"), manifest_json)
            .map_err(|e| format!("Failed to write snapshot manifest: {e}"))?;

        let tar_out = Command::new("tar")
            .arg("-czf")
            .arg(&archive_path)
            .arg("-C")
            .arg(&bundle_dir)
            .arg(".")
            .output()
            .map_err(|e| format!("Failed to run tar for snapshot archive: {e}"))?;

        if !tar_out.status.success() {
            let stderr = String::from_utf8_lossy(&tar_out.stderr);
            return Err(format!("Failed to create snapshot archive: {}", stderr.trim()));
        }

        let size_bytes = std::fs::metadata(&archive_path)
            .map_err(|e| format!("Failed to stat snapshot archive: {e}"))?
            .len();

        Ok(ExportedArchiveResult {
            archive_path: archive_path.to_string_lossy().to_string(),
            size_bytes,
            roots_count: manifest_roots.len(),
        })
    })();

    let _ = std::fs::remove_dir_all(&stage_dir);
    res
}

pub fn import_snapshot_archive_to_dir(
    archive_bytes: &[u8],
    target_dir: &Path,
) -> Result<ImportedProjectResult, String> {
    if archive_bytes.is_empty() {
        return Err("Downloaded snapshot archive is empty.".to_string());
    }
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_dir = std::env::temp_dir().join(format!(
        "physpy_snap_import_{}_{}",
        std::process::id(),
        unique
    ));
    let tmp_archive = tmp_dir.join("snapshot.tar.gz");
    let extract_dir = tmp_dir.join("extracted");

    let res = (|| -> Result<ImportedProjectResult, String> {
        std::fs::create_dir_all(&extract_dir)
            .map_err(|e| format!("Failed to create temp extract dir: {e}"))?;
        std::fs::write(&tmp_archive, archive_bytes)
            .map_err(|e| format!("Failed to write temp archive: {e}"))?;

        let tar_out = Command::new("tar")
            .arg("-xzf")
            .arg(&tmp_archive)
            .arg("-C")
            .arg(&extract_dir)
            .output()
            .map_err(|e| format!("Failed to extract snapshot archive: {e}"))?;

        if !tar_out.status.success() {
            let stderr = String::from_utf8_lossy(&tar_out.stderr);
            return Err(format!("Failed to extract snapshot archive: {}", stderr.trim()));
        }

        let manifest_raw =
            std::fs::read_to_string(extract_dir.join("physpy-snapshot-manifest.json"))
                .map_err(|e| format!("Invalid snapshot archive (missing manifest): {e}"))?;
        let manifest: SnapshotArchiveManifest = serde_json::from_str(&manifest_raw)
            .map_err(|e| format!("Invalid snapshot manifest JSON: {e}"))?;

        std::fs::create_dir_all(target_dir)
            .map_err(|e| format!("Failed to create target directory: {e}"))?;

        let mut used_names = std::collections::HashSet::new();
        let mut path_mappings: Vec<(String, String)> = Vec::new();
        let mut new_roots = Vec::new();

        for root in &manifest.roots {
            let src = extract_dir.join(&root.bundle_path);
            if !src.exists() {
                continue;
            }
            let base_name = sanitize_project_id(&root.name);
            let mut dest_name = base_name.clone();
            if used_names.contains(&dest_name) {
                dest_name = format!("{base_name}_{}", root.index);
            }
            used_names.insert(dest_name.clone());

            let dst = target_dir.join(&dest_name);
            copy_entry_recursive(&src, &dst)?;

            let dst_str = dst.to_string_lossy().to_string();
            path_mappings.push((root.original_path.clone(), dst_str.clone()));
            new_roots.push(serde_json::json!({
                "path": dst_str,
                "kind": root.kind,
                "name": root.name,
            }));
        }

        let remapped_tabs: Vec<String> = manifest
            .tabs
            .iter()
            .filter_map(|t| remap_path_with_roots(t, &path_mappings))
            .collect();
        let remapped_active = manifest
            .active_tab_path
            .as_deref()
            .and_then(|t| remap_path_with_roots(t, &path_mappings));

        let proj_name = if manifest.project_name.trim().is_empty() {
            "Imported Project".to_string()
        } else {
            manifest.project_name.trim().to_string()
        };
        let proj_file_name = format!("{}.physpy-proj", sanitize_project_id(&proj_name));
        let proj_file_path = target_dir.join(proj_file_name);

        let mut proj_json = serde_json::json!({
            "version": 1,
            "name": proj_name,
            "roots": new_roots,
            "tabs": remapped_tabs,
        });
        if let Some(active) = remapped_active {
            proj_json["activeTabPath"] = serde_json::Value::String(active);
        }

        let proj_serialized = serde_json::to_string_pretty(&proj_json)
            .map_err(|e| format!("Failed to serialize .physpy-proj: {e}"))?;
        std::fs::write(&proj_file_path, format!("{proj_serialized}\n"))
            .map_err(|e| format!("Failed to write .physpy-proj: {e}"))?;

        Ok(ImportedProjectResult {
            project_file_path: proj_file_path.to_string_lossy().to_string(),
            target_dir: target_dir.to_string_lossy().to_string(),
            project_name: proj_name,
            roots_count: new_roots.len(),
        })
    })();

    let _ = std::fs::remove_dir_all(&tmp_dir);
    res
}

#[tauri::command]
pub fn export_snapshot_archive(
    project_id: String,
    snapshot_id: String,
    project_name: String,
    roots: Vec<SnapshotRootInput>,
    tabs: Vec<String>,
    active_tab_path: Option<String>,
) -> Result<ExportedArchiveResult, String> {
    let restic = find_restic_exe()
        .ok_or_else(|| "Could not find bundled or system `restic` executable.".to_string())?;
    let repo_dir = snapshot_repo_dir(&project_id)?;
    export_snapshot_archive_in_repo(
        &restic,
        &repo_dir,
        &project_id,
        &snapshot_id,
        &project_name,
        roots,
        tabs,
        active_tab_path,
    )
}

#[tauri::command]
pub fn remove_temp_snapshot_archive(archive_path: String) -> Result<(), String> {
    let p = Path::new(&archive_path);
    let tmp = std::env::temp_dir();
    if p.starts_with(&tmp) && p.is_file() {
        let _ = std::fs::remove_file(p);
    }
    Ok(())
}

#[tauri::command]
pub fn import_snapshot_archive(
    archive_bytes: Vec<u8>,
    target_dir: String,
) -> Result<ImportedProjectResult, String> {
    import_snapshot_archive_to_dir(&archive_bytes, Path::new(&target_dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_project_id() {
        assert_eq!(sanitize_project_id("my-project_1"), "my-project_1");
        assert_eq!(sanitize_project_id("  /Users/kamil/proj  "), "_Users_kamil_proj");
        assert_eq!(sanitize_project_id(""), "default-workspace");
        assert_eq!(sanitize_project_id("..."), "default-workspace");
    }

    #[test]
    fn test_parse_backup_summary() {
        let ndjson = r#"{"message_type":"status","percent_done":1}
{"message_type":"summary","files_new":3,"files_changed":1,"files_unmodified":2,"total_files_processed":6,"total_bytes_processed":1024,"snapshot_id":"ea8bc584efce7735a893387128883c49696e71e2125fa7c06a8addc56fcecf93"}
"#;
        let res = parse_backup_summary(ndjson, "Before review").unwrap();
        assert_eq!(res.short_id, "ea8bc584");
        assert_eq!(res.note, "Before review");
        assert_eq!(res.files_new, 3);
        assert_eq!(res.files_changed, 1);
        assert_eq!(res.total_files_processed, 6);
        assert_eq!(res.total_bytes_processed, 1024);
    }

    #[test]
    fn test_parse_snapshots_list_sorted_newest_first() {
        let json = r#"[
          {"id":"1111aaaa","short_id":"1111aaaa","time":"2026-12-01T10:00:00Z","tags":["first"],"paths":["/a"]},
          {"id":"2222bbbb","short_id":"2222bbbb","time":"2026-12-02T10:00:00Z","tags":["second"],"paths":["/a","/b"]}
        ]"#;
        let list = parse_snapshots_list(json).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].short_id, "2222bbbb");
        assert_eq!(list[0].note, "second");
        assert_eq!(list[1].short_id, "1111aaaa");
    }

    #[test]
    fn test_restic_multi_folder_snapshot_roundtrip() {
        let Some(restic) = find_restic_exe() else {
            // Skip integration test if restic binary isn't present in this environment
            return;
        };

        let tmp = std::env::temp_dir().join(format!("physpy_restic_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let repo_dir = tmp.join("repo");
        let dir_a = tmp.join("folder_a");
        let dir_b = tmp.join("folder_b");
        let standalone = tmp.join("standalone.py");
        let venv_dir = dir_a.join(".venv");
        let node_mod = dir_b.join("node_modules");
        let pycache = dir_a.join("__pycache__");

        std::fs::create_dir_all(&venv_dir).unwrap();
        std::fs::create_dir_all(&node_mod).unwrap();
        std::fs::create_dir_all(&pycache).unwrap();

        let file_a = dir_a.join("main.py");
        let file_b = dir_b.join("notes.tex");
        let synctex = dir_b.join("notes.synctex.gz");
        std::fs::write(&file_a, "v1_alpha").unwrap();
        std::fs::write(&file_b, "v1_beta").unwrap();
        std::fs::write(&standalone, "v1_standalone").unwrap();
        std::fs::write(venv_dir.join("ignored.txt"), "ignore").unwrap();
        std::fs::write(node_mod.join("ignored.js"), "ignore").unwrap();
        std::fs::write(pycache.join("ignored.pyc"), "ignore").unwrap();
        std::fs::write(&synctex, "ignore").unwrap();

        // Empty repo lists 0 snapshots
        assert!(list_snapshots_in_repo(&restic, &repo_dir).unwrap().is_empty());

        // Create multi-folder + standalone file snapshot
        let created = create_snapshot_in_repo(
            &restic,
            &repo_dir,
            vec![
                dir_a.to_string_lossy().to_string(),
                dir_b.to_string_lossy().to_string(),
                standalone.to_string_lossy().to_string(),
            ],
            Some("Przed oddaniem do promotora".to_string()),
        )
        .unwrap();

        assert_eq!(created.note, "Przed oddaniem do promotora");
        assert!(!dir_a.join(".git").exists());
        assert!(!dir_b.join(".git").exists());

        let listed = list_snapshots_in_repo(&restic, &repo_dir).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, created.snapshot_id);
        assert_eq!(listed[0].note, "Przed oddaniem do promotora");

        // Modify working files
        std::fs::write(&file_a, "v2_modified").unwrap();
        std::fs::write(&file_b, "v2_modified").unwrap();
        std::fs::write(&standalone, "v2_modified").unwrap();

        // Restore full snapshot in place
        restore_snapshot_in_repo(&restic, &repo_dir, &created.snapshot_id, None, None).unwrap();

        assert_eq!(std::fs::read_to_string(&file_a).unwrap(), "v1_alpha");
        assert_eq!(std::fs::read_to_string(&file_b).unwrap(), "v1_beta");
        assert_eq!(std::fs::read_to_string(&standalone).unwrap(), "v1_standalone");

        // Delete snapshot
        delete_snapshot_in_repo(&restic, &repo_dir, &created.snapshot_id).unwrap();
        assert!(list_snapshots_in_repo(&restic, &repo_dir).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_export_and_import_snapshot_archive_roundtrip() {
        let Some(restic) = find_restic_exe() else {
            return;
        };

        let tmp = std::env::temp_dir().join(format!("physpy_archive_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let repo_dir = tmp.join("repo");
        let dir_a = tmp.join("src_a");
        let dir_b = tmp.join("src_b");
        let import_target = tmp.join("imported_here");

        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();
        let file_a = dir_a.join("lab.ppy");
        let file_b = dir_b.join("data.csv");
        std::fs::write(&file_a, "x = 42").unwrap();
        std::fs::write(&file_b, "a,b\n1,2\n").unwrap();

        let created = create_snapshot_in_repo(
            &restic,
            &repo_dir,
            vec![
                dir_a.to_string_lossy().to_string(),
                dir_b.to_string_lossy().to_string(),
            ],
            Some("Cloud test".to_string()),
        )
        .unwrap();

        let exported = export_snapshot_archive_in_repo(
            &restic,
            &repo_dir,
            "proj-1",
            &created.snapshot_id,
            "My Physics Project",
            vec![
                SnapshotRootInput {
                    name: "src_a".to_string(),
                    kind: "folder".to_string(),
                    original_path: dir_a.to_string_lossy().to_string(),
                },
                SnapshotRootInput {
                    name: "src_b".to_string(),
                    kind: "folder".to_string(),
                    original_path: dir_b.to_string_lossy().to_string(),
                },
            ],
            vec![file_a.to_string_lossy().to_string()],
            Some(file_a.to_string_lossy().to_string()),
        )
        .unwrap();

        assert!(exported.size_bytes > 0);
        assert_eq!(exported.roots_count, 2);

        let bytes = std::fs::read(&exported.archive_path).unwrap();
        let _ = std::fs::remove_file(&exported.archive_path);

        let imported = import_snapshot_archive_to_dir(&bytes, &import_target).unwrap();
        assert_eq!(imported.roots_count, 2);
        assert!(Path::new(&imported.project_file_path).is_file());
        assert_eq!(
            std::fs::read_to_string(import_target.join("src_a/lab.ppy")).unwrap(),
            "x = 42"
        );
        assert_eq!(
            std::fs::read_to_string(import_target.join("src_b/data.csv")).unwrap(),
            "a,b\n1,2\n"
        );

        let proj_raw = std::fs::read_to_string(&imported.project_file_path).unwrap();
        let proj_json: serde_json::Value = serde_json::from_str(&proj_raw).unwrap();
        let active_tab = proj_json["activeTabPath"].as_str().unwrap();
        assert!(active_tab.ends_with("src_a/lab.ppy"));
        assert!(active_tab.contains("imported_here"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
