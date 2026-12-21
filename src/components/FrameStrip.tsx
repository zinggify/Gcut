import { memo, useEffect, useRef } from 'react';
import { releaseWebVideoElement, seekWebVideo } from '../lib/webMedia';

interface Props {
  url: string;
  start: number;
  end: number;
  single?: boolean;
}

// Use an independent, silent decoder. Drawing directly to the canvas also works
// for asset:// media in WKWebView, where reading the pixels back can be blocked.
export const FrameStrip = memo(function FrameStrip({ url, start, end, single }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const video = document.createElement('video');
    let cancelled = false;
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const draw = async () => {
      const count = single ? 1 : Math.min(22, Math.max(5, Math.round(canvas.clientWidth / 86)));
      const w = single ? 400 : 176, h = w * 9 / 16;
      canvas.width = count * w;
      canvas.height = h;
      const scale = Math.max(w / video.videoWidth, h / video.videoHeight);
      const sw = w / scale, sh = h / scale;
      for (let i = 0; i < count; i++) {
        await seekWebVideo(video, start + (end - start) * (i + 0.5) / count);
        if (cancelled) return;
        ctx.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2, sw, sh,
          w * i, 0, w, h);
      }
    };
    // Let rapid shot changes settle before starting a series of seeks.
    const timer = window.setTimeout(() => {
      video.onloadeddata = () => {
        void draw().catch(() => { /* Keep the existing shot thumbnail as fallback. */ })
          .finally(() => { if (!cancelled) releaseWebVideoElement(video); });
      };
      video.src = url;
    }, 70);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      video.onloadeddata = null;
      releaseWebVideoElement(video);
    };
  }, [url, start, end, single]);

  return <canvas ref={ref} aria-hidden="true" />;
});
