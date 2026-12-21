import type { FFmpeg, LogEvent } from '@ffmpeg/ffmpeg';
import type { ExportRequest, ExportResult, ExportSegmentInput, OutputFormat } from '../types';
import { openWebCodec } from './webCodec';
import { WebFileBatch, type WebSaveDestination } from './webDownload';
import { getWebVideoFile } from './webMedia';
import { timestampMs } from './format';

async function encode(ffmpeg: FFmpeg, args: string[]) {
  let lastError = '';
  const onLog = ({ message }: LogEvent) => { if (message.trim()) lastError = message; };
  ffmpeg.on('log', onLog);
  try {
    if (await ffmpeg.exec(['-hide_banner', '-loglevel', 'error', ...args]) !== 0) {
      throw new Error(lastError || '编码失败，请缩短片段或调低分辨率。');
    }
  } finally {
    ffmpeg.off('log', onLog);
  }
}

const PALETTE_USE = 'paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle';
const MAX_GIF_BUFFER = 128 * 1024 * 1024;

// A global palette needs the scaled frames until the end of the clip. Derive a
// conservative frame budget once from the original stream, including phone rotation.
async function gifFrameBudget(ffmpeg: FFmpeg, input: string, width: number, reverse: boolean): Promise<number> {
  const metadata = 'gif-stream.json';
  try {
    // This WASM build can return -1 even after writing valid probe JSON.
    await ffmpeg.ffprobe(['-v', 'error', '-select_streams', 'v:0', '-show_entries',
      'stream=width,height:stream_tags=rotate:stream_side_data=rotation', '-of', 'json', input, '-o', metadata]);
    const data = await ffmpeg.readFile(metadata, 'utf8');
    if (typeof data !== 'string') return 0;
    const { streams } = JSON.parse(data) as { streams: { width: number; height: number;
      tags?: { rotate?: string }; side_data_list?: { rotation?: number }[] }[] };
    const stream = streams[0];
    const rotation = Number(stream.side_data_list?.find(side => side.rotation != null)?.rotation ?? stream.tags?.rotate ?? 0);
    if (!(stream.width > 0 && stream.height > 0) || rotation % 90 !== 0) return 0;
    const ratio = rotation % 180 === 0 ? stream.height / stream.width : stream.width / stream.height;
    const stride = Math.ceil(width / 64) * 64;
    const rows = Math.ceil(width * ratio / 2) * 2 + 2;
    const bytesPerFrame = stride * rows * (reverse ? 5 : 4);
    return Math.max(0, Math.min(300, Math.floor(MAX_GIF_BUFFER / bytesPerFrame) - 2));
  } catch {
    return 0;
  } finally {
    await ffmpeg.deleteFile(metadata).catch(() => {});
  }
}

async function readOutput(ffmpeg: FFmpeg, path: string, format: OutputFormat): Promise<Blob> {
  const bytes = await ffmpeg.readFile(path);
  if (typeof bytes === 'string' || !bytes.byteLength) throw new Error('导出文件为空。');
  return new Blob([bytes.buffer as ArrayBuffer], { type: format === 'gif' ? 'image/gif' : 'video/mp4' });
}

async function renderGroup(
  ffmpeg: FFmpeg, input: string, request: ExportRequest, segments: ExportSegmentInput[], format: OutputFormat,
  width: number, frameBudget: number
): Promise<Blob> {
  const gif = format === 'gif';
  const audio = !gif && request.mp4Options?.includeAudio;
  const ordered = request.reverse ? segments.slice().reverse() : segments;
  const fps = Math.max(5, Math.min(30, Math.round(request.gifOptions?.fps ?? 15)));
  const crf = gif ? '15' : { high: '18', standard: '23', small: '28' }[request.mp4Options?.quality ?? 'standard'];
  const temporary = new Set<string>();
  const output = 'result.' + format;
  temporary.add(output);

  try {
    const first = ordered[0];
    const clipSeconds = first.endSeconds - first.startSeconds;
    if (gif && ordered.length === 1 && Math.ceil(clipSeconds * fps) <= frameBudget) {
      const duration = clipSeconds.toFixed(6);
      const filter = '[0:v:0]trim=duration=' + duration + ',setpts=PTS-STARTPTS,fps=' + fps +
        ':round=up,scale=' + width + ':-2:flags=lanczos,setsar=1,split[a][b];' +
        '[a]palettegen=stats_mode=full[p];[b][p]' + PALETTE_USE +
        (request.reverse ? ',reverse,setpts=PTS-STARTPTS' : '') + '[v]';
      await encode(ffmpeg, ['-ss', first.startSeconds.toFixed(6), '-t', duration, '-i', input,
        '-filter_complex', filter, '-map', '[v]', '-an', '-loop', '0', output]);
      return await readOutput(ffmpeg, output, format);
    }

    const parts: string[] = [];
    // Round GIF time once across the selection. Rounding up every part
    // independently can add seconds to a long sequence of short shots.
    let seconds = 0, frameCount = 0;
    const gifFrames = gif && segments.length > 1 ? segments.map(s => {
      seconds += s.endSeconds - s.startSeconds;
      const count = Math.max(1, Math.ceil(seconds * fps - 0.0001) - frameCount);
      frameCount += count;
      return count;
    }) : null;
    if (request.reverse) gifFrames?.reverse();
    // Finish one range before opening the next, to bound decoder and reverse-filter memory.
    for (const [i, segment] of ordered.entries()) {
      const duration = (segment.endSeconds - segment.startSeconds).toFixed(6);
      const intermediate = gif || ordered.length > 1;
      const part = intermediate ? 'part-' + i + '.mkv' : output;
      parts.push(part);
      temporary.add(part);
      const filters = ['trim=duration=' + duration, 'setpts=PTS-STARTPTS', 'scale=' + width + ':-2:flags=lanczos', 'setsar=1'];
      if (gif) filters.push('fps=' + fps + ':round=up');
      if (gifFrames) filters.push('trim=end_frame=' + gifFrames[i]);
      if (request.reverse) filters.push('reverse', 'setpts=PTS-STARTPTS');
      const audioFilters = 'atrim=duration=' + duration + ',asetpts=PTS-STARTPTS' + (request.reverse ? ',areverse,asetpts=PTS-STARTPTS' : '');
      await encode(ffmpeg, [
        '-ss', segment.startSeconds.toFixed(6), '-t', duration, '-i', input,
        '-map', '0:v:0', '-vf', filters.join(','), '-c:v', 'libx264',
        '-preset', 'veryfast', '-crf', crf, '-pix_fmt', 'yuv420p', '-threads', '1',
        ...(audio ? ['-map', '0:a:0?', '-af', audioFilters, '-c:a', intermediate ? 'pcm_s16le' : 'aac'] : ['-an']),
        ...(audio && !intermediate ? ['-b:a', '192k'] : []),
        ...(intermediate ? ['-bf', '0'] : ['-movflags', '+faststart']), part
      ]);
    }

    let inputArgs = ['-i', parts[0]];
    if (parts.length > 1) {
      const list = 'parts.txt';
      temporary.add(list);
      await ffmpeg.writeFile(list, parts.map(part => "file '" + part + "'").join('\n') + '\n');
      inputArgs = ['-f', 'concat', '-safe', '1', '-i', list];
    }
    if (gif) {
      temporary.add('palette.png');
      await encode(ffmpeg, [...inputArgs, '-vf', 'palettegen=stats_mode=full', '-frames:v', '1', 'palette.png']);
      await encode(ffmpeg, [...inputArgs, '-i', 'palette.png', '-filter_complex',
        '[0:v][1:v]' + PALETTE_USE, '-loop', '0', output]);
    } else if (parts.length > 1) {
      await encode(ffmpeg, [...inputArgs, '-map', '0:v:0', '-c:v', 'copy',
        ...(audio ? ['-map', '0:a:0?', '-af', 'aresample=async=1:min_hard_comp=0.001:first_pts=0',
          '-c:a', 'aac', '-b:a', '192k'] : ['-an']),
        '-movflags', '+faststart', output]);
    }

    return await readOutput(ffmpeg, output, format);
  } finally {
    for (const path of temporary) await ffmpeg.deleteFile(path).catch(() => {});
  }
}

export async function webExportSegments(request: ExportRequest, destination?: WebSaveDestination): Promise<ExportResult> {
  if (!request.segments.length || !request.formats.length) throw new Error('请选择分镜和导出格式。');
  for (const { startSeconds, endSeconds } of request.segments) {
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds <= startSeconds) {
      throw new Error('分镜时间范围无效。');
    }
  }
  const source = getWebVideoFile(request.sourcePath);
  const { ffmpeg, inputPath } = await openWebCodec(source);
  const result: ExportResult = { files: [], errors: [] };
  const stem = source.name.replace(/\.[^./]+$/, '') || 'video';
  const groups = request.mergeSegments ? [request.segments] : request.segments.map(segment => [segment]);
  const total = groups.length * request.formats.length;
  const batch = new WebFileBatch(destination ?? { kind: total > 1 ? 'links' : 'download' }, stem + '_分镜');
  let current = 0;
  try {
    const width = Math.max(120, Math.min(1920, Math.round(request.outputWidth / 2) * 2));
    const needsGifBudget = request.formats.includes('gif') && groups.some(group => group.length === 1);
    const frameBudget = needsGifBudget ? await gifFrameBudget(ffmpeg, inputPath, width, request.reverse) : 0;
    for (const group of groups) {
      const start = timestampMs(Math.min(...group.map(s => s.startSeconds)));
      const end = timestampMs(Math.max(...group.map(s => s.endSeconds)));
      const suffix = (request.mergeSegments ? '__merged' : '') + (request.reverse ? '__reverse' : '');
      const segmentIndex = group[0].index;
      for (const format of request.formats) {
        const name = stem + '__t' + start + '-' + end + suffix + '.' + format;
        let blob: Blob | undefined;
        try {
          blob = await renderGroup(ffmpeg, inputPath, request, group, format, width, frameBudget);
        } catch (error) {
          result.errors.push('分镜 ' + segmentIndex + ' ' + format.toUpperCase() + ' · ' + String(error));
        }
        if (blob) {
          const path = await batch.add({ name, blob });
          result.files.push({ segmentIndex, format, path });
        }
        current += 1;
        window.dispatchEvent(new CustomEvent('gcut-export-progress', {
          detail: { current, total, segmentIndex, format }
        }));
      }
    }
  } finally {
    ffmpeg.terminate();
    batch.finish(result.files.length < total);
  }
  return result;
}
