import { useEffect, useRef, useState } from 'react';
import { Trash2, Play, Pause, Sparkles, Download } from 'lucide-react';
import { isBrowser } from '../lib/runtime';
import { downloadWebCaptures } from '../lib/webMedia';
import type { Action, State } from '../state/useVideoToolState';
import {
  saveSingleFrame,
  toAssetUrl,
  detectVideoShots,
  exportShotImages,
  deleteCapturedFile,
} from '../lib/tauri';
import { formatSeconds, basename, formatDetectionProgress } from '../lib/format';
import { PreviewStatus } from './PreviewStatus';

interface Props {
  active: boolean;
  state: State;
  dispatch: React.Dispatch<Action>;
  onPreviewError: () => void;
}

export function KeyframeWorkspace({ active, state, dispatch, onPreviewError }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const autoTriggeredRef = useRef<string | null>(null);
  const captureGeneration = useRef(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [scrubPct, setScrubPct] = useState<number | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const [autoBusy, setAutoBusy] = useState(false);

  const { videoUrl, videoDurationSec, capturedFrames, sourcePath } = state;

  useEffect(() => () => { ++captureGeneration.current; }, []);

  useEffect(() => {
    setCurrentTime(0);
    setPlaying(false);
  }, [active, videoUrl]);

  // 监听视频时间更新
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onTime = () => setCurrentTime(video.currentTime);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    return () => {
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
    };
  }, [active, videoUrl]);

  const totalDur = Math.max(0.001, videoDurationSec || 0);
  const toPct = (sec: number) => (sec / totalDur) * 100;

  const timeFromClientX = (clientX: number): number | null => {
    const track = trackRef.current;
    if (!track) return null;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return ratio * totalDur;
  };

  const seekTo = (sec: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(totalDur - 0.001, sec));
  };

  const onTrackMouseDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const v = videoRef.current;
    v?.pause();
    const init = timeFromClientX(e.clientX);
    if (init !== null) {
      seekTo(init);
      setScrubPct(toPct(init));
    }
    const onMove = (ev: PointerEvent) => {
      const sec = timeFromClientX(ev.clientX);
      if (sec !== null) {
        seekTo(sec);
        setScrubPct(toPct(sec));
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setScrubPct(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const captureAt = async (sec: number) => {
    if (!sourcePath || manualBusy) return;
    if (!state.outputDir) {
      dispatch({
        type: 'toast',
        kind: 'error',
        text: '请先选择输出目录',
      });
      return;
    }
    setManualBusy(true);
    const generation = captureGeneration.current;
    try {
      const path = await saveSingleFrame({
        sourcePath,
        timeSeconds: sec,
        outputDir: state.outputDir,
        width: state.imageWidth,
        format: state.image.format,
        quality: state.image.quality,
      });
      if (generation !== captureGeneration.current) {
        if (isBrowser) await deleteCapturedFile(path);
        return;
      }
      dispatch({ type: 'addCaptured', frames: [{ id: path, timeSeconds: sec, path }] });
      dispatch({
        type: 'toast',
        kind: 'success',
        text: `已截取 @${sec.toFixed(2)}s`,
      });
    } catch (e) {
      if (generation !== captureGeneration.current) return;
      dispatch({
        type: 'toast',
        kind: 'error',
        text: `截取失败：${String(e)}`,
      });
    } finally {
      if (generation === captureGeneration.current) setManualBusy(false);
    }
  };

  const onTrackContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const sec = timeFromClientX(e.clientX);
    if (sec !== null) void captureAt(sec);
  };

  // 进入关键帧模式 + 有视频 + 设了输出目录 + 列表为空 → 自动跑一次
  useEffect(() => {
    if (!active || !sourcePath || !state.outputDir) return;
    if (autoTriggeredRef.current === sourcePath) return;
    if (capturedFrames.length > 0) return;
    const timeout = window.setTimeout(() => {
      autoTriggeredRef.current = sourcePath;
      void onAutoCapture();
    }, 0);
    return () => window.clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, sourcePath, state.outputDir]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  // 当前时间点截图（顶部按钮）
  const captureCurrent = () => void captureAt(videoRef.current?.currentTime ?? currentTime);

  // 删除单张（同时删磁盘文件）
  const removeOne = async (id: string, path: string) => {
    try {
      await deleteCapturedFile(path);
    } catch (e) {
      dispatch({
        type: 'toast',
        kind: 'error',
        text: `文件删除失败：${String(e)}`,
      });
      // 即使删文件失败也从列表移除（避免幽灵条目）
    }
    dispatch({ type: 'removeCaptured', id });
  };

  // 清空所有（同时删所有磁盘文件）
  const clearAll = async () => {
    const generation = captureGeneration.current;
    const toDelete = [...capturedFrames];
    let failed = 0;
    for (const f of toDelete) {
      try {
        await deleteCapturedFile(f.path);
      } catch {
        failed += 1;
      }
    }
    if (generation !== captureGeneration.current) return;
    dispatch({ type: 'clearCaptured' });
    if (failed > 0) {
      dispatch({
        type: 'toast',
        kind: 'error',
        text: `已清空，${failed} 个文件删除失败`,
      });
    } else if (toDelete.length > 0) {
      dispatch({
        type: 'toast',
        kind: 'success',
        text: isBrowser ? `已移除 ${toDelete.length} 张截图` : `已清空并删除 ${toDelete.length} 个文件`,
      });
    }
  };

  // 自动截取：跑场景检测 → 每段挑最具代表性的一帧 → 全部加到左侧
  const onAutoCapture = async () => {
    if (!sourcePath || autoBusy) return;
    if (!state.outputDir) {
      dispatch({
        type: 'toast',
        kind: 'error',
        text: '请先选择输出目录',
      });
      return;
    }
    setAutoBusy(true);
    const generation = captureGeneration.current;
    try {
      const shots = await detectVideoShots(sourcePath, 'scene');
      if (generation !== captureGeneration.current) return;
      if (shots.length === 0) {
        dispatch({
          type: 'toast',
          kind: 'info',
          text: '未识别到分镜',
        });
        return;
      }
      const segments = shots.map((s) => ({
        index: s.index,
        startSeconds: s.startSeconds,
        endSeconds: s.endSeconds,
      }));
      const result = await exportShotImages({
        sourcePath,
        outputDir: state.outputDir,
        width: state.imageWidth,
        format: state.image.format,
        quality: state.image.quality,
        segments,
      });
      if (generation !== captureGeneration.current) return;
      const existing = new Set(capturedFrames.map((f) => f.path));
      const midpoints = new Map(shots.map((shot) => [shot.index, (shot.startSeconds + shot.endSeconds) / 2]));
      const frames = result.files.filter((file) => !existing.has(file.path)).map((file) => ({
        id: file.path,
        path: file.path,
        timeSeconds: file.timeSeconds ?? midpoints.get(file.segmentIndex) ?? 0,
      }));
      dispatch({ type: 'addCaptured', frames });
      dispatch({
        type: 'toast',
        kind: result.errors.length > 0 ? 'error' : 'success',
        text:
          result.errors.length > 0
            ? `自动截取 ${frames.length} 张，${result.errors.length} 项失败`
            : frames.length ? `自动截取 ${frames.length} 张` : '已保留现有关键帧',
      });
    } catch (e) {
      if (generation !== captureGeneration.current) return;
      dispatch({
        type: 'toast',
        kind: 'error',
        text: `自动截取失败：${String(e)}`,
      });
    } finally {
      if (generation === captureGeneration.current) setAutoBusy(false);
    }
  };

  if (!active) return null;
  if (!videoUrl) {
    return (
      <div className="keyframe-workspace">
        <div className="player-stage">
          {sourcePath ? <PreviewStatus state={state} /> : <div className="empty-state">请先选择视频</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="keyframe-workspace">
      <div className="captured-list">
        <div className="captured-header">
          <span>已截取 {capturedFrames.length} 张</span>
          {capturedFrames.length > 0 && (
            <button
              onClick={() => void clearAll()}
              disabled={autoBusy || manualBusy}
              style={{ padding: '2px 8px', fontSize: 11 }}
              title={isBrowser ? '清空截图列表' : '清空列表并删除所有文件'}
            >
              清空
            </button>
          )}
        </div>
        <div className="captured-scroll">
          {capturedFrames.length === 0 ? (
            <div
              style={{
                padding: 18,
                color: 'var(--text-2)',
                fontSize: 12,
                textAlign: 'center',
              }}
            >
              点击「截取当前帧」或在时间轴上右键截取
            </div>
          ) : (
            capturedFrames.map((f, i) => (
              <div key={f.id} className="captured-row">
                <img className="captured-thumb" src={toAssetUrl(f.path)} alt="" />
                <div className="captured-meta">
                  <div className="idx">#{String(i + 1).padStart(2, '0')}</div>
                  <div className="time">{formatSeconds(f.timeSeconds)}</div>
                  <div className="path" title={f.path}>
                    {basename(f.path)}
                  </div>
                </div>
                <div className="captured-actions">
                  {isBrowser && <button onClick={() => downloadWebCaptures([f.path]).catch((e) => dispatch({ type: 'toast', kind: 'error', text: String(e) }))} title="下载这张图片"><Download size={12} /></button>}
                  <button
                    onClick={() => seekTo(f.timeSeconds)}
                    title="跳转到该时间"
                    style={{ padding: '3px 6px', fontSize: 11 }}
                  >
                    <Play size={11} />
                  </button>
                  <button
                    onClick={() => void removeOne(f.id, f.path)}
                    disabled={autoBusy}
                    title={isBrowser ? '从截图列表移除' : '删除（连同磁盘文件）'}
                    style={{ padding: '3px 6px', fontSize: 11 }}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="keyframe-player">
        <div className="player-stage">
          <video key={videoUrl} ref={videoRef} src={videoUrl} preload="auto" muted playsInline onError={onPreviewError} />
          <PreviewStatus state={state} />
        </div>
        <div className="player-controls">
          <button onClick={togglePlay} className="primary" style={{ padding: '4px 12px' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {playing ? <Pause size={12} /> : <Play size={12} />}
              {playing ? '暂停' : '播放'}
            </span>
          </button>
          <span className="time-readout">
            {formatSeconds(currentTime)} / {formatSeconds(totalDur)}
          </span>
          <div style={{ flex: 1 }} />
          <button onClick={onAutoCapture} disabled={autoBusy} title="自动检测分镜并各取一张画面">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Sparkles size={12} />
              {autoBusy
                ? (state.detectionProgress ? formatDetectionProgress(state.detectionProgress) : '处理中…')
                : '自动截取'}
            </span>
          </button>
          <button onClick={captureCurrent} disabled={manualBusy}>
            截取当前帧
          </button>
          <span style={{ color: 'var(--text-2)', fontSize: 11 }}>
            或时间轴右键
          </span>
        </div>
        <div
          ref={trackRef}
          className="full-timeline"
          onPointerDown={onTrackMouseDown}
          onContextMenu={onTrackContextMenu}
          title="按下拖动 = 移动播放位置 · 右键 = 截取那一帧"
        >
          {capturedFrames.map((f) => (
            <div
              key={f.id}
              className="capture-tick"
              style={{ left: `${toPct(f.timeSeconds)}%` }}
              title={`已截取 @${f.timeSeconds.toFixed(2)}s`}
            />
          ))}
          <div
            className="playhead"
            style={{ left: `${toPct(currentTime)}%` }}
          />
          {scrubPct !== null && (
            <div className="scrub-cursor-ghost" style={{ left: `${scrubPct}%` }} />
          )}
        </div>
      </div>
    </div>
  );
}
