import { fallbackClock, frameClock } from './frames';
import { BlobSource, EncodedPacketSink, Input, MATROSKA, MP4, QTFF, WEBM, VideoSampleSink } from 'mediabunny';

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

// Read packet timestamps, never decompress pixels for stepping. Bound work on
// long recordings and fall back to the sampled track rate for those files.
export async function readPreviewTracks(blob: Blob, duration: number, signal: AbortSignal) {
  const input = new Input({ source: new BlobSource(blob), formats: [MP4, QTFF, WEBM, MATROSKA] });
  try {
    const hasAudio = Boolean(await input.getPrimaryAudioTrack());
    const track = await input.getPrimaryVideoTrack();
    if (!track) return { clock: fallbackClock, hasAudio };
    const options = { metadataOnly: true };
    const { averagePacketRate: fps } = await track.computePacketStats(240, options);
    const times: number[] = [];
    if (duration * fps <= 90000 && blob.size <= 1024 ** 3) {
      for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, options)) {
        signal.throwIfAborted();
        if (times.length >= 100000) return { clock: frameClock([], fps), hasAudio };
        times.push(packet.timestamp);
      }
    }
    return { clock: frameClock(times, fps), hasAudio };
  } finally {
    input.dispose();
  }
}
