import { FolderOpen, Download, ExternalLink, Rewind } from 'lucide-react';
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
}

export function ExportPanel({ state, dispatch, onPickOutputDir, onExport }: Props) {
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
  const anyFormat = isImageMode ? true : formats.gif || formats.mp4;
  const canExport =
    anyFormat && outputDir !== null && selectedIds.size > 0 && !exporting;
  const currentWidth = isImageMode ? imageWidth : outputWidth;
  const widthOptions = isImageMode ? IMAGE_WIDTHS : VIDEO_WIDTHS;
  const fileCount = isImageMode
    ? state.capturedFrames.length
    : (mergeSegments && selectedIds.size > 0 ? 1 : selectedIds.size) * (Number(formats.gif) + Number(formats.mp4));
  const browserSaveHint = fileCount === 1
    ? '单个文件直接下载'
    : isBrowser && canPickWebFolder() ? '多个文件保存到新建子文件夹' : '多个文件可逐个下载';
  const dispatchWidth = (v: number) =>
    dispatch(
      isImageMode
        ? { type: 'setImageWidth', v }
        : { type: 'setOutputWidth', v }
    );

  return (
    <div className="export-panel">
      <div className="row">
        {isImageMode ? (
          <div className="format-group">
            <span className="label">导出图片</span>
            {IMAGE_FORMATS.map((f) => (
              <button
                key={f.value}
                className={image.format === f.value ? 'primary' : ''}
                style={{ padding: '4px 12px', fontSize: 12 }}
                onClick={() => dispatch({ type: 'setImageFormat', v: f.value })}
              >
                {f.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="format-group">
            <span className="label">输出格式</span>
            <label>
              <input
                type="checkbox"
                checked={formats.gif}
                onChange={() => dispatch({ type: 'toggleFormat', fmt: 'gif' })}
              />
              GIF
            </label>
            <label>
              <input
                type="checkbox"
                checked={formats.mp4}
                onChange={() => dispatch({ type: 'toggleFormat', fmt: 'mp4' })}
              />
              MP4
            </label>
          </div>
        )}

        {!isImageMode && (
          <>
            <label title="让导出的画面倒序播放；MP4 音频也会同步倒放">
              <input
                type="checkbox"
                checked={reverse}
                onChange={(e) =>
                  dispatch({ type: 'setReverse', v: e.target.checked })
                }
              />
              <Rewind size={13} /> 倒放
            </label>
            <label title="按列表顺序把选中的分段拼成一个文件">
              <input
                type="checkbox"
                checked={mergeSegments}
                onChange={(e) =>
                  dispatch({ type: 'setMergeSegments', v: e.target.checked })
                }
              />
              合并选中
            </label>
          </>
        )}

        <label>
          <span style={{ color: 'var(--text-2)', fontSize: 11, marginRight: 4 }}>
            {isImageMode ? '图片宽度' : '分辨率'}
          </span>
          <select
            value={currentWidth}
            onChange={(e) => dispatchWidth(Number(e.target.value))}
          >
            {widthOptions.map((w) => (
              <option key={w} value={w}>
                {w}px
              </option>
            ))}
          </select>
        </label>

        <div style={{ flex: 1 }} />

        {isBrowser ? <span className="download-hint">{browserSaveHint}</span> : <><div className="out-dir" title={outputDir ?? ''}>
          {outputDir ?? '未选择输出目录'}
        </div>
        <button onClick={onPickOutputDir} disabled={exporting}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <FolderOpen size={14} /> 选择
          </span>
        </button></>}

        {isBrowser && isImageMode ? <button className="primary" disabled={!state.capturedFrames.length || exporting} onClick={onExport}>
          {exporting ? '保存中…' : `保存图片 (${state.capturedFrames.length})`}
        </button> : isImageMode ? (
          <button
            onClick={() => {
              if (outputDir) openPath(outputDir).catch(() => {});
            }}
            disabled={!outputDir}
            title="在 Finder 打开输出目录"
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <ExternalLink size={14} /> 打开目录
            </span>
          </button>
        ) : (
          <button className="primary" onClick={onExport} disabled={!canExport}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Download size={14} />
              {exporting
                ? '导出中…'
                : `${mergeSegments ? '合并导出' : '导出'} (${selectedIds.size})`}
            </span>
          </button>
        )}
      </div>

      {isImageMode ? (
        <div className="row">
          <div className="subgroup">
            <span className="title">图片</span>
            {image.format === 'jpg' && (
              <label>
                质量
                <input
                  type="range"
                  min={50}
                  max={100}
                  step={5}
                  value={image.quality}
                  onChange={(e) =>
                    dispatch({
                      type: 'setImageQuality',
                      v: Number(e.target.value),
                    })
                  }
                  style={{ width: 120, marginLeft: 4 }}
                />
                <span
                  style={{
                    color: 'var(--text-2)',
                    fontSize: 11,
                    marginLeft: 4,
                    minWidth: 24,
                  }}
                >
                  {image.quality}
                </span>
              </label>
            )}
            <span style={{ color: 'var(--text-2)', fontSize: 11 }}>
              {isBrowser ? '可保存单张图片，也可一起导出所有截图' : '在时间轴上右键 = 截取那一帧到输出目录'}
            </span>
          </div>
        </div>
      ) : (
        <div className="row">
          <div className={`subgroup${formats.gif ? '' : ' disabled'}`}>
            <span className="title">GIF</span>
            <label>
              FPS
              <select
                value={gif.fps}
                onChange={(e) =>
                  dispatch({ type: 'setGifFps', v: Number(e.target.value) })
                }
              >
                {GIF_FPS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </label>
            <span style={{ color: 'var(--text-2)', fontSize: 11 }}>
              分辨率跟随上面统一设置（与 MP4 共享）
            </span>
          </div>

          <div className={`subgroup${formats.mp4 ? '' : ' disabled'}`}>
            <span className="title">MP4</span>
            <label>
              质量
              <div style={{ display: 'inline-flex', gap: 4, marginLeft: 4 }}>
                {MP4_QUALITIES.map((q) => (
                  <button
                    key={q.value}
                    className={mp4.quality === q.value ? 'primary' : ''}
                    style={{ padding: '3px 10px', fontSize: 11 }}
                    onClick={() => dispatch({ type: 'setMp4Quality', v: q.value })}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </label>
            <label>
              <input
                type="checkbox"
                checked={mp4.includeAudio}
                onChange={(e) =>
                  dispatch({ type: 'setMp4Audio', v: e.target.checked })
                }
              />
              包含音频
            </label>
            <span style={{ color: 'var(--text-2)', fontSize: 11 }}>
              帧率保持原视频
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
