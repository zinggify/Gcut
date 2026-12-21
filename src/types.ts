export interface ShotSegment {
  id: string;
  index: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  thumbPath: string;
}

export interface ShotInState extends ShotSegment {
  refreshThumb?: boolean;
  originalStartSeconds: number;
  originalEndSeconds: number;
}

export type OutputFormat = 'gif' | 'mp4';
export type Mp4Quality = 'high' | 'standard' | 'small';
export type DetectMode = 'scene' | 'keyframe';
export type ImageFormat = 'png' | 'jpg';

export interface GifOptions {
  fps: number;
}

export interface Mp4Options {
  quality: Mp4Quality;
  includeAudio: boolean;
}

export interface ExportSegmentInput {
  index: number;
  startSeconds: number;
  endSeconds: number;
}

export interface ExportRequest {
  sourcePath: string;
  outputDir: string;
  outputWidth: number;
  reverse: boolean;
  formats: OutputFormat[];
  gifOptions: GifOptions | null;
  mp4Options: Mp4Options | null;
  segments: ExportSegmentInput[];
  mergeSegments: boolean;
}

export interface ExportedFile {
  segmentIndex: number;
  format: OutputFormat;
  path: string;
}

export interface ExportResult {
  files: ExportedFile[];
  errors: string[];
}

export interface ExportImagesRequest {
  sourcePath: string;
  outputDir: string;
  width: number;
  format: ImageFormat;
  quality: number;
  segments: ExportSegmentInput[];
}

export interface ExportedImage {
  segmentIndex: number;
  path: string;
  timeSeconds?: number;
}

export interface ExportImagesResult {
  files: ExportedImage[];
  errors: string[];
}

export interface CapturedFrame {
  id: string;
  timeSeconds: number;
  path: string;
}

export interface ExportProgressPayload {
  current: number;
  total: number;
  segmentIndex: number;
  format: OutputFormat;
}
