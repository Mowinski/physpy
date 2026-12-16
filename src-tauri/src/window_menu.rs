use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder};
use tauri::{Emitter, Manager};

use crate::config::home_dir_path;

static RECENT_SUBMENU: OnceLock<Mutex<Option<Submenu<tauri::Wry>>>> = OnceLock::new();
static RECENT_FOLDERS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
static RECENT_PROJECTS_SUBMENU: OnceLock<Mutex<Option<Submenu<tauri::Wry>>>> = OnceLock::new();
static RECENT_PROJECTS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

pub(crate) fn recent_submenu_mutex() -> &'static Mutex<Option<Submenu<tauri::Wry>>> {
    RECENT_SUBMENU.get_or_init(|| Mutex::new(None))
}

pub(crate) fn recent_folders_mutex() -> &'static Mutex<Vec<String>> {
    RECENT_FOLDERS.get_or_init(|| Mutex::new(Vec::new()))
}

pub(crate) fn recent_projects_submenu_mutex() -> &'static Mutex<Option<Submenu<tauri::Wry>>> {
    RECENT_PROJECTS_SUBMENU.get_or_init(|| Mutex::new(None))
}

pub(crate) fn recent_projects_mutex() -> &'static Mutex<Vec<String>> {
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

pub(crate) fn rebuild_recent_submenu(app: &tauri::AppHandle, folders: &[String]) -> Result<(), String> {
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

pub(crate) fn rebuild_recent_projects_submenu(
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
pub(crate) fn set_recent_folders(app: tauri::AppHandle, folders: Vec<String>) -> Result<(), String> {
    rebuild_recent_submenu(&app, &folders)
}

#[tauri::command]
pub(crate) fn set_recent_projects(app: tauri::AppHandle, projects: Vec<String>) -> Result<(), String> {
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

pub(crate) fn restore_main_window_state(app: &tauri::AppHandle) {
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

pub(crate) fn capture_and_save_window_state(window: &tauri::Window, force_flush: bool) {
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

#[tauri::command]
pub(crate) fn open_external_url(url: String) -> Result<(), String> {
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


pub(crate) fn build_app_menu(app: &tauri::App) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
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
            let new_project_item = MenuItemBuilder::with_id("menu_new_project", "New Project…")
                .build(app)?;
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
                .item(&new_project_item)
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
            let latex_spellcheck_item =
                MenuItemBuilder::with_id("menu_latex_toggle_spellcheck", "LaTeX: Toggle Spellcheck")
                    .build(app)?;
            let latex_proofread_item = MenuItemBuilder::with_id(
                "menu_latex_proofread",
                "LaTeX: Proofread Spelling & Style (AI)",
            )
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
                .separator()
                .item(&latex_spellcheck_item)
                .item(&latex_proofread_item)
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
            let latex_wrap_item =
                MenuItemBuilder::with_id("menu_latex_toggle_wrap", "LaTeX: Toggle Word Wrap")
                    .build(app)?;
            let latex_jump_pdf_item = MenuItemBuilder::with_id(
                "menu_latex_jump_to_pdf",
                "LaTeX: Jump to PDF (SyncTeX)",
            )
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
                .separator()
                .item(&latex_wrap_item)
                .item(&latex_jump_pdf_item)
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
            let latex_clean_item = MenuItemBuilder::with_id(
                "menu_latex_clean",
                "Clean LaTeX Auxiliary Files",
            )
            .build(app)?;

            let run_submenu = SubmenuBuilder::new(app, "Run")
                .item(&run_cell_item)
                .item(&run_all_item)
                .item(&debug_cell_item)
                .separator()
                .item(&reset_session_item)
                .separator()
                .item(&latex_clean_item)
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
            Ok(menu)
}

pub(crate) fn handle_menu_event(app: &tauri::AppHandle, event: tauri::menu::MenuEvent) {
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
}
