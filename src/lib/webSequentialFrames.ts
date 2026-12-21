import { BlobSource, Input, MATROSKA, MP4, QTFF, WEBM, VideoSampleSink } from 'mediabunny';

// A monotonically increasing timestamp list lets the decoder reuse frames within each GOP.
// The yielded value only holds the tiny analysis image. Native video frames stay in the decoder.
export async function* sequentialFrames(
  blob: Blob,
  times: number[],
  ctx: CanvasRenderingContext2D,
  signal: AbortSignal
): AsyncGenerator<Uint8ClampedArray> {
  signal.throwIfAborted();
  const input = new Input({ source: new BlobSource(blob), formats: [MP4, QTFF, WEBM, MATROSKA] });
  const close = () => input.dispose();
  signal.addEventListener('abort', close, { once: true });
  try {
    const tracks = await input.getVideoTracks();
    // Let the player resolve multi-track selection and non-zero timeline origins.
    if (tracks.length !== 1 || Math.abs(await tracks[0].getFirstTimestamp()) > 0.0001) {
      throw new Error('使用播放器读取此时间轴');
    }
    const sink = new VideoSampleSink(tracks[0]);
    for await (const sample of sink.samplesAtTimestamps(times)) {
      if (!sample) throw new Error('当前位置没有可用的解码帧');
      try {
        signal.throwIfAborted();
        sample.draw(ctx, 0, 0, ctx.canvas.width, ctx.canvas.height);
      } finally {
        sample.close();
      }
      yield ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
    }
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}
