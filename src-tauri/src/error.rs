use thiserror::Error;

#[derive(Error, Debug)]
pub enum AppError {
    #[error("源视频不存在: {0}")]
    SourceMissing(String),
    #[error("输出目录不可用: {0}")]
    OutputDirBad(String),
    #[error("ffmpeg 执行失败: {0}")]
    Ffmpeg(String),
    #[error("ffprobe 执行失败: {0}")]
    Ffprobe(String),
    #[error("参数错误: {0}")]
    Invalid(String),
    #[error("IO: {0}")]
    Io(#[from] std::io::Error),
}

impl From<AppError> for String {
    fn from(e: AppError) -> Self {
        e.to_string()
    }
}

pub type AppResult<T> = Result<T, AppError>;
