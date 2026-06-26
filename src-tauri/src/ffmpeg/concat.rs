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
