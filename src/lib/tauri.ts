import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type {
  ShotSegment,
  ExportRequest,
  ExportResult,
  DetectMode,
  ExportImagesRequest,
  ExportImagesResult,
} from '../types';

export async function selectVideo(): Promise<string | null> {
  const result = await open({
    multiple: false,
    filters: [
      {
        name: 'Video',
        extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi'],
      },
    ],
  });
  if (typeof result === 'string') return result;
  return null;
}

export async function selectOutputDir(): Promise<string | null> {
  const result = await open({ directory: true, multiple: false });
  if (typeof result === 'string') return result;
  return null;
}

export async function detectVideoShots(
  sourcePath: string,
  mode: DetectMode = 'scene'
): Promise<ShotSegment[]> {
  return invoke<ShotSegment[]>('detect_video_shots', { sourcePath, mode });
}

export async function exportShotSegments(
  request: ExportRequest
): Promise<ExportResult> {
  return invoke<ExportResult>('export_shot_segments', { request });
}

export async function exportShotImages(
  request: ExportImagesRequest
): Promise<ExportImagesResult> {
  return invoke<ExportImagesResult>('export_shot_images', { request });
}

export async function saveSingleFrame(args: {
  sourcePath: string;
  timeSeconds: number;
  outputDir: string;
  width: number;
  format: 'png' | 'jpg';
  quality: number;
}): Promise<string> {
  return invoke<string>('save_single_frame', args);
}

export async function deleteCapturedFile(path: string): Promise<void> {
  return invoke<void>('delete_captured_file', { path });
}

export function toAssetUrl(absPath: string): string {
  return convertFileSrc(absPath);
}
