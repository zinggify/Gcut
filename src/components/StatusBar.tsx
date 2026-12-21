import type { State } from '../state/useVideoToolState';

export function StatusBar({ state }: { state: State }) {
  if (!state.exportErrors.length) return null;
  return <details className="export-errors">
    <summary>查看 {state.exportErrors.length} 项导出错误</summary>
    {state.exportErrors.map((error, i) => <div key={i}>{error}</div>)}
  </details>;
}
