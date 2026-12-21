import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import type { ShotInState } from '../types';
import { formatDuration, formatSeconds } from '../lib/format';
import { nearestFrame, stepFrame, type FrameClock } from '../lib/frames';
import { FrameStrip } from './FrameStrip';

interface Props {
  shot: ShotInState;
  duration: number;
  url: string;
  clock: FrameClock;
  time: number;
  onChange: (start: number, end: number) => void;
  onInvalid: (message: string) => void;
  onReset: () => void;
  onScrub: (sec: number) => void;
  onSaveFrame: (sec: number) => void;
}

type Edge = 'start' | 'end';

function EdgeInput({ label, time, set, step }: {
  label: string; time: number; set: (time: number) => void; step: (delta: -1 | 1) => void;
}) {
  const [value, setValue] = useState<string | null>(null);
  const cancel = useRef(false);
  return <div className="edge">
    <span>{label}</span>
    <div>
      <button title={label + '提前一帧'} onClick={() => step(-1)}><ChevronLeft /></button>
      <input type="text" inputMode="decimal" value={value ?? time.toFixed(3)} aria-label={label + '（秒）'}
        title="输入秒数，方向键微调一帧" onChange={e => setValue(e.target.value)}
        onFocus={e => { cancel.current = false; e.target.select(); }}
        onBlur={() => {
          if (!cancel.current && value !== null && value !== time.toFixed(3))
            set(value.trim() ? Number(value) : NaN);
          setValue(null);
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === 'Escape') {
            cancel.current = e.key === 'Escape';
            e.currentTarget.blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            setValue(null);
            step(e.key === 'ArrowUp' ? 1 : -1);
          }
        }} />
      <button title={label + '推后一帧'} onClick={() => step(1)}><ChevronRight /></button>
    </div>
  </div>;
}

export function Timeline({ shot, duration, clock, time, url, onChange, onInvalid, onReset, onScrub, onSaveFrame }: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Edge | 'seek' | null>(null);
  const grabOffset = useRef(0);
  const [draft, setDraft] = useState<{ start: number; end: number } | null>(null);
  const { startSeconds: start, endSeconds: end, originalStartSeconds: originalStart, originalEndSeconds: originalEnd } = shot;
  const shown = draft ?? { start, end };
  const padding = (originalEnd - originalStart) * 0.1;
  const trackStart = Math.max(0, Math.min(start, originalStart - padding));
  const trackEnd = Math.min(duration, Math.max(end, originalEnd + padding));
  const pct = (sec: number) => Math.max(0, Math.min(100, (sec - trackStart) * 100 / (trackEnd - trackStart))) + '%';

  const fromPointer = (clientX: number) => {
    const rect = trackRef.current!.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return nearestFrame(clock, trackStart + ratio * (trackEnd - trackStart), duration);
  };

  const adjust = (edge: Edge, sec: number, commit = true) => {
    const a = edge === 'start' ? Math.max(0, Math.min(sec, stepFrame(clock, end, -1, duration))) : start;
    const b = edge === 'end' ? Math.min(duration, Math.max(sec, stepFrame(clock, start, 1, duration))) : end;
    // Display the last included frame when dragging the exclusive out point.
    onScrub(edge === 'start' ? a : stepFrame(clock, b, -1, duration));
    if (commit) onChange(a, b);
    else setDraft({ start: a, end: b });
  };
  // Directly entered times must be valid before seeking. A handle can instead
  // stop against the other edge as the pointer moves past it.
  const enterTime = (edge: Edge, sec: number) => {
    if (!Number.isFinite(sec) || sec < 0 || sec > duration)
      return onInvalid('请输入视频范围内的秒数，已保留原值');
    const snapped = nearestFrame(clock, sec, duration);
    const a = edge === 'start' ? snapped : start;
    const b = edge === 'end' ? snapped : end;
    if ((edge === 'start' ? sec >= end : sec <= start) || a >= b)
      return onInvalid('开始时间要早于结束时间，已保留原值');
    if (stepFrame(clock, a, 1, duration) > b + 0.00001)
      return onInvalid('请至少保留一帧，已保留原值');
    adjust(edge, snapped);
  };
  const move = (clientX: number, commit = false) => {
    const sec = fromPointer(clientX - grabOffset.current);
    if (drag.current === 'seek') onScrub(Math.min(sec, stepFrame(clock, duration, -1, duration)));
    else if (drag.current) adjust(drag.current, sec, commit);
  };
  const cancel = () => {
    drag.current = null;
    setDraft(null);
  };

  return <div className="timeline">
    <div className="ruler">
      <span>{formatSeconds(trackStart)}</span>
      <span>{formatSeconds((trackStart + trackEnd) / 2)}</span>
      <span>{formatSeconds(trackEnd)}</span>
    </div>
    <div className="track" ref={trackRef} title="拖动画面定位，拖动两端修剪，右键保存当前帧"
      onPointerDown={e => {
        if (e.button !== 0 || drag.current) return;
        e.preventDefault();
        const edge = (e.target as HTMLElement).dataset.edge as Edge | undefined;
        drag.current = edge ?? 'seek';
        const rect = e.currentTarget.getBoundingClientRect();
        grabOffset.current = edge ? e.clientX - rect.left -
          rect.width * ((edge === 'start' ? start : end) - trackStart) / (trackEnd - trackStart) : 0;
        e.currentTarget.setPointerCapture(e.pointerId);
        if (!edge) move(e.clientX);
        else onScrub(edge === 'start' ? start : stepFrame(clock, end, -1, duration));
      }}
      onPointerMove={e => {
        if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId)) move(e.clientX);
      }}
      onPointerUp={e => {
        if (draft || drag.current === 'seek') move(e.clientX, true);
        cancel();
      }}
      onPointerCancel={cancel} onLostPointerCapture={cancel}
      onContextMenu={e => { e.preventDefault(); onSaveFrame(Math.min(fromPointer(e.clientX), stepFrame(clock, duration, -1, duration))); }}>
      <FrameStrip key={trackStart + '-' + trackEnd} url={url} start={trackStart} end={trackEnd} />
      <div className="shade" style={{ width: pct(shown.start) }} />
      <div className="shade" style={{ left: pct(shown.end), right: 0 }} />
      <div className="selection" style={{ left: pct(shown.start), right: 'calc(100% - ' + pct(shown.end) + ')' }}>
        <div className="handle" data-edge="start" title="拖动开始位置" />
        <div className="handle" data-edge="end" title="拖动结束位置" />
      </div>
      <div className="cursor" style={{ left: pct(time) }} />
    </div>
    <div className="inputs">
      {(['start', 'end'] as const).map(edge => <EdgeInput key={edge} label={edge === 'start' ? '开始' : '结束'}
        time={shown[edge]} set={v => enterTime(edge, v)}
        step={delta => adjust(edge, stepFrame(clock, shown[edge], delta, duration))} />)}
      <span className="length">时长 <b>{formatDuration(shown.end - shown.start)}</b></span>
      {(start !== originalStart || end !== originalEnd) &&
        <button className="reset" title="还原原始范围" onClick={onReset}><RotateCcw size={13} />还原</button>}
    </div>
  </div>;
}
