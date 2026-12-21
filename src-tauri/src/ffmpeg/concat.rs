use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::error::{AppError, AppResult};
use crate::ffmpeg::locate::FFMPEG;

pub fn concat_mp4_files(inputs: &[PathBuf], out_path: &Path) -> AppResult<()> {
    if inputs.is_empty() {
        return Err(AppError::Invalid("没有可合并的片段".into()));
    }

    let list_path = tmp_concat_list_path();
    let result = (|| {
        write_concat_list(&list_path, inputs)?;

        let out_path_str = out_path
            .to_str()
            .ok_or_else(|| AppError::Invalid(format!("输出路径含非法字符: {out_path:?}")))?;

        let output = Command::new(&*FFMPEG)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                // Preserve the concat demuxer's video PTS=0. Its first AAC packet
                // has a negative priming timestamp; normalizing that packet to
                // zero would delay the video by ~21ms and leave a blank opening.
                "-copyts",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                list_path.to_str().ok_or_else(|| {
                    AppError::Invalid(format!("临时列表路径含非法字符: {list_path:?}"))
                })?,
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                out_path_str,
            ])
            .output()
            .map_err(|e| AppError::Ffmpeg(format!("合并启动失败: {e}")))?;

        if !output.status.success() {
            return Err(AppError::Ffmpeg(format!(
                "合并失败: {}",
                String::from_utf8_lossy(&output.stderr)
            )));
        }

        Ok(())
    })();

    let _ = std::fs::remove_file(&list_path);
    result
}

fn write_concat_list(list_path: &Path, inputs: &[PathBuf]) -> AppResult<()> {
    let mut file = std::fs::File::create(list_path)?;
    for input in inputs {
        writeln!(file, "file '{}'", escape_concat_path(input))?;
    }
    Ok(())
}

fn escape_concat_path(path: &Path) -> String {
    path.to_string_lossy().replace('\'', "'\\''")
}

fn tmp_concat_list_path() -> PathBuf {
    std::env::temp_dir().join(format!("gifcut-concat-{}.txt", uuid::Uuid::new_v4()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::locate::FFPROBE;
    use crate::ffmpeg::mp4;
    use crate::types::Mp4Quality;

    struct TempDir(PathBuf);

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn first_frame(path: &Path) -> Vec<u8> {
        let output = Command::new(&*FFMPEG)
            .args(["-v", "error", "-i"])
            .arg(path)
            .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(!output.stdout.is_empty());
        output.stdout
    }

    #[test]
    #[ignore = "requires ffmpeg with libx264/AAC and ffprobe"]
    fn concat_keeps_first_video_frame_at_zero_with_aac_priming() {
        let dir = TempDir(
            std::env::temp_dir().join(format!("gifcut-concat-test-{}", uuid::Uuid::new_v4())),
        );
        std::fs::create_dir(&dir.0).unwrap();
        let segment = dir.0.join("segment.mp4");
        let output = Command::new(&*FFMPEG)
            .args([
                "-v",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=64x48:rate=24:duration=1",
                "-f",
                "lavfi",
                "-i",
                "sine=sample_rate=48000:duration=1",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
            ])
            .arg(&segment)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );

        // Cover the merged export path with one/two selected ranges, audio,
        // and reverse. The separately exported opening range is the frame oracle.
        let source = segment.to_str().unwrap();
        let ranges = [(0.0, 0.5), (0.5, 1.0)];
        for (count, audio, reverse) in [
            (1, true, false),
            (2, true, false),
            (2, false, false),
            (2, true, true),
            (2, false, true),
        ] {
            let case = format!("count-{count}-audio-{audio}-reverse-{reverse}");
            let merged = dir.0.join(format!("merged-{case}.mp4"));
            mp4::export_mp4_segments(
                source,
                &ranges[..count],
                64,
                Mp4Quality::Standard,
                audio,
                reverse,
                &merged,
            )
            .unwrap();
            let (start, end) = ranges[if reverse { count - 1 } else { 0 }];
            let expected = dir.0.join(format!("expected-{case}.mp4"));
            mp4::export_mp4(
                source,
                start,
                end,
                64,
                Mp4Quality::Standard,
                audio,
                reverse,
                &expected,
            )
            .unwrap();
            let probe = Command::new(&*FFPROBE)
                .args([
                    "-v",
                    "error",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=start_time,nb_frames",
                    "-of",
                    "json",
                ])
                .arg(&merged)
                .output()
                .unwrap();
            assert!(probe.status.success());
            let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
            let video = &info["streams"][0];
            let start: f64 = video["start_time"].as_str().unwrap().parse().unwrap();
            assert!(
                start.abs() < 0.000_001,
                "{case}: first video frame starts at {start}s"
            );
            assert_eq!(
                video["nb_frames"].as_str().unwrap(),
                (12 * count).to_string()
            );
            assert_eq!(first_frame(&expected), first_frame(&merged), "{case}");
        }
    }
}
