use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, Weak};
use std::time::{SystemTime, UNIX_EPOCH};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::ffmpeg::locate::{FFMPEG, FFPROBE};

const CACHE_VERSION: &str = "h264-aac-1280-v2";
static PREVIEW_LOCKS: Lazy<Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPreview {
    pub path: String,
    pub duration_seconds: f64,
    pub converted: bool,
    pub clock: FrameClock,
    pub has_audio: bool,
}

#[derive(Debug, Serialize)]
pub struct FrameClock {
    fps: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    times: Option<Vec<f64>>,
}

#[derive(Debug, Deserialize)]
struct ProbeOutput {
    #[serde(default)]
    streams: Vec<ProbeStream>,
    format: Option<ProbeFormat>,
}

#[derive(Debug, Deserialize)]
struct ProbeStream {
    index: u32,
    codec_type: Option<String>,
    codec_name: Option<String>,
    pix_fmt: Option<String>,
    avg_frame_rate: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    duration: Option<String>,
    disposition: Option<Disposition>,
}

#[derive(Debug, Deserialize)]
struct Disposition {
    attached_pic: Option<u8>,
}

#[derive(Debug, Deserialize)]
struct ProbeFormat {
    format_name: Option<String>,
    duration: Option<String>,
}

struct VideoInfo {
    stream_index: u32,
    fps: f64,
    has_audio: bool,
    codec: String,
    pixel_format: String,
    width: u32,
    container: String,
    duration_seconds: f64,
}

/// Prepare a browser-readable copy without ever changing the original export source.
/// This is synchronous; callers must run it on a blocking worker.
pub fn prepare(source: &Path, cache_dir: &Path, force_transcode: bool) -> AppResult<VideoPreview> {
    if !source.is_file() {
        return Err(AppError::SourceMissing(
            source.to_string_lossy().into_owned(),
        ));
    }
    let source = source.canonicalize()?;
    let fingerprint = source_fingerprint(&source)?;
    let info = read_video_info(&source)?;
    if !force_transcode && can_preview_directly(&source, &info) {
        return Ok(preview_result(&source, &info, false));
    }

    std::fs::create_dir_all(cache_dir)?;
    let cache_dir = cache_dir.canonicalize()?;
    let output_path = cache_dir.join(format!("{fingerprint}.mp4"));
    // Weak entries let locks disappear when no import is using them. Duplicate imports
    // wait for the completed file instead of racing to encode or replace the same path.
    let lock = preview_lock(&output_path);
    let _guard = lock.lock().unwrap_or_else(|poison| poison.into_inner());
    if valid_cached_preview(&output_path) {
        return Ok(preview_result(&output_path, &info, true));
    }

    let temporary = TemporaryFile(cache_dir.join(format!(
        ".{fingerprint}-{}.partial.mp4",
        uuid::Uuid::new_v4()
    )));
    let output = Command::new(&*FFMPEG)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"])
        .arg(&source)
        .args([
            "-map",
            &format!("0:{}", info.stream_index),
            "-map",
            "0:a:0?",
            "-c:a",
            "aac",
            "-ac",
            "2",
            "-sn",
            "-dn",
            "-vf",
            "setpts=PTS-STARTPTS,scale=w='max(2,trunc(min(1280,iw)/2)*2)':h=-2",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-f",
            "mp4",
        ])
        .arg(&temporary.0)
        .output()
        .map_err(|error| AppError::Ffmpeg(format!("无法启动兼容预览转码: {error}")))?;
    if !output.status.success() {
        return Err(AppError::Ffmpeg(format!(
            "兼容预览转码失败: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    if !valid_cached_preview(&temporary.0) {
        return Err(AppError::Ffmpeg("兼容预览转码没有生成有效视频".into()));
    }
    if source_fingerprint(&source)? != fingerprint {
        return Err(AppError::Invalid(
            "视频在预览准备期间发生变化，请重新导入".into(),
        ));
    }
    // Temporary files live in the same directory, so no partial movie becomes visible.
    std::fs::rename(&temporary.0, &output_path)?;
    Ok(preview_result(&output_path, &info, true))
}

fn preview_result(path: &Path, info: &VideoInfo, converted: bool) -> VideoPreview {
    VideoPreview {
        path: path.to_string_lossy().into_owned(),
        duration_seconds: info.duration_seconds,
        converted,
        has_audio: info.has_audio,
        clock: FrameClock {
            fps: info.fps,
            times: frame_times(path, info),
        },
    }
}

// Presentation order can differ from decode order. Bound indexing cost on long files.
fn frame_times(path: &Path, info: &VideoInfo) -> Option<Vec<f64>> {
    if info.duration_seconds * info.fps > 90_000.0 || path.metadata().ok()?.len() > 1 << 30 {
        return None;
    }
    let output = Command::new(&*FFPROBE)
        .args([
            "-v",
            "error",
            "-select_streams",
            "V:0",
            "-read_intervals",
            "%+#100001",
            "-show_entries",
            "packet=pts_time",
            "-of",
            "csv=p=0",
        ])
        .arg(path)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let mut times: Vec<f64> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.split(',').next()?.parse::<f64>().ok())
        .filter(|t| t.is_finite())
        .collect();
    if !(2..=100_000).contains(&times.len()) {
        return None;
    }
    times.sort_by(f64::total_cmp);
    times.dedup();
    let first = times[0];
    times.iter_mut().for_each(|t| *t -= first);
    Some(times)
}

fn preview_lock(path: &Path) -> Arc<Mutex<()>> {
    let mut locks = PREVIEW_LOCKS
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    locks.retain(|_, lock| lock.strong_count() > 0);
    if let Some(lock) = locks.get(path).and_then(Weak::upgrade) {
        return lock;
    }
    let lock = Arc::new(Mutex::new(()));
    locks.insert(path.to_path_buf(), Arc::downgrade(&lock));
    lock
}

fn read_video_info(source: &Path) -> AppResult<VideoInfo> {
    let output = Command::new(&*FFPROBE)
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=index,codec_type,codec_name,pix_fmt,width,height,duration,avg_frame_rate:stream_disposition=attached_pic:format=format_name,duration",
            "-of",
            "json",
        ])
        .arg(source)
        .output()
        .map_err(|error| AppError::Ffprobe(format!("无法读取视频信息: {error}")))?;
    if !output.status.success() {
        return Err(AppError::Ffprobe(
            String::from_utf8_lossy(&output.stderr).trim().into(),
        ));
    }
    parse_video_info(&output.stdout)
}

fn parse_video_info(json: &[u8]) -> AppResult<VideoInfo> {
    let probe: ProbeOutput = serde_json::from_slice(json)
        .map_err(|error| AppError::Ffprobe(format!("视频信息解析失败: {error}")))?;
    let stream = probe
        .streams
        .iter()
        .find(|stream| {
            stream.codec_type.as_deref() == Some("video")
                && stream.disposition.as_ref().and_then(|d| d.attached_pic) != Some(1)
                && stream.width.unwrap_or(0) > 0
                && stream.height.unwrap_or(0) > 0
        })
        .ok_or_else(|| {
            AppError::Invalid("文件中没有可预览的视频流（音频或封面图片不属于视频）".into())
        })?;
    let duration_seconds = probe
        .format
        .as_ref()
        .and_then(|format| positive_duration(format.duration.as_deref()))
        .or_else(|| positive_duration(stream.duration.as_deref()))
        .ok_or_else(|| AppError::Invalid("无法获取有效的视频时长".into()))?;
    Ok(VideoInfo {
        stream_index: stream.index,
        has_audio: probe
            .streams
            .iter()
            .any(|s| s.codec_type.as_deref() == Some("audio")),
        fps: stream
            .avg_frame_rate
            .as_deref()
            .and_then(|rate| rate.split_once('/'))
            .and_then(|(n, d)| Some(n.parse::<f64>().ok()? / d.parse::<f64>().ok()?))
            .filter(|fps| fps.is_finite() && *fps > 0.0)
            .unwrap_or(30.0),
        codec: stream.codec_name.clone().unwrap_or_default(),
        pixel_format: stream.pix_fmt.clone().unwrap_or_default(),
        width: stream.width.unwrap_or(0),
        container: probe
            .format
            .and_then(|format| format.format_name)
            .unwrap_or_default(),
        duration_seconds,
    })
}

fn positive_duration(value: Option<&str>) -> Option<f64> {
    value
        .and_then(|value| value.parse::<f64>().ok())
        .filter(|value| value.is_finite() && *value > 0.0)
}

fn can_preview_directly(source: &Path, info: &VideoInfo) -> bool {
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    matches!(extension.as_str(), "mp4" | "m4v" | "mov")
        && info
            .container
            .split(',')
            .any(|container| matches!(container, "mov" | "mp4" | "m4v"))
        && info.codec == "h264"
        && info.pixel_format == "yuv420p"
}

fn valid_cached_preview(path: &Path) -> bool {
    if !std::fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.len() > 0)
        .unwrap_or(false)
    {
        return false;
    }
    read_video_info(path)
        .map(|info| can_preview_directly(path, &info) && info.width <= 1280)
        .unwrap_or(false)
}

fn source_fingerprint(source: &Path) -> AppResult<String> {
    let metadata = std::fs::metadata(source)?;
    Ok(cache_key(source, metadata.len(), metadata.modified()?))
}

fn cache_key(source: &Path, size: u64, modified: SystemTime) -> String {
    let stamp = match modified.duration_since(UNIX_EPOCH) {
        Ok(duration) => format!("{}", duration.as_nanos()),
        Err(error) => format!("-{}", error.duration().as_nanos()),
    };
    let raw = format!(
        "{CACHE_VERSION}\0{}\0{size}\0{stamp}",
        source.to_string_lossy()
    );
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in raw.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

struct TemporaryFile(PathBuf);

impl Drop for TemporaryFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn fixture(codec: &str, pixel_format: &str, container: &str, duration: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "streams": [{"index": 0, "codec_type": "video", "codec_name": codec,
                "pix_fmt": pixel_format, "width": 2560, "height": 1440,
                "disposition": {"attached_pic": 0}}],
            "format": {"format_name": container, "duration": duration}
        }))
        .unwrap()
    }

    #[test]
    fn direct_preview_requires_supported_container_codec_and_pixel_format() {
        let info = parse_video_info(&fixture(
            "h264",
            "yuv420p",
            "mov,mp4,m4a,3gp,3g2,mj2",
            "2.5",
        ))
        .unwrap();
        assert!(can_preview_directly(Path::new("/video.MP4"), &info));
        assert!(!can_preview_directly(Path::new("/video.mkv"), &info));
        for (codec, pixel_format, container) in [
            ("vp9", "yuv420p", "matroska,webm"),
            ("h264", "yuv420p10le", "mov,mp4"),
            ("h264", "yuv444p", "mov,mp4"),
            ("h264", "yuv420p", "matroska,webm"),
        ] {
            let info = parse_video_info(&fixture(codec, pixel_format, container, "2.5")).unwrap();
            assert!(!can_preview_directly(Path::new("/disguised.mp4"), &info));
        }
    }

    #[test]
    fn rejects_audio_cover_art_and_invalid_duration() {
        for json in [
            r#"{"streams":[{"index":0,"codec_type":"audio"}],"format":{"duration":"1"}}"#,
            r#"{"streams":[{"index":0,"codec_type":"video","width":10,"height":10,"disposition":{"attached_pic":1}}],"format":{"duration":"1"}}"#,
        ] {
            assert!(parse_video_info(json.as_bytes())
                .err()
                .unwrap()
                .to_string()
                .contains("没有可预览的视频流"));
        }
        for duration in ["NaN", "inf", "0", "-1", "N/A"] {
            assert!(parse_video_info(&fixture("h264", "yuv420p", "mp4", duration)).is_err());
        }
    }

    #[test]
    fn cache_key_uses_full_path_size_and_subsecond_modification_time() {
        let path = Path::new("/first/video.mkv");
        let modified = UNIX_EPOCH + Duration::from_secs(1);
        let key = cache_key(path, 100, modified);
        assert_ne!(
            key,
            cache_key(Path::new("/second/video.mkv"), 100, modified)
        );
        assert_ne!(key, cache_key(path, 101, modified));
        assert_ne!(
            key,
            cache_key(path, 100, modified + Duration::from_nanos(1))
        );
    }

    #[test]
    #[ignore = "requires installed ffmpeg and ffprobe; set GIFCUT_PREVIEW_TEST_SOURCE for a real video"]
    fn transcodes_real_video_and_reuses_complete_cache() {
        let source =
            std::env::var("GIFCUT_PREVIEW_TEST_SOURCE").expect("set GIFCUT_PREVIEW_TEST_SOURCE");
        let cache = std::env::var_os("GIFCUT_PREVIEW_TEST_CACHE")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                std::env::temp_dir()
                    .join("gifcut-preview-regression")
                    .join(uuid::Uuid::new_v4().to_string())
            });
        let result = prepare(Path::new(&source), &cache, true).unwrap();
        assert!(result.converted);
        let output = Path::new(&result.path);
        let before = std::fs::metadata(output).unwrap().modified().unwrap();
        let info = read_video_info(output).unwrap();
        assert_eq!(info.codec, "h264");
        assert_eq!(result.has_audio, info.has_audio);
        assert!(result.clock.fps > 0.0);
        if let Some(times) = &result.clock.times {
            assert_eq!(times[0], 0.0);
            assert!(times.windows(2).all(|pair| pair[0] < pair[1]));
        }
        assert_eq!(info.pixel_format, "yuv420p");
        assert!(info.width <= 1280);
        assert!((info.duration_seconds - result.duration_seconds).abs() < 0.2);
        let cached = prepare(Path::new(&source), &cache, true).unwrap();
        assert_eq!(cached.path, result.path);
        assert_eq!(
            before,
            std::fs::metadata(output).unwrap().modified().unwrap()
        );
        let native = prepare(output, &cache, false).unwrap();
        assert!(!native.converted);
        assert_eq!(native.path, result.path);
        assert!(!std::fs::read_dir(&cache).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .contains("partial")));
        println!(
            "validated preview: {} ({} seconds)",
            result.path, result.duration_seconds
        );
    }
}
