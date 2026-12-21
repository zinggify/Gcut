import { ArrowUpRight, FileVideo2, FolderOpen, HardDrive, Images, Scissors } from 'lucide-react';

export function WebStart({ onPick }: { onPick: () => void }) {
  return (
    <main className="web-start">
      <div className="start-intro">
        <div className="start-kicker"><i /> G · CUT &nbsp; / &nbsp; VIDEO TOOLS</div>
        <h1>视频分镜工作台</h1>
        <p>从一段视频里，剪出需要的镜头，或留下一张关键画面。</p>
      </div>
      <button className="import-zone" onClick={onPick}>
        <span className="import-symbol"><FileVideo2 size={32} strokeWidth={1.5} /></span>
        <strong>拖入视频，开始剪辑</strong>
        <span className="import-types">建议使用 MP4（H.264），也可导入浏览器能播放的其他视频。</span>
        <span className="import-action"><FolderOpen size={16} />选择视频<ArrowUpRight size={15} /></span>
      </button>
      <div className="start-guides">
        <div><Scissors /><section><h2>场景变化</h2><p>自动识别镜头，微调起止时间，导出 GIF 或 MP4。</p></section></div>
        <div><Images /><section><h2>关键帧</h2><p>逐镜截取画面，也可手动选帧，保存 JPG 或 PNG。</p></section></div>
      </div>
      <div className="start-note"><HardDrive size={15} />视频仅在你的设备上处理。单个文件直接下载，批量导出保留各自格式。</div>
    </main>
  );
}
