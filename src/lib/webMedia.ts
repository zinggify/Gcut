import type { DetectMode, ExportImagesRequest, ExportImagesResult, ImageFormat, ShotSegment } from '../types';
import { fallbackClock, type FrameClock } from './frames';
import { timestampMs, videoStem } from './format';
import { downloadWebFiles, type WebSaveDestination } from './webDownload';

interface Capture {
  name: string;
  url: string;
  blob: Blob;
}

interface WebPreview {
  path: string;
  durationSeconds: number;
  clock: FrameClock;
  hasAudio?: boolean;
  converted: boolean;
}

interface WebSource {
  path: string;
  file: File;
  url: string;
  captures: Map<string, Capture>;
  autoFrames: Map<string, { path: string; timeSeconds: number }>;
  segments: Map<DetectMode, Promise<ShotSegment[]>>;
  preview: Promise<WebPreview> | null;
  converted: Promise<WebPreview> | null;
  convertedUrl: string | null;
  convertedBlob: Blob | null;
  abort: AbortController;
}

let activeSource: WebSource | null = null;
let sourceId = 0;
const DECODE_ERROR = '当前浏览器无法解码这个视频。请改用 H.264 编码的 MP4，或尝试其他浏览器。';

export function clearWebVideo(): void {
  if (!activeSource) return;
  activeSource.abort.abort();
  URL.revokeObjectURL(activeSource.url);
  if (activeSource.convertedUrl) URL.revokeObjectURL(activeSource.convertedUrl);
  for (const capture of activeSource.captures.values()) URL.revokeObjectURL(capture.url);
  activeSource = null;
}

export function registerWebVideo(file: File): string {
  clearWebVideo();
  const path = `local/${++sourceId}/${file.name}`;
  activeSource = {
    path, file, url: URL.createObjectURL(file), captures: new Map(), autoFrames: new Map(), segments: new Map(),
    preview: null, converted: null, convertedUrl: null, convertedBlob: null, abort: new AbortController()
  };
  return path;
}

export function selectWebVideo(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'video/*,.mp4,.mov,.m4v,.webm,.mkv,.avi';
    input.hidden = true;
    const finish = () => {
      const file = input.files?.[0];
      input.remove();
      resolve(file ? registerWebVideo(file) : null);
    };
    input.onchange = finish;
    input.oncancel = finish;
    document.body.append(input);
    input.click();
  });
}

function requireSource(path: string): WebSource {
  if (!activeSource || activeSource.path !== path) throw new Error('视频已更换，请重新操作。');
  return activeSource;
}

export function getWebVideoFile(sourcePath: string): File {
  return requireSource(sourcePath).file;
}

export function getWebVideoUrl(sourcePath: string): string {
  const source = requireSource(sourcePath);
  return source.convertedUrl ?? source.url;
}

// Subscribe before changing src/currentTime so cached files and instant seeks also signal completion.
function waitForMedia(video: HTMLVideoElement, event: string, action: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      video.removeEventListener(event, done);
      video.removeEventListener('error', fail);
    };
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error(DECODE_ERROR)); };
    const timeout = window.setTimeout(fail, 20000);
    video.addEventListener(event, done);
    video.addEventListener('error', fail);
    try { action(); } catch { fail(); }
  });
}

export function releaseWebVideoElement(video: HTMLVideoElement): void {
  video.pause();
  video.removeAttribute('src');
  video.load();
}

async function openDecoder(url: string): Promise<HTMLVideoElement> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    await waitForMedia(video, 'loadeddata', () => { video.src = url; });
    if (!Number.isFinite(video.duration)) {
      // Some locally recorded WebM files omit duration metadata until the final timestamp is read.
      await waitForMedia(video, 'seeked', () => { video.currentTime = 1e10; });
      await waitForMedia(video, 'seeked', () => { video.currentTime = 0; });
    }
    if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration) || video.duration <= 0) {
      throw new Error(DECODE_ERROR);
    }
    return video;
  } catch (error) {
    releaseWebVideoElement(video);
    throw error;
  }
}

async function probePreview(source: WebSource, path: string, converted: boolean, blob = source.file as Blob): Promise<WebPreview> {
  const video = await openDecoder(path);
  try {
    requireSource(source.path);
    const { readPreviewTracks } = await import('./webSequentialFrames');
    const tracks = await readPreviewTracks(blob, video.duration, source.abort.signal).catch(() => ({ clock: fallbackClock }));
    requireSource(source.path);
    return { path, durationSeconds: video.duration, converted, ...tracks };
  } finally {
    releaseWebVideoElement(video);
  }
}

function convertedPreview(source: WebSource): Promise<WebPreview> {
  if (source.converted) return source.converted;
  source.converted = (async () => {
    const { convertWebPreview } = await import('./webPreview');
    requireSource(source.path);
    const blob = await convertWebPreview(source.file, source.abort.signal);
    requireSource(source.path);
    const url = URL.createObjectURL(blob);
    try {
      const preview = await probePreview(source, url, true, blob);
      source.convertedUrl = url;
      source.convertedBlob = blob;
      return preview;
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  })();
  return source.converted;
}

export async function prepareWebVideoPreview(sourcePath: string, forceTranscode = false): Promise<WebPreview> {
  const source = requireSource(sourcePath);
  if (forceTranscode) source.preview = convertedPreview(source);
  if (!source.preview) {
    source.preview = probePreview(source, source.url, false).catch(() => {
      requireSource(sourcePath);
      return convertedPreview(source);
    });
  }
  return source.preview;
}

export async function openWebVideo(sourcePath: string): Promise<HTMLVideoElement> {
  const preview = await prepareWebVideoPreview(sourcePath);
  requireSource(sourcePath);
  return openDecoder(preview.path);
}

export async function seekWebVideo(video: HTMLVideoElement, timeSeconds: number): Promise<void> {
  if (!Number.isFinite(timeSeconds)) throw new Error('时间点无效');
  const time = Math.max(0, Math.min(video.duration - 0.0001, timeSeconds));
  if (!video.seeking && Math.abs(time - video.currentTime) < 0.00001 && video.readyState >= 2) return;
  await waitForMedia(video, 'seeked', () => { video.currentTime = time; });
}

function canvasAtWidth(video: HTMLVideoElement, width: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(canvas.width * video.videoHeight / video.videoWidth));
  return canvas;
}

function contextFor(canvas: HTMLCanvasElement, readOften = false): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: readOften });
  if (!ctx) throw new Error('浏览器无法读取视频画面。');
  return ctx;
}

export async function captureWebFrame(
  video: HTMLVideoElement, timeSeconds: number, width: number, format: ImageFormat, quality: number
): Promise<Blob> {
  await seekWebVideo(video, timeSeconds);
  const canvas = canvasAtWidth(video, Math.max(120, Math.min(width, 3840)));
  contextFor(canvas).drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('浏览器未能生成图片，请尝试较小宽度。')),
      format === 'png' ? 'image/png' : 'image/jpeg', Math.min(1, Math.max(0.01, quality / 100)));
  });
}

function difference(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  }
  return sum / (a.length / 4 * 3 * 255);
}

function analysisFrame(video: HTMLVideoElement, ctx: CanvasRenderingContext2D) {
  ctx.drawImage(video, 0, 0, ctx.canvas.width, ctx.canvas.height);
  return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
}

async function* seekFrames(
  video: HTMLVideoElement, times: number[], ctx: CanvasRenderingContext2D, sourcePath: string
): AsyncGenerator<Uint8ClampedArray> {
  for (const time of times) {
    requireSource(sourcePath);
    await seekWebVideo(video, time);
    yield analysisFrame(video, ctx);
  }
}

export interface WebDetectProgress {
  sourcePath: string;
  phase: 'scan' | 'thumbnails' | 'captures';
  current: number;
  total: number;
}

function reportDetectProgress(detail: WebDetectProgress): void {
  const interval = Math.max(1, Math.ceil(detail.total / 100));
  if (detail.current % interval === 0 || detail.current === detail.total) {
    window.dispatchEvent(new CustomEvent<WebDetectProgress>('gcut-detect-progress', { detail }));
  }
}

async function findCuts(
  video: HTMLVideoElement,
  times: number[],
  frames: AsyncIterable<Uint8ClampedArray>,
  ctx: CanvasRenderingContext2D,
  threshold: number,
  sourcePath: string
): Promise<number[]> {
  const cuts = [0];
  let previous: Uint8ClampedArray | null = null;
  let previousChange = 0;
  let index = 0;
  const report = (current: number) => reportDetectProgress({ sourcePath, phase: 'scan', current, total: times.length });
  report(0);
  for await (const frame of frames) {
    requireSource(sourcePath);
    const time = times[index];
    if (previous) {
      const change = difference(previous, frame);
      if (change > Math.max(threshold, previousChange * 1.65) && time - cuts[cuts.length - 1] >= 0.4) {
        let left = times[index - 1];
        let right = time;
        // Keep the final cut aligned with the same player timeline the editor uses.
        while (right - left > 0.03) {
          requireSource(sourcePath);
          const mid = (left + right) / 2;
          await seekWebVideo(video, mid);
          const candidate = analysisFrame(video, ctx);
          if (difference(candidate, previous) <= difference(candidate, frame)) left = mid;
          else right = mid;
        }
        if (right - cuts[cuts.length - 1] >= 0.4 && video.duration - right >= 0.3) cuts.push(right);
      }
      previousChange = change;
    }
    previous = frame;
    report(++index);
  }
  if (index !== times.length) throw new Error('读取视频时缺少画面。');
  return cuts;
}

async function analyzeVideo(sourcePath: string, mode: DetectMode): Promise<ShotSegment[]> {
  const video = await openWebVideo(sourcePath);
  try {
    const source = requireSource(sourcePath);
    const signal = source.abort.signal;
    const analysisCanvas = document.createElement('canvas');
    analysisCanvas.width = 48;
    analysisCanvas.height = 27;
    const analyzer = contextFor(analysisCanvas, true);
    const duration = video.duration;
    const step = Math.max(0.125, duration / 2400);
    const times = Array.from({ length: Math.ceil(duration / step) }, (_, i) => i * step);
    const threshold = mode === 'keyframe' ? 0.12 : 0.16;
    let cuts: number[] | undefined;
    if (typeof VideoDecoder !== 'undefined') {
      try {
        const { sequentialFrames } = await import('./webSequentialFrames');
        const frames = sequentialFrames(source.convertedBlob ?? source.file, times, analyzer, signal);
        cuts = await findCuts(video, times, frames, analyzer, threshold, sourcePath);
      } catch {
        // Some browser-playable codecs and container timelines are not exposed through WebCodecs.
        requireSource(sourcePath);
      }
    }
    if (!cuts) {
      const frames = seekFrames(video, times, analyzer, sourcePath);
      cuts = await findCuts(video, times, frames, analyzer, threshold, sourcePath);
    }

    const thumbnail = canvasAtWidth(video, 400);
    const thumbCtx = contextFor(thumbnail);
    const shots: ShotSegment[] = [];
    reportDetectProgress({ sourcePath, phase: 'thumbnails', current: 0, total: cuts.length });
    for (let i = 0; i < cuts.length; i++) {
      requireSource(sourcePath);
      const start = cuts[i];
      const end = i + 1 < cuts.length ? cuts[i + 1] - 0.05 : duration;
      await seekWebVideo(video, (start + end) / 2);
      thumbCtx.drawImage(video, 0, 0, thumbnail.width, thumbnail.height);
      shots.push({ id: `shot-${i + 1}`, index: i + 1, startSeconds: start, endSeconds: end,
        durationSeconds: end - start, thumbPath: thumbnail.toDataURL('image/jpeg', 0.83) });
      reportDetectProgress({ sourcePath, phase: 'thumbnails', current: i + 1, total: cuts.length });
    }
    return shots;
  } finally {
    releaseWebVideoElement(video);
  }
}

export async function detectWebVideoShots(sourcePath: string, mode: DetectMode = 'scene'): Promise<ShotSegment[]> {
  const source = requireSource(sourcePath);
  const existing = source.segments.get(mode);
  if (existing) return existing;
  const analyzing = analyzeVideo(sourcePath, mode);
  source.segments.set(mode, analyzing);
  try {
    return await analyzing;
  } catch (error) {
    source.segments.delete(mode);
    throw error;
  }
}

function stageCapture(sourcePath: string, stem: string, ext: ImageFormat, blob: Blob): string {
  const { captures } = requireSource(sourcePath);
  let name = `${stem}.${ext}`;
  let n = 2;
  while (captures.has(`${sourcePath}/${name}`)) name = `${stem}_${n++}.${ext}`;
  const path = `${sourcePath}/${name}`;
  captures.set(path, { blob, name, url: URL.createObjectURL(blob) });
  return path;
}

export function webAssetUrl(path: string): string {
  return activeSource?.captures.get(path)?.url ?? path;
}

export async function webDeleteCapturedFile(path: string): Promise<void> {
  const source = activeSource;
  const capture = source?.captures.get(path);
  if (!capture || !source) return;
  URL.revokeObjectURL(capture.url);
  source.captures.delete(path);
  for (const [key, frame] of source.autoFrames) {
    if (frame.path === path) source.autoFrames.delete(key);
  }
}

export async function webSaveSingleFrame(args: {
  sourcePath: string; timeSeconds: number; outputDir: string; width: number; format: ImageFormat; quality: number;
}): Promise<string> {
  const video = await openWebVideo(args.sourcePath);
  try {
    const blob = await captureWebFrame(video, args.timeSeconds, args.width, args.format, args.quality);
    const stem = `${videoStem(args.sourcePath)}__t${timestampMs(args.timeSeconds)}`;
    return stageCapture(args.sourcePath, stem, args.format, blob);
  } finally {
    releaseWebVideoElement(video);
  }
}

// Compare five samples to the shot's average RGB histogram. Center-biased ties
// keep the timecode predictable for static footage; transient frames are less likely to win.
async function representativeTime(
  video: HTMLVideoElement, ctx: CanvasRenderingContext2D, start: number, end: number
): Promise<number> {
  const fractions = [0.1, 0.3, 0.5, 0.7, 0.9];
  const counts: Uint32Array[] = [];
  const average = new Float64Array(48);
  for (const fraction of fractions) {
    await seekWebVideo(video, start + fraction * (end - start));
    const pixels = analysisFrame(video, ctx);
    const histogram = new Uint32Array(48);
    for (let i = 0; i < pixels.length; i += 4) {
      histogram[pixels[i] >> 4]++;
      histogram[16 + (pixels[i + 1] >> 4)]++;
      histogram[32 + (pixels[i + 2] >> 4)]++;
    }
    for (let i = 0; i < histogram.length; i++) average[i] += histogram[i] / fractions.length;
    counts.push(histogram);
  }
  let best = 2;
  let bestScore = Infinity;
  for (const i of [2, 1, 3, 0, 4]) {
    const score = counts[i].reduce((sum, value, bin) => sum + (value - average[bin]) ** 2, 0);
    if (score < bestScore) { best = i; bestScore = score; }
  }
  return start + fractions[best] * (end - start);
}

export async function webExportImages(request: ExportImagesRequest): Promise<ExportImagesResult> {
  const video = await openWebVideo(request.sourcePath);
  try {
    const result: ExportImagesResult = { files: [], errors: [] };
    const ctx = contextFor(canvasAtWidth(video, 48), true);
    const progress = (current: number) => reportDetectProgress({
      sourcePath: request.sourcePath, phase: 'captures', current, total: request.segments.length
    });
    progress(0);
    for (const [i, seg] of request.segments.entries()) {
      const source = requireSource(request.sourcePath);
      const key = [seg.startSeconds, seg.endSeconds, request.width, request.format, request.quality].join('/');
      const existing = source.autoFrames.get(key);
      if (existing && source.captures.has(existing.path)) {
        result.files.push({ segmentIndex: seg.index, ...existing });
        progress(i + 1);
        continue;
      }
      const stem = `${videoStem(request.sourcePath)}__t${timestampMs(seg.startSeconds)}-${timestampMs(seg.endSeconds)}`;
      try {
        const timeSeconds = await representativeTime(video, ctx, seg.startSeconds, seg.endSeconds);
        const blob = await captureWebFrame(video, timeSeconds, request.width, request.format, request.quality);
        const path = stageCapture(request.sourcePath, stem, request.format, blob);
        source.autoFrames.set(key, { path, timeSeconds });
        result.files.push({ segmentIndex: seg.index, path, timeSeconds });
      } catch (error) {
        result.errors.push(`镜头 #${seg.index}：${String(error)}`);
      }
      progress(i + 1);
    }
    return result;
  } finally {
    releaseWebVideoElement(video);
  }
}

export async function downloadWebCaptures(paths: string[], destination?: WebSaveDestination): Promise<void> {
  const source = activeSource;
  if (!source || !paths.length) throw new Error('请先截取关键帧。');
  const files = paths.map(path => {
    const capture = source.captures.get(path);
    if (!capture) throw new Error('截帧已移除，请重新截取。');
    return capture;
  });
  await downloadWebFiles(files, `${videoStem(source.path)}_关键帧`, destination);
}
