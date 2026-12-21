import { FileVideo2, FolderOpen } from 'lucide-react';
import { isBrowser } from '../lib/runtime';

export function WebStart({ onPick }: { onPick: () => void }) {
  return (
    <main className="web-start">
      <button className="import-zone" onClick={onPick}>
        <FileVideo2 size={40} strokeWidth={1.5} />
        <strong>拖入视频</strong>
        <span>自动识别镜头，裁切片段或截取关键帧</span>
        <span className="import-action"><FolderOpen size={17} />选择视频</span>
      </button>
      <p>视频仅在本机处理 · {isBrowser ? '建议使用 H.264 编码的 MP4' : 'MP4 / MOV / M4V / MKV / WebM / AVI'}</p>
    </main>
  );
}
