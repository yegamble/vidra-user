import type Hls from "hls.js";
import { api, videoHlsMasterUrl } from "@/lib/api";
import { probeSupport } from "@/lib/player-engine";

/**
 * Feed cards advertise neither an original file nor a ready ladder. Resolve the
 * versioned master on hover only. Many imported videos have no original at all,
 * so probing the progressive URL first would cost a failed request per hover.
 */
export function attachPreviewSource(
  media: HTMLVideoElement,
  videoId: string,
  original: string,
  signal: AbortSignal,
  stop: () => void,
) {
  const support = probeSupport();
  let loader: Hls | undefined;
  let progressive = false;
  const destroy = () => {
    const previous = loader;
    loader = undefined;
    previous?.destroy();
  };
  const fallback = () => {
    if (signal.aborted || progressive) return;
    progressive = true;
    // A later segment can fail after the preview is already playing. Carry
    // its timestamp through the resource reset, including hls.js teardown.
    const at = media.currentTime;
    if (at > 0) {
      media.addEventListener("loadedmetadata", () => { media.currentTime = at; }, { once: true, signal });
    }
    destroy();
    media.src = original;
  };
  media.addEventListener("error", () => {
    if (progressive) stop();
    else fallback();
  }, { signal });
  signal.addEventListener("abort", destroy, { once: true });
  if (!support.mseSupported && !support.nativeHls) return fallback();

  async function load() {
    // A stalled detail lookup must not strand a progressive-only video.
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 2500);
    signal.addEventListener("abort", () => request.abort(), { once: true });
    const detail = await api.getVideo(videoId, undefined, request.signal)
      .finally(() => clearTimeout(timeout));
    if (signal.aborted) return;
    if (!detail.hls_url) return fallback();
    const master = videoHlsMasterUrl(videoId, null, detail.hls_url);
    if (support.mseSupported) {
      // As in the full player, prefer MSE. Some Chromium builds claim
      // native HLS via canPlayType even when they cannot decode the playlist.
      const { default: HlsClass } = await import("hls.js");
      if (signal.aborted) return;
      if (HlsClass.isSupported()) {
        const hls = new HlsClass({
          capLevelToPlayerSize: true,
          startLevel: 0,
          backBufferLength: 8,
          maxBufferLength: 6,
          maxMaxBufferLength: 12,
        });
        loader = hls;
        hls.on(HlsClass.Events.ERROR, (_event, data) => {
          if (data.fatal && loader === hls) fallback();
        });
        hls.loadSource(master);
        hls.attachMedia(media);
        return;
      }
    }
    if (support.nativeHls) media.src = master;
    else fallback();
  }
  void load().catch(fallback);
}
