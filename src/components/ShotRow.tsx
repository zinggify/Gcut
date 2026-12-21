import { RotateCcw } from 'lucide-react';
import type { ShotInState } from '../types';
import { formatSeconds, formatDuration } from '../lib/format';
import { toAssetUrl } from '../lib/tauri';

interface Props {
  shot: ShotInState;
  selected: boolean;
  active: boolean;
  dragging: boolean;
  dropTarget: boolean;
  onToggle: () => void;
  onActivate: () => void;
  onReset: () => void;
  onDragStart: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragOver: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onHoverStart: (rect: DOMRect) => void;
  onHoverEnd: () => void;
}

export function ShotRow({
  shot,
  selected,
  active,
  dragging,
  dropTarget,
  onToggle,
  onActivate,
  onReset,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  onHoverStart,
  onHoverEnd,
}: Props) {
  const edited =
    shot.startSeconds !== shot.originalStartSeconds ||
    shot.endSeconds !== shot.originalEndSeconds;

  return (
    <div
      className={`shot-row${active ? ' active' : ''}${dragging ? ' dragging' : ''}${
        dropTarget ? ' drop-target' : ''
      }`}
      draggable
      onClick={onActivate}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      onMouseEnter={(e) => {
        const thumb = e.currentTarget.querySelector('.thumb');
        if (thumb) onHoverStart((thumb as HTMLElement).getBoundingClientRect());
      }}
      onMouseLeave={onHoverEnd}
    >
      <input
        type="checkbox"
        className="check"
        aria-label={`选择镜头 ${shot.index}`}
        checked={selected}
        onChange={onToggle}
        onClick={(e) => e.stopPropagation()}
        draggable={false}
      />
      <img
        className="thumb"
        src={toAssetUrl(shot.thumbPath)}
        alt=""
        draggable={false}
      />
      <div className="meta">
        <div className="idx">#{String(shot.index).padStart(2, '0')}</div>
        <div className="time">
          {formatSeconds(shot.startSeconds)} – {formatSeconds(shot.endSeconds)}
        </div>
        <div className="duration">{formatDuration(shot.durationSeconds)}</div>
      </div>
      {edited && (
        <button
          className="reset-btn"
          title="还原原始范围"
          onClick={(e) => {
            e.stopPropagation();
            onReset();
          }}
        >
          <RotateCcw size={14} />
        </button>
      )}
    </div>
  );
}
