use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::ffmpeg::{keyframe, probe, scene, thumb};
use crate::types::ShotSegment;

#[tauri::command]
pub async fn detect_video_shots(
    source_path: String,
    mode: Option<String>,
) -> Result<Vec<ShotSegment>, String> {
    let m = mode.as_deref().unwrap_or("scene");
    let segments = run(&source_path, m).map_err(String::from)?;
    Ok(segments)
}

fn run(source_path: &str, mode: &str) -> AppResult<Vec<ShotSegment>> {
    let path = Path::new(source_path);
    if !path.exists() {
        return Err(AppError::SourceMissing(source_path.to_string()));
    }

    let duration = probe::read_duration_seconds(source_path)?;
    log::info!("video duration = {duration}, mode = {mode}");

    let raw_segments = match mode {
        "keyframe" => keyframe::detect_segments(source_path, duration)?,
        _ => scene::detect_segments(source_path, duration)?,
    };
    log::info!("detected {} segments ({mode})", raw_segments.len());

    let cache_dir = cache_dir_for(source_path, mode)?;
    let hash_prefix = short_hash(source_path);

    let use_best_thumb = mode == "keyframe";
    let mut shots = Vec::with_capacity(raw_segments.len());
    for (i, (start, end)) in raw_segments.into_iter().enumerate() {
        let idx = (i as u32) + 1;
        let thumb_result = if use_best_thumb {
            thumb::extract_best_thumbnail(source_path, &cache_dir, &hash_prefix, idx, start, end)
        } else {
            thumb::extract_thumbnail(source_path, &cache_dir, &hash_prefix, idx, start, end)
        };
        let thumb_path = match thumb_result {
            Ok(p) => p.to_string_lossy().to_string(),
            Err(e) => {
                log::warn!("段 {idx} 缩略图失败: {e}");
                String::new()
            }
        };
        shots.push(ShotSegment {
            id: uuid::Uuid::new_v4().to_string(),
            index: idx,
            start_seconds: start,
            end_seconds: end,
            duration_seconds: end - start,
            thumb_path,
        });
    }
    Ok(shots)
}

fn cache_dir_for(source_path: &str, mode: &str) -> AppResult<PathBuf> {
    let hash = short_hash(source_path);
    let dir = std::env::temp_dir()
        .join("gifcut-thumbs")
        .join(format!("{hash}-{mode}"));
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn short_hash(source_path: &str) -> String {
    let mtime = std::fs::metadata(source_path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let raw = format!("{source_path}-{mtime}");
    let mut h: u64 = 0xcbf29ce484222325;
    for b in raw.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}
