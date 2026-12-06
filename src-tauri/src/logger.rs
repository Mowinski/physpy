use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::config::home_dir_path;

const MAX_LOG_FILE_BYTES: u64 = 5 * 1024 * 1024; // 5 MiB

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Error = 1,
    Warning = 2,
    Info = 3,
    Debug = 4,
}

impl LogLevel {
    pub fn from_str_loose(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "error" | "err" => Some(Self::Error),
            "warning" | "warn" => Some(Self::Warning),
            "info" => Some(Self::Info),
            "debug" | "dbg" => Some(Self::Debug),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Error => "ERROR",
            Self::Warning => "WARN ",
            Self::Info => "INFO ",
            Self::Debug => "DEBUG",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Warning => "warning",
            Self::Info => "info",
            Self::Debug => "debug",
        }
    }
}

/// Returns the default minimum log level for the current build profile:
/// - Local / debug builds (`cfg!(debug_assertions)`): `Debug` (logs Debug, Info, Warning, Error)
/// - Production / release builds: `Info` (logs Info, Warning, Error)
pub fn default_min_level() -> LogLevel {
    if let Ok(raw) = std::env::var("PHYSPY_LOG_LEVEL") {
        if let Some(lvl) = LogLevel::from_str_loose(&raw) {
            return lvl;
        }
    }
    if cfg!(debug_assertions) {
        LogLevel::Debug
    } else {
        LogLevel::Info
    }
}

pub fn default_log_file_path() -> PathBuf {
    home_dir_path()
        .map(|h| h.join(".physpy").join("logs").join("physpy.log"))
        .unwrap_or_else(|| PathBuf::from(".physpy").join("logs").join("physpy.log"))
}

struct LoggerInner {
    log_path: PathBuf,
    min_level: LogLevel,
    max_file_bytes: u64,
}

impl LoggerInner {
    fn new(log_path: PathBuf, min_level: LogLevel, max_file_bytes: u64) -> Self {
        Self {
            log_path,
            min_level,
            max_file_bytes,
        }
    }

    fn should_log(&self, level: LogLevel) -> bool {
        level <= self.min_level
    }

    fn write_entry(
        &self,
        level: LogLevel,
        source: &str,
        message: &str,
        details: Option<&str>,
    ) -> Result<(), String> {
        if !self.should_log(level) {
            return Ok(());
        }

        if let Some(parent) = self.log_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create log directory {}: {e}", parent.display()))?;
        }

        rotate_if_needed(&self.log_path, self.max_file_bytes);

        let timestamp = format_utc_timestamp(SystemTime::now());
        let clean_source = sanitize_inline(source);
        let clean_message = sanitize_inline(message);

        let mut line = format!("[{timestamp}] [{}] [{clean_source}] {clean_message}", level.as_str());
        if let Some(extra) = details {
            let trimmed = extra.trim();
            if !trimmed.is_empty() {
                line.push_str(" | ");
                line.push_str(&sanitize_inline(trimmed));
            }
        }

        if cfg!(debug_assertions) {
            eprintln!("{line}");
        }

        let mut file: File = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.log_path)
            .map_err(|e| format!("Failed to open log file {}: {e}", self.log_path.display()))?;

        writeln!(file, "{line}")
            .and_then(|_| file.flush())
            .map_err(|e| format!("Failed to write log entry: {e}"))
    }
}

fn sanitize_inline(input: &str) -> String {
    input
        .replace('\r', " ")
        .replace('\n', "\\n")
        .trim()
        .to_string()
}

fn rotate_if_needed(path: &Path, max_bytes: u64) {
    if max_bytes == 0 {
        return;
    }
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() >= max_bytes {
            let backup = PathBuf::from(format!("{}.1", path.display()));
            let _ = fs::remove_file(&backup);
            let _ = fs::rename(path, &backup);
        }
    }
}

/// Formats `SystemTime` as `YYYY-MM-DDTHH:MM:SS.mmmZ` without external dependencies.
pub(crate) fn format_utc_timestamp(now: SystemTime) -> String {
    let dur = now.duration_since(UNIX_EPOCH).unwrap_or_default();
    let total_secs = dur.as_secs() as i64;
    let millis = dur.subsec_millis();

    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);

    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (days since 1970-01-01)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

static LOGGER: OnceLock<Mutex<LoggerInner>> = OnceLock::new();

fn global_logger() -> &'static Mutex<LoggerInner> {
    LOGGER.get_or_init(|| {
        Mutex::new(LoggerInner::new(
            default_log_file_path(),
            default_min_level(),
            MAX_LOG_FILE_BYTES,
        ))
    })
}

pub fn init_logger() {
    let logger = global_logger();
    if let Ok(guard) = logger.lock() {
        let mode = if cfg!(debug_assertions) {
            "local/debug"
        } else {
            "production/release"
        };
        let _ = guard.write_entry(
            LogLevel::Info,
            "app",
            &format!(
                "PhysPy logger initialized (build={}, min_level={}, file={})",
                mode,
                guard.min_level.as_str().trim(),
                guard.log_path.display()
            ),
            None,
        );
    }
}

pub fn log(level: LogLevel, source: &str, message: &str, details: Option<&str>) {
    if let Ok(guard) = global_logger().lock() {
        let _ = guard.write_entry(level, source, message, details);
    }
}

pub fn error(source: &str, message: &str) {
    log(LogLevel::Error, source, message, None);
}

pub fn warn(source: &str, message: &str) {
    log(LogLevel::Warning, source, message, None);
}

pub fn info(source: &str, message: &str) {
    log(LogLevel::Info, source, message, None);
}

pub fn debug(source: &str, message: &str) {
    log(LogLevel::Debug, source, message, None);
}

#[tauri::command]
pub fn log_message(
    level: String,
    source: String,
    message: String,
    details: Option<String>,
) -> Result<(), String> {
    let parsed_level = LogLevel::from_str_loose(&level).unwrap_or(LogLevel::Info);
    if let Ok(guard) = global_logger().lock() {
        guard.write_entry(parsed_level, &source, &message, details.as_deref())
    } else {
        Err("Logger lock poisoned".to_string())
    }
}

#[tauri::command]
pub fn get_log_file_path() -> String {
    global_logger()
        .lock()
        .map(|g| g.log_path.to_string_lossy().to_string())
        .unwrap_or_else(|_| default_log_file_path().to_string_lossy().to_string())
}

#[tauri::command]
pub fn get_log_level() -> String {
    global_logger()
        .lock()
        .map(|g| g.min_level.name().to_string())
        .unwrap_or_else(|_| default_min_level().name().to_string())
}

#[cfg(test)]
pub(crate) mod tests_helper {
    use super::*;

    pub fn make_test_logger(path: PathBuf, min_level: LogLevel, max_bytes: u64) -> TestLogger {
        TestLogger {
            inner: LoggerInner::new(path, min_level, max_bytes),
        }
    }

    pub struct TestLogger {
        inner: LoggerInner,
    }

    impl TestLogger {
        pub fn write(&self, level: LogLevel, source: &str, msg: &str, details: Option<&str>) -> Result<(), String> {
            self.inner.write_entry(level, source, msg, details)
        }
    }
}
