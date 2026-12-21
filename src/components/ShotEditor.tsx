import { useEffect, useRef } from 'react';
import type { Action, State } from '../state/useVideoToolState';
import { Timeline } from './Timeline';
import { saveSingleFrame } from '../lib/tauri';
import { isBrowser } from '../lib/runtime';
import { downloadWebCaptures, webDeleteCapturedFile } from '../lib/webMedia';
import { basename } from '../lib/format';
import { PreviewStatus } from './PreviewStatus';

interface Props {
  state: State;
  dispatch: React.Dispatch<Action>;
  onPreviewError: () => void;
}

export function ShotEditor({ state, dispatch, onPreviewError }: Props) {
  const { shots, activeShotId, videoUrl, videoDurationSec, reverse } = state;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const reversePreviewHoldUntilRef = useRef(0);

  const shot = shots.find((s) => s.id === activeShotId) ?? null;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !shot) return;

    let frameId = 0;
    const startPreview = () => {
      if (reverse) {
        // HTMLVideoElement 不支持负 playbackRate，用逐帧 seek 做倒放预览。
        // 导出仍由 FFmpeg 完整编码，不受浏览器预览流畅度影响。
        video.pause();
        video.currentTime = Math.max(shot.startSeconds, shot.endSeconds - 0.001);

        let lastTick = performance.now();
        const tick = (now: number) => {
          const elapsed = Math.min((now - lastTick) / 1000, 0.1);
          lastTick = now;
          if (!video.seeking && now >= reversePreviewHoldUntilRef.current) {
            const next = video.currentTime - elapsed;
            video.currentTime =
              next <= shot.startSeconds
                ? Math.max(shot.startSeconds, shot.endSeconds - 0.001)
                : next;
          }
          frameId = requestAnimationFrame(tick);
        };
        frameId = requestAnimationFrame(tick);
      } else {
        video.currentTime = shot.startSeconds;
        video.play().catch(() => {});
      }
    };

    const onTimeUpdate = () => {
      if (!reverse && !video.paused && video.currentTime >= shot.endSeconds) {
        video.currentTime = shot.startSeconds;
      }
    };
    const onEnded = () => {
      if (!reverse) startPreview();
    };
    // 缓存 URL 变更后等元数据可用再 seek，避免首次载入跳帧失效。
    if (video.readyState >= 1) startPreview();
    else video.addEventListener('loadedmetadata', startPreview, { once: true });
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('ended', onEnded);
    return () => {
      cancelAnimationFrame(frameId);
      video.removeEventListener('loadedmetadata', startPreview);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('ended', onEnded);
    };
  }, [shot, reverse, videoUrl]);

  const onScrub = (sec: number) => {
    const video = videoRef.current;
    if (!video) return;
    // scrub 期间暂停 loop，跳到指定时间
    video.pause();
    reversePreviewHoldUntilRef.current = performance.now() + 150;
    video.currentTime = sec;
  };

  const onSaveFrame = async (sec: number) => {
    if (!state.sourcePath) return;
    if (!state.outputDir) {
      dispatch({
        type: 'toast',
        kind: 'error',
        text: '请先选择输出目录',
      });
      return;
    }
    try {
      const path = await saveSingleFrame({
        sourcePath: state.sourcePath,
        timeSeconds: sec,
        outputDir: state.outputDir,
        width: state.imageWidth,
        format: state.image.format,
        quality: state.image.quality,
      });
      if (isBrowser) {
        try { await downloadWebCaptures([path]); }
        finally { await webDeleteCapturedFile(path); }
      }
      dispatch({
        type: 'toast',
        kind: 'success',
        text: `${isBrowser ? '已发起下载' : '已保存'} ${basename(path)}`,
      });
    } catch (e) {
      dispatch({
        type: 'toast',
        kind: 'error',
        text: `保存失败：${String(e)}`,
      });
    }
  };

  if (!videoUrl) {
    return (
      <div className="shot-editor">
        <div className="preview">
          {state.sourcePath ? <PreviewStatus state={state} /> : <div className="empty-state">请先选择视频</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="shot-editor">
      <div className="preview">
        <video key={videoUrl} ref={videoRef} src={videoUrl} preload="auto" controls={!shot} muted playsInline onError={onPreviewError} />
        <PreviewStatus state={state} />
        {shot && reverse && <div className="reverse-badge">倒放预览</div>}
      </div>
      {shot && <Timeline
        shot={shot}
        videoDurationSec={videoDurationSec}
        onChange={(start, end) =>
          dispatch({ type: 'editShot', id: shot.id, start, end })
        }
        onReset={() => dispatch({ type: 'resetShotEdit', id: shot.id })}
        onScrub={onScrub}
        onSaveFrame={onSaveFrame}
      />}
    </div>
  );
}
