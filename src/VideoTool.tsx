import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { TopBar } from './components/TopBar';
import { StatusBar } from './components/StatusBar';
import { ExportPanel } from './components/ExportPanel';
import { ShotList } from './components/ShotList';
import { ShotEditor } from './components/ShotEditor';
import { KeyframeWorkspace } from './components/KeyframeWorkspace';
import { useVideoToolState, saveSettings } from './state/useVideoToolState';
import {
  selectVideo,
  selectOutputDir,
  detectVideoShots,
  exportShotSegments,
  exportShotImages,
  toAssetUrl,
} from './lib/tauri';
import type {
  DetectMode,
  ExportProgressPayload,
  ExportRequest,
  ExportImagesRequest,
} from './types';

const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi'];
const INTERNAL_SHOT_DRAG_KEY = '__gcutInternalShotDrag';

type WindowWithInternalDrag = Window & {
  [INTERNAL_SHOT_DRAG_KEY]?: boolean;
};

function hasTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window
  );
}

function isVideoFile(p: string): boolean {
  const dot = p.lastIndexOf('.');
  if (dot < 0) return false;
  const ext = p.slice(dot + 1).toLowerCase();
  return VIDEO_EXTS.includes(ext);
}

function isInternalShotDragActive(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as WindowWithInternalDrag)[INTERNAL_SHOT_DRAG_KEY])
  );
}

export function VideoTool() {
  const [state, dispatch] = useVideoToolState();

  useEffect(() => {
    if (!hasTauriRuntime()) return;
    const un = listen<ExportProgressPayload>('export-progress', (e) => {
      dispatch({ type: 'exportProgress', current: e.payload.current });
    });
    return () => {
      un.then((fn) => fn()).catch(() => {});
    };
  }, [dispatch]);

  useEffect(() => {
    if (!state.toast) return;
    const t = setTimeout(() => dispatch({ type: 'clearToast' }), 3500);
    return () => clearTimeout(t);
  }, [state.toast, dispatch]);

  // 持久化用户偏好（输出目录 / 格式选择 / 分辨率 / 质量 / 检测模式）
  useEffect(() => {
    saveSettings(state);
  }, [
    state.outputDir,
    state.outputWidth,
    state.imageWidth,
    state.formats,
    state.mergeSegments,
    state.gif,
    state.mp4,
    state.image,
    state.detectMode,
  ]);

  // Tauri 文件拖拽
  useEffect(() => {
    if (!hasTauriRuntime()) return;
    const unlisten = getCurrentWebview().onDragDropEvent((event) => {
      if (isInternalShotDragActive()) {
        dispatch({ type: 'setDragActive', v: false });
        return;
      }

      if (event.payload.type === 'enter' || event.payload.type === 'over') {
        dispatch({ type: 'setDragActive', v: true });
      } else if (event.payload.type === 'leave') {
        dispatch({ type: 'setDragActive', v: false });
      } else if (event.payload.type === 'drop') {
        dispatch({ type: 'setDragActive', v: false });
        const paths = event.payload.paths ?? [];
        const video = paths.find(isVideoFile);
        if (video) {
          void loadVideo(video, state.detectMode);
        } else if (paths.length > 0) {
          dispatch({
            type: 'toast',
            kind: 'error',
            text: '不支持的文件类型，请拖入视频文件',
          });
        }
      }
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.detectMode]);

  const loadVideo = async (path: string, mode: DetectMode) => {
    dispatch({ type: 'setSource', path, url: toAssetUrl(path) });
    // 关键帧模式不做分镜检测 — 直接进入完整视频 + 时间轴截图工作流
    if (mode !== 'scene') return;
    dispatch({ type: 'detectStart' });
    try {
      const shots = await detectVideoShots(path, mode);
      dispatch({ type: 'detectSuccess', shots });
    } catch (e) {
      dispatch({ type: 'detectFail', error: String(e) });
    }
  };

  const onPickVideo = async () => {
    const path = await selectVideo();
    if (!path) return;
    await loadVideo(path, state.detectMode);
  };

  const onChangeDetectMode = async (mode: DetectMode) => {
    dispatch({ type: 'setDetectMode', mode });
    if (state.sourcePath && mode === 'scene') {
      // 切到场景模式且已有视频则重新分镜
      dispatch({ type: 'detectStart' });
      try {
        const shots = await detectVideoShots(state.sourcePath, mode);
        dispatch({ type: 'detectSuccess', shots });
      } catch (e) {
        dispatch({ type: 'detectFail', error: String(e) });
      }
    }
    // 切到关键帧模式：什么都不做，进入完整视频工作流
  };

  const onPickOutputDir = async () => {
    const dir = await selectOutputDir();
    if (dir) dispatch({ type: 'setOutputDir', dir });
  };

  const onExport = async () => {
    if (!state.sourcePath || !state.outputDir) return;
    const selected = state.shots.filter((s) => state.selectedIds.has(s.id));
    if (selected.length === 0) return;

    const segments = selected.map((s) => ({
      index: s.index,
      startSeconds: s.startSeconds,
      endSeconds: s.endSeconds,
    }));

    // 关键帧模式 → 每段一张图片
    if (state.detectMode === 'keyframe') {
      dispatch({ type: 'exportStart', total: selected.length });
      const request: ExportImagesRequest = {
        sourcePath: state.sourcePath,
        outputDir: state.outputDir,
        width: state.imageWidth,
        format: state.image.format,
        quality: state.image.quality,
        segments,
      };
      try {
        const result = await exportShotImages(request);
        dispatch({ type: 'exportImagesDone', result });
      } catch (e) {
        dispatch({ type: 'exportFail', error: String(e) });
      }
      return;
    }

    // 场景变化模式 → GIF/MP4 段
    const formats: ExportRequest['formats'] = [];
    if (state.formats.gif) formats.push('gif');
    if (state.formats.mp4) formats.push('mp4');
    if (formats.length === 0) return;

    const total = state.mergeSegments
      ? formats.length
      : selected.length * formats.length;
    dispatch({ type: 'exportStart', total });

    const request: ExportRequest = {
      sourcePath: state.sourcePath,
      outputDir: state.outputDir,
      outputWidth: state.outputWidth,
      formats,
      gifOptions: state.formats.gif ? state.gif : null,
      mp4Options: state.formats.mp4 ? state.mp4 : null,
      segments,
      mergeSegments: state.mergeSegments,
    };

    try {
      const result = await exportShotSegments(request);
      dispatch({ type: 'exportDone', result });
    } catch (e) {
      dispatch({ type: 'exportFail', error: String(e) });
    }
  };

  const onVideoLoaded = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const dur = (e.currentTarget as HTMLVideoElement).duration;
    if (Number.isFinite(dur)) dispatch({ type: 'setVideoDuration', sec: dur });
  };

  return (
    <div className="app">
      <TopBar
        detectMode={state.detectMode}
        onChangeDetectMode={onChangeDetectMode}
        onPickVideo={onPickVideo}
        onReset={() => dispatch({ type: 'reset' })}
        canReset={state.sourcePath !== null || state.shots.length > 0}
        disabled={state.detecting || state.exporting}
      />
      <StatusBar state={state} />
      <ExportPanel
        state={state}
        dispatch={dispatch}
        onPickOutputDir={onPickOutputDir}
        onExport={onExport}
      />
      <div className="work-area">
        {state.detectMode === 'keyframe' ? (
          <KeyframeWorkspace state={state} dispatch={dispatch} />
        ) : (
          <>
            <ShotList state={state} dispatch={dispatch} />
            <ShotEditor state={state} dispatch={dispatch} />
          </>
        )}
      </div>

      {state.videoUrl && (
        <video
          src={state.videoUrl}
          onLoadedMetadata={onVideoLoaded}
          style={{ display: 'none' }}
          muted
        />
      )}

      {state.dragActive && (
        <div className="drop-overlay">松开鼠标加载视频</div>
      )}

      {state.toast && (
        <div className={`toast ${state.toast.kind}`}>{state.toast.text}</div>
      )}
    </div>
  );
}
