import { memo, useEffect, useRef, useState } from 'react';
import { ArrowLeft, LayoutGrid, List, ListVideo, Square, ZoomIn, ZoomOut } from 'lucide-react';
import type { Action, State } from '../state/useVideoToolState';
import { formatDetectionProgress, formatDuration } from '../lib/format';
import { ShotRow } from './ShotRow';

interface Props {
  state: State;
  dispatch: React.Dispatch<Action>;
  overview: boolean;
  sequence: boolean;
  onView: (overview: boolean) => void;
  onPreview: (id: string) => void;
  onSequence: () => void;
}

const MIN_WIDTH = 278, MAX_WIDTH = 510;
function useStoredSize(key: string, min: number, max: number, initial: number) {
  const [size, setSize] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(key));
      if (stored >= min && stored <= max) return stored;
    } catch { /* Storage can be disabled. */ }
    return initial;
  });
  useEffect(() => {
    try { localStorage.setItem(key, String(size)); } catch { /* Optional local preference. */ }
  }, [key, size]);
  return [size, setSize] as const;
}

function clampWidth(width: number) {
  return Math.max(MIN_WIDTH, Math.min(width, MAX_WIDTH, window.innerWidth * 0.42));
}

export const ShotList = memo(function ShotList({ state, dispatch, overview, sequence, onView, onPreview, onSequence }: Props) {
  const { shots, selectedIds, activeShotId, videoUrl } = state;
  const [width, setWidth] = useStoredSize('gcut.listWidth', MIN_WIDTH, MAX_WIDTH, 326);
  const [tileSize, setTileSize] = useStoredSize('gcut.overviewSize', 144, 340, 180);
  const anchor = useRef<string>();
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ from: string; to?: string } | null>(null);
  const from = drag ? shots.findIndex(s => s.id === drag.from) : -1;
  const to = drag?.to ? shots.findIndex(s => s.id === drag.to) : -1;
  const mergeCount = from >= 0 && to >= 0 && from !== to ? Math.abs(to - from) + 1 : 0;
  const scroller = useRef<HTMLDivElement>(null);
  const selectAll = useRef<HTMLInputElement>(null);
  const ignoreClick = useRef(false);
  const pointerCleanup = useRef<() => void>();
  const selected = shots.filter(s => selectedIds.has(s.id));
  const formatCount = Number(state.formats.gif) + Number(state.formats.mp4);
  const fileCount = (state.mergeSegments ? Math.min(selected.length, 1) : selected.length) * formatCount;
  const total = selected.reduce((sum, s) => sum + s.durationSeconds, 0);
  const overlap = state.mergeSegments && selected.length > 1 &&
    [...selected].sort((a, b) => a.startSeconds - b.startSeconds)
      .some((s, i, list) => i > 0 && s.startSeconds < list[i - 1].endSeconds - 0.00001);
  const all = selected.length > 0 && selected.length === shots.length;
  useEffect(() => {
    selectAll.current!.indeterminate = !all && selected.length > 0;
  }, [selected.length, all]);
  useEffect(() => {
    const row = scroller.current?.querySelector<HTMLElement>('.active');
    if (!row || !scroller.current) return;
    const scroll = scroller.current;
    if (row.offsetTop < scroll.scrollTop) scroll.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > scroll.scrollTop + scroll.clientHeight)
      scroll.scrollTop = row.offsetTop + row.offsetHeight - scroll.clientHeight;
  }, [activeShotId, overview, tileSize]);
  useEffect(() => () => pointerCleanup.current?.(), []);
  useEffect(() => { if (!overview) setPreviewId(null); }, [overview]);

  // Use pointer events for internal drags so native Tauri file drops stay independent.
  const startDrag = (e: React.PointerEvent, from: string) => {
    ignoreClick.current = false;
    if (overview || e.button !== 0 || e.pointerType === 'touch') return;
    const { clientY } = e;
    pointerCleanup.current?.();
    const target = (ev: PointerEvent) =>
      document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-shot]')?.dataset.shot;
    const move = (ev: PointerEvent) => {
      if (!ignoreClick.current && Math.abs(ev.clientY - clientY) < 7) return;
      ignoreClick.current = true;
      const scroll = scroller.current!;
      const rect = scroll.getBoundingClientRect();
      if (ev.clientY > rect.bottom - 20) scroll.scrollTop += 12;
      if (ev.clientY < rect.top + 20) scroll.scrollTop -= 12;
      const to = target(ev);
      setDrag(old => old?.from === from && old.to === to ? old : { from, to });
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
      window.removeEventListener('keydown', escape, true);
      setDrag(null);
      pointerCleanup.current = undefined;
    };
    const escape = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') { ev.preventDefault(); stop(); }
    };
    const finish = (ev: PointerEvent) => {
      const to = target(ev);
      if (ignoreClick.current && to && from !== to)
        dispatch({ type: 'mergeShotRange', sourceId: from, targetId: to });
      stop();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
    window.addEventListener('keydown', escape, true);
    pointerCleanup.current = stop;
  };

  const summary = <div className="selection-summary">
    <div className="selection-count">
      <span>已选 <b>{selected.length}</b> 段{selected.length > 0 && ' · ' + formatDuration(total)}</span>
      {selected.length > 0 && <span>{fileCount ? '将生成 ' + fileCount + ' 个文件' : '请选 MP4 或 GIF'}</span>}
      {overlap && <span className="overlap" role="status">重叠画面会重复导出</span>}
    </div>
    <button onClick={onSequence} disabled={!videoUrl || !selected.length}
      className={sequence ? 'sequence-on' : ''}>
      {sequence ? <Square size={13} fill="currentColor" /> : <ListVideo size={17} />}
      {sequence ? '停止连播' : '连播已选'}
    </button>
  </div>;

  return <aside className={'shot-list' + (overview ? ' overview' : '')} style={overview ? {} : { width }}>
    <div className="toolbar">
      <input ref={selectAll} type="checkbox" className="check" aria-label="全选镜头"
        title={all ? '取消全部勾选' : '全选'} checked={all} disabled={!shots.length}
        onChange={() => {
          anchor.current = undefined;
          dispatch({ type: all ? 'selectNone' : 'selectAll' });
        }} />
      <strong>镜头 <span>{shots.length}</span></strong>
      <div className="view-switch segmented">
        <button title="镜头列表" aria-pressed={!overview} onClick={() => onView(false)}><List />列表</button>
        <button title="镜头总览" aria-pressed={overview} onClick={() => onView(true)}><LayoutGrid />总览</button>
      </div>
      {overview && <>
        <label className="zoom" title="调整缩略图大小">
          <ZoomOut size={15} />
          <input type="range" aria-label="缩略图大小" min={144} max={340} step={4} value={tileSize}
            onChange={e => setTileSize(Number(e.target.value))} />
          <ZoomIn size={15} />
        </label>
        {summary}
        <button className="return" onClick={() => onView(false)}><ArrowLeft size={15} />回到裁切</button>
      </>}
    </div>
    <div className="scroll" ref={scroller} style={overview ? {
      gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, ' + tileSize + 'px), 1fr))',
    } : undefined}>
      {!shots.length && <div className="empty-state">{state.detectError ||
        (state.detecting ? state.detectionProgress ? formatDetectionProgress(state.detectionProgress) : '正在识别镜头…' : '没有可用镜头')}</div>}
      {shots.map((shot, i) => <ShotRow key={shot.id} shot={shot} url={videoUrl} selected={selectedIds.has(shot.id)}
        active={shot.id === activeShotId} overview={overview} dragging={drag?.from === shot.id}
        inRange={mergeCount > 0 && i >= Math.min(from, to) && i <= Math.max(from, to)}
        dropTarget={mergeCount > 0 && i === to} mergeCount={mergeCount}
        preview={overview && previewId === shot.id && activeShotId === shot.id}
        onToggle={shift => {
          const start = shift ? anchor.current : undefined;
          if (!start || !shots.some(s => s.id === start)) anchor.current = shot.id;
          dispatch({ type: 'toggleShot', id: shot.id, anchor: start });
        }}
        onPointerDown={e => startDrag(e, shot.id)}
        onActivate={() => {
          if (ignoreClick.current) return;
          onPreview(shot.id);
          if (overview) setPreviewId(previewId === shot.id ? null : shot.id);
        }}
        onReturn={() => onView(false)} />)}
    </div>
    {!overview && <>{summary}
      <div className="divider" role="separator" aria-orientation="vertical" aria-label="调整列表宽度"
        aria-valuenow={width} aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH} tabIndex={0}
        title="拖动调整列表宽度，双击还原"
        onDoubleClick={() => setWidth(326)}
        onKeyDown={e => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            setWidth(clampWidth(width + (e.key === 'ArrowLeft' ? -10 : 10)));
          }
        }}
        onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={e => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(clampWidth(e.clientX));
        }}
      />
    </>}
  </aside>;
});
