"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Un video vertical de producto. Sin sonido, en bucle, se reproduce solo
 * mientras se ve (y nunca con «reducir movimiento»: ahí se toca para verlo).
 * No baja nada hasta acercarse a la pantalla.
 */
export function VideoProducto({ src, poster, titulo }: { src: string; poster?: string | null; titulo: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [cerca, setCerca] = useState(false);
  const [pausado, setPausado] = useState(true);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const quieto = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) setCerca(true);
        if (quieto) return;
        if (e.intersectionRatio > 0.55) v.play().catch(() => undefined);
        else v.pause();
      },
      { threshold: [0, 0.55], rootMargin: "200px 0px" },
    );
    io.observe(v);
    return () => io.disconnect();
  }, []);

  return (
    <figure className="video">
      <video
        ref={ref}
        src={cerca ? src : undefined}
        poster={poster ?? undefined}
        muted
        loop
        playsInline
        preload="none"
        aria-label={`Video: ${titulo}`}
        onPlay={() => setPausado(false)}
        onPause={() => setPausado(true)}
        onClick={(e) => {
          const v = e.currentTarget;
          if (!v.src) v.src = src;
          v.paused ? v.play().catch(() => undefined) : v.pause();
        }}
      />
      {pausado && (
        <span className="video-play" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22">
            <path d="M8 5.5v13l10.5-6.5L8 5.5Z" fill="currentColor" />
          </svg>
        </span>
      )}
    </figure>
  );
}
