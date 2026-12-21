import { openWebCodec } from './webCodec';

// The player and scene detector share this preview. Clip exports use the original File.
export async function convertWebPreview(file: File, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  const { ffmpeg, inputPath } = await openWebCodec(file);
  const stop = () => ffmpeg.terminate();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    signal?.throwIfAborted();
    const output = 'preview.mp4';
    const code = await ffmpeg.exec([
      '-hide_banner', '-loglevel', 'error', '-i', inputPath,
      '-map', '0:V:0', '-map', '0:a:0?', '-c:a', 'aac', '-ac', '2', '-sn', '-dn',
      '-vf', 'setpts=PTS-STARTPTS,pad=ceil(iw/2)*2:ceil(ih/2)*2',
      '-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast', '-crf', '20',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output,
    ]);
    if (code !== 0) throw new Error('无法生成兼容预览，请尝试较短的视频或 H.264 MP4 文件。');
    const bytes = await ffmpeg.readFile(output);
    if (typeof bytes === 'string' || !bytes.length) throw new Error('视频解码后没有可预览的画面。');
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'video/mp4' });
  } finally {
    signal?.removeEventListener('abort', stop);
    stop();
  }
}
