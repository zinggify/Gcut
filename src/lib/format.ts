import type { WebDetectProgress } from './webMedia';

export function formatDetectionProgress(progress: WebDetectProgress) {
  if (progress.phase === 'scan') return `识别镜头 ${Math.floor(100 * progress.current / Math.max(1, progress.total))}%`;
  return `${progress.phase === 'captures' ? '截取关键帧' : '生成缩略图'} ${progress.current}/${progress.total}`;
}

export function formatSeconds(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '0:00.00';
  const min = Math.floor(s / 60);
  const sec = s - min * 60;
  return `${min}:${sec.toFixed(2).padStart(5, '0')}`;
}

export function formatDuration(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '0.00s';
  return `${s.toFixed(2)}s`;
}

// Align filenames with the desktop history, even after subtracting a time origin.
export function timestampMs(seconds: number): number {
  return Math.floor(Math.max(0, seconds) * 1000 + 1e-6);
}

export function videoStem(absPath: string): string {
  const name = absPath.split(/[\\/]/).pop() ?? absPath;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function basename(absPath: string): string {
  return absPath.split(/[\\/]/).pop() ?? absPath;
}
