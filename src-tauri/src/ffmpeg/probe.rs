use std::process::Command;

use crate::error::{AppError, AppResult};
use crate::ffmpeg::locate::FFPROBE;

pub fn read_duration_seconds(source: &str) -> AppResult<f64> {
    let out = Command::new(&*FFPROBE)
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nokey=1:noprint_wrappers=1",
            source,
        ])
        .output()
        .map_err(|e| AppError::Ffprobe(format!("启动失败: {e}")))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        return Err(AppError::Ffprobe(stderr));
    }

    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    text.parse::<f64>()
        .map_err(|_| AppError::Ffprobe(format!("时长解析失败: {text}")))
}
