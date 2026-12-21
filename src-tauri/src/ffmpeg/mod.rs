pub mod concat;
pub mod gif;
pub mod keyframe;
pub mod locate;
pub mod mp4;
pub mod preview;
pub mod probe;
pub mod scene;
pub mod thumb;

#[cfg(test)]
mod tests {
    use super::{gif, locate::FFPROBE, mp4, scene};
    use crate::types::Mp4Quality;
    use std::path::Path;
    use std::process::Command;

    fn streams(path: &Path) -> Vec<serde_json::Value> {
        let output = Command::new(&*FFPROBE)
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_name,width,nb_frames",
                "-of",
                "json",
            ])
            .arg(path)
            .output()
            .unwrap();
        assert!(output.status.success());
        let probe: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        probe["streams"].as_array().unwrap().clone()
    }

    #[test]
    #[ignore = "requires repo example and FFmpeg with H.264, AAC and GIF"]
    fn voyage_trim_merge_and_reverse_gif() {
        let source = concat!(env!("CARGO_MANIFEST_DIR"), "/../docs/examples/voyage.mp4");
        let shots = scene::detect_segments(source, 12.0).unwrap();
        assert_eq!(shots.len(), 6);
        let dir = std::env::temp_dir().join(format!("gcut-export-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let movie = dir.join("merged.mp4");
        let animation = dir.join("reverse.gif");
        mp4::export_mp4_segments(
            source,
            &[(2.25, 3.75), shots[3]],
            1280,
            Mp4Quality::Standard,
            true,
            false,
            &movie,
        )
        .unwrap();
        let video = streams(&movie);
        assert_eq!(video[0]["codec_name"], "h264");
        assert_eq!(video[0]["nb_frames"], "83");
        assert_eq!(video[1]["codec_name"], "aac");

        gif::export_gif(source, 2.25, 3.75, 480, 12, true, &animation).unwrap();
        let image = streams(&animation);
        assert_eq!(image[0]["width"], 480);
        assert_eq!(image[0]["nb_frames"], "18");
        println!("Tested exports in {}", dir.display());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
