use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::python_worker::set_active_constants;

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
    #[serde(default)]
    pub keybindings: HashMap<String, String>,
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

pub(crate) fn home_dir_path() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
}

pub(crate) fn expand_config_path(raw: &str, base_dir: Option<&Path>) -> String {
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

pub(crate) fn strip_yaml_inline_comment(val: &str) -> &str {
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

pub(crate) fn unquote_yaml_scalar(raw: &str) -> String {
    let s = strip_yaml_inline_comment(raw).trim();
    if s.len() >= 2 {
        if (s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')) {
            let inner = &s[1..s.len() - 1];
            return inner.replace("\\\"", "\"").replace("''", "'");
        }
    }
    s.to_string()
}

pub(crate) fn parse_yaml_bool(val: &str) -> Option<bool> {
    match val.trim().to_ascii_lowercase().as_str() {
        "true" | "yes" | "on" | "1" => Some(true),
        "false" | "no" | "off" | "0" => Some(false),
        _ => None,
    }
}

pub(crate) fn apply_yaml_config_str(yaml_src: &str, base_dir: Option<&Path>, cfg: &mut AppConfig) {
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
            _ if full_key.starts_with("keybindings.") => {
                let action_id = &full_key["keybindings.".len()..];
                if !action_id.is_empty() {
                    let val = if scalar.is_empty() {
                        "none".to_string()
                    } else {
                        scalar
                    };
                    cfg.keybindings.insert(action_id.to_string(), val);
                }
            }
            _ => {}
        }
    }
}

pub(crate) fn resolve_hierarchical_config(workspace_dir: Option<String>) -> AppConfig {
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
        keybindings: HashMap::new(),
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
pub(crate) fn load_config(workspace_dir: Option<String>) -> Result<AppConfig, String> {
    crate::logger::debug(
        "config",
        &format!(
            "Loading config (workspace={})",
            workspace_dir.as_deref().unwrap_or("<none>")
        ),
    );
    let cfg = resolve_hierarchical_config(workspace_dir);
    set_active_constants(cfg.constants.clone());
    Ok(cfg)
}

pub(crate) fn format_config_yaml_template(scope_title: &str, cfg: &AppConfig) -> String {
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
    if !cfg.keybindings.is_empty() {
        out.push_str("\n# 9. Keybindings Overrides\nkeybindings:\n");
        let mut keys: Vec<&String> = cfg.keybindings.keys().collect();
        keys.sort();
        for k in keys {
            if let Some(v) = cfg.keybindings.get(k) {
                let escaped_val = v.replace('\\', "\\\\").replace('"', "\\\"");
                out.push_str(&format!("  {k}: \"{escaped_val}\"\n"));
            }
        }
    }
    out
}

#[tauri::command]
pub(crate) fn read_config_scope(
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
            keybindings: HashMap::new(),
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
pub(crate) fn save_config_scope(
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

