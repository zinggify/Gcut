use tauri::Manager;

use crate::ffmpeg::preview::{self, VideoPreview};

#[tauri::command]
pub async fn prepare_video_preview(
    app: tauri::AppHandle,
    source_path: String,
    force_transcode: Option<bool>,
) -> Result<VideoPreview, String> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("gifcut-cache"))
        .join("previews");
    tauri::async_runtime::spawn_blocking(move || {
        preview::prepare(
            std::path::Path::new(&source_path),
            &cache_dir,
            force_transcode.unwrap_or(false),
        )
        .map_err(String::from)
    })
    .await
    .map_err(|error| format!("视频预览任务失败: {error}"))?
}
