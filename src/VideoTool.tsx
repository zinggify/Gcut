import type { WebDetectProgress } from './lib/webMedia';
import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { TopBar } from './components/TopBar';
import { StatusBar } from './components/StatusBar';
import { ExportPanel } from './components/ExportPanel';
import { ShotEditor } from './components/ShotEditor';
import { KeyframeWorkspace } from './components/KeyframeWorkspace';
import { WebStart } from './components/WebStart';
import { isBrowser } from './lib/runtime';
import { clearWebVideo, registerWebVideo, downloadWebCaptures } from './lib/webMedia';
import { prepareWebDestination, type WebSaveDestination } from './lib/webDownload';
import { WebDownloadList } from './components/WebDownloadList';
import { useVideoToolState, saveSettings } from './state/useVideoToolState';
import {
  selectVideo,
  selectOutputDir,
  detectVideoShots,
  exportShotSegments,
  prepareVideoPreview,
  toAssetUrl,
} from './lib/tauri';
import type {
  DetectMode,
  ExportProgressPayload,
  ExportRequest,
} from './types';

const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi'];

function isVideoFile(p: string): boolean {
  const dot = p.lastIndexOf('.');
  if (dot < 0) return false;
  const ext = p.slice(dot + 1).toLowerCase();
  return VIDEO_EXTS.includes(ext);
}

export function VideoTool() {
  const [state, dispatch] = useVideoToolState();
  const [webFolder, setWebFolder] = useState<Extract<WebSaveDestination, { kind: 'folder' }>>();
  const workspace = useRef<HTMLDivElement>(null);
  const sourceGeneration = useRef(0);
  const detectionGeneration = useRef(0);
  const fallbackGeneration = useRef(-1);
  const folderReceipt = useRef<{ folderName: string; count: number } | null>(null);

  useEffect(() => {
    if (isBrowser) {
      const update = (e: Event) => dispatch({ type: 'exportProgress', current: (e as CustomEvent<ExportProgressPayload>).detail.current });
      const detect = (e: Event) => dispatch({ type: 'detectProgress', progress: (e as CustomEvent<WebDetectProgress>).detail });
      const recorded = (e: Event) => dispatch({ type: 'webSaveRecorded', count: (e as CustomEvent<string[]>).detail.length });
      const saved = (e: Event) => { folderReceipt.current = (e as CustomEvent<{ folderName: string; count: number }>).detail; };
      window.addEventListener('gcut-export-progress', update);
      window.addEventListener('gcut-detect-progress', detect);
      window.addEventListener('gcut-download', recorded);
      window.addEventListener('gcut-folder-saved', saved);
      return () => {
        window.removeEventListener('gcut-export-progress', update);
        window.removeEventListener('gcut-detect-progress', detect);
        window.removeEventListener('gcut-download', recorded);
        window.removeEventListener('gcut-folder-saved', saved);
      };
    }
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
    state.reverse,
    state.gif,
    state.mp4,
    state.image,
    state.detectMode,
  ]);

  // Tauri 文件拖拽
  useEffect(() => {
    if (isBrowser || state.exporting) return;
    const unlisten = getCurrentWebview().onDragDropEvent((event) => {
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
  }, [state.detectMode, state.exporting]);

  const preparePreview = async (path: string, generation: number, force = false) => {
    try {
      const preview = await prepareVideoPreview(path, force);
      if (generation !== sourceGeneration.current) return;
      dispatch({
        type: 'previewReady',
        url: toAssetUrl(preview.path),
        duration: preview.durationSeconds,
        converted: preview.converted,
        clock: preview.clock,
        hasAudio: preview.hasAudio,
      });
    } catch (e) {
      if (generation === sourceGeneration.current) {
        dispatch({ type: 'previewFail', error: String(e) });
      }
    }
  };

  const detectShots = async (path: string, mode: DetectMode, preview?: Promise<void>) => {
    const generation = ++detectionGeneration.current;
    dispatch({ type: 'detectStart' });
    try {
      const shots = await detectVideoShots(path, mode);
      // Scan in parallel, then align automatic cuts with the preview's frame index.
      await preview;
      if (generation === detectionGeneration.current) dispatch({ type: 'detectSuccess', shots });
    } catch (e) {
      if (generation === detectionGeneration.current) dispatch({ type: 'detectFail', error: String(e) });
    }
  };

  const loadVideo = async (path: string, mode: DetectMode) => {
    const generation = ++sourceGeneration.current;
    ++detectionGeneration.current;
    dispatch({ type: 'setSource', path });
    const preview = preparePreview(path, generation);
    await Promise.all([preview, mode === 'scene' && detectShots(path, mode, preview)]);
  };

  const onPreviewError = () => {
    if (!state.sourcePath || state.previewPreparing || state.previewError) return;
    const generation = sourceGeneration.current;
    if (state.previewConverted || fallbackGeneration.current === generation) {
      dispatch({ type: 'previewFail', error: isBrowser ? '浏览器无法解码这段视频。请尝试 H.264 编码的 MP4。' : '视频预览加载失败，请重新选择视频重试。' });
      return;
    }
    fallbackGeneration.current = generation;
    dispatch({ type: 'previewStart' });
    void preparePreview(state.sourcePath, generation, true);
  };

  const onPickVideo = async () => {
    try {
      const path = await selectVideo();
      if (path) await loadVideo(path, state.detectMode);
    } catch (e) {
      dispatch({ type: 'toast', kind: 'error', text: String(e) });
    }
  };

  const onDropVideo = (e: React.DragEvent) => {
    if (!isBrowser || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dispatch({ type: 'setDragActive', v: false });
    if (state.exporting) return;
    const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('video/') || isVideoFile(f.name));
    if (!file) {
      dispatch({ type: 'toast', kind: 'error', text: '请拖入一个视频文件。' });
      return;
    }
    void loadVideo(registerWebVideo(file), state.detectMode);
  };

  const onShare = async () => {
    try {
      await navigator.clipboard.writeText(location.origin + location.pathname);
      dispatch({ type: 'toast', kind: 'success', text: '已复制站点链接，可发送给其他人。' });
    } catch {
      dispatch({ type: 'toast', kind: 'info', text: '复制浏览器地址栏里的链接即可分享。' });
    }
  };

  const onChangeDetectMode = async (mode: DetectMode) => {
    if (mode === state.detectMode && !state.detectError) return;
    // Read the live player before React unmounts it. The timeupdate event trails playback.
    const player = workspace.current?.querySelector<HTMLVideoElement>('video[data-playhead]');
    const time = player && player.readyState >= 1 ? player.currentTime :
      state.shots.find(s => s.id === state.activeShotId)?.startSeconds ?? state.resumeTime;
    dispatch({ type: 'setDetectMode', mode, time });
    if (state.sourcePath && mode === 'scene' && !state.detecting && state.shots.length === 0) {
      await detectShots(state.sourcePath, mode);
    }
  };

  const onPickOutputDir = async () => {
    if (isBrowser) {
      try {
        const folder = await prepareWebDestination(true);
        if (folder.kind === 'folder') {
          setWebFolder(folder);
          dispatch({ type: 'toast', kind: 'info', text: '将保存到「' + folder.directory.name + '」的子文件夹' });
        } else {
          dispatch({ type: 'toast', kind: 'info', text: '当前浏览器不支持选择目录，可使用默认下载。' });
        }
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError'))
          dispatch({ type: 'toast', kind: 'error', text: String(error) });
      }
      return null;
    }
    const dir = await selectOutputDir();
    if (dir) dispatch({ type: 'setOutputDir', dir });
    return dir;
  };

  const saveInBrowser = async (
    total: number,
    write: (destination: WebSaveDestination) => Promise<{ count: number; errors: string[] }>,
  ) => {
    dispatch({ type: 'exportStart', total });
    folderReceipt.current = null;
    try {
      // Permission prompts need the original click, before an encoder or lazy module loads.
      const destination = webFolder ?? await prepareWebDestination(total > 1);
      if (destination.kind === 'folder') setWebFolder(destination);
      const result = await write(destination);
      const receipt = folderReceipt.current as { folderName: string; count: number } | null;
      let notice = '未生成可保存的文件';
      if (receipt) notice = `已保存 ${receipt.count} 个文件到「${receipt.folderName}」`;
      else if (destination.kind === 'links' && result.count) notice = `已准备 ${result.count} 个文件，可逐个下载`;
      else if (result.count) notice = '已发起文件下载';
      if (result.errors.length) notice += `，${result.errors.length} 项失败`;
      dispatch({ type: 'webExportFinished', notice, errors: result.errors });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        dispatch({ type: 'webExportFinished', notice: '已取消选择文件夹', errors: [] });
      } else {
        dispatch({ type: 'exportFail', error: error instanceof Error ? error.message : String(error) });
      }
    }
  };

  const onExport = async () => {
    if (!state.sourcePath || state.exporting) return;
    const outputDir = state.outputDir ?? await onPickOutputDir();
    if (!outputDir) return;
    if (isBrowser && state.detectMode === 'keyframe') {
      const paths = state.capturedFrames.map((frame) => frame.path);
      if (!paths.length) return;
      await saveInBrowser(paths.length, async (destination) => {
        await downloadWebCaptures(paths, destination);
        return { count: paths.length, errors: [] };
      });
      return;
    }
    const selected = state.shots.filter((s) => state.selectedIds.has(s.id));
    if (selected.length === 0) return;

    const segments = selected.map((s) => ({
      index: s.index,
      startSeconds: s.startSeconds,
      endSeconds: s.endSeconds,
    }));

    // 场景变化模式 → GIF/MP4 段
    const formats: ExportRequest['formats'] = [];
    if (state.formats.gif) formats.push('gif');
    if (state.formats.mp4) formats.push('mp4');
    if (formats.length === 0) return;

    const total = state.mergeSegments
      ? formats.length
      : selected.length * formats.length;
    const request: ExportRequest = {
      sourcePath: state.sourcePath,
      outputDir,
      outputWidth: state.outputWidth,
      reverse: state.reverse,
      formats,
      gifOptions: state.formats.gif ? state.gif : null,
      mp4Options: state.formats.mp4 ? { ...state.mp4, includeAudio: state.mp4.includeAudio && state.hasAudio } : null,
      segments,
      mergeSegments: state.mergeSegments,
    };

    if (isBrowser) {
      await saveInBrowser(total, async (destination) => {
        const result = await exportShotSegments(request, destination);
        return { count: result.files.length, errors: result.errors };
      });
      return;
    }
    dispatch({ type: 'exportStart', total });
    try {
      const result = await exportShotSegments(request);
      dispatch({ type: 'exportDone', result });
    } catch (e) {
      dispatch({ type: 'exportFail', error: String(e) });
    }
  };

  return (
    <div className={isBrowser ? 'app browser-app' : 'app'} onDrop={onDropVideo}
      onDragOver={(e) => {
        if (!isBrowser || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = state.exporting ? 'none' : 'copy';
        if (!state.exporting && !state.dragActive) dispatch({ type: 'setDragActive', v: true });
      }}
      onDragLeave={(e) => {
        if (isBrowser && state.dragActive && !e.currentTarget.contains(e.relatedTarget as Node | null)) dispatch({ type: 'setDragActive', v: false });
      }}>
      <TopBar
        detectMode={state.detectMode}
        onChangeDetectMode={onChangeDetectMode}
        onPickVideo={onPickVideo}
        onShare={onShare}
        onReset={() => {
          ++sourceGeneration.current;
          ++detectionGeneration.current;
          if (isBrowser) clearWebVideo();
          dispatch({ type: 'reset' });
        }}
        sourcePath={state.sourcePath}
        disabled={(!isBrowser && state.detecting) || state.exporting}
      >
        {state.sourcePath && <ExportPanel state={state} dispatch={dispatch}
          webDirectory={webFolder?.directory.name} onClearWebDirectory={() => setWebFolder(undefined)}
          onPickOutputDir={onPickOutputDir} onExport={onExport} />}
      </TopBar>
      {!state.sourcePath ? <WebStart onPick={onPickVideo} /> : <>
      <StatusBar state={state} />
      {isBrowser && <WebDownloadList key={'downloads-' + sourceGeneration.current} />}
      <div className="work-area" ref={workspace} key={'editor-' + sourceGeneration.current}>
        <KeyframeWorkspace active={state.detectMode === 'keyframe'}
          state={state} dispatch={dispatch} onPreviewError={onPreviewError} webFolder={webFolder} />
        {state.detectMode === 'scene' && <ShotEditor state={state} dispatch={dispatch} onPreviewError={onPreviewError} webFolder={webFolder} />}
      </div></>}

      {state.dragActive && (
        <div className="drop-overlay">松开鼠标加载视频</div>
      )}

      {state.toast && (
        <div role="status" className={`toast ${state.toast.kind}`}>{state.toast.text}</div>
      )}
    </div>
  );
}
