import { FolderOpen, Eraser } from 'lucide-react';
import type { DetectMode } from '../types';

interface Props {
  detectMode: DetectMode;
  onChangeDetectMode: (m: DetectMode) => void;
  onPickVideo: () => void;
  onReset: () => void;
  canReset: boolean;
  disabled?: boolean;
}

export function TopBar({
  detectMode,
  onChangeDetectMode,
  onPickVideo,
  onReset,
  canReset,
  disabled,
}: Props) {
  return (
    <div className="top-bar">
      <div className="brand">G · Cut</div>

      <div className="mode-switch" title="切换分镜检测算法">
        <span className="label">分镜方式</span>
        <button
          className={detectMode === 'scene' ? 'primary' : ''}
          onClick={() => onChangeDetectMode('scene')}
          disabled={disabled}
        >
          场景变化
        </button>
        <button
          className={detectMode === 'keyframe' ? 'primary' : ''}
          onClick={() => onChangeDetectMode('keyframe')}
          disabled={disabled}
        >
          关键帧
        </button>
      </div>

      <div style={{ flex: 1 }} />

      <button
        onClick={onReset}
        disabled={disabled || !canReset}
        title="清空当前视频与分镜，回到初始状态"
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Eraser size={14} /> 清空
        </span>
      </button>

      <button onClick={onPickVideo} disabled={disabled}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <FolderOpen size={14} /> 选择视频
        </span>
      </button>
    </div>
  );
}
