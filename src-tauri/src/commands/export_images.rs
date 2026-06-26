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

    // 与 export_one (picked branch) 同一套抽帧逻辑：input seek 粗跳 + output seek 精确
    let t = time_seconds.max(0.0);
    let head = (t - 0.5).max(0.0);
    let out_ss = t - head;

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-hwaccel".into(),
        "none".into(),
        "-ss".into(),
        format_time(head),
        "-i".into(),
        source_path.into(),
        "-ss".into(),
        format_time(out_ss),
        "-vf".into(),
        format!("scale={clamped_width}:-2:flags=lanczos"),
        "-frames:v".into(),
        "1".into(),
        "-update".into(),
        "1".into(),
    ];

    if matches!(format, ImageFormat::Jpg) {
        let qv = ((100 - clamped_quality) * 30 / 100 + 2).clamp(2, 31);
        args.push("-q:v".into());
        args.push(qv.to_string());
    }

    let out_path_str = out_path
        .to_str()
        .ok_or_else(|| AppError::Invalid(format!("输出路径含非法字符: {out_path:?}")))?;
    args.push(out_path_str.into());

    let result = Command::new(&*FFMPEG)
        .args(&args)
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("启动失败: {e}")))?;

    if !result.status.success() || !out_path.exists() {
        return Err(AppError::Ffmpeg(format!(
            "单帧保存失败: {}",
            String::from_utf8_lossy(&result.stderr)
        )));
    }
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
    let duration = (end - start).max(0.1);

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-hwaccel".into(),
        "none".into(),
    ];

    let vf: String;
    if let Some(t) = picked {
        // 用户指定的代表帧：input seek 粗跳到附近 I-frame + output seek 精确定位
        let t_clamped = t.clamp(start, end);
        let head = (t_clamped - 0.5).max(0.0);
        let out_ss = t_clamped - head;
        args.push("-ss".into());
        args.push(format_time(head));
        args.push("-i".into());
        args.push(source.into());
        args.push("-ss".into());
        args.push(format_time(out_ss));
        vf = format!("scale={width}:-2:flags=lanczos");
    } else {
        // 自动模式：thumbnail filter 在段内挑最有代表性的一帧
        let batch = ((duration * 30.0) as u32).clamp(10, 300);
        args.push("-ss".into());
        args.push(format_time(start));
        args.push("-to".into());
        args.push(format_time(end));
        args.push("-i".into());
        args.push(source.into());
        vf = format!("thumbnail={batch},scale={width}:-2:flags=lanczos");
    }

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
