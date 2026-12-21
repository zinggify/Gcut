import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { isBrowser } from './runtime';
import type { WebSaveDestination } from './webDownload';
import {
  selectWebVideo, prepareWebVideoPreview, detectWebVideoShots, webAssetUrl,
  webSaveSingleFrame, webDeleteCapturedFile, webExportImages,
} from './webMedia';
import type {
  ShotSegment,
  ExportRequest,
  ExportResult,
  DetectMode,
  ExportImagesRequest,
  ExportImagesResult,
} from '../types';

export async function selectVideo(): Promise<string | null> {
  if (isBrowser) return selectWebVideo();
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
  if (isBrowser) return detectWebVideoShots(sourcePath, mode);
  return invoke<ShotSegment[]>('detect_video_shots', { sourcePath, mode });
}

export interface VideoPreview {
  path: string;
  durationSeconds: number;
  converted: boolean;
}

export async function prepareVideoPreview(
  sourcePath: string,
  forceTranscode = false
): Promise<VideoPreview> {
  if (isBrowser) return prepareWebVideoPreview(sourcePath, forceTranscode);
  return invoke<VideoPreview>('prepare_video_preview', { sourcePath, forceTranscode });
}

export async function exportShotSegments(
  request: ExportRequest, destination?: WebSaveDestination
): Promise<ExportResult> {
  if (isBrowser) {
    const { webExportSegments } = await import('./webExport');
    return webExportSegments(request, destination);
  }
  return invoke<ExportResult>('export_shot_segments', { request });
}

export async function exportShotImages(
  request: ExportImagesRequest
): Promise<ExportImagesResult> {
  if (isBrowser) return webExportImages(request);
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
  if (isBrowser) return webSaveSingleFrame(args);
  return invoke<string>('save_single_frame', args);
}

export async function deleteCapturedFile(path: string): Promise<void> {
  if (isBrowser) return webDeleteCapturedFile(path);
  return invoke<void>('delete_captured_file', { path });
}

export function toAssetUrl(absPath: string): string {
  if (isBrowser) return webAssetUrl(absPath);
  return convertFileSrc(absPath);
}
