/**
 * Fotos de Mercado Libre (dueño, 3-dic-2026: «debe haber foto del modelo
 * siempre que sale el modelo; las fotos de las fundas jálalas de MELI porque
 * no están en Amazon»).
 *
 * Motor puro. MELI entrega cada foto con un id («612345-MLM12345678901_012024»)
 * y la URL se arma con él, así que se guarda SOLO el id (la URL completa
 * triplicaba el tamaño del renglón y del mapa que baja al navegador):
 *
 *  · `fotosDeItem` saca del cuerpo de `/items` la foto de la publicación
 *    (`thumbnail_id` o la primera de `pictures`) y la de cada variación
 *    (`variations[].picture_ids[0]`).
 *  · `armarMapaFundas` junta por DISEÑO (499) y por diseño + celular
 *    (499|IPAD10) la foto de las publicaciones de la cuenta de fundas,
 *    las no cerradas primero.
 *  · `fotosMeliDeCalzado` da por modelo + color la foto de MELI del calzado,
 *    que entra al mapa de fotos solo donde Amazon y TikTok no tienen.
 */
import { desglosar } from "../yapanizcel/sku";

/** id de foto de MELI → URL servible (≈500 px; la tarjeta la achica). */
export function urlFotoMeli(id: string | null | undefined): string | null {
  if (!id) return null;
  if (/^https?:\/\//.test(id)) return id.replace(/^http:/, "https:");
  return `https://http2.mlstatic.com/D_${id}-O.jpg`;
}

/** «http://http2.mlstatic.com/D_612345-MLM123_012024-I.jpg» → «612345-MLM123_012024». */
export function idDeFotoMeli(url: string | null | undefined): string | null {
  const m = String(url ?? "").match(/\/D_(?:NQ_NP_(?:2X_)?)?([0-9]+-[A-Z]{3}[0-9A-Z_]+?)-[A-Z]\.(?:jpe?g|webp|png)/i);
  return m ? m[1] : null;
}

/** Lo guardado de una publicación: su foto y la de cada variación. */
export interface FotosDeItem {
  /** foto de la publicación */
  f: string | null;
  /** variación → foto */
  v?: Record<string, string>;
  /** cuándo se leyó (ms) */
  en: number;
}

const esIdFoto = (x: unknown): x is string => typeof x === "string" && /^[0-9]+-[A-Z]{3}/.test(x);

/** Del cuerpo de `/items/{id}` (o del multiget de antes) a lo que se guarda. */
export function fotosDeItem(body: any, ahora: number): FotosDeItem {
  const pics: any[] = Array.isArray(body?.pictures) ? body.pictures : [];
  const primera = pics.map((p) => p?.id).find(esIdFoto) ?? null;
  const f = esIdFoto(body?.thumbnail_id) ? body.thumbnail_id : (primera ?? idDeFotoMeli(body?.thumbnail) ?? idDeFotoMeli(body?.secure_thumbnail));
  const v: Record<string, string> = {};
  for (const va of Array.isArray(body?.variations) ? body.variations : []) {
    const id = (Array.isArray(va?.picture_ids) ? va.picture_ids : []).find(esIdFoto);
    if (va?.id != null && id) v[String(va.id)] = id;
  }
  return Object.keys(v).length ? { f, v, en: ahora } : { f, en: ahora };
}

/** La foto de un renglón del catálogo: la de su variación o la de la publicación. */
export function fotoDeRenglon(items: Record<string, FotosDeItem>, itemId: string | null | undefined, variationId?: string | null): string | null {
  const it = itemId ? items[String(itemId)] : undefined;
  if (!it) return null;
  return (variationId ? it.v?.[String(variationId)] : undefined) ?? it.f ?? null;
}

/**
 * Qué publicaciones leer en esta pasada: las nunca leídas primero, luego las
 * leídas sin foto y luego las más viejas que `edadMaxMs`; hasta `tope`.
 */
export function itemsPorLeer(
  todos: string[],
  guardado: Record<string, FotosDeItem>,
  ahora: number,
  edadMaxMs: number,
  tope: number,
): string[] {
  const nunca: string[] = [];
  const sinFoto: { id: string; en: number }[] = [];
  const viejos: { id: string; en: number }[] = [];
  for (const id of new Set(todos)) {
    const g = guardado[id];
    if (!g) nunca.push(id);
    else if (!g.f && !g.v) sinFoto.push({ id, en: g.en });
    else if (ahora - g.en > edadMaxMs) viejos.push({ id, en: g.en });
  }
  const porEdad = (a: { en: number }, b: { en: number }) => a.en - b.en;
  // Lo leído sin foto se vuelve a preguntar a las 12 h (pudieron subirla).
  const sinFotoVencido = sinFoto.filter((s) => ahora - s.en > 12 * 3_600_000).sort(porEdad);
  return [...nunca.sort(), ...sinFotoVencido.map((s) => s.id), ...viejos.sort(porEdad).map((s) => s.id)].slice(0, tope);
}

export interface MapaFundas {
  /** DISEÑO → id de foto */
  disenos: Record<string, string>;
  /** DISEÑO|CELULAR → id de foto */
  modelos: Record<string, string>;
}

export interface RenglonFunda {
  sku: string;
  diseno?: string | null;
  item_id: string | null;
  variation_id?: string | null;
  estado?: string | null;
}

/** Clave canónica del diseño (sin prefijo N-/C-, mayúsculas). */
export function claveDiseno(diseno: string): string {
  return desglosar(String(diseno ?? "")).diseno || String(diseno ?? "").toUpperCase();
}

export function claveDisenoModelo(sku: string): string | null {
  const d = desglosar(sku);
  if (!d.diseno || !d.modelo) return null;
  return `${d.diseno}|${d.modelo}`;
}

/** Por diseño y por diseño + celular, las publicaciones abiertas primero. */
export function armarMapaFundas(renglones: RenglonFunda[], items: Record<string, FotosDeItem>): MapaFundas {
  const disenos = new Map<string, { id: string; abierta: boolean }>();
  const modelos = new Map<string, { id: string; abierta: boolean }>();
  const poner = (m: Map<string, { id: string; abierta: boolean }>, k: string, id: string, abierta: boolean) => {
    const p = m.get(k);
    if (!p || (abierta && !p.abierta)) m.set(k, { id, abierta });
  };
  for (const r of renglones) {
    const id = fotoDeRenglon(items, r.item_id, r.variation_id);
    if (!id) continue;
    const abierta = String(r.estado ?? "").toLowerCase() !== "closed";
    const d = desglosar(r.sku);
    const diseno = d.diseno || (r.diseno ? claveDiseno(r.diseno) : "");
    if (!diseno) continue;
    poner(disenos, diseno, id, abierta);
    if (d.modelo) poner(modelos, `${diseno}|${d.modelo}`, id, abierta);
  }
  return {
    disenos: Object.fromEntries([...disenos].map(([k, v]) => [k, v.id])),
    modelos: Object.fromEntries([...modelos].map(([k, v]) => [k, v.id])),
  };
}

/** La foto de una funda por SKU («N-499-iPad10-blk») o por diseño («499»). */
export function fotoDeFunda(mapa: MapaFundas | null | undefined, skuODiseno: string): string | null {
  if (!mapa || !skuODiseno) return null;
  const d = desglosar(skuODiseno);
  if (d.diseno && d.modelo) {
    const id = mapa.modelos[`${d.diseno}|${d.modelo}`];
    if (id) return urlFotoMeli(id);
  }
  const id = mapa.disenos[d.diseno] ?? mapa.disenos[claveDiseno(skuODiseno)];
  return urlFotoMeli(id ?? null);
}

export interface RenglonCalzado {
  sku: string;
  modelo: string | null;
  color: string | null;
  item_id: string | null;
  variation_id?: string | null;
  activo?: boolean | null;
}

/** Modelo + color con su URL de MELI, para el respaldo del mapa de calzado. */
export function fotosMeliDeCalzado(
  renglones: RenglonCalzado[],
  items: Record<string, FotosDeItem>,
): { modelo: string; color: string; url: string; activo: boolean }[] {
  const out: { modelo: string; color: string; url: string; activo: boolean }[] = [];
  for (const r of renglones) {
    if (!r.modelo) continue;
    const url = urlFotoMeli(fotoDeRenglon(items, r.item_id, r.variation_id));
    if (url) out.push({ modelo: r.modelo, color: r.color ?? "", url, activo: r.activo !== false });
  }
  return out;
}
