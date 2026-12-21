import { useEffect, useRef, useState } from 'react';
import { Play, Scissors } from 'lucide-react';
import type { ShotInState } from '../types';
import { formatSeconds, formatDuration } from '../lib/format';
import { toAssetUrl } from '../lib/tauri';
import { FrameStrip } from './FrameStrip';

interface Props {
  shot: ShotInState;
  url: string | null;
  selected: boolean;
  active: boolean;
  overview: boolean;
  preview: boolean;
  dragging: boolean;
  dropTarget: boolean;
  inRange: boolean;
  mergeCount: number;
  onToggle: (shift: boolean) => void;
  onActivate: () => void;
  onReturn: () => void;
  onPointerDown: (event: React.PointerEvent) => void;
}

function LoopThumbnail({ url, shot, active }: { url: string; shot: ShotInState; active: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current!;
    let raf = 0;
    const play = () => {
      video.currentTime = shot.startSeconds;
      video.play().catch(() => {});
    };
    const tick = () => {
      if (!video.seeking && (video.ended || video.currentTime >= shot.endSeconds)) play();
      raf = requestAnimationFrame(tick);
    };
    if (video.readyState >= 1) play();
    else video.addEventListener('loadedmetadata', play, { once: true });
    tick();
    return () => {
      video.pause();
      video.removeEventListener('loadedmetadata', play);
      cancelAnimationFrame(raf);
    };
  }, [url, shot]);
  return <video ref={ref} data-playhead={active || undefined} src={url} muted playsInline />;
}

export function ShotRow({ shot, selected, active, overview, preview, dragging, dropTarget, inRange, mergeCount, url,
  onToggle, onActivate, onReturn, onPointerDown }: Props) {
  const [hovering, setHovering] = useState(false);
  const [hoverPlay, setHoverPlay] = useState(false);
  useEffect(() => {
    if (!hovering || dragging || overview) return setHoverPlay(false);
    const timer = setTimeout(() => setHoverPlay(true), 260);
    return () => clearTimeout(timer);
  }, [hovering, dragging, overview]);
  const edited = shot.startSeconds !== shot.originalStartSeconds || shot.endSeconds !== shot.originalEndSeconds;
  const number = '#' + String(shot.index).padStart(2, '0');
  return (
    <div data-shot={shot.id} aria-current={active ? 'true' : undefined}
      className={['shot-row', active && 'active', dragging && 'dragging', inRange && 'in-range', dropTarget && 'drop-target'].filter(Boolean).join(' ')}
      onMouseEnter={() => setHovering(true)} onMouseLeave={() => setHovering(false)}>
      <input type="checkbox" className="check" aria-label={'选择镜头 ' + shot.index}
        title="勾选用于导出，按住 Shift 连选" checked={selected}
        onChange={e => onToggle((e.nativeEvent as MouseEvent).shiftKey)} />
      <button className="shot-body" onPointerDown={onPointerDown} onClick={onActivate}
        onDoubleClick={overview ? onReturn : undefined}
        title={overview ? '单击预览，双击回到裁切' : '预览镜头，拖到另一镜头上可合并'}>
        <span className="thumb">
          {shot.thumbPath && <img src={toAssetUrl(shot.thumbPath)} alt="" draggable={false} loading="lazy" />}
          {url && (edited || shot.refreshThumb || !shot.thumbPath) &&
            <FrameStrip url={url} start={shot.startSeconds} end={shot.endSeconds} single />}
          {url && (preview || hoverPlay) && <LoopThumbnail url={url} shot={shot} active={preview} />}
          {overview && active && <span className="now"><Play size={10} fill="currentColor" />预览</span>}
          {overview && <span className="duration">{formatDuration(shot.durationSeconds)}</span>}
        </span>
        <span className="meta">
          <span className="shot-title">
            <strong>{number}</strong>
            {active && !overview && <span className="now"><Play size={10} fill="currentColor" />预览</span>}
            {edited && <Scissors size={13} aria-label="已修剪" />}
            {!overview && <span className="duration">{formatDuration(shot.durationSeconds)}</span>}
          </span>
          <span className="time">{formatSeconds(shot.startSeconds)} – {formatSeconds(shot.endSeconds)}</span>
        </span>
      </button>
      {dropTarget && <span className="drop-caption">将合并 {mergeCount} 段</span>}
    </div>
  );
}
