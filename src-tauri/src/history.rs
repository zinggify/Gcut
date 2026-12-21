//! 切动导出历史日志
//!
//! 每次成功导出一个文件，append 一条 JSON 到 `~/Documents/Gcut-history.jsonl`
//! （可通过环境变量 `GCUT_HISTORY_PATH` 覆盖路径）。
//!
//! 日志结构：
//! ```json
//! {"ts_ms":1747203022000,
//!  "src":"movie",
//!  "src_path":"/Users/.../movie.mp4",
//!  "file":"movie__t5240-7100.gif",
//!  "file_path":"/Users/.../movie__t5240-7100.gif",
//!  "type":"gif",
//!  "start_ms":5240,
//!  "end_ms":7100,
//!  "ext":"gif"}
//! ```
//!
//! 失败时静默 —— 不影响导出本身。

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum CutType {
    Still,
    Gif,
    Mp4,
}

#[derive(Serialize)]
struct Entry<'a> {
    ts_ms: u64,
    src: &'a str,
    src_path: &'a str,
    file: &'a str,
    file_path: &'a str,
    #[serde(rename = "type")]
    cut_type: CutType,
    start_ms: u64,
    end_ms: u64,
    ext: &'a str,
}

fn log_path() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("GCUT_HISTORY_PATH") {
        let p = PathBuf::from(custom);
        if let Some(parent) = p.parent() {
            if !parent.as_os_str().is_empty() && !parent.exists() {
                std::fs::create_dir_all(parent).ok()?;
            }
        }
        return Some(p);
    }

    let home = std::env::var("HOME").ok()?;
    let mut p = PathBuf::from(home);
    p.push("Documents");
    if !p.exists() {
        std::fs::create_dir_all(&p).ok()?;
    }
    p.push("Gcut-history.jsonl");
    Some(p)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 保持非负并向下取整，消除帧时间相减产生的浮点尾差，例如 3199.9999999999995。
pub fn secs_to_ms(s: f64) -> u64 {
    (s.max(0.0) * 1000.0 + 1e-6) as u64
}

/// 文件名 stem：精确时间点（`movie__t5240`）
pub fn name_frame(src_stem: &str, ms: u64) -> String {
    format!("{src_stem}__t{ms}")
}

/// 文件名 stem：时间范围（`movie__t5100-7100`）
pub fn name_range(src_stem: &str, start_ms: u64, end_ms: u64) -> String {
    format!("{src_stem}__t{start_ms}-{end_ms}")
}

/// 把一条切片记录 append 到 history 日志。失败静默。
pub fn record(source_path: &Path, out_path: &Path, cut_type: CutType, start_ms: u64, end_ms: u64) {
    let Some(log) = log_path() else { return };

    let src = source_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let src_path = source_path.to_string_lossy().to_string();
    let file = out_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let file_path = out_path.to_string_lossy().to_string();
    let ext = out_path
        .extension()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    let entry = Entry {
        ts_ms: now_ms(),
        src: &src,
        src_path: &src_path,
        file: &file,
        file_path: &file_path,
        cut_type,
        start_ms,
        end_ms,
        ext: &ext,
    };

    let Ok(line) = serde_json::to_string(&entry) else {
        return;
    };

    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&log) {
        let _ = writeln!(f, "{}", line);
    }
}
