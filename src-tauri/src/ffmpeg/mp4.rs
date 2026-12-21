use std::path::{Path, PathBuf};
use std::process::Command;

use crate::error::{AppError, AppResult};
use crate::ffmpeg::{concat, locate::FFMPEG};
use crate::types::Mp4Quality;

enum Audio {
    Off,
    Aac,
    Pcm,
}

/// 使用 `trim` filter 在视频图内部精确切段 — 完全避开 seek 在 GOP 边界吐半解码黑帧的问题。
/// 配合 input seek 到 start 前 5s 做 decoder 预热，长视频也不至于从视频头慢慢解码。
pub fn export_mp4(
    source: &str,
    start: f64,
    end: f64,
    width: u32,
    quality: Mp4Quality,
    include_audio: bool,
    reverse: bool,
    out_path: &Path,
) -> AppResult<()> {
    let audio = if include_audio {
        Audio::Aac
    } else {
        Audio::Off
    };
    encode_segment(source, start, end, width, quality, audio, reverse, out_path)
}

fn encode_segment(
    source: &str,
    start: f64,
    end: f64,
    width: u32,
    quality: Mp4Quality,
    audio: Audio,
    reverse: bool,
    out_path: &Path,
) -> AppResult<()> {
    let include_audio = !matches!(audio, Audio::Off);
    let (crf, preset) = quality_params(quality);

    let pre_roll = 5.0_f64;
    let head = (start - pre_roll).max(0.0);
    let trim_start = start - head;
    let trim_end = end - head;

    let video_reverse = if reverse {
        ",reverse,setpts=PTS-STARTPTS"
    } else {
        ""
    };
    let audio_reverse = if reverse {
        ",areverse,asetpts=PTS-STARTPTS"
    } else {
        ""
    };
    let filter_complex = if include_audio {
        format!(
            "[0:v]trim={ts}:{te},setpts=PTS-STARTPTS{vr},scale={w}:-2:flags=lanczos[v];[0:a]atrim={ts}:{te},asetpts=PTS-STARTPTS{ar}[a]",
            ts = format_time(trim_start),
            te = format_time(trim_end),
            w = width,
            vr = video_reverse,
            ar = audio_reverse,
        )
    } else {
        format!(
            "[0:v]trim={ts}:{te},setpts=PTS-STARTPTS{vr},scale={w}:-2:flags=lanczos[v]",
            ts = format_time(trim_start),
            te = format_time(trim_end),
            w = width,
            vr = video_reverse,
        )
    };

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-hwaccel".into(),
        "none".into(),
        "-fflags".into(),
        "+genpts+discardcorrupt".into(),
        "-ss".into(),
        format_time(head),
        "-i".into(),
        source.into(),
        "-filter_complex".into(),
        filter_complex,
        "-map".into(),
        "[v]".into(),
    ];

    if include_audio {
        args.push("-map".into());
        args.push("[a]".into());
    } else {
        args.push("-an".into());
    }

    args.extend([
        "-c:v".into(),
        "libx264".into(),
        "-crf".into(),
        crf.to_string(),
        "-preset".into(),
        preset.into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-movflags".into(),
        "+faststart".into(),
    ]);

    match audio {
        Audio::Aac => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]),
        Audio::Pcm => args.extend(["-c:a".into(), "pcm_s16le".into()]),
        Audio::Off => {}
    }

    let out_path_str = out_path
        .to_str()
        .ok_or_else(|| AppError::Invalid(format!("输出路径含非法字符: {out_path:?}")))?;
    args.push(out_path_str.into());

    log::info!("ffmpeg mp4: {}", args.join(" "));
    let result = Command::new(&*FFMPEG)
        .args(&args)
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("启动失败: {e}")))?;

    if !result.status.success() {
        return Err(AppError::Ffmpeg(format!(
            "MP4 编码失败: {}",
            String::from_utf8_lossy(&result.stderr)
        )));
    }
    Ok(())
}

pub fn export_mp4_segments(
    source: &str,
    ranges: &[(f64, f64)],
    width: u32,
    quality: Mp4Quality,
    include_audio: bool,
    reverse: bool,
    out_path: &Path,
) -> AppResult<()> {
    if ranges.is_empty() {
        return Err(AppError::Invalid("没有可合并的片段".into()));
    }

    if let [(start, end)] = ranges {
        return export_mp4(
            source,
            *start,
            *end,
            width,
            quality,
            include_audio,
            reverse,
            out_path,
        );
    }
    let mut temp_segments = Vec::<PathBuf>::with_capacity(ranges.len());
    let result = (|| {
        for (start, end) in ranges {
            let temp_seg = tmp_segment_path();
            // Keep each cut sample-accurate. Independent AAC encoders insert
            // priming and padding at every splice, even in a gapless MP4 timeline.
            let export_result = encode_segment(
                source,
                *start,
                *end,
                width,
                quality,
                if include_audio {
                    Audio::Pcm
                } else {
                    Audio::Off
                },
                reverse,
                &temp_seg,
            );
            if export_result.is_err() {
                let _ = std::fs::remove_file(&temp_seg);
            }
            export_result?;
            temp_segments.push(temp_seg);
        }

        if reverse {
            // 整体倒放不仅反转每一段，也要反转合并后的段顺序。
            temp_segments.reverse();
        }

        concat::concat_segments(&temp_segments, out_path)
    })();

    for temp in &temp_segments {
        let _ = std::fs::remove_file(temp);
    }
    result
}

fn quality_params(q: Mp4Quality) -> (u32, &'static str) {
    match q {
        Mp4Quality::High => (18, "slow"),
        Mp4Quality::Standard => (23, "medium"),
        Mp4Quality::Small => (28, "medium"),
    }
}

fn format_time(sec: f64) -> String {
    format!("{sec:.6}")
}

fn tmp_segment_path() -> PathBuf {
    std::env::temp_dir().join(format!("gifcut-mp4-seg-{}.mov", uuid::Uuid::new_v4()))
}
