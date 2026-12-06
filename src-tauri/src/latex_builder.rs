use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::python_worker::blocking;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LatexBuildResult {
    pub success: bool,
    pub code: Option<i32>,
    pub log: String,
    pub pdf_path: Option<String>,
    pub resolved_target: String,
}

pub(crate) fn resolve_latex_binary(engine: &str) -> PathBuf {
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
pub(crate) struct LatexCleanResult {
    removed: Vec<String>,
    resolved_target: String,
}

pub(crate) fn resolve_latex_target(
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

pub(crate) fn has_save_error_files(work_dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(work_dir) else {
        return false;
    };
    entries
        .flatten()
        .any(|e| e.file_name().to_string_lossy().ends_with("-SAVE-ERROR"))
}

pub(crate) fn resolve_latex_jobname(output_name: Option<&str>) -> Option<String> {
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
pub(crate) fn clean_latex_aux_files(work_dir: &Path, target_file: &Path, output_name: Option<&str>) -> Vec<String> {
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

pub(crate) fn should_retry_latexmk_after_clean(work_dir: &Path, stdout: &str, stderr: &str) -> bool {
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

pub(crate) fn build_latex_command(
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
pub(crate) async fn clean_latex(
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
pub(crate) async fn build_latex(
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

        crate::logger::info(
            "latex",
            &format!("Building LaTeX ({chosen_engine}): {}", resolved.display()),
        );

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
            let msg = format!(
                "Failed to run '{chosen_engine}' ({}): {e}. Make sure MacTeX / TeX Live is installed.",
                bin_path.display()
            );
            crate::logger::error("latex", &msg);
            msg
        })?;

        let mut auto_cleaned_note = String::new();
        if chosen_engine == "latexmk" && !output.status.success() {
            let stdout_initial = String::from_utf8_lossy(&output.stdout);
            let stderr_initial = String::from_utf8_lossy(&output.stderr);
            if should_retry_latexmk_after_clean(&work_dir, &stdout_initial, &stderr_initial) {
                crate::logger::warn("latex", "Detected stale latexmk aux files; cleaning and retrying");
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
pub(crate) struct SynctexInverseResult {
    pub(crate) tex_file: String,
    pub(crate) line: u32,
    pub(crate) column: i32,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SynctexForwardResult {
    pub(crate) page: u32,
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) h: f64,
    pub(crate) v: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
}

pub(crate) fn normalize_lexical_path(path: &Path) -> PathBuf {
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

pub(crate) fn normalize_synctex_input_path(raw: &str, work_dir: &Path) -> String {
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

pub(crate) fn parse_synctex_edit_output(stdout: &str, work_dir: &Path) -> Option<SynctexInverseResult> {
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

pub(crate) fn parse_synctex_view_output(stdout: &str) -> Option<SynctexForwardResult> {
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

pub(crate) fn has_synctex_file_for_pdf(pdf_path: &Path) -> bool {
    let synctex_gz = pdf_path.with_extension("synctex.gz");
    let synctex_plain = pdf_path.with_extension("synctex");
    synctex_gz.is_file() || synctex_plain.is_file()
}

pub(crate) fn synctex_augmented_path() -> String {
    let current_path_env = std::env::var("PATH").unwrap_or_default();
    format!("/opt/homebrew/bin:/usr/local/bin:/Library/TeX/texbin:{current_path_env}")
}

pub(crate) fn resolve_synctex_pdf_path(pdf_path: &str, base_dir: Option<&str>) -> PathBuf {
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
pub(crate) async fn synctex_inverse_search(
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
pub(crate) async fn synctex_forward_search(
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

