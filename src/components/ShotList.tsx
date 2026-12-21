import { useEffect, useRef, useState } from 'react';
import type { Action, State } from '../state/useVideoToolState';
import { ShotRow } from './ShotRow';

interface Props {
  state: State;
  dispatch: React.Dispatch<Action>;
}

const INTERNAL_SHOT_DRAG_KEY = '__gcutInternalShotDrag';

type WindowWithInternalDrag = Window & {
  [INTERNAL_SHOT_DRAG_KEY]?: boolean;
};

function setInternalShotDragActive(active: boolean) {
  if (typeof window === 'undefined') return;
  (window as WindowWithInternalDrag)[INTERNAL_SHOT_DRAG_KEY] = active;
}

export function ShotList({ state, dispatch }: Props) {
  const { shots, selectedIds, activeShotId, videoUrl } = state;
  const hoverVideoRef = useRef<HTMLVideoElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [draggedShotId, setDraggedShotId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [hover, setHover] = useState<{
    shotId: string;
    rect: { left: number; top: number; width: number; height: number };
  } | null>(null);

  useEffect(() => {
    const video = hoverVideoRef.current;
    if (!video || !hover) return;
    const shot = shots.find((s) => s.id === hover.shotId);
    if (!shot) return;

    video.currentTime = shot.startSeconds;
    video.play().catch(() => {
      // 用户首次交互前 autoplay 可能被拦，忽略即可
    });

    const onTimeUpdate = () => {
      if (video.currentTime >= shot.endSeconds) {
        video.currentTime = shot.startSeconds;
      }
    };
    video.addEventListener('timeupdate', onTimeUpdate);
    return () => video.removeEventListener('timeupdate', onTimeUpdate);
  }, [hover, shots]);

  const handleHoverEnd = () => {
    const video = hoverVideoRef.current;
    if (video) {
      video.pause();
    }
    setHover(null);
  };

  const clearDragState = () => {
    setInternalShotDragActive(false);
    setDraggedShotId(null);
    setDropTargetId(null);
  };

  return (
    <div className="shot-list">
      <div className="toolbar">
        <span style={{ color: 'var(--text-2)' }}>
          {shots.length} 段 · 已选 {selectedIds.size}
        </span>
        <div style={{ flex: 1 }} />
        <button onClick={() => dispatch({ type: 'selectAll' })}>全选</button>
        <button onClick={() => dispatch({ type: 'selectNone' })}>清空</button>
      </div>
      <div className="scroll" ref={scrollRef}>
        {shots.length === 0 ? (
          <div
            style={{
              padding: 24,
              color: 'var(--text-2)',
              textAlign: 'center',
              fontSize: 12,
            }}
          >
            {state.detectError ?? (state.detecting ? '正在识别镜头…' : '选择视频开始分镜识别')}
          </div>
        ) : (
          shots.map((shot) => (
            <ShotRow
              key={shot.id}
              shot={shot}
              selected={selectedIds.has(shot.id)}
              active={activeShotId === shot.id}
              dragging={draggedShotId === shot.id}
              dropTarget={
                dropTargetId === shot.id && draggedShotId !== null && draggedShotId !== shot.id
              }
              onToggle={() => dispatch({ type: 'toggleShot', id: shot.id })}
              onActivate={() => dispatch({ type: 'setActive', id: shot.id })}
              onReset={() => dispatch({ type: 'resetShotEdit', id: shot.id })}
              onDragStart={(e) => {
                handleHoverEnd();
                setInternalShotDragActive(true);
                setDraggedShotId(shot.id);
                dispatch({ type: 'setDragActive', v: false });
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', shot.id);
              }}
              onDragOver={(e) => {
                if (!draggedShotId || draggedShotId === shot.id) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setDropTargetId(shot.id);
              }}
              onDragLeave={() => {
                if (dropTargetId === shot.id) setDropTargetId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const sourceId =
                  draggedShotId || e.dataTransfer.getData('text/plain');
                if (sourceId && sourceId !== shot.id) {
                  dispatch({
                    type: 'mergeShotRange',
                    sourceId,
                    targetId: shot.id,
                  });
                }
                clearDragState();
              }}
              onDragEnd={clearDragState}
              onHoverStart={(rect) =>
                setHover({
                  shotId: shot.id,
                  rect: {
                    left: rect.left,
                    top: rect.top,
                    width: rect.width,
                    height: rect.height,
                  },
                })
              }
              onHoverEnd={handleHoverEnd}
            />
          ))
        )}
      </div>

      {videoUrl && hover && (
        <video
          ref={hoverVideoRef}
          className="hover-video"
          src={videoUrl}
          muted
          playsInline
          style={{
            display: hover ? 'block' : 'none',
            left: hover?.rect.left ?? 0,
            top: hover?.rect.top ?? 0,
            width: hover?.rect.width ?? 0,
            height: hover?.rect.height ?? 0,
          }}
        />
      )}
    </div>
  );
}
