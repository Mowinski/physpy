//! Backend: file IO and running the Python transpiler (`python -m physpy`).
//!
//! Configuration (environment variables):
//! - `PHYSPY_PYTHON` - Python interpreter (default: `python3`, `python` on Windows)
//! - `PHYSPY_PATH`   - directory containing the `physpy` package
//!                     (default: bundled resource, falling back to `../transpiler/src` in dev)

mod ai_local;
mod config;
mod fs_commands;
mod latex_builder;
mod logger;
mod python_worker;
mod snapshots;
mod venv_manager;
mod window_menu;

pub use ai_local::{
    AiAssistResult, AiChatContextFileDto, AiChatMessageDto, AiChatResult, GeminiModelInfo,
    LocalSttResult, LocalSttStatus,
};
pub use config::{AppConfig, ConfigScopeData};
pub use fs_commands::DirEntryItem;
pub use latex_builder::LatexBuildResult;
pub use python_worker::{
    CellOutput, CompletionItemDto, DebugEvent, PlotAxesMeta, PlotMeta, PlotReplResult,
    PlotSeriesMeta, RunOutput, SignatureHelpDto, SignatureParamDto, TableColumn, TableOutput,
    TableRow,
};
pub use snapshots::{
    CreateSnapshotResult, ExportedArchiveResult, ImportedProjectResult, RestoreSnapshotResult,
    SnapshotInfo, SnapshotRootInput,
};
pub use venv_manager::{
    InstallResult, ManagedPythonProgress, ManagedPythonStatus, PythonInterpreterInfo,
    PythonListResponse,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            logger::init_logger();
            logger::info("app", "Tauri setup starting");
            python_worker::init_transpiler_path(app);
            let menu = window_menu::build_app_menu(app)?;
            app.set_menu(menu)?;
            window_menu::restore_main_window_state(app.handle());
            logger::debug("app", "Tauri setup completed");
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                window_menu::capture_and_save_window_state(window, false);
            }
            tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed => {
                logger::info("app", "Main window closing");
                window_menu::capture_and_save_window_state(window, true);
            }
            _ => {}
        })
        .on_menu_event(|app, event| {
            window_menu::handle_menu_event(app, event);
        })
        .invoke_handler(tauri::generate_handler![
            window_menu::open_external_url,
            window_menu::set_recent_folders,
            window_menu::set_recent_projects,
            python_worker::format_cells,
            python_worker::run_cell,
            python_worker::debug_start_cell,
            python_worker::debug_action,
            python_worker::reset_session,
            python_worker::set_constant_overrides,
            python_worker::complete_python,
            python_worker::signature_python,
            python_worker::inspect_variable,
            python_worker::eval_plot_code,
            python_worker::reset_plot,
            python_worker::check_plot_available,
            python_worker::run_code,
            python_worker::transpile,
            ai_local::ai_assist,
            ai_local::ai_chat,
            ai_local::list_ai_models,
            ai_local::check_local_stt_status,
            ai_local::install_local_stt,
            ai_local::transcribe_audio_local,
            fs_commands::read_file,
            fs_commands::read_binary_file,
            fs_commands::write_file,
            fs_commands::write_binary_file,
            fs_commands::create_dir,
            fs_commands::rename_path,
            fs_commands::delete_path,
            fs_commands::copy_path,
            fs_commands::move_path,
            fs_commands::reveal_in_folder,
            config::load_config,
            config::read_config_scope,
            config::save_config_scope,
            fs_commands::pick_file_with_hidden,
            fs_commands::pick_folder_with_hidden,
            fs_commands::initial_root_dir,
            fs_commands::list_dir,
            venv_manager::list_python_interpreters,
            venv_manager::set_python_interpreter,
            venv_manager::get_file_interpreter,
            venv_manager::set_file_interpreter,
            venv_manager::check_managed_python_status,
            venv_manager::setup_managed_python,
            venv_manager::create_venv,
            venv_manager::install_requirements,
            venv_manager::resolve_venv,
            fs_commands::compute_relative_path,
            latex_builder::build_latex,
            latex_builder::clean_latex,
            latex_builder::synctex_inverse_search,
            latex_builder::synctex_forward_search,
            logger::log_message,
            logger::get_log_file_path,
            logger::get_log_level,
            snapshots::create_snapshot,
            snapshots::list_snapshots,
            snapshots::restore_snapshot,
            snapshots::delete_snapshot,
            snapshots::export_snapshot_archive,
            snapshots::remove_temp_snapshot_archive,
            snapshots::import_snapshot_archive
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};

    use crate::ai_local::*;
    use crate::config::*;
    use crate::fs_commands::*;
    use crate::latex_builder::*;
    use crate::venv_manager::*;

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
            keybindings: HashMap::new(),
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
        assert!(
            MANAGED_BASE_PACKAGES.iter().any(|p| p.starts_with("sympy")),
            "MANAGED_BASE_PACKAGES should include sympy"
        );
        assert!(
            MANAGED_BASE_PACKAGES.iter().any(|p| p.starts_with("lark")),
            "MANAGED_BASE_PACKAGES should include lark"
        );
        let sig = managed_ready_signature();
        assert!(sig.contains("sympy") && sig.contains("lark"));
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

    #[test]
    fn test_logger_level_filtering_and_file_output() {
        use crate::logger::tests_helper::make_test_logger;
        use crate::logger::LogLevel;

        let tmp = std::env::temp_dir().join(format!("physpy_log_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let prod_log = tmp.join("prod.log");

        // Production level: Info and above (Error, Warning, Info), Debug ignored
        let prod_logger = make_test_logger(prod_log.clone(), LogLevel::Info, 1024 * 1024);
        prod_logger.write(LogLevel::Debug, "test", "debug hidden", None).unwrap();
        prod_logger.write(LogLevel::Info, "test", "info visible", None).unwrap();
        prod_logger.write(LogLevel::Warning, "test", "warn visible", None).unwrap();
        prod_logger.write(LogLevel::Error, "test", "err visible", Some("details")).unwrap();

        let prod_contents = std::fs::read_to_string(&prod_log).unwrap();
        assert!(!prod_contents.contains("debug hidden"));
        assert!(prod_contents.contains("[INFO ] [test] info visible"));
        assert!(prod_contents.contains("[WARN ] [test] warn visible"));
        assert!(prod_contents.contains("[ERROR] [test] err visible | details"));

        // Local/dev level: Debug and above (all 4 levels)
        let dev_log = tmp.join("dev.log");
        let dev_logger = make_test_logger(dev_log.clone(), LogLevel::Debug, 1024 * 1024);
        dev_logger.write(LogLevel::Debug, "test", "debug visible", None).unwrap();
        dev_logger.write(LogLevel::Info, "test", "info visible", None).unwrap();

        let dev_contents = std::fs::read_to_string(&dev_log).unwrap();
        assert!(dev_contents.contains("[DEBUG] [test] debug visible"));
        assert!(dev_contents.contains("[INFO ] [test] info visible"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_logger_rotation_and_timestamp() {
        use crate::logger::tests_helper::make_test_logger;
        use crate::logger::{format_utc_timestamp, LogLevel};
        use std::time::UNIX_EPOCH;

        assert_eq!(format_utc_timestamp(UNIX_EPOCH), "1970-01-01T00:00:00.000Z");

        let tmp = std::env::temp_dir().join(format!("physpy_log_rot_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let log_path = tmp.join("rot.log");
        let rotated_path = tmp.join("rot.log.1");

        // Tiny max_bytes to force rotation on second write
        let logger = make_test_logger(log_path.clone(), LogLevel::Debug, 40);
        logger.write(LogLevel::Info, "rot", "first line that exceeds forty bytes", None).unwrap();
        logger.write(LogLevel::Info, "rot", "second line after rotation", None).unwrap();

        assert!(rotated_path.exists(), "rotated backup file should exist");
        let current = std::fs::read_to_string(&log_path).unwrap();
        assert!(current.contains("second line after rotation"));
        assert!(!current.contains("first line"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
