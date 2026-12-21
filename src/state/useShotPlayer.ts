import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Action, State } from './useVideoToolState';
import { frameAt, stepFrame } from '../lib/frames';

export function useShotPlayer(state: State, dispatch: React.Dispatch<Action>) {
  const { shots, activeShotId, selectedIds, videoUrl, reverse, clock, videoDurationSec: duration } = state;
  const shot = useMemo(() => shots.find(s => s.id === activeShotId), [shots, activeShotId]);
  const queue = useMemo(() => {
    const checked = shots.filter(s => selectedIds.has(s.id));
    return reverse ? checked.reverse() : checked;
  }, [shots, selectedIds, reverse]);

  const videoRef = useRef<HTMLVideoElement>(null);
  const [overview, setOverview] = useState(false);
  const [sequence, setSequence] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [time, setTime] = useState(0);
  const [restart, setRestart] = useState(0);
  const beforeOverview = useRef<{ id: string; time: number; playing: boolean; sequence: boolean } | null>(null);

  const pause = useCallback(() => {
    videoRef.current?.pause();
    setPlaying(false);
  }, []);

  const seek = useCallback((sec: number) => {
    const v = videoRef.current;
    if (!v || !Number.isFinite(sec)) return;
    v.currentTime = sec;
    setTime(sec);
  }, []);

  const scrub = useCallback((sec: number) => {
    pause();
    setSequence(false);
    seek(sec);
  }, [pause, seek]);

  const play = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    setPlaying(true);
    if (!reverse) {
      v.play().catch(error => {
        if (error.name !== 'AbortError' && v.paused) setPlaying(false);
      });
    }
  }, [reverse]);

  const onView = useCallback((grid: boolean) => {
    if (grid === overview) return;
    if (grid) {
      beforeOverview.current = shot && videoRef.current
        ? { id: shot.id, time: videoRef.current.currentTime, playing, sequence } : null;
      pause();
      setSequence(false);
    }
    setOverview(grid);
  }, [overview, shot, playing, sequence, pause]);

  const onPreview = useCallback((id: string) => {
    if (beforeOverview.current?.id !== id) beforeOverview.current = null;
    setSequence(false);
    dispatch({ type: 'setActive', id });
    setRestart(n => n + 1);
  }, [dispatch]);

  const onSequence = useCallback(() => {
    if (sequence || !queue.length) {
      pause();
      setSequence(false);
      return;
    }
    beforeOverview.current = null;
    setOverview(false);
    setSequence(true);
    dispatch({ type: 'setActive', id: queue[0].id });
    setRestart(n => n + 1);
  }, [dispatch, pause, queue, sequence]);

  // Reset the playhead on explicit shot changes. Edits leave the player paused
  // at the cut/trim point instead of restarting playback on each pointer move.
  const previous = useRef(state.past);
  const resume = useRef(state.resumeTime);
  useLayoutEffect(() => {
    const v = videoRef.current;
    if (!shot || !v || overview) return;
    const edited = previous.current !== state.past;
    previous.current = state.past;
    const start = () => {
      const saved = beforeOverview.current;
      beforeOverview.current = null;
      if (resume.current !== null) {
        scrub(resume.current);
        resume.current = null;
        return;
      }
      if (edited) {
        const position = v.currentTime;
        scrub(position >= shot.startSeconds && position < shot.endSeconds ? position : shot.startSeconds);
        return;
      }
      if (saved?.id === shot.id) {
        seek(saved.time);
        setSequence(saved.sequence && selectedIds.has(shot.id));
        if (saved.playing) play();
        return;
      }
      pause();
      seek(reverse ? stepFrame(clock, shot.endSeconds, -1, duration) : shot.startSeconds);
      play();
    };
    if (v.readyState >= 1) start();
    else v.addEventListener('loadedmetadata', start, { once: true });
    return () => v.removeEventListener('loadedmetadata', start);
  }, [shot?.id, state.past, overview, restart, videoUrl, reverse, duration, clock, scrub, pause, play, seek]);

  useEffect(() => {
    if (sequence && (!activeShotId || !selectedIds.has(activeShotId))) {
      pause();
      setSequence(false);
    }
  }, [activeShotId, selectedIds, sequence, pause]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !shot || !playing || overview) return;
    let raf = 0;
    let lastTick = performance.now();
    const advance = () => {
      if (sequence) {
        const next = queue[queue.indexOf(shot) + 1];
        if (next) {
          v.pause();
          dispatch({ type: 'setActive', id: next.id });
        } else {
          scrub(reverse ? shot.startSeconds : stepFrame(clock, shot.endSeconds, -1, duration));
        }
        return;
      }
      seek(reverse ? stepFrame(clock, shot.endSeconds, -1, duration) : shot.startSeconds);
      if (!reverse && v.paused) play();
    };
    const tick = (now: number) => {
      const position = v.currentTime;
      if (!v.seeking) {
        if (reverse) {
          const elapsed = (now - lastTick) / 1000;
          if (elapsed >= 1 / clock.fps) {
            lastTick = now;
            if (position <= shot.startSeconds + 0.00001) advance();
            else seek(Math.max(shot.startSeconds, stepFrame(clock, position, -1, duration)));
          }
        } else if (v.ended || position >= shot.endSeconds) advance();
        else setTime(position);
      }
      raf = requestAnimationFrame(tick);
    };
    const onVisibility = () => { if (document.hidden) pause(); };
    document.addEventListener('visibilitychange', onVisibility);
    raf = requestAnimationFrame(tick);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      cancelAnimationFrame(raf);
    };
  }, [playing, shot, queue, sequence, overview, reverse, duration, clock, play, seek, scrub, pause, dispatch]);

  const toggle = () => {
    if (playing) return pause();
    if (!shot) return;
    if (time < shot.startSeconds || time >= shot.endSeconds)
      seek(reverse ? stepFrame(clock, shot.endSeconds, -1, duration) : shot.startSeconds);
    play();
  };
  const current = () => frameAt(clock, videoRef.current?.currentTime ?? time);
  const step = (delta: -1 | 1) => {
    if (!shot) return;
    const next = stepFrame(clock, current(), delta, duration);
    scrub(Math.max(shot.startSeconds, Math.min(stepFrame(clock, shot.endSeconds, -1, duration), next)));
  };
  const split = () => {
    const at = current();
    scrub(at);
    dispatch({ type: 'splitShot', time: at });
  };
  const mark = (edge: 'start' | 'end') => {
    if (!shot) return;
    const at = current();
    scrub(at);
    dispatch({ type: 'editShot', id: shot.id,
      start: edge === 'start' ? at : shot.startSeconds,
      end: edge === 'end' ? stepFrame(clock, at, 1, duration) : shot.endSeconds });
  };
  return { shot, time, videoRef, overview, onView, onPreview, onSequence, sequence, playing,
    useMainPlayhead: !overview || beforeOverview.current?.id === shot?.id,
    muted: muted || reverse || !state.hasAudio, toggleMute: () => setMuted(v => !v),
    toggle, split, step, mark, scrub };
}
