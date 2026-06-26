import { useEffect, useRef } from 'react';
import type { Action, State } from '../state/useVideoToolState';
import { Timeline } from './Timeline';
import { saveSingleFrame } from '../lib/tauri';
import { basename } from '../lib/format';

interface Props {
  state: State;
  dispatch: React.Dispatch<Action>;
}

export function ShotEditor({ state, dispatch }: Props) {
  const { shots, activeShotId, videoUrl, videoDurationSec } = state;
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const shot = shots.find((s) => s.id === activeShotId) ?? null;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !shot) return;
    video.currentTime = shot.startSeconds;
    video.play().catch(() => {});

    const onTimeUpdate = () => {
      if (video.currentTime >= shot.endSeconds) {
        video.currentTime = shot.startSeconds;
      }
    };
    video.addEventListener('timeupdate', onTimeUpdate);
    return () => video.removeEventListener('timeupdate', onTimeUpdate);
  }, [shot]);

  const onScrub = (sec: number) => {
    const video = videoRef.current;
    if (!video) return;
    // scrub 期间暂停 loop，跳到指定时间
    video.pause();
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
      dispatch({
        type: 'toast',
        kind: 'success',
        text: `已保存 ${basename(path)}`,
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
        <div className="empty-state">请先选择视频</div>
      </div>
    );
  }

  if (!shot) {
    return (
      <div className="shot-editor">
        <div className="empty-state">点击左侧镜头进入编辑</div>
      </div>
    );
  }

  return (
    <div className="shot-editor">
      <div className="preview">
        <video ref={videoRef} src={videoUrl} muted playsInline />
      </div>
      <Timeline
        shot={shot}
        videoDurationSec={videoDurationSec}
        onChange={(start, end) =>
          dispatch({ type: 'editShot', id: shot.id, start, end })
        }
        onReset={() => dispatch({ type: 'resetShotEdit', id: shot.id })}
        onScrub={onScrub}
        onSaveFrame={onSaveFrame}
      />
    </div>
  );
}
