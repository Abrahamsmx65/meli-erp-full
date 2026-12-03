"use client";

import { useEffect, useRef, useState } from "react";

/**
 * El contenido A+ de Amazon. Amazon guarda cada módulo DOS veces: la versión
 * de escritorio (ancha, ~2.4:1) y la de celular (~1.3:1), y antes salían las
 * dos seguidas. Se mide cada imagen (también las que ya venían cargadas antes
 * de que React despertara, que no disparan `load`) y, si hay de las dos
 * formas, en escritorio solo van las anchas y en celular las angostas.
 */
export function ContenidoAplus({ imagenes }: { imagenes: string[] }) {
  const [formas, setFormas] = useState<Record<string, "ancha" | "angosta">>({});
  const caja = useRef<HTMLElement>(null);
  const mixta = new Set(Object.values(formas)).size > 1;

  const medir = (img: HTMLImageElement) => {
    const { naturalWidth: w, naturalHeight: h } = img;
    const src = img.dataset.src;
    if (!w || !h || !src) return;
    const forma = w / h >= 1.8 ? "ancha" : "angosta";
    setFormas((f) => (f[src] === forma ? f : { ...f, [src]: forma }));
  };

  useEffect(() => {
    caja.current?.querySelectorAll("img").forEach((img) => {
      if (img.complete) medir(img);
    });
  }, [imagenes]);

  return (
    <section ref={caja} className={`aplus ${mixta ? "aplus-mixta" : ""}`} aria-label="Más sobre este producto">
      {imagenes.map((src, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={src}
          src={src}
          data-src={src}
          alt=""
          loading={i < 2 ? "eager" : "lazy"}
          data-forma={formas[src]}
          onLoad={(e) => medir(e.currentTarget)}
        />
      ))}
    </section>
  );
}
