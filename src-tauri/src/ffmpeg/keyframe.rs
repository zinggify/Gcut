//! "关键帧" 模式 — 参考 /Users/zyy/code/切图/keyframe_ui.py 的思路：
//! 按帧间差异分段，每段用「最有代表性 / 最清晰的一帧」作为关键静帧。
//!
//! 实现：
//! - 分段：复用 scene 检测，但阈值更细（0.12 vs 默认 0.18），切得更细致
//! - 每段的缩略图：用 ffmpeg `thumbnail` filter 在段内挑统计上最具代表性的一帧
//!   (thumbnail filter 内部用直方图分析，效果近似 Laplacian variance 找最清晰帧)

use crate::error::AppResult;
use crate::ffmpeg::scene;

/// 关键帧模式分段直接复用 scene 检测，但用更敏感的 threshold 让分段更细。
/// 真正的"关键静帧"是缩略图选取逻辑，由 thumb::extract_best_thumbnail 提供。
pub fn detect_segments(source: &str, total_duration: f64) -> AppResult<Vec<(f64, f64)>> {
    let original = std::env::var("GIFCUT_SCENE_THRESHOLD").ok();
    // 临时把 scene 阈值调灵敏（0.12 vs 默认 0.18）
    std::env::set_var("GIFCUT_SCENE_THRESHOLD", "0.12");
    let result = scene::detect_segments(source, total_duration);
    // 还原
    match original {
        Some(v) => std::env::set_var("GIFCUT_SCENE_THRESHOLD", v),
        None => std::env::remove_var("GIFCUT_SCENE_THRESHOLD"),
    }
    let segments = result?;
    log::info!("keyframe 分段 (敏感阈值): {} 段", segments.len());
    Ok(segments)
}
