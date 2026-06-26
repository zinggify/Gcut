use std::path::{Path, PathBuf};
use std::process::Command;

use crate::error::{AppError, AppResult};
use crate::ffmpeg::locate::FFMPEG;

/// 段内 "最有代表性的一帧"（最清晰、画面统计最稳定的那一帧）作为缩略图。
/// 用 ffmpeg `thumbnail` filter，逻辑近似 Laplacian variance：直方图分析 + 差异最小帧。
pub fn extract_best_thumbnail(
    source: &str,
    cache_dir: &Path,
    hash_prefix: &str,
    index: u32,
    start: f64,
    end: f64,
) -> AppResult<PathBuf> {
    let duration = (end - start).max(0.1);
    // thumbnail filter 的 batch 大小：段内总帧数（粗估 30fps），上限 300
    // batch 越大越能挑出"统计最稳"的一帧；过小会退化为随机
    let batch = ((duration * 30.0) as u32).clamp(10, 300);

    let out_path = cache_dir.join(format!("{hash_prefix}_{index:03}.jpg"));
    let out = Command::new(&*FFMPEG)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            &format_time(start),
            "-to",
            &format_time(end),
            "-i",
            source,
            "-vf",
            &format!("thumbnail={batch},scale=320:-2"),
            "-frames:v",
            "1",
            "-q:v",
            "4",
            out_path
                .to_str()
                .ok_or_else(|| AppError::Invalid(format!("缩略图路径含非法字符: {out_path:?}")))?,
        ])
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("启动失败: {e}")))?;

    if !out.status.success() || !out_path.exists() {
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        // thumbnail filter 偶尔在极短段上失败，回退到常规帧
        log::warn!("thumbnail filter 失败，回退到 30% 位置帧: {stderr}");
        return extract_thumbnail(source, cache_dir, hash_prefix, index, start, end);
    }
    Ok(out_path)
}

/// 给一段 (start, end) 在源视频里抽一张缩略图，时间点 = start + duration*0.3。
/// 返回缩略图的绝对路径。
pub fn extract_thumbnail(
    source: &str,
    cache_dir: &Path,
    hash_prefix: &str,
    index: u32,
    start: f64,
    end: f64,
) -> AppResult<PathBuf> {
    let timestamp = start + (end - start) * 0.3;
    let out_path = cache_dir.join(format!("{hash_prefix}_{index:03}.jpg"));

    let out = Command::new(&*FFMPEG)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            &format_time(timestamp),
            "-i",
            source,
            "-frames:v",
            "1",
            "-vf",
            "scale=320:-2",
            "-q:v",
            "4",
            out_path
                .to_str()
                .ok_or_else(|| AppError::Invalid(format!("缩略图路径含非法字符: {out_path:?}")))?,
        ])
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("启动失败: {e}")))?;

    if !out.status.success() || !out_path.exists() {
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        return Err(AppError::Ffmpeg(format!("抽缩略图失败: {stderr}")));
    }
    Ok(out_path)
}

fn format_time(sec: f64) -> String {
    format!("{sec:.3}")
}
