import { basename, formatDetectionProgress } from '../lib/format';
import type { State } from '../state/useVideoToolState';

interface Props {
  state: State;
}

export function StatusBar({ state }: Props) {
  const {
    sourcePath,
    shots,
    selectedIds,
    detecting,
    detectError,
    exporting,
    exportProgress,
    exportedCount,
    detectMode,
    capturedFrames,
  } = state;

  const isKeyframeMode = detectMode === 'keyframe';

  return (
    <div className="status-bar">
      <div className="pill">
        <span>视频</span>
        <strong>{sourcePath ? basename(sourcePath) : '未选择'}</strong>
      </div>

      {!isKeyframeMode && (
        <>
          <div className="pill">
            <span>状态</span>
            <strong>
              {detecting
                ? (state.detectionProgress ? formatDetectionProgress(state.detectionProgress) : '识别中…')
                : detectError
                  ? `识别失败`
                  : shots.length > 0
                    ? '已识别'
                    : sourcePath
                      ? '待识别'
                      : '—'}
            </strong>
          </div>

          <div className="pill">
            <span>镜头</span>
            <strong>{shots.length}</strong>
          </div>

          <div className="pill">
            <span>已选</span>
            <strong>{selectedIds.size}</strong>
          </div>

          <div className="pill">
            <span>已导出</span>
            <strong>{exportedCount}</strong>
          </div>
        </>
      )}

      {isKeyframeMode && (
        <div className="pill">
          <span>已截取</span>
          <strong>{capturedFrames.length}</strong>
        </div>
      )}

      {exporting && exportProgress && (
        <div className="pill" style={{ color: 'var(--accent)' }}>
          <span>导出中</span>
          <strong>
            {exportProgress.current}/{exportProgress.total}
          </strong>
        </div>
      )}

      {detectError && (
        <div className="pill" style={{ color: 'var(--danger)' }}>
          <span>错误</span>
          <strong>{detectError}</strong>
        </div>
      )}
      {state.exportErrors.length > 0 && <details className="export-errors">
        <summary>查看 {state.exportErrors.length} 项导出错误</summary>
        {state.exportErrors.map((error, i) => <div key={i}>{error}</div>)}
      </details>}
    </div>
  );
}
