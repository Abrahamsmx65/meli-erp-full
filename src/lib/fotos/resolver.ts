/**
 * Una foto para CUALQUIER cosa que se enseñe: modelo de calzado (GT114),
 * modelo + color, SKU de calzado (GT114-BLK-25-MX), diseño de funda (499) o
 * SKU de funda (N-499-iPad10-blk). Puro: lo usa el componente `<FotoModelo>`
 * con los mapas que baja `/api/fotos`.
 */
import { desglosarSku } from "../importar/desglose-sku";
import { fotoDeProducto, type MapaFotos } from "./producto";
import { fotoDeFunda, type MapaFundas } from "./meli";

export interface MapasDeFotos {
  calzado: MapaFotos;
  fundas: MapaFundas;
}

/** Un diseño o SKU de funda empieza con número (499, 662-A07) o con N-/C-/CH- y número. */
export function esFunda(texto: string): boolean {
  return /^([A-Z]{1,2}-?)?\d/i.test(String(texto ?? "").trim()) && !/^(GT?|MY)\d/i.test(String(texto ?? "").trim());
}

export function fotoDe(
  mapas: MapasDeFotos | null | undefined,
  q: { modelo?: string | null; color?: string | null; sku?: string | null },
): string | null {
  if (!mapas) return null;
  const sku = String(q.sku ?? "").trim();
  const modelo = String(q.modelo ?? "").trim();
  if (sku) {
    if (esFunda(sku)) return fotoDeFunda(mapas.fundas, sku);
    const d = desglosarSku(sku);
    const m = modelo || d.modelo || "";
    const porSku = m ? fotoDeProducto(mapas.calzado, m, q.color, d.color) : null;
    if (porSku) return porSku;
  }
  if (!modelo) return null;
  if (esFunda(modelo)) return fotoDeFunda(mapas.fundas, modelo);
  // «GT114 BLK» o «GT114-BLK» como modelo: se prueba también partido.
  const directo = fotoDeProducto(mapas.calzado, modelo, q.color);
  if (directo) return directo;
  const partes = modelo.split(/[\s/]+|-(?=[A-Z])/i).filter(Boolean);
  if (partes.length > 1) return fotoDeProducto(mapas.calzado, partes[0], q.color, partes.slice(1).join("-"));
  return null;
}
