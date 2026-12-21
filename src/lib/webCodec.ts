import { FFmpeg, FFFSType } from '@ffmpeg/ffmpeg';

// The build packs the pinned WebAssembly binary as a single same-origin asset.
const codecBase = new URL('gcut-codec-0.12.10/', document.baseURI);
let wasmBinary: Promise<Blob> | undefined;

async function loadWasm(): Promise<Blob> {
  const response = await fetch(new URL('encoder.bin', codecBase));
  if (!response.ok || !response.body) throw new Error('视频处理组件下载失败，请刷新后重试。');
  if (typeof DecompressionStream !== 'undefined') {
    const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
    return new Blob([await new Response(stream).arrayBuffer()], { type: 'application/wasm' });
  }
  const { gunzipSync } = await import('fflate');
  const bytes = gunzipSync(new Uint8Array(await response.arrayBuffer()));
  return new Blob([new Uint8Array(bytes)], { type: 'application/wasm' });
}

export async function openWebCodec(file: File): Promise<{ ffmpeg: FFmpeg; inputPath: string }> {
  // Share immutable code across jobs, but keep their workers and local files isolated.
  wasmBinary ??= loadWasm().catch((error) => {
    wasmBinary = undefined;
    throw error;
  });
  const ffmpeg = new FFmpeg();
  const wasmURL = URL.createObjectURL(await wasmBinary);
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 60000);
  try {
    await ffmpeg.load({
      coreURL: new URL('ffmpeg-core.js', codecBase).href,
      classWorkerURL: new URL('worker.js', codecBase).href,
      wasmURL
    }, { signal: controller.signal });
    await ffmpeg.createDir('/source');
    const extension = file.name.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? '';
    const name = 'video' + extension;
    // WORKERFS can seek directly in the File, including large local sources.
    if (!await ffmpeg.mount(FFFSType.WORKERFS, { blobs: [{ name, data: file }] }, '/source')) {
      throw new Error('浏览器无法读取本地视频。');
    }
    return { ffmpeg, inputPath: '/source/' + name };
  } catch (error) {
    ffmpeg.terminate();
    throw error;
  } finally {
    clearTimeout(timeout);
    URL.revokeObjectURL(wasmURL);
  }
}
