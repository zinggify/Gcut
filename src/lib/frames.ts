// 单位为秒。切点是右段第一帧，结束点不包含在片段中。
export interface FrameClock {
  fps: number;
  times?: number[];
}

export const fallbackClock: FrameClock = { fps: 30 };
const EPS = 0.00001;

export function frameClock(times: number[], fps: number): FrameClock {
  const rate = fps > 0 && Number.isFinite(fps) ? fps : fallbackClock.fps;
  if (times.length < 2) return { fps: rate };
  times.sort((a, b) => a - b);
  const start = times[0];
  const unique = times.filter((x, i) => i === 0 || x - times[i - 1] > EPS);
  return { fps: rate, times: unique.map(t => t - start) };
}

// A metadata-only index can have nonuniform intervals and reordered B frames.
function frameNumber(clock: FrameClock, time: number) {
  const { times, fps } = clock;
  if (!times) return Math.floor((time + EPS) * fps);
  let low = 0, high = times.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (times[mid] <= time + EPS) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

function at({ times, fps }: FrameClock, index: number, duration: number) {
  if (index < 0) return 0;
  return Math.min(duration, times ? (times[index] ?? duration) : index / fps);
}

export function frameAt(clock: FrameClock, time: number) {
  return at(clock, frameNumber(clock, time), time + EPS);
}

export function stepFrame(clock: FrameClock, time: number, delta: -1 | 1, duration: number) {
  const index = frameNumber(clock, time);
  if (delta < 0 && time - at(clock, index, duration) > EPS) return at(clock, index, duration);
  return at(clock, index + delta, duration);
}

export function nearestFrame(clock: FrameClock, time: number, duration: number) {
  const left = frameAt(clock, time);
  const right = stepFrame(clock, time, 1, duration);
  return time - left < right - time ? left : right;
}
