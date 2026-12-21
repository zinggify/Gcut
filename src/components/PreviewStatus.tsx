import type { State } from '../state/useVideoToolState';

export function PreviewStatus({ state }: { state: State }) {
  if (!state.previewPreparing && !state.previewError) return null;
  return (
    <div className="preview-status" role={state.previewError ? 'alert' : 'status'}>
      {state.previewError
        ? `预览失败：${state.previewError}`
        : '正在准备兼容预览…首次打开可能需要一点时间'}
    </div>
  );
}
