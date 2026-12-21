use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ShotSegment {
    pub id: String,
    pub index: u32,
    pub start_seconds: f64,
    pub end_seconds: f64,
    pub duration_seconds: f64,
    pub thumb_path: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OutputFormat {
    Gif,
    Mp4,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mp4Quality {
    High,
    Standard,
    Small,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ImageFormat {
    Png,
    Jpg,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportImagesRequest {
    pub source_path: String,
    pub output_dir: String,
    pub width: u32,
    pub format: ImageFormat,
    pub quality: u32, // 1-100，JPG 用
    pub segments: Vec<ExportSegmentInput>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportedImage {
    pub segment_index: u32,
    pub path: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportImagesResult {
    pub files: Vec<ExportedImage>,
    pub errors: Vec<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GifOptions {
    pub fps: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Mp4Options {
    pub quality: Mp4Quality,
    pub include_audio: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportSegmentInput {
    pub index: u32,
    pub start_seconds: f64,
    pub end_seconds: f64,
    /// 仅图片导出用：用户指定的代表帧时间点
    #[serde(default)]
    pub picked_time_seconds: Option<f64>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub source_path: String,
    pub output_dir: String,
    pub output_width: u32,
    #[serde(default)]
    pub reverse: bool,
    pub formats: Vec<OutputFormat>,
    pub gif_options: Option<GifOptions>,
    pub mp4_options: Option<Mp4Options>,
    pub segments: Vec<ExportSegmentInput>,
    #[serde(default)]
    pub merge_segments: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportedFile {
    pub segment_index: u32,
    pub format: OutputFormat,
    pub path: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub files: Vec<ExportedFile>,
    pub errors: Vec<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressPayload {
    pub current: u32,
    pub total: u32,
    pub segment_index: u32,
    pub format: OutputFormat,
}
