import { basename } from '../lib/format';
import { ChevronDown, FolderOpen, Download, ExternalLink } from 'lucide-react';
import { Popover } from './Popover';
import { openPath } from '@tauri-apps/plugin-opener';
import { isBrowser } from '../lib/runtime';
import { canPickWebFolder } from '../lib/webDownload';
import type { Mp4Quality, ImageFormat } from '../types';
import type { Action, State } from '../state/useVideoToolState';

const VIDEO_WIDTHS = [240, 320, 480, 640, 720, 960, 1280, 1920];
const IMAGE_WIDTHS = [480, 720, 960, 1280, 1920, 2560, 3840];
const GIF_FPS = [8, 10, 12, 15, 20, 24, 30];
const MP4_QUALITIES: { value: Mp4Quality; label: string }[] = [
  { value: 'high', label: '高质量' },
  { value: 'standard', label: '标准' },
  { value: 'small', label: '小体积' },
];
const IMAGE_FORMATS: { value: ImageFormat; label: string }[] = [
  { value: 'jpg', label: 'JPG' },
  { value: 'png', label: 'PNG' },
];

interface Props {
  state: State;
  dispatch: React.Dispatch<Action>;
  onPickOutputDir: () => void;
  onExport: () => void;
  webDirectory?: string;
  onClearWebDirectory: () => void;
}

export function ExportPanel({ state, dispatch, onPickOutputDir, onExport, webDirectory, onClearWebDirectory }: Props) {
  const {
    detectMode,
    formats,
    outputWidth,
    imageWidth,
    gif,
    mp4,
    image,
    mergeSegments,
    reverse,
    outputDir,
    selectedIds,
    exporting,
  } = state;
  const isImageMode = detectMode === 'keyframe';
  const width = isImageMode ? imageWidth : outputWidth;
  const chosen = isImageMode || formats.mp4 || formats.gif;
  const directory = isBrowser ? webDirectory : outputDir;
  const count = isImageMode ? state.capturedFrames.length : selectedIds.size;
  const progress = state.exportProgress;
  const action = isImageMode ? (count ? '保存 ' + count + ' 张' : '保存图片')
    : count === 0 ? '导出'
    : mergeSegments ? '合并导出 1 条'
    : count > 1 ? '分别导出 ' + count + ' 段' : '导出 1 段';

  return <div className="export-panel">
    {!isImageMode && <div className="quick-options">
      <div className="formats">
        {(['mp4', 'gif'] as const).map(fmt =>
          <label key={fmt} title={'导出 ' + fmt.toUpperCase() + '，可同时选择两种格式'}>
            <input type="checkbox" checked={formats[fmt]} disabled={exporting}
              onChange={() => dispatch({ type: 'toggleFormat', fmt })} />{fmt.toUpperCase()}
          </label>)}
        <Popover label="GIF 帧率" className={'fps-picker' + (formats.gif ? '' : ' inactive')} disabled={exporting}
          trigger={<>{gif.fps} fps <ChevronDown size={12} /></>}>
          {GIF_FPS.map(f => <button key={f} data-close aria-pressed={gif.fps === f}
            onClick={() => dispatch({ type: 'setGifFps', v: f })}>{f}</button>)}
        </Popover>
      </div>
      <label title="按镜头顺序把勾选的片段拼在一起">
        <input type="checkbox" checked={mergeSegments} disabled={exporting}
          onChange={e => dispatch({ type: 'setMergeSegments', v: e.target.checked })} />合并选中
      </label>
      <label title="导出时画面和音频一起倒放">
        <input type="checkbox" checked={reverse} disabled={exporting}
          onChange={e => dispatch({ type: 'setReverse', v: e.target.checked })} />倒放
      </label>
    </div>}
    <Popover label={isImageMode ? '截图设置' : formats.mp4 ? '输出宽度、MP4 质量和音频' : '输出宽度'}
      disabled={exporting} className="options"
      trigger={<>{isImageMode && image.format.toUpperCase()}<span className="width-info">{width}px</span><ChevronDown size={13} /></>}>
      <div className="width-choices" role="group" aria-label="输出宽度">
        {(isImageMode ? IMAGE_WIDTHS : VIDEO_WIDTHS).map(w =>
          <button key={w} data-close aria-pressed={width === w}
            onClick={() => dispatch({ type: isImageMode ? 'setImageWidth' : 'setOutputWidth', v: w })}>{w}px</button>)}
      </div>
      {isImageMode && <div className="option-row">格式
        <div className="segmented">
          {IMAGE_FORMATS.map(f => <button key={f.value} aria-pressed={image.format === f.value}
            onClick={() => dispatch({ type: 'setImageFormat', v: f.value })}>{f.label}</button>)}
        </div>
      </div>}
      {isImageMode ? <>
        {image.format === 'jpg' && <label className="option-row">JPG 质量
          <input type="range" min={50} max={100} step={5} value={image.quality}
            onChange={e => dispatch({ type: 'setImageQuality', v: Number(e.target.value) })} />
          {image.quality}
        </label>}
        <p>更改设置只影响之后截取的图片。</p>
      </> : <>
        {formats.mp4 && <>
          <label className="option-row">MP4 质量
            <select value={mp4.quality} onChange={e => dispatch({ type: 'setMp4Quality', v: e.target.value as Mp4Quality })}>
              {MP4_QUALITIES.map(q => <option key={q.value} value={q.value}>{q.label}</option>)}
            </select>
          </label>
          <label className="option-row">包含音频{!state.hasAudio && '（原片无音轨）'}
            <input type="checkbox" checked={mp4.includeAudio && state.hasAudio} disabled={!state.hasAudio}
              onChange={e => dispatch({ type: 'setMp4Audio', v: e.target.checked })} />
          </label>
        </>}
        {!chosen && <p>请勾选至少一种格式。</p>}
      </>}
      {webDirectory && <button className="clear-destination" data-close onClick={onClearWebDirectory}>恢复浏览器默认下载</button>}
    </Popover>
    {(!isBrowser || canPickWebFolder()) && <button className="directory" onClick={onPickOutputDir} disabled={exporting}
      title={directory ? '更改输出目录 · ' + directory : '选择输出目录'} aria-label={directory ? '更改输出目录 ' + basename(directory) : '选择输出目录'}>
      <FolderOpen size={16} /><span>{directory ? basename(directory) : '选择目录'}</span>
    </button>}
    {!isBrowser && isImageMode ?
      <button className="primary" onClick={() => outputDir && openPath(outputDir).catch(error =>
        dispatch({ type: 'toast', kind: 'error', text: String(error) }))} disabled={!outputDir}>
        <ExternalLink size={15} />打开目录
      </button> :
      <button className="primary" onClick={onExport} disabled={exporting || !count || !chosen}
        title={!chosen ? '请选择 MP4 或 GIF' : !count ? (isImageMode ? '请先截取图片' : '勾选镜头后导出') : action}>
        <Download size={16} />
        {exporting ? '导出中 ' + (progress ? progress.current + '/' + progress.total : '') :
          action}
      </button>}
  </div>;
}
