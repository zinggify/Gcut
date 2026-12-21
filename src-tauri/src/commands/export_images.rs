use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::{AppHandle, Emitter};

use crate::error::{AppError, AppResult};
use crate::ffmpeg::locate::FFMPEG;
use crate::history;
use crate::types::{ExportImagesRequest, ExportImagesResult, ExportedImage, ImageFormat};

const WIDTH_MIN: u32 = 120;
const WIDTH_MAX: u32 = 3840;

#[tauri::command]
pub async fn export_shot_images(
    app: AppHandle,
    request: ExportImagesRequest,
) -> Result<ExportImagesResult, String> {
    run(&app, request).map_err(String::from)
}

#[tauri::command]
pub async fn delete_captured_file(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Ok(());
    }
    std::fs::remove_file(p).map_err(|e| format!("删除失败: {e}"))
}

#[tauri::command]
pub async fn save_single_frame(
    source_path: String,
    time_seconds: f64,
    output_dir: String,
    width: u32,
    format: String,
    quality: u32,
) -> Result<String, String> {
    save_frame_impl(
        &source_path,
        time_seconds,
        &output_dir,
        width,
        &format,
        quality,
    )
    .map_err(String::from)
}

fn save_frame_impl(
    source_path: &str,
    time_seconds: f64,
    output_dir: &str,
    width: u32,
    format_str: &str,
    quality: u32,
) -> AppResult<String> {
    let source = Path::new(source_path);
    if !source.exists() {
        return Err(AppError::SourceMissing(source_path.to_string()));
    }
    let out_dir = PathBuf::from(output_dir);
    if !out_dir.is_dir() {
        return Err(AppError::OutputDirBad(output_dir.to_string()));
    }

    let format = match format_str {
        "png" => ImageFormat::Png,
        _ => ImageFormat::Jpg,
    };
    let ext = match format {
        ImageFormat::Png => "png",
        ImageFormat::Jpg => "jpg",
    };
    let clamped_width = width.clamp(WIDTH_MIN, WIDTH_MAX);
    let clamped_quality = quality.clamp(1, 100);

    let stem = source
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "frame".into());
    let frame_ms = history::secs_to_ms(time_seconds);
    let candidate = history::name_frame(&stem, frame_ms);
    let out_path = unique_path(&out_dir, &candidate, ext);

    export_frame(
        source_path,
        time_seconds,
        clamped_width,
        format,
        clamped_quality,
        &out_path,
    )?;
    history::record(
        source,
        &out_path,
        history::CutType::Still,
        frame_ms,
        frame_ms,
    );
    Ok(out_path.to_string_lossy().to_string())
}

fn run(app: &AppHandle, mut req: ExportImagesRequest) -> AppResult<ExportImagesResult> {
    let source = Path::new(&req.source_path);
    if !source.exists() {
        return Err(AppError::SourceMissing(req.source_path.clone()));
    }
    let out_dir = PathBuf::from(&req.output_dir);
    if !out_dir.is_dir() {
        return Err(AppError::OutputDirBad(req.output_dir.clone()));
    }
    if req.segments.is_empty() {
        return Err(AppError::Invalid("segments 为空".into()));
    }
    req.width = req.width.clamp(WIDTH_MIN, WIDTH_MAX);
    let quality = req.quality.clamp(1, 100);

    let stem = source
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "shot".to_string());

    let ext = match req.format {
        ImageFormat::Png => "png",
        ImageFormat::Jpg => "jpg",
    };

    let total = req.segments.len() as u32;
    let mut files = Vec::<ExportedImage>::new();
    let mut errors = Vec::<String>::new();

    for (i, seg) in req.segments.iter().enumerate() {
        let current = (i as u32) + 1;
        let start_ms = history::secs_to_ms(seg.start_seconds);
        let end_ms = history::secs_to_ms(seg.end_seconds);
        let candidate_stem = match seg.picked_time_seconds {
            Some(t) => history::name_frame(&stem, history::secs_to_ms(t)),
            None => history::name_range(&stem, start_ms, end_ms),
        };
        let out_path = unique_path(&out_dir, &candidate_stem, ext);

        let res = export_one(
            &req.source_path,
            seg.start_seconds,
            seg.end_seconds,
            seg.picked_time_seconds,
            req.width,
            req.format,
            quality,
            &out_path,
        );

        match res {
            Ok(_) => {
                let (log_start, log_end) = match seg.picked_time_seconds {
                    Some(t) => {
                        let ms = history::secs_to_ms(t);
                        (ms, ms)
                    }
                    None => (start_ms, end_ms),
                };
                history::record(
                    source,
                    &out_path,
                    history::CutType::Still,
                    log_start,
                    log_end,
                );
                files.push(ExportedImage {
                    segment_index: seg.index,
                    path: out_path.to_string_lossy().to_string(),
                });
            }
            Err(e) => errors.push(format!("段 #{:02}: {}", seg.index, e)),
        }

        let _ = app.emit(
            "export-progress",
            serde_json::json!({
                "current": current,
                "total": total,
                "segmentIndex": seg.index,
                "format": ext,
            }),
        );
    }

    Ok(ExportImagesResult { files, errors })
}

fn export_one(
    source: &str,
    start: f64,
    end: f64,
    picked: Option<f64>,
    width: u32,
    format: ImageFormat,
    quality: u32,
    out_path: &Path,
) -> AppResult<()> {
    if !start.is_finite() || !end.is_finite() || start < 0.0 || end <= start {
        return Err(AppError::Invalid("图片时间范围无效".into()));
    }
    if let Some(t) = picked {
        if !t.is_finite() {
            return Err(AppError::Invalid("截图时间无效".into()));
        }
        return export_frame(
            source,
            t.clamp(start, end),
            width,
            format,
            quality,
            out_path,
        );
    }

    let duration = end - start;
    let batch = ((duration * 30.0) as u32).clamp(10, 300);
    // 自动模式：thumbnail filter 在段内挑最有代表性的一帧。
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-hwaccel".into(),
        "none".into(),
        "-ss".into(),
        format_time(start),
        "-to".into(),
        format_time(end),
        "-i".into(),
        source.into(),
    ];
    let vf = format!("thumbnail={batch},scale={width}:-2:flags=lanczos");

    args.push("-vf".into());
    args.push(vf);
    args.push("-frames:v".into());
    args.push("1".into());
    args.push("-update".into());
    args.push("1".into());

    if matches!(format, ImageFormat::Jpg) {
        // ffmpeg JPG quality: 2 (best) ~ 31 (worst)，对 q:v 越小越好
        // 用户 quality 1-100 反向映射
        let qv = ((100 - quality) * 30 / 100 + 2).clamp(2, 31);
        args.push("-q:v".into());
        args.push(qv.to_string());
    }

    let out_path_str = out_path
        .to_str()
        .ok_or_else(|| AppError::Invalid(format!("输出路径含非法字符: {out_path:?}")))?;
    args.push(out_path_str.into());

    log::info!("ffmpeg image: {}", args.join(" "));
    let result = Command::new(&*FFMPEG)
        .args(&args)
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("启动失败: {e}")))?;

    if !result.status.success() || !out_path.exists() {
        return Err(AppError::Ffmpeg(format!(
            "图片导出失败: {}",
            String::from_utf8_lossy(&result.stderr)
        )));
    }
    Ok(())
}

/// 精确抽帧；在视频末端没有下一帧时，保存该位置之前的最后一帧。
fn export_frame(
    source: &str,
    time_seconds: f64,
    width: u32,
    format: ImageFormat,
    quality: u32,
    out_path: &Path,
) -> AppResult<()> {
    if !time_seconds.is_finite() {
        return Err(AppError::Invalid("截图时间无效".into()));
    }
    let t = time_seconds.max(0.0);
    let head = (t - 0.5).max(0.0);
    let out_ss = t - head;
    let out_path_str = out_path
        .to_str()
        .ok_or_else(|| AppError::Invalid(format!("输出路径含非法字符: {out_path:?}")))?;

    for use_last_frame in [false, true] {
        let mut args = vec![
            "-hide_banner".to_string(),
            "-loglevel".into(),
            "error".into(),
            "-y".into(),
            "-hwaccel".into(),
            "none".into(),
            "-ss".into(),
            format_time(head),
        ];
        if use_last_frame {
            // 保留 seek 点前的已解码帧，低帧率素材末帧可能比 head 更早。
            args.push("-noaccurate_seek".into());
        }
        args.extend(["-i".into(), source.into()]);
        // FFmpeg 在 duration（以及最后一帧之后）会成功退出但不生成图片。
        // 此时从临近关键帧重试，用 image2 的 update 保留最后一帧；
        // 不用 reverse 缓存整段，避免高分辨率截图额外占用大量内存。
        if !use_last_frame {
            args.extend([
                "-ss".into(),
                format_time(out_ss),
                "-frames:v".into(),
                "1".into(),
            ]);
        }
        args.extend([
            "-vf".into(),
            if use_last_frame {
                format!(
                    "trim=end={:.6},setpts=PTS-STARTPTS,scale={width}:-2:flags=lanczos",
                    out_ss + 0.000001
                )
            } else {
                format!("scale={width}:-2:flags=lanczos")
            },
            "-fps_mode".into(),
            "passthrough".into(),
            "-update".into(),
            "1".into(),
        ]);
        if matches!(format, ImageFormat::Jpg) {
            let qv = ((100 - quality.clamp(1, 100)) * 30 / 100 + 2).clamp(2, 31);
            args.extend(["-q:v".into(), qv.to_string()]);
        }
        args.push(out_path_str.into());

        let result = Command::new(&*FFMPEG)
            .args(&args)
            .output()
            .map_err(|e| AppError::Ffmpeg(format!("启动失败: {e}")))?;
        if !result.status.success() {
            let _ = std::fs::remove_file(out_path);
            return Err(AppError::Ffmpeg(format!(
                "单帧保存失败: {}",
                String::from_utf8_lossy(&result.stderr).trim()
            )));
        }
        if std::fs::metadata(out_path).is_ok_and(|m| m.is_file() && m.len() > 0) {
            return Ok(());
        }
        if !use_last_frame {
            let duration = crate::ffmpeg::probe::read_duration_seconds(source)?;
            if t > duration + 0.001 {
                break;
            }
        }
    }
    Err(AppError::Ffmpeg(format!(
        "在 {t:.3} 秒附近没有可解码的视频帧，请选择视频范围内的时间点"
    )))
}

fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    for n in 2..1000 {
        let p = dir.join(format!("{stem}_{n}.{ext}"));
        if !p.exists() {
            return p;
        }
    }
    dir.join(format!("{stem}_{}.{ext}", uuid::Uuid::new_v4()))
}

fn format_time(sec: f64) -> String {
    format!("{sec:.3}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires local FFmpeg"]
    fn frame_export_keeps_first_frame_and_can_save_at_video_end() {
        let dir = std::env::temp_dir().join(format!("gcut-frame-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("low-frame-rate.mp4");
        let generated = Command::new(&*FFMPEG)
            .args([
                "-v",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=160x90:r=1:d=1",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=160x90:r=1:d=1",
                "-filter_complex",
                "[0:v][1:v]concat=n=2:v=1:a=0",
                "-c:v",
                "libx264",
            ])
            .arg(&source)
            .output()
            .unwrap();
        assert!(
            generated.status.success(),
            "{}",
            String::from_utf8_lossy(&generated.stderr)
        );

        for (time, channel) in [(0.0, 0), (1.0, 2), (2.0, 2)] {
            let output = dir.join(format!("frame-{time}.png"));
            export_frame(
                source.to_str().unwrap(),
                time,
                160,
                ImageFormat::Png,
                90,
                &output,
            )
            .unwrap();
            let pixels = Command::new(&*FFMPEG)
                .args(["-v", "error", "-i"])
                .arg(&output)
                .args([
                    "-vf",
                    "scale=1:1",
                    "-pix_fmt",
                    "rgb24",
                    "-f",
                    "rawvideo",
                    "-",
                ])
                .output()
                .unwrap();
            assert!(pixels.status.success());
            assert_eq!(pixels.stdout.len(), 3);
            assert!(
                pixels.stdout[channel] > 200,
                "wrong frame at {time}: {:?}",
                pixels.stdout
            );
        }
        let missing = dir.join("past-end.png");
        let error = export_frame(
            source.to_str().unwrap(),
            20.0,
            160,
            ImageFormat::Png,
            90,
            &missing,
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("没有可解码的视频帧"));
        assert!(!missing.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
