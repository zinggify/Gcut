import { ChevronDown, Clapperboard, FileVideo2, FolderOpen, Keyboard, Link2, X } from 'lucide-react';
import { isBrowser } from '../lib/runtime';
import { basename } from '../lib/format';
import { WebHistory } from './WebHistory';
import { Popover } from './Popover';
import type { DetectMode } from '../types';

interface Props {
  detectMode: DetectMode;
  onChangeDetectMode: (m: DetectMode) => void;
  onPickVideo: () => void;
  onReset: () => void;
  sourcePath: string | null;
  disabled?: boolean;
  onShare: () => void;
  children?: React.ReactNode;
}

const shortcuts = [
  ['播放 / 暂停', '空格'], ['上一帧 / 下一帧', '←  →'], ['在播放头切分', 'S'],
  ['设为开始 / 结束', 'I  O'], ['撤销', '⌘ Z'], ['重做', '⇧ ⌘ Z'],
  ['静音 / 有声', 'M'], ['全屏 / 退出', 'F  Esc'],
];

export function TopBar({ detectMode, onChangeDetectMode, onPickVideo, onReset, sourcePath, disabled, onShare, children }: Props) {
  return <header className="top-bar">
    <div className="project-tools">
      <div className="brand"><Clapperboard size={22} strokeWidth={2.2} />G · Cut</div>
      <div className="mode-switch segmented">
        <button aria-pressed={detectMode === 'scene'} onClick={() => onChangeDetectMode('scene')} disabled={disabled}>裁切</button>
        <button aria-pressed={detectMode === 'keyframe'} onClick={() => onChangeDetectMode('keyframe')} disabled={disabled}>关键帧</button>
      </div>
      {sourcePath && <Popover className="source-menu" label="视频选项" disabled={disabled}
        trigger={<><FileVideo2 size={16} /><span title={basename(sourcePath)}>{basename(sourcePath)}</span><ChevronDown size={13} /></>}>
        <button data-close onClick={onPickVideo}><FolderOpen />选择视频</button>
        {isBrowser && <button data-close onClick={onShare}><Link2 />复制工具链接</button>}
        <button data-close onClick={onReset} title="清空当前视频和编辑记录"><X />关闭视频</button>
      </Popover>}
      <div className="spacer" />
      {isBrowser && <WebHistory />}
      {sourcePath && <Popover className="shortcuts" label="快捷键 (?)" shortcut="?" trigger={<Keyboard size={18} />}>
        <strong>{detectMode === 'scene' ? '裁切快捷键' : '截图快捷键'}</strong>
        {(detectMode === 'scene' ? shortcuts : [...shortcuts.slice(0, 2), ['截取当前帧', 'S']]).map(([name, key]) => <div key={key}>{name}<kbd>{key}</kbd></div>)}
        <p>{detectMode === 'scene' && '按住 Shift 勾选可连选。拖到另一镜头上可合并中间所有片段。'}右键点时间轴保存该帧。</p>
      </Popover>}
    </div>
    {children}
  </header>;
}
