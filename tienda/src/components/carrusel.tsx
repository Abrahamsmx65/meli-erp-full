"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * El carrusel de la portada: se desliza con el dedo (scroll-snap), con
 * puntos y flechas, y avanza solo cada 6 s mientras nadie lo toca y la
 * pestaña se ve. Con «reducir movimiento» no avanza solo.
 */
export function Carrusel({ children, etiquetas }: { children: React.ReactNode[]; etiquetas: string[] }) {
  const pista = useRef<HTMLDivElement>(null);
  const [actual, setActual] = useState(0);
  const tocado = useRef(false);
  const n = children.length;

  const ir = useCallback((i: number) => {
    const el = pista.current;
    if (!el) return;
    const destino = (i + n) % n;
    el.scrollTo({ left: destino * el.clientWidth, behavior: "smooth" });
  }, [n]);

  useEffect(() => {
    const el = pista.current;
    if (!el) return;
    const alMover = () => setActual(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)));
    el.addEventListener("scroll", alMover, { passive: true });
    const parar = () => (tocado.current = true);
    el.addEventListener("pointerdown", parar);
    el.addEventListener("wheel", parar, { passive: true });
    return () => {
      el.removeEventListener("scroll", alMover);
      el.removeEventListener("pointerdown", parar);
      el.removeEventListener("wheel", parar);
    };
  }, []);

  useEffect(() => {
    if (n < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = window.setInterval(() => {
      if (!tocado.current && document.visibilityState === "visible") ir(actual + 1);
    }, 6000);
    return () => window.clearInterval(t);
  }, [actual, ir, n]);

  return (
    <div className="carrusel" aria-roledescription="carrusel">
      <div ref={pista} className="carrusel-pista">
        {children.map((c, i) => (
          <div key={i} role="group" aria-roledescription="diapositiva" aria-label={`${i + 1} de ${n}: ${etiquetas[i] ?? ""}`} aria-hidden={i !== actual}>
            {c}
          </div>
        ))}
      </div>
      {n > 1 && (
        <>
          <button className="carrusel-flecha" data-lado="izq" onClick={() => { tocado.current = true; ir(actual - 1); }} aria-label="Anterior">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
          </button>
          <button className="carrusel-flecha" data-lado="der" onClick={() => { tocado.current = true; ir(actual + 1); }} aria-label="Siguiente">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
          </button>
          <div className="carrusel-puntos">
            {children.map((_, i) => (
              <button key={i} aria-label={`Ver ${etiquetas[i] ?? i + 1}`} aria-current={i === actual} onClick={() => { tocado.current = true; ir(i); }} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
