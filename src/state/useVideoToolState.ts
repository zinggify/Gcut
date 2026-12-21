import { fallbackClock, nearestFrame, type FrameClock } from '../lib/frames';
import { edit, type EditAction, type Snapshot, type HistoryEntry } from './edits';
import type { WebDetectProgress } from '../lib/webMedia';
import { useReducer } from 'react';
import { isBrowser } from '../lib/runtime';
import type {
  ShotInState,
  ShotSegment,
  Mp4Quality,
  ExportResult,
  ExportImagesResult,
  DetectMode,
  ImageFormat,
  CapturedFrame,
} from '../types';

export interface State extends Snapshot {
  clock: FrameClock;
  hasAudio: boolean;
  past: HistoryEntry[];
  future: HistoryEntry[];
  resumeTime: number | null;
  nextCutId: number;
  sourcePath: string | null;
  videoUrl: string | null;
  videoDurationSec: number;
  previewPreparing: boolean;
  previewConverted: boolean;
  previewError: string | null;

  detecting: boolean;
  detectionProgress: WebDetectProgress | null;
  detectError: string | null;
  detectMode: DetectMode;

  dragActive: boolean;

  outputDir: string | null;

  outputWidth: number;
  imageWidth: number;
  formats: { gif: boolean; mp4: boolean };
  mergeSegments: boolean;
  reverse: boolean;
  gif: { fps: number };
  mp4: { quality: Mp4Quality; includeAudio: boolean };
  image: { format: ImageFormat; quality: number };

  exporting: boolean;
  exportProgress: { current: number; total: number } | null;
  exportedCount: number;
  exportErrors: string[];

  // 关键帧模式：手动截取的单帧列表
  capturedFrames: CapturedFrame[];

  toast: { kind: 'success' | 'error' | 'info'; text: string } | null;
}

const STORAGE_KEY = 'gifcut.settings.v1';

interface PersistedSettings {
  outputDir: string | null;
  outputWidth: number;
  imageWidth: number;
  formats: { gif: boolean; mp4: boolean };
  mergeSegments: boolean;
  reverse: boolean;
  gif: { fps: number };
  mp4: { quality: Mp4Quality; includeAudio: boolean };
  image: { format: ImageFormat; quality: number };
  detectMode: DetectMode;
}

const DEFAULT_SETTINGS: PersistedSettings = {
  outputDir: null,
  outputWidth: 640,
  imageWidth: 1920,
  formats: isBrowser ? { gif: false, mp4: true } : { gif: true, mp4: false },
  mergeSegments: false,
  reverse: false,
  gif: { fps: 15 },
  mp4: { quality: 'standard', includeAudio: true },
  image: { format: 'jpg', quality: 95 },
  detectMode: 'scene',
};

function loadSettings(): PersistedSettings {
  if (typeof window === 'undefined') return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<PersistedSettings>;
    return {
      outputDir: parsed.outputDir ?? DEFAULT_SETTINGS.outputDir,
      outputWidth: parsed.outputWidth ?? DEFAULT_SETTINGS.outputWidth,
      imageWidth: parsed.imageWidth ?? DEFAULT_SETTINGS.imageWidth,
      formats: parsed.formats ?? DEFAULT_SETTINGS.formats,
      mergeSegments: parsed.mergeSegments ?? DEFAULT_SETTINGS.mergeSegments,
      reverse: parsed.reverse ?? DEFAULT_SETTINGS.reverse,
      gif: parsed.gif ?? DEFAULT_SETTINGS.gif,
      mp4: parsed.mp4 ?? DEFAULT_SETTINGS.mp4,
      image: parsed.image ?? DEFAULT_SETTINGS.image,
      detectMode: parsed.detectMode ?? DEFAULT_SETTINGS.detectMode,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(state: State) {
  if (typeof window === 'undefined') return;
  try {
    const data: PersistedSettings = {
      outputDir: state.outputDir,
      outputWidth: state.outputWidth,
      imageWidth: state.imageWidth,
      formats: state.formats,
      mergeSegments: state.mergeSegments,
      reverse: state.reverse,
      gif: state.gif,
      mp4: state.mp4,
      image: state.image,
      detectMode: state.detectMode,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // 忽略写入失败（localStorage 满 / 禁用）
  }
}

const loaded = loadSettings();

const emptyHistory = { past: [], future: [], nextCutId: 1 };

export const initialState: State = {
  ...emptyHistory,
  resumeTime: null,
  clock: fallbackClock,
  hasAudio: true,
  sourcePath: null,
  videoUrl: null,
  videoDurationSec: 0,
  previewPreparing: false,
  previewConverted: false,
  previewError: null,
  shots: [],
  selectedIds: new Set(),
  activeShotId: null,
  detecting: false,
  detectionProgress: null,
  detectError: null,
  detectMode: loaded.detectMode,
  dragActive: false,
  outputDir: isBrowser ? '浏览器下载' : loaded.outputDir,
  outputWidth: loaded.outputWidth,
  imageWidth: loaded.imageWidth,
  formats: loaded.formats,
  mergeSegments: loaded.mergeSegments,
  reverse: loaded.reverse,
  gif: loaded.gif,
  mp4: loaded.mp4,
  image: loaded.image,
  exporting: false,
  exportProgress: null,
  exportedCount: 0,
  exportErrors: [],
  capturedFrames: [],
  toast: null,
};

export type Action =
  | { type: 'reset' }
  | { type: 'setSource'; path: string }
  | { type: 'previewStart' }
  | { type: 'previewReady'; url: string; duration: number; converted: boolean; clock: FrameClock; hasAudio?: boolean }
  | { type: 'previewFail'; error: string }
  | { type: 'setVideoDuration'; sec: number }
  | { type: 'setDetectMode'; mode: DetectMode; time: number | null }
  | { type: 'setDragActive'; v: boolean }
  | { type: 'detectStart' }
  | { type: 'detectProgress'; progress: WebDetectProgress }
  | { type: 'detectSuccess'; shots: ShotSegment[] }
  | { type: 'detectFail'; error: string }
  | { type: 'toggleShot'; id: string; anchor?: string }
  | { type: 'selectAll' }
  | { type: 'selectNone' }
  | EditAction
  | { type: 'setActive'; id: string }
  | { type: 'setOutputDir'; dir: string }
  | { type: 'toggleFormat'; fmt: 'gif' | 'mp4' }
  | { type: 'setMergeSegments'; v: boolean }
  | { type: 'setReverse'; v: boolean }
  | { type: 'setOutputWidth'; v: number }
  | { type: 'setImageWidth'; v: number }
  | { type: 'setGifFps'; v: number }
  | { type: 'setMp4Quality'; v: Mp4Quality }
  | { type: 'setMp4Audio'; v: boolean }
  | { type: 'setImageFormat'; v: ImageFormat }
  | { type: 'setImageQuality'; v: number }
  | { type: 'exportImagesDone'; result: ExportImagesResult }
  | { type: 'exportStart'; total: number }
  | { type: 'exportProgress'; current: number }
  | { type: 'exportDone'; result: ExportResult }
  | { type: 'webSaveRecorded'; count: number }
  | { type: 'webExportFinished'; notice: string; errors: string[] }
  | { type: 'exportFail'; error: string }
  | { type: 'addCaptured'; frames: CapturedFrame[] }
  | { type: 'removeCaptured'; id: string }
  | { type: 'clearCaptured' }
  | { type: 'toast'; kind: 'success' | 'error' | 'info'; text: string }
  | { type: 'clearToast' };

// Preserve the frame even inside a trimmed-away region or the small gap between cuts.
function shotAt(shots: ShotInState[], time: number | null, current: string | null) {
  if (time === null) return current ?? shots[0]?.id ?? null;
  const contains = (s: ShotInState) => s.startSeconds <= time && time < s.endSeconds;
  return shots.find(s => s.id === current && contains(s))?.id
    ?? shots.find(contains)?.id
    ?? shots.find(s => s.originalStartSeconds <= time && time < s.originalEndSeconds)?.id
    ?? shots.slice().reverse().find(s => s.originalStartSeconds <= time)?.id
    ?? shots[0]?.id ?? null;
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'reset':
      // 保留用户的偏好（输出目录、导出参数、检测模式），清空一切视频/分镜状态
      return {
        ...initialState,
        outputDir: state.outputDir,
        outputWidth: state.outputWidth,
        imageWidth: state.imageWidth,
        formats: state.formats,
        mergeSegments: state.mergeSegments,
        reverse: state.reverse,
        gif: state.gif,
        mp4: state.mp4,
        image: state.image,
        detectMode: state.detectMode,
      };

    case 'setSource':
      return {
        ...state,
        ...emptyHistory,
        resumeTime: null,
        clock: fallbackClock,
        hasAudio: true,
        sourcePath: action.path,
        videoUrl: null,
        previewPreparing: true,
        previewConverted: false,
        previewError: null,
        detecting: false,
        detectionProgress: null,
        shots: [],
        selectedIds: new Set(),
        activeShotId: null,
        detectError: null,
        videoDurationSec: 0,
        exporting: false,
        exportProgress: null,
        exportedCount: 0,
        exportErrors: [],
        capturedFrames: [],
        toast: null,
      };

    case 'previewStart':
      return { ...state, videoUrl: null, previewPreparing: true, previewError: null };

    case 'previewReady':
      return {
        ...state,
        videoUrl: action.url,
        clock: action.clock,
        hasAudio: action.hasAudio ?? true,
        videoDurationSec: action.duration,
        previewPreparing: false,
        previewConverted: action.converted,
        previewError: null,
      };

    case 'previewFail':
      return { ...state, previewPreparing: false, previewError: action.error };

    case 'setVideoDuration':
      return { ...state, videoDurationSec: action.sec };

    case 'setDetectMode':
      return {
        ...state, detectMode: action.mode, resumeTime: action.time,
        activeShotId: action.mode === 'scene' ? shotAt(state.shots, action.time, state.activeShotId) : state.activeShotId,
      };

    case 'setDragActive':
      return { ...state, dragActive: action.v };

    case 'detectStart':
      // 重新检测意味着开始新的一轮，旧的导出计数 / 错误不再有意义
      return {
        ...state,
        ...emptyHistory,
        detecting: true,
        detectionProgress: null,
        detectError: null,
        shots: [],
        selectedIds: new Set(),
        activeShotId: null,
        exportedCount: 0,
        exportErrors: [],
        exportProgress: null,
        exporting: false,
      };

    case 'detectProgress':
      if (action.progress.sourcePath !== state.sourcePath) return state;
      return { ...state, detectionProgress: action.progress };

    case 'detectSuccess': {
      // A detector can return a fraction of a frame, e.g. after its 50 ms
      // tail guard. Use the same boundaries for preview, duration and audio.
      const { clock, videoDurationSec } = state;
      const snap = (t: number) => clock.times && videoDurationSec > 0
        ? nearestFrame(clock, t, videoDurationSec) : t;
      const shotsInState: ShotInState[] = action.shots.map(s => {
        let startSeconds = snap(s.startSeconds), endSeconds = snap(s.endSeconds);
        if (endSeconds <= startSeconds) ({ startSeconds, endSeconds } = s);
        return {
          ...s, startSeconds, endSeconds, durationSeconds: endSeconds - startSeconds,
          originalStartSeconds: startSeconds, originalEndSeconds: endSeconds,
        };
      });
      return {
        ...state,
        detecting: false,
        shots: shotsInState,
        selectedIds: new Set(),
        activeShotId: shotAt(shotsInState, state.resumeTime, null),
      };
    }

    case 'detectFail':
      return { ...state, detecting: false, detectError: action.error };

    case 'toggleShot': {
      const next = new Set(state.selectedIds);
      const a = action.anchor ? state.shots.findIndex(s => s.id === action.anchor) : -1;
      const b = state.shots.findIndex(s => s.id === action.id);
      if (b < 0) return state;
      if (a >= 0 && a !== b) {
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(state.shots[i].id);
      } else if (next.has(action.id)) next.delete(action.id);
      else next.add(action.id);
      return { ...state, selectedIds: next };
    }

    case 'selectAll':
      return {
        ...state,
        selectedIds: new Set(state.shots.map((s) => s.id)),
      };

    case 'selectNone':
      return { ...state, selectedIds: new Set() };

    case 'mergeShotRange':
    case 'editShot':
    case 'resetShotEdit':
    case 'undo':
    case 'redo':
    case 'splitShot':
      return edit(state, action);

    case 'setActive':
      return { ...state, activeShotId: action.id };

    case 'setOutputDir':
      return { ...state, outputDir: action.dir };

    case 'toggleFormat':
      return {
        ...state,
        formats: { ...state.formats, [action.fmt]: !state.formats[action.fmt] },
      };

    case 'setMergeSegments':
      return { ...state, mergeSegments: action.v };

    case 'setReverse':
      return { ...state, reverse: action.v };

    case 'setOutputWidth':
      return { ...state, outputWidth: action.v };

    case 'setImageWidth':
      return { ...state, imageWidth: action.v };

    case 'setGifFps':
      return { ...state, gif: { ...state.gif, fps: action.v } };

    case 'setMp4Quality':
      return { ...state, mp4: { ...state.mp4, quality: action.v } };

    case 'setMp4Audio':
      return { ...state, mp4: { ...state.mp4, includeAudio: action.v } };

    case 'setImageFormat':
      return { ...state, image: { ...state.image, format: action.v } };

    case 'setImageQuality':
      return { ...state, image: { ...state.image, quality: action.v } };

    case 'exportImagesDone':
      return {
        ...state,
        exporting: false,
        exportProgress: null,
        exportedCount: state.exportedCount + action.result.files.length,
        exportErrors: action.result.errors,
        toast: {
          kind: action.result.errors.length > 0 ? 'error' : 'success',
          text:
            action.result.errors.length > 0
              ? `导出完成 ${action.result.files.length} 张，${action.result.errors.length} 项失败`
              : `已导出 ${action.result.files.length} 张图片`,
        },
      };

    case 'exportStart':
      return {
        ...state,
        exporting: true,
        exportProgress: { current: 0, total: action.total },
        exportErrors: [],
      };

    case 'exportProgress':
      return {
        ...state,
        exportProgress: state.exportProgress
          ? { ...state.exportProgress, current: action.current }
          : null,
      };

    case 'exportDone':
      return {
        ...state,
        exporting: false,
        exportProgress: null,
        exportedCount: state.exportedCount + action.result.files.length,
        exportErrors: action.result.errors,
        toast: {
          kind: action.result.errors.length > 0 ? 'error' : 'success',
          text:
            action.result.errors.length > 0
              ? `导出完成 ${action.result.files.length} 个文件，${action.result.errors.length} 项失败`
              : `已导出 ${action.result.files.length} 个文件`,
        },
      };

    case 'webSaveRecorded':
      return { ...state, exportedCount: state.exportedCount + action.count };

    case 'webExportFinished':
      return {
        ...state,
        exporting: false,
        exportProgress: null,
        exportErrors: action.errors,
        toast: { kind: action.errors.length ? 'error' : 'info', text: action.notice },
      };

    case 'exportFail':
      return {
        ...state,
        exporting: false,
        exportProgress: null,
        exportErrors: [action.error],
        toast: { kind: 'error', text: `导出失败：${action.error}` },
      };

    case 'toast':
      return { ...state, toast: { kind: action.kind, text: action.text } };

    case 'addCaptured': {
      if (!action.frames.length) return state;
      const next = [...state.capturedFrames, ...action.frames].sort(
        (a, b) => a.timeSeconds - b.timeSeconds
      );
      return { ...state, capturedFrames: next };
    }

    case 'removeCaptured':
      return {
        ...state,
        capturedFrames: state.capturedFrames.filter((f) => f.id !== action.id),
      };

    case 'clearCaptured':
      return { ...state, capturedFrames: [] };

    case 'clearToast':
      return { ...state, toast: null };

    default:
      return state;
  }
}

export function useVideoToolState() {
  return useReducer(reducer, initialState);
}
