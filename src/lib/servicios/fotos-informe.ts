/**
 * Las fotos de los modelos para el informe del Estado de resultados (dueño,
 * 2-dic-2026: «ponme las fotos de los modelos, que sea más cool»). Salen del
 * mapa ya masticado de fotos de producto (`fotos-producto`: catálogo de
 * Amazon y TikTok) y se bajan reducidas: Amazon entrega la misma foto a 300 px
 * con `._AC_SL300_` antes de la extensión (~15 KB en vez de ~500 KB). Una
 * foto que no baja a tiempo deja la tarjeta sin foto; el informe sale igual.
 */
import { fotoDeProducto } from "../fotos/producto";
import { leerFotosProducto } from "./fotos-producto";

const MS_POR_FOTO = 6_000;

/** La foto de Amazon a `lado` px; otras URL tal cual. */
export function fotoReducida(url: string, lado = 300): string {
  if (!/media-amazon\.com\/images\//.test(url)) return url;
  return url.replace(/(\/images\/I\/[^/.]+)(\.[^/]*)?\.(jpg|jpeg|png)$/i, `$1._AC_SL${lado}_.$3`);
}

async function bajar(url: string): Promise<Uint8Array | null> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), MS_POR_FOTO);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) return null;
    return new Uint8Array(await r.arrayBuffer());
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export async function fotosParaInforme(db: any, accountId: string, modelos: string[]): Promise<Map<string, Uint8Array>> {
  const mapa = await leerFotosProducto(db, accountId);
  const pares = await Promise.all(
    modelos.map(async (m) => {
      const url = fotoDeProducto(mapa, m);
      const bytes = url ? await bajar(fotoReducida(url)) : null;
      return [m, bytes] as const;
    }),
  );
  return new Map(pares.filter((p): p is readonly [string, Uint8Array] => p[1] != null));
}
