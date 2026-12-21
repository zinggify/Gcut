use std::path::{Path, PathBuf};
use std::process::Command;

use crate::error::{AppError, AppResult};
use crate::ffmpeg::{concat, locate::FFMPEG};

/// 两步法导出 GIF：
/// 1. 先把段精确切到临时 mp4（output seek + 重编码，时间戳干净）
/// 2. 在临时 mp4 上跑 palettegen + paletteuse
///
/// 单步法 (`-ss/-to + paletteuse`) 在 ffmpeg 8.1 上触发 "Error while filtering:
/// Internal bug" + 偶发首帧黑屏。两步法稳定、起点精确、不黑帧。
pub fn export_gif(
    source: &str,
    start: f64,
    end: f64,
    width: u32,
    fps: u32,
    reverse: bool,
    out_path: &Path,
) -> AppResult<()> {
    let temp_seg = tmp_segment_path();
    let result = (|| {
        cut_video_segment(source, start, end, &temp_seg)?;
        render_gif_from_video(&temp_seg, width, fps, reverse, out_path)
    })();

    let _ = std::fs::remove_file(&temp_seg);
    result
}

pub fn export_gif_segments(
    source: &str,
    ranges: &[(f64, f64)],
    width: u32,
    fps: u32,
    reverse: bool,
    out_path: &Path,
) -> AppResult<()> {
    if ranges.is_empty() {
        return Err(AppError::Invalid("没有可合并的片段".into()));
    }

    let mut temp_segments = Vec::<PathBuf>::with_capacity(ranges.len());
    let merged = tmp_segment_path();
    let result = (|| {
        for (start, end) in ranges {
            let temp_seg = tmp_segment_path();
            cut_video_segment(source, *start, *end, &temp_seg)?;
            temp_segments.push(temp_seg);
        }

        concat::concat_segments(&temp_segments, &merged)?;
        render_gif_from_video(&merged, width, fps, reverse, out_path)
    })();

    for temp in &temp_segments {
        let _ = std::fs::remove_file(temp);
    }
    let _ = std::fs::remove_file(&merged);
    result
}

fn cut_video_segment(source: &str, start: f64, end: f64, out_segment: &Path) -> AppResult<()> {
    let out_segment_str = out_segment.to_string_lossy().to_string();
    // Step 1: 把段精确切到临时 mp4
    // 用 trim filter 在 video graph 内部精确切，避开 seek 在 GOP 边界吐黑帧的问题
    let pre_roll = 5.0_f64;
    let head = (start - pre_roll).max(0.0);
    let trim_start = start - head;
    let trim_end = end - head;
    let cut = Command::new(&*FFMPEG)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-hwaccel",
            "none",
            "-fflags",
            "+genpts+discardcorrupt",
            "-ss",
            &format_time(head),
            "-i",
            source,
            "-vf",
            &format!(
                "trim={}:{},setpts=PTS-STARTPTS",
                format_time(trim_start),
                format_time(trim_end)
            ),
            "-c:v",
            "libx264",
            "-crf",
            "18",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-an",
            &out_segment_str,
        ])
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("段切割启动失败: {e}")))?;

    if !cut.status.success() {
        let _ = std::fs::remove_file(out_segment);
        return Err(AppError::Ffmpeg(format!(
            "段切割失败: {}",
            String::from_utf8_lossy(&cut.stderr)
        )));
    }
    Ok(())
}

fn render_gif_from_video(
    input: &Path,
    width: u32,
    fps: u32,
    reverse: bool,
    out_path: &Path,
) -> AppResult<()> {
    let palette = tmp_palette_path();
    let input_str = input.to_string_lossy().to_string();
    let palette_str = palette.to_string_lossy().to_string();

    let reverse_filter = if reverse { ",reverse" } else { "" };

    // Step 2a: 在临时 mp4 上跑 palettegen
    let pass1 = Command::new(&*FFMPEG)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            &input_str,
            "-vf",
            &format!("fps={fps}:round=up{reverse_filter},scale={width}:-2:flags=lanczos,palettegen=stats_mode=full"),
            &palette_str,
        ])
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("palettegen 启动失败: {e}")))?;

    if !pass1.status.success() {
        let _ = std::fs::remove_file(&palette);
        return Err(AppError::Ffmpeg(format!(
            "palettegen 失败: {}",
            String::from_utf8_lossy(&pass1.stderr)
        )));
    }

    // Step 2b: 在临时 mp4 上跑 paletteuse
    let pass2 = Command::new(&*FFMPEG)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            &input_str,
            "-i",
            &palette_str,
            "-lavfi",
            &format!(
                "fps={fps}:round=up{reverse_filter},scale={width}:-2:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"
            ),
            out_path.to_str().ok_or_else(|| {
                AppError::Invalid(format!("输出路径含非法字符: {out_path:?}"))
            })?,
        ])
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("paletteuse 启动失败: {e}")))?;

    let _ = std::fs::remove_file(&palette);

    if !pass2.status.success() {
        return Err(AppError::Ffmpeg(format!(
            "paletteuse 失败: {}",
            String::from_utf8_lossy(&pass2.stderr)
        )));
    }
    Ok(())
}

fn tmp_segment_path() -> PathBuf {
    std::env::temp_dir().join(format!("gifcut-seg-{}.mp4", uuid::Uuid::new_v4()))
}

fn tmp_palette_path() -> PathBuf {
    std::env::temp_dir().join(format!("gifcut-palette-{}.png", uuid::Uuid::new_v4()))
}

fn format_time(sec: f64) -> String {
    format!("{sec:.6}")
}
