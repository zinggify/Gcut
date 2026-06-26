import { useReducer } from 'react';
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

export interface State {
  sourcePath: string | null;
  videoUrl: string | null;
  videoDurationSec: number;

  shots: ShotInState[];
  selectedIds: Set<string>;
  activeShotId: string | null;

  detecting: boolean;
  detectError: string | null;
  detectMode: DetectMode;

  dragActive: boolean;

  outputDir: string | null;

  outputWidth: number;
  imageWidth: number;
  formats: { gif: boolean; mp4: boolean };
  mergeSegments: boolean;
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
  gif: { fps: number };
  mp4: { quality: Mp4Quality; includeAudio: boolean };
  image: { format: ImageFormat; quality: number };
  detectMode: DetectMode;
}

const DEFAULT_SETTINGS: PersistedSettings = {
  outputDir: null,
  outputWidth: 640,
  imageWidth: 1920,
  formats: { gif: true, mp4: false },
  mergeSegments: false,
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

export const initialState: State = {
  sourcePath: null,
  videoUrl: null,
  videoDurationSec: 0,
  shots: [],
  selectedIds: new Set(),
  activeShotId: null,
  detecting: false,
  detectError: null,
  detectMode: loaded.detectMode,
  dragActive: false,
  outputDir: loaded.outputDir,
  outputWidth: loaded.outputWidth,
  imageWidth: loaded.imageWidth,
  formats: loaded.formats,
  mergeSegments: loaded.mergeSegments,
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
  | { type: 'setSource'; path: string; url: string }
  | { type: 'setVideoDuration'; sec: number }
  | { type: 'setDetectMode'; mode: DetectMode }
  | { type: 'setDragActive'; v: boolean }
  | { type: 'detectStart' }
  | { type: 'detectSuccess'; shots: ShotSegment[] }
  | { type: 'detectFail'; error: string }
  | { type: 'toggleShot'; id: string }
  | { type: 'selectAll' }
  | { type: 'selectNone' }
  | { type: 'mergeShotRange'; sourceId: string; targetId: string }
  | { type: 'setActive'; id: string }
  | { type: 'editShot'; id: string; start: number; end: number }
  | { type: 'resetShotEdit'; id: string }
  | { type: 'setOutputDir'; dir: string }
  | { type: 'toggleFormat'; fmt: 'gif' | 'mp4' }
  | { type: 'setMergeSegments'; v: boolean }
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
  | { type: 'exportFail'; error: string }
  | { type: 'addCaptured'; time: number; path: string }
  | { type: 'removeCaptured'; id: string }
  | { type: 'clearCaptured' }
  | { type: 'toast'; kind: 'success' | 'error' | 'info'; text: string }
  | { type: 'clearToast' };

function reducer(state: State, action: Action): State {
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
        gif: state.gif,
        mp4: state.mp4,
        image: state.image,
        detectMode: state.detectMode,
      };

    case 'setSource':
      return {
        ...state,
        sourcePath: action.path,
        videoUrl: action.url,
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

    case 'setVideoDuration':
      return { ...state, videoDurationSec: action.sec };

    case 'setDetectMode':
      return { ...state, detectMode: action.mode };

    case 'setDragActive':
      return { ...state, dragActive: action.v };

    case 'detectStart':
      // 重新检测意味着开始新的一轮，旧的导出计数 / 错误不再有意义
      return {
        ...state,
        detecting: true,
        detectError: null,
        shots: [],
        selectedIds: new Set(),
        activeShotId: null,
        exportedCount: 0,
        exportErrors: [],
        exportProgress: null,
        exporting: false,
      };

    case 'detectSuccess': {
      const shotsInState: ShotInState[] = action.shots.map((s) => ({
        ...s,
        originalStartSeconds: s.startSeconds,
        originalEndSeconds: s.endSeconds,
      }));
      return {
        ...state,
        detecting: false,
        shots: shotsInState,
        selectedIds: new Set(),
        activeShotId: shotsInState[0]?.id ?? null,
      };
    }

    case 'detectFail':
      return { ...state, detecting: false, detectError: action.error };

    case 'toggleShot': {
      const next = new Set(state.selectedIds);
      if (next.has(action.id)) next.delete(action.id);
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

    case 'mergeShotRange': {
      if (action.sourceId === action.targetId) return state;
      const sourceIndex = state.shots.findIndex((s) => s.id === action.sourceId);
      const targetIndex = state.shots.findIndex((s) => s.id === action.targetId);
      if (sourceIndex < 0 || targetIndex < 0) return state;

      const from = Math.min(sourceIndex, targetIndex);
      const to = Math.max(sourceIndex, targetIndex);
      const range = state.shots.slice(from, to + 1);
      if (range.length < 2) return state;

      const startSeconds = range[0].startSeconds;
      const endSeconds = range[range.length - 1].endSeconds;
      const merged: ShotInState = {
        ...range[0],
        startSeconds,
        endSeconds,
        durationSeconds: endSeconds - startSeconds,
        originalStartSeconds: startSeconds,
        originalEndSeconds: endSeconds,
      };
      const mergedIds = new Set(range.map((s) => s.id));
      const shouldSelect = range.some((s) => state.selectedIds.has(s.id));
      const selectedIds = new Set(
        [...state.selectedIds].filter((id) => !mergedIds.has(id))
      );
      if (shouldSelect) selectedIds.add(merged.id);

      return {
        ...state,
        shots: [
          ...state.shots.slice(0, from),
          merged,
          ...state.shots.slice(to + 1),
        ],
        selectedIds,
        activeShotId: merged.id,
        toast: {
          kind: 'info',
          text: `已合并 ${range.length} 段`,
        },
      };
    }

    case 'setActive':
      return { ...state, activeShotId: action.id };

    case 'editShot':
      return {
        ...state,
        shots: state.shots.map((s) =>
          s.id === action.id
            ? {
                ...s,
                startSeconds: action.start,
                endSeconds: action.end,
                durationSeconds: action.end - action.start,
              }
            : s
        ),
      };

    case 'resetShotEdit':
      return {
        ...state,
        shots: state.shots.map((s) =>
          s.id === action.id
            ? {
                ...s,
                startSeconds: s.originalStartSeconds,
                endSeconds: s.originalEndSeconds,
                durationSeconds: s.originalEndSeconds - s.originalStartSeconds,
              }
            : s
        ),
      };

    case 'setOutputDir':
      return { ...state, outputDir: action.dir };

    case 'toggleFormat':
      return {
        ...state,
        formats: { ...state.formats, [action.fmt]: !state.formats[action.fmt] },
      };

    case 'setMergeSegments':
      return { ...state, mergeSegments: action.v };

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

    case 'exportFail':
      return {
        ...state,
        exporting: false,
        exportProgress: null,
        toast: { kind: 'error', text: `导出失败：${action.error}` },
      };

    case 'toast':
      return { ...state, toast: { kind: action.kind, text: action.text } };

    case 'addCaptured': {
      const id =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `cap-${Math.random().toString(36).slice(2)}`;
      const captured: CapturedFrame = {
        id,
        timeSeconds: action.time,
        path: action.path,
      };
      const next = [...state.capturedFrames, captured].sort(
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
