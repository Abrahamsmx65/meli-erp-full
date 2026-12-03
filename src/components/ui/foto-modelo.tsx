"use client";

/**
 * La foto de un modelo en CUALQUIER pantalla (dueño, 3-dic-2026: «debe haber
 * foto del modelo siempre cuando sale el modelo»). Se le pasa lo que la
 * tabla ya tiene —modelo, modelo + color o SKU, de calzado o de funda— y
 * resuelve la foto con el mapa de `/api/fotos`, que se baja UNA vez por
 * pestaña y se comparte entre todos los renglones.
 */
import { useEffect, useState } from "react";
import { fotoDe, type MapasDeFotos } from "@/lib/fotos/resolver";
import { FotoProducto } from "./foto-miniatura";

let promesa: Promise<MapasDeFotos | null> | null = null;
let mapas: MapasDeFotos | null = null;
const CLAVE_LOCAL = "fotos-mapa-v1";
const VIDA_LOCAL_MS = 30 * 60_000;

function leerLocal(): MapasDeFotos | null {
  try {
    const crudo = sessionStorage.getItem(CLAVE_LOCAL);
    if (!crudo) return null;
    const { en, datos } = JSON.parse(crudo);
    return Date.now() - en < VIDA_LOCAL_MS ? datos : null;
  } catch {
    return null;
  }
}

function cargarMapas(): Promise<MapasDeFotos | null> {
  if (mapas) return Promise.resolve(mapas);
  if (!promesa) {
    const local = typeof window !== "undefined" ? leerLocal() : null;
    if (local) {
      mapas = local;
      return Promise.resolve(local);
    }
    promesa = fetch("/api/fotos", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        mapas = d && d.calzado ? (d as MapasDeFotos) : null;
        try {
          if (mapas) sessionStorage.setItem(CLAVE_LOCAL, JSON.stringify({ en: Date.now(), datos: mapas }));
        } catch {
          /* sin almacenamiento: se queda en memoria */
        }
        if (!mapas) promesa = null;
        return mapas;
      })
      .catch(() => {
        promesa = null;
        return null;
      });
  }
  return promesa;
}

/** El mapa de fotos (null mientras llega). */
export function useMapasDeFotos(): MapasDeFotos | null {
  const [m, setM] = useState<MapasDeFotos | null>(mapas);
  useEffect(() => {
    if (mapas) {
      setM(mapas);
      return;
    }
    let vivo = true;
    cargarMapas().then((x) => vivo && setM(x));
    return () => {
      vivo = false;
    };
  }, []);
  return m;
}

export function FotoModelo({
  modelo,
  color,
  sku,
  url,
  tamano = 32,
}: {
  modelo?: string | null;
  color?: string | null;
  sku?: string | null;
  /** si la pantalla ya trae la foto, se usa esa */
  url?: string | null;
  tamano?: number;
}) {
  const m = useMapasDeFotos();
  const foto = url || fotoDe(m, { modelo, color, sku });
  return <FotoProducto url={foto} alt={String(modelo || sku || "")} tamano={tamano} sinLetrero />;
}

/** Foto + texto en una línea, para la celda del modelo o SKU de una tabla. */
export function ConFoto({
  modelo,
  color,
  sku,
  url,
  tamano = 28,
  children,
}: {
  modelo?: string | null;
  color?: string | null;
  sku?: string | null;
  url?: string | null;
  tamano?: number;
  children: React.ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      <FotoModelo modelo={modelo} color={color} sku={sku} url={url} tamano={tamano} />
      <span className="min-w-0">{children}</span>
    </span>
  );
}
