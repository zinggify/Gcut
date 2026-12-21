import { getCurrentWindow } from '@tauri-apps/api/window';
import { Maximize, Minimize, Pause, Play, Redo2, Scissors, StepBack, StepForward, Undo2, Volume2, VolumeX } from 'lucide-react';
import { useMediaKeys, ignoresMediaKeys } from '../state/useMediaKeys';
import { useShotPlayer } from '../state/useShotPlayer';
import { ShotList } from './ShotList';
import { useEffect, useRef, useState } from 'react';
import type { Action, State } from '../state/useVideoToolState';
import { Timeline } from './Timeline';
import { saveSingleFrame } from '../lib/tauri';
import { isBrowser } from '../lib/runtime';
import type { WebSaveDestination } from '../lib/webDownload';
import { downloadWebCaptures, webDeleteCapturedFile } from '../lib/webMedia';
import { basename, formatSeconds } from '../lib/format';
import { PreviewStatus } from './PreviewStatus';

interface Props {
  state: State;
  dispatch: React.Dispatch<Action>;
  onPreviewError: () => void;
  webFolder?: WebSaveDestination;
}

export function ShotEditor({ state, dispatch, onPreviewError, webFolder }: Props) {
  const { videoUrl, videoDurationSec, reverse, clock, hasAudio } = state;
  const player = useShotPlayer(state, dispatch);
  const { shot, videoRef, playing, muted, time, sequence, overview } = player;
  useMediaKeys({ enabled: !!shot && !!videoUrl && !overview, toggle: player.toggle, step: player.step, action: player.split });
  const editor = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const wasFull = useRef(false);

  const toggleFull = async () => {
    if (!editor.current) return;
    if (isBrowser) {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (!full && editor.current.requestFullscreen) {
        try { await editor.current.requestFullscreen(); }
        catch { /* Embedded browsers can restrict fullscreen. Fill the window instead. */ }
      }
    } else {
      const win = getCurrentWindow();
      if (!full) wasFull.current = await win.isFullscreen();
      if (!wasFull.current) await win.setFullscreen(!full).catch(() => {});
    }
    setFull(!full);
  };
  useEffect(() => {
    const change = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);

  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (ignoresMediaKeys(e)) return;
      const key = e.key.toLowerCase();
      if (e.metaKey || e.ctrlKey) {
        if (key !== 'z' && key !== 'y') return;
        e.preventDefault();
        dispatch({ type: e.shiftKey || key === 'y' ? 'redo' : 'undo' });
        return;
      }
      if (key === 'escape') {
        if (full && !document.fullscreenElement) void toggleFull();
        else if (overview) player.onView(false);
        else if (sequence) player.onSequence();
        return;
      }
      if (!shot || !videoUrl || overview || e.repeat) return;
      switch (key) {
        case 'i': player.mark('start'); break;
        case 'o': player.mark('end'); break;
        case 'm': if (!reverse && hasAudio) player.toggleMute(); break;
        case 'f': void toggleFull(); break;
        default: return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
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
        try { await downloadWebCaptures([path], webFolder); }
        finally { await webDeleteCapturedFile(path); }
      }
      dispatch({
        type: 'toast',
        kind: 'success',
        text: `${isBrowser && !webFolder ? '已发起下载' : '已保存'} ${basename(path)}`,
      });
    } catch (e) {
      dispatch({
        type: 'toast',
        kind: 'error',
        text: `保存失败：${String(e)}`,
      });
    }
  };

  return <>
    <ShotList state={state} dispatch={dispatch} overview={overview} sequence={sequence}
      onView={player.onView} onPreview={player.onPreview} onSequence={player.onSequence} />
    <div className={'shot-editor' + (full ? ' full' : '')} hidden={overview} ref={editor}>
      <div className="preview" onClick={shot ? player.toggle : undefined}>
        {videoUrl && <video data-playhead={player.useMainPlayhead || undefined} key={videoUrl} ref={videoRef} src={videoUrl} preload="auto"
          controls={!shot} muted={muted} playsInline onError={onPreviewError} />}
        <PreviewStatus state={state} />
        {(sequence || reverse) && <div className="play-badge">{sequence && '连播已选 '}{reverse && '倒放预览'}</div>}
      </div>
      {shot && videoUrl && <div className="edit-controls">
        <div className="transport">
          <div className="tools">
            <button title="撤销 (⌘Z)" disabled={!state.past.length} onClick={() => dispatch({ type: 'undo' })}><Undo2 /></button>
            <button title="重做 (⇧⌘Z)" disabled={!state.future.length} onClick={() => dispatch({ type: 'redo' })}><Redo2 /></button>
            <i />
            <button title="在播放位置切分 (S)" className="split" onClick={player.split}><Scissors />切分<kbd>S</kbd></button>
          </div>
          <div className="playback">
            <button title="上一帧 (←)" onClick={() => player.step(-1)}><StepBack /></button>
            <button title={playing ? '暂停 (空格)' : '播放 (空格)'} onClick={player.toggle} className="play">
              {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
            </button>
            <button title="下一帧 (→)" onClick={() => player.step(1)}><StepForward /></button>
          </div>
          <div className="monitor">
            <output>{formatSeconds(time)}</output>
            <button title={!hasAudio ? '原片无音轨' : reverse ? '倒放预览静音' : muted ? '打开声音 (M)' : '静音 (M)'}
              disabled={reverse || !hasAudio} onClick={player.toggleMute}>{muted ? <VolumeX /> : <Volume2 />}</button>
            <button title={full ? '退出全屏 (Esc)' : '全屏 (F)'} onClick={toggleFull}>{full ? <Minimize /> : <Maximize />}</button>
          </div>
        </div>
        <Timeline key={shot.id} shot={shot} duration={videoDurationSec} clock={clock} time={time} url={videoUrl}
          onChange={(start, end) => dispatch({ type: 'editShot', id: shot.id, start, end })}
          onInvalid={text => dispatch({ type: 'toast', kind: 'info', text })}
          onReset={() => dispatch({ type: 'resetShotEdit', id: shot.id })}
          onScrub={player.scrub} onSaveFrame={onSaveFrame} />
      </div>}
    </div>
  </>;
}
