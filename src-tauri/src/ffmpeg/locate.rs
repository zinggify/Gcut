use once_cell::sync::Lazy;
use std::path::PathBuf;

pub static FFMPEG: Lazy<PathBuf> = Lazy::new(|| resolve("ffmpeg", "GIFCUT_FFMPEG"));
pub static FFPROBE: Lazy<PathBuf> = Lazy::new(|| resolve("ffprobe", "GIFCUT_FFPROBE"));

fn resolve(name: &str, env_var: &str) -> PathBuf {
    if let Ok(p) = std::env::var(env_var) {
        let pb = PathBuf::from(p);
        if pb.exists() {
            return pb;
        }
    }
    for candidate in [
        format!("/opt/homebrew/bin/{}", name),
        format!("/usr/local/bin/{}", name),
        format!("/usr/bin/{}", name),
    ] {
        let pb = PathBuf::from(&candidate);
        if pb.exists() {
            return pb;
        }
    }
    PathBuf::from(name)
}
