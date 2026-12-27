use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

use crate::config::resolve_hierarchical_config;
use crate::python_worker::{blocking, physpy};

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

#[tauri::command]
pub(crate) async fn ai_assist(
    prompt: String,
    cell_source: String,
    context_before: String,
    exports: HashMap<String, String>,
    workspace_dir: Option<String>,
    extra_system_prompt: Option<String>,
) -> Result<AiAssistResult, String> {
    blocking(move || {
        let cfg = resolve_hierarchical_config(workspace_dir);
        let effective_system_prompt = extra_system_prompt
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| cfg.ai_system_prompt.clone());
        let payload = serde_json::json!({
            "provider": cfg.ai_provider,
            "model": cfg.ai_model,
            "api_key": cfg.ai_api_key,
            "custom_system_prompt": effective_system_prompt,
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
pub(crate) async fn ai_chat(
    messages: Vec<AiChatMessageDto>,
    notebook_source: String,
    exports: HashMap<String, String>,
    context_files: Option<Vec<AiChatContextFileDto>>,
    workspace_dir: Option<String>,
    extra_system_prompt: Option<String>,
) -> Result<AiChatResult, String> {
    blocking(move || {
        let cfg = resolve_hierarchical_config(workspace_dir);
        let effective_system_prompt = extra_system_prompt
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| cfg.ai_system_prompt.clone());
        let payload = serde_json::json!({
            "action": "chat",
            "provider": cfg.ai_provider,
            "model": cfg.ai_model,
            "api_key": cfg.ai_api_key,
            "custom_system_prompt": effective_system_prompt,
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
pub(crate) async fn list_ai_models(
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

pub(crate) fn build_whisper_prompt_hint(dictionary_terms: &[String]) -> String {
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

pub(crate) fn extension_for_mime(mime_type: &str) -> &'static str {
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

pub(crate) fn find_whisper_model_path(explicit: Option<&str>) -> Option<PathBuf> {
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

pub(crate) fn find_executable_in_path(candidates: &[&str]) -> Option<String> {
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
pub(crate) fn check_local_stt_status(whisper_model_path: Option<String>) -> LocalSttStatus {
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
pub(crate) async fn install_local_stt(model_size: Option<String>) -> Result<LocalSttStatus, String> {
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
pub(crate) fn transcribe_audio_local(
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

