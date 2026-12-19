"use client";

import React, { CSSProperties, useEffect, useRef } from "react";

declare global {
  interface Window {
    Hls?: any;
  }
}

let hlsScriptPromise: Promise<any> | null = null;

function loadHlsScript() {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsScriptPromise) return hlsScriptPromise;

  hlsScriptPromise = new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-sv-hls="1"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(window.Hls || null), { once: true });
      existing.addEventListener("error", () => resolve(null), { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js";
    script.async = true;
    script.dataset.svHls = "1";
    script.onload = () => resolve(window.Hls || null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });

  return hlsScriptPromise;
}

type HlsVideoProps = {
  src: string;
  hlsSrc?: string | null;
  poster?: string | null;
  className?: string;
  style?: CSSProperties;
  controls?: boolean;
  preload?: "none" | "metadata" | "auto";
  playsInline?: boolean;
  controlsList?: string;
  autoPause?: boolean;
};

export default function HlsVideo({
  src,
  hlsSrc = null,
  poster = null,
  className = "",
  style,
  controls = true,
  preload = "metadata",
  playsInline = true,
  controlsList = "nodownload noplaybackrate",
  autoPause = false,
}: HlsVideoProps) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video || typeof window === "undefined") return;

    let io: IntersectionObserver | null = null;
    let hls: any = null;
    let cancelled = false;

    const startPlayback = async () => {
      try {
        await video.play();
      } catch {}
    };

    const stopPlayback = () => {
      try {
        video.pause();
      } catch {}
    };

    try {
      video.playsInline = playsInline;
      video.preload = preload;
      video.setAttribute("playsinline", "true");
      video.setAttribute("webkit-playsinline", "true");
      video.defaultMuted = false;
      video.muted = false;
      video.volume = 1;
      if (poster) video.poster = poster;
    } catch {}

    const fallbackToMp4 = () => {
      if (!src) return;
      if (video.src !== src) video.src = src;
    };

    const attachSource = async () => {
      if (!hlsSrc) {
        fallbackToMp4();
        return;
      }

      try {
        if (video.canPlayType("application/vnd.apple.mpegurl")) {
          if (video.src !== hlsSrc) video.src = hlsSrc;
          return;
        }
      } catch {}

      const Hls = await loadHlsScript();
      if (cancelled || !Hls) {
        fallbackToMp4();
        return;
      }

      try {
        if (typeof Hls.isSupported === "function" && Hls.isSupported()) {
          hls = new Hls({
            enableWorker: true,
            backBufferLength: 90,
            maxBufferLength: 30,
            maxMaxBufferLength: 60,
            fragLoadingTimeOut: 20000,
            manifestLoadingTimeOut: 20000,
          });
          hls.loadSource(hlsSrc);
          hls.attachMedia(video);
          hls.on(Hls.Events.ERROR, (_event: any, data: any) => {
            if (data?.fatal) {
              try {
                hls?.destroy?.();
              } catch {}
              hls = null;
              fallbackToMp4();
            }
          });
          return;
        }
      } catch {}

      fallbackToMp4();
    };

    void attachSource();

    if (autoPause && "IntersectionObserver" in window) {
      io = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            void startPlayback();
          } else {
            stopPlayback();
          }
        },
        { threshold: [0, 0.25, 0.6, 0.9, 1] }
      );
      io.observe(video);
    }

    return () => {
      cancelled = true;
      stopPlayback();
      try {
        io?.disconnect();
      } catch {}
      try {
        hls?.destroy?.();
      } catch {}
    };
  }, [src, hlsSrc, poster, preload, playsInline, autoPause]);

  return (
    <video
      ref={ref}
      className={className}
      style={style}
      controls={controls}
      playsInline={playsInline}
      preload={preload}
      controlsList={controlsList}
      poster={poster || undefined}
    />
  );
}
