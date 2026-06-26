export function formatSeconds(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '0:00.00';
  const min = Math.floor(s / 60);
  const sec = s - min * 60;
  return `${min}:${sec.toFixed(2).padStart(5, '0')}`;
}

export function formatDuration(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '0.00s';
  return `${s.toFixed(2)}s`;
}

export function videoStem(absPath: string): string {
  const name = absPath.split(/[\\/]/).pop() ?? absPath;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function basename(absPath: string): string {
  return absPath.split(/[\\/]/).pop() ?? absPath;
}
