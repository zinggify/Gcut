import { useRef, useState, useEffect } from 'react';
import { RotateCcw } from 'lucide-react';
import type { ShotInState } from '../types';
import { formatDuration } from '../lib/format';

interface Props {
  shot: ShotInState;
  videoDurationSec: number;
  onChange: (start: number, end: number) => void;
  onReset: () => void;
  onScrub?: (sec: number) => void;
  onSaveFrame?: (sec: number) => void;
}

const MIN_GAP = 0.1;
const BUFFER = 0.1;

export function Timeline({
  shot,
  videoDurationSec,
  onChange,
  onReset,
  onScrub,
  onSaveFrame,
}: Props) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<'start' | 'end' | null>(null);
  const [scrubPct, setScrubPct] = useState<number | null>(null);
  const [startInput, setStartInput] = useState(shot.startSeconds.toFixed(2));
  const [endInput, setEndInput] = useState(shot.endSeconds.toFixed(2));

  useEffect(() => {
    setStartInput(shot.startSeconds.toFixed(2));
    setEndInput(shot.endSeconds.toFixed(2));
  }, [shot.id, shot.startSeconds, shot.endSeconds]);

  const range = shot.originalEndSeconds - shot.originalStartSeconds;
  const trackStart = Math.max(0, shot.originalStartSeconds - range * BUFFER);
  const trackEnd = Math.min(
    videoDurationSec || shot.originalEndSeconds + range,
    shot.originalEndSeconds + range * BUFFER
  );
  const trackSpan = Math.max(0.001, trackEnd - trackStart);

  const toPct = (sec: number) => ((sec - trackStart) / trackSpan) * 100;
  const startPct = toPct(shot.startSeconds);
  const endPct = toPct(shot.endSeconds);

  const timeFromClientX = (clientX: number): number | null => {
    const track = trackRef.current;
    if (!track) return null;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return trackStart + ratio * trackSpan;
  };

  // 拖 handle
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const sec = timeFromClientX(e.clientX);
      if (sec === null) return;
      if (drag === 'start') {
        const next = Math.min(sec, shot.endSeconds - MIN_GAP);
        onChange(Math.max(0, next), shot.endSeconds);
      } else {
        const next = Math.max(sec, shot.startSeconds + MIN_GAP);
        onChange(shot.startSeconds, Math.min(videoDurationSec, next));
      }
    };
    const onUp = () => setDrag(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag, shot, trackStart, trackSpan, videoDurationSec]);

  // 按下空白处 = scrub 预览
  const handleTrackMouseDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.classList.contains('handle')) return;
    // 右键不在这里处理，由 onContextMenu 接管
    if (e.button !== 0) return;

    e.preventDefault();
    const init = timeFromClientX(e.clientX);
    if (init !== null) {
      onScrub?.(init);
      setScrubPct(toPct(init));
    }

    const onMove = (ev: PointerEvent) => {
      const sec = timeFromClientX(ev.clientX);
      if (sec !== null) {
        onScrub?.(sec);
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

  const handleTrackContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const sec = timeFromClientX(e.clientX);
    if (sec !== null) onSaveFrame?.(sec);
  };

  const commitStart = () => {
    const v = parseFloat(startInput);
    if (!Number.isFinite(v)) {
      setStartInput(shot.startSeconds.toFixed(2));
      return;
    }
    const clamped = Math.max(0, Math.min(v, shot.endSeconds - MIN_GAP));
    onChange(clamped, shot.endSeconds);
  };

  const commitEnd = () => {
    const v = parseFloat(endInput);
    if (!Number.isFinite(v)) {
      setEndInput(shot.endSeconds.toFixed(2));
      return;
    }
    const clamped = Math.min(
      videoDurationSec,
      Math.max(v, shot.startSeconds + MIN_GAP)
    );
    onChange(shot.startSeconds, clamped);
  };

  const edited =
    shot.startSeconds !== shot.originalStartSeconds ||
    shot.endSeconds !== shot.originalEndSeconds;

  return (
    <div className="timeline">
      <div className="ranges">
        <span>原始 {shot.originalStartSeconds.toFixed(2)}s</span>
        <span>原始 {shot.originalEndSeconds.toFixed(2)}s</span>
      </div>
      <div
        className="track"
        ref={trackRef}
        onPointerDown={handleTrackMouseDown}
        onContextMenu={handleTrackContextMenu}
        title="按下拖动 = 预览 · 右键 = 保存当前帧"
      >
        <div
          className="selection"
          style={{ left: `${startPct}%`, width: `${endPct - startPct}%` }}
        />
        {scrubPct !== null && (
          <div className="scrub-cursor" style={{ left: `${scrubPct}%` }} />
        )}
        <div
          className="handle"
          style={{ left: `${startPct}%` }}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            setDrag('start');
          }}
        />
        <div
          className="handle"
          style={{ left: `${endPct}%` }}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            setDrag('end');
          }}
        />
      </div>
      <div className="inputs">
        <label>
          开始
          <input
            type="number"
            step={0.05}
            min={0}
            max={videoDurationSec || undefined}
            value={startInput}
            onChange={(e) => setStartInput(e.target.value)}
            onBlur={commitStart}
            onKeyDown={(e) => e.key === 'Enter' && commitStart()}
          />
          秒
        </label>
        <label>
          结束
          <input
            type="number"
            step={0.05}
            min={0}
            max={videoDurationSec || undefined}
            value={endInput}
            onChange={(e) => setEndInput(e.target.value)}
            onBlur={commitEnd}
            onKeyDown={(e) => e.key === 'Enter' && commitEnd()}
          />
          秒
        </label>
        <span className="duration">
          时长 {formatDuration(shot.durationSeconds)}
        </span>
        <span style={{ color: 'var(--text-2)', fontSize: 11, marginLeft: 8 }}>
          按下拖动预览 · 右键保存当前帧
        </span>
        <div style={{ flex: 1 }} />
        {edited && (
          <button onClick={onReset}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <RotateCcw size={12} /> 还原
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
