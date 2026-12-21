use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::{AppHandle, Emitter};

use crate::error::{AppError, AppResult};
use crate::ffmpeg::{gif, locate::FFMPEG, mp4};
use crate::history;
use crate::types::{
    ExportProgressPayload, ExportRequest, ExportResult, ExportSegmentInput, ExportedFile,
    OutputFormat,
};

const GIF_WIDTH_MIN: u32 = 120;
const GIF_WIDTH_MAX: u32 = 1920;
const GIF_FPS_MIN: u32 = 5;
const GIF_FPS_MAX: u32 = 30;

#[tauri::command]
pub async fn export_shot_segments(
    app: AppHandle,
    request: ExportRequest,
) -> Result<ExportResult, String> {
    run(&app, request).map_err(String::from)
}

fn run(app: &AppHandle, mut req: ExportRequest) -> AppResult<ExportResult> {
    let source = Path::new(&req.source_path);
    if !source.exists() {
        return Err(AppError::SourceMissing(req.source_path.clone()));
    }
    let out_dir = PathBuf::from(&req.output_dir);
    if !out_dir.is_dir() {
        return Err(AppError::OutputDirBad(req.output_dir.clone()));
    }
    if req.formats.is_empty() {
        return Err(AppError::Invalid("formats 为空".into()));
    }
    if req.segments.is_empty() {
        return Err(AppError::Invalid("segments 为空".into()));
    }
    validate_segments(&req.segments)?;

    req.output_width = req.output_width.clamp(GIF_WIDTH_MIN, GIF_WIDTH_MAX);
    if req.formats.contains(&OutputFormat::Gif) {
        let opts = req
            .gif_options
            .as_mut()
            .ok_or_else(|| AppError::Invalid("缺少 gifOptions".into()))?;
        opts.fps = opts.fps.clamp(GIF_FPS_MIN, GIF_FPS_MAX);
    }
    if req.formats.contains(&OutputFormat::Mp4) && req.mp4_options.is_none() {
        return Err(AppError::Invalid("缺少 mp4Options".into()));
    }
    if req.reverse {
        let needs_audio_reverse = req.formats.contains(&OutputFormat::Mp4)
            && req
                .mp4_options
                .as_ref()
                .is_some_and(|options| options.include_audio);
        ensure_reverse_filters(needs_audio_reverse)?;
    }

    let stem = source
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "shot".to_string());

    if req.merge_segments {
        return export_merged(app, &req, source, &out_dir, &stem);
    }

    let total: u32 = (req.segments.len() * req.formats.len()) as u32;
    let mut current: u32 = 0;
    let mut files = Vec::<ExportedFile>::new();
    let mut errors = Vec::<String>::new();

    for seg in &req.segments {
        let start_ms = history::secs_to_ms(seg.start_seconds);
        let end_ms = history::secs_to_ms(seg.end_seconds);
        let candidate_stem =
            export_stem(&history::name_range(&stem, start_ms, end_ms), req.reverse);

        for fmt in &req.formats {
            current += 1;
            let ext = match fmt {
                OutputFormat::Gif => "gif",
                OutputFormat::Mp4 => "mp4",
            };
            let out_path = unique_path(&out_dir, &candidate_stem, ext);

            let single = match fmt {
                OutputFormat::Gif => {
                    let opts = req.gif_options.as_ref().unwrap();
                    gif::export_gif(
                        &req.source_path,
                        seg.start_seconds,
                        seg.end_seconds,
                        req.output_width,
                        opts.fps,
                        req.reverse,
                        &out_path,
                    )
                }
                OutputFormat::Mp4 => {
                    let opts = req.mp4_options.as_ref().unwrap();
                    mp4::export_mp4(
                        &req.source_path,
                        seg.start_seconds,
                        seg.end_seconds,
                        req.output_width,
                        opts.quality,
                        opts.include_audio,
                        req.reverse,
                        &out_path,
                    )
                }
            };

            match single {
                Ok(_) => {
                    history::record(
                        source,
                        &out_path,
                        match fmt {
                            OutputFormat::Gif => history::CutType::Gif,
                            OutputFormat::Mp4 => history::CutType::Mp4,
                        },
                        start_ms,
                        end_ms,
                    );
                    files.push(ExportedFile {
                        segment_index: seg.index,
                        format: *fmt,
                        path: out_path.to_string_lossy().to_string(),
                    });
                }
                Err(e) => errors.push(format!("段 #{:02} {:?}: {}", seg.index, fmt, e)),
            }

            let _ = app.emit(
                "export-progress",
                ExportProgressPayload {
                    current,
                    total,
                    segment_index: seg.index,
                    format: *fmt,
                },
            );
        }
    }

    Ok(ExportResult { files, errors })
}

fn export_merged(
    app: &AppHandle,
    req: &ExportRequest,
    source: &Path,
    out_dir: &Path,
    stem: &str,
) -> AppResult<ExportResult> {
    let ranges = req
        .segments
        .iter()
        .map(|seg| (seg.start_seconds, seg.end_seconds))
        .collect::<Vec<_>>();
    let (start_ms, end_ms) = merged_time_bounds(&req.segments);
    let candidate_stem = export_stem(
        &format!("{}__merged", history::name_range(stem, start_ms, end_ms)),
        req.reverse,
    );
    let segment_index = req.segments.first().map(|seg| seg.index).unwrap_or(0);

    let total: u32 = req.formats.len() as u32;
    let mut current: u32 = 0;
    let mut files = Vec::<ExportedFile>::new();
    let mut errors = Vec::<String>::new();

    for fmt in &req.formats {
        current += 1;
        let ext = match fmt {
            OutputFormat::Gif => "gif",
            OutputFormat::Mp4 => "mp4",
        };
        let out_path = unique_path(out_dir, &candidate_stem, ext);

        let single = match fmt {
            OutputFormat::Gif => {
                let opts = req.gif_options.as_ref().unwrap();
                gif::export_gif_segments(
                    &req.source_path,
                    &ranges,
                    req.output_width,
                    opts.fps,
                    req.reverse,
                    &out_path,
                )
            }
            OutputFormat::Mp4 => {
                let opts = req.mp4_options.as_ref().unwrap();
                mp4::export_mp4_segments(
                    &req.source_path,
                    &ranges,
                    req.output_width,
                    opts.quality,
                    opts.include_audio,
                    req.reverse,
                    &out_path,
                )
            }
        };

        match single {
            Ok(_) => {
                history::record(
                    source,
                    &out_path,
                    match fmt {
                        OutputFormat::Gif => history::CutType::Gif,
                        OutputFormat::Mp4 => history::CutType::Mp4,
                    },
                    start_ms,
                    end_ms,
                );
                files.push(ExportedFile {
                    segment_index,
                    format: *fmt,
                    path: out_path.to_string_lossy().to_string(),
                });
            }
            Err(e) => errors.push(format!("合并 {:?}: {}", fmt, e)),
        }

        let _ = app.emit(
            "export-progress",
            ExportProgressPayload {
                current,
                total,
                segment_index,
                format: *fmt,
            },
        );
    }

    Ok(ExportResult { files, errors })
}

fn validate_segments(segments: &[ExportSegmentInput]) -> AppResult<()> {
    for seg in segments {
        if !seg.start_seconds.is_finite()
            || !seg.end_seconds.is_finite()
            || seg.end_seconds <= seg.start_seconds
        {
            return Err(AppError::Invalid(format!(
                "段 #{:02} 时间范围无效",
                seg.index
            )));
        }
    }
    Ok(())
}

fn merged_time_bounds(segments: &[ExportSegmentInput]) -> (u64, u64) {
    let start = segments
        .iter()
        .map(|seg| seg.start_seconds)
        .fold(f64::INFINITY, f64::min);
    let end = segments
        .iter()
        .map(|seg| seg.end_seconds)
        .fold(0.0_f64, f64::max);
    (history::secs_to_ms(start), history::secs_to_ms(end))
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

fn export_stem(stem: &str, reverse: bool) -> String {
    if reverse {
        format!("{stem}__reverse")
    } else {
        stem.to_string()
    }
}

fn ensure_reverse_filters(needs_audio: bool) -> AppResult<()> {
    let output = Command::new(&*FFMPEG)
        .args(["-hide_banner", "-filters"])
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("无法检查倒放能力: {e}")))?;

    if !output.status.success() {
        return Err(AppError::Ffmpeg(format!(
            "无法读取当前 FFmpeg 的滤镜列表: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }

    let filters = String::from_utf8_lossy(&output.stdout);
    let has_filter = |name: &str| {
        filters
            .lines()
            .flat_map(str::split_whitespace)
            .any(|token| token == name)
    };

    if !has_filter("reverse") {
        return Err(AppError::Ffmpeg(
            "当前安装的 FFmpeg 不支持 reverse 视频倒放滤镜，请升级 FFmpeg".into(),
        ));
    }
    if needs_audio && !has_filter("areverse") {
        return Err(AppError::Ffmpeg(
            "当前安装的 FFmpeg 不支持 areverse 音频倒放滤镜；请升级 FFmpeg，或关闭“包含音频”"
                .into(),
        ));
    }

    Ok(())
}
