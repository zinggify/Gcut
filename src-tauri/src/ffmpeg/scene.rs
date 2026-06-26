use std::process::Command;

use crate::error::{AppError, AppResult};
use crate::ffmpeg::locate::FFMPEG;

const DEFAULT_SCENE_THRESHOLD: &str = "0.18";
const MIN_GAP_BETWEEN_CUTS: f64 = 0.4;

fn scene_threshold() -> String {
    std::env::var("GIFCUT_SCENE_THRESHOLD").unwrap_or_else(|_| DEFAULT_SCENE_THRESHOLD.into())
}
const MIN_TAIL_FROM_END: f64 = 0.3;
const TAIL_PULLBACK: f64 = 0.05;
const MIN_SEG_DURATION: f64 = 0.3;

/// 返回过滤后的 segments：每段 `(start, end)`。
pub fn detect_segments(source: &str, total_duration: f64) -> AppResult<Vec<(f64, f64)>> {
    let raw_cuts = detect_raw_cuts(source)?;
    log::info!("raw cuts: {raw_cuts:?}, total={total_duration}");

    // 过滤并合并切点
    let mut cuts: Vec<f64> = Vec::new();
    cuts.push(0.0);
    for c in raw_cuts {
        if let Some(&last) = cuts.last() {
            if c - last < MIN_GAP_BETWEEN_CUTS {
                continue;
            }
        }
        if total_duration - c < MIN_TAIL_FROM_END {
            continue;
        }
        cuts.push(c);
    }
    cuts.push(total_duration);

    // 配对成 segments，非末段回退一点防混入下一镜头帧
    let mut segments = Vec::with_capacity(cuts.len().saturating_sub(1));
    for (i, w) in cuts.windows(2).enumerate() {
        let start = w[0];
        let mut end = w[1];
        let is_last = i + 2 == cuts.len();
        if !is_last {
            end = (end - TAIL_PULLBACK).max(start + MIN_SEG_DURATION);
        }
        let dur = end - start;
        if dur >= MIN_SEG_DURATION {
            segments.push((start, end));
        }
    }
    Ok(segments)
}

fn detect_raw_cuts(source: &str) -> AppResult<Vec<f64>> {
    let out = Command::new(&*FFMPEG)
        .args([
            "-hide_banner",
            "-nostats",
            "-i",
            source,
            "-vf",
            &format!("select='gt(scene,{})',showinfo", scene_threshold()),
            "-f",
            "null",
            "-",
        ])
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("启动失败: {e}")))?;

    // scene 检测的 showinfo 输出会落在 stderr
    let stderr = String::from_utf8_lossy(&out.stderr);
    if !out.status.success() {
        return Err(AppError::Ffmpeg(stderr.to_string()));
    }

    let mut cuts = Vec::new();
    for line in stderr.lines() {
        // 形如 "[Parsed_showinfo_1 ...] n:  0 pts:    3072 pts_time:0.128 ..."
        if let Some(idx) = line.find("pts_time:") {
            let rest = &line[idx + "pts_time:".len()..];
            let token: String = rest
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
                .collect();
            if let Ok(t) = token.parse::<f64>() {
                cuts.push(t);
            }
        }
    }
    cuts.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    Ok(cuts)
}
