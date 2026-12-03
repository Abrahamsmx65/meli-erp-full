/**
 * Fotos de MELI por atrás (dueño, 3-dic-2026: «debe haber foto del modelo
 * siempre; las de las fundas jálalas de MELI porque no están en Amazon»).
 * Motor puro en `fotos/meli.ts`.
 *
 *  · CALZADO: de cada publicación activa de `skus` se guarda su foto y la de
 *    cada variación (`app_cache` `fotos-meli:items`) y entra al mapa de
 *    `fotos-producto` SOLO donde Amazon y TikTok no tienen foto.
 *  · FUNDAS: lo mismo con `yz_skus` (`yz_cache` `fotos-meli:items`) y se arma
 *    por diseño y por diseño + celular en `yz_cache` `fotos-fundas`.
 *
 * MELI contesta 20 publicaciones por llamada (`/items?ids=`). Cada pasada lee
 * lo nunca leído primero y relee lo de más de 7 días, con presupuesto de
 * tiempo; lo que no alcanza lo toma la siguiente (cron cada hora).
 */
import { traerTodo } from "../datos/repos";
import { enLotes, trozos, type MeliClient } from "../meli/client";
import {
  armarMapaFundas,
  fotosDeItem,
  fotosMeliDeCalzado,
  itemsPorLeer,
  type FotosDeItem,
  type MapaFundas,
} from "../fotos/meli";
import { guardarCacheApp, leerCacheAppGuardado } from "./cache-app";
import { guardarCacheYz, leerCacheYzGuardado } from "../yapanizcel/cache";
import { clienteDeCuenta as clienteCalzado } from "./webhooks";
import { clienteDeCuenta as clienteFundas, cuentaActiva as cuentaFundas } from "../yapanizcel/cuenta";

export const CLAVE_ITEMS_MELI = "fotos-meli:items";
export const CLAVE_FOTOS_FUNDAS = "fotos-fundas";
const EDAD_MAX_MS = 7 * 24 * 3_600_000;
const TOPE_POR_PASADA = 4000;

type Items = Record<string, FotosDeItem>;

/** Pregunta a MELI por las publicaciones que toca y devuelve lo guardado al día. */
async function leerItems(
  cliente: MeliClient,
  ids: string[],
  guardado: Items,
  hastaMs: number,
): Promise<{ items: Items; leidos: number; fallidos: number }> {
  const items: Items = { ...guardado };
  const ahora = Date.now();
  const porLeer = itemsPorLeer(ids, guardado, ahora, EDAD_MAX_MS, TOPE_POR_PASADA);
  let leidos = 0;
  let fallidos = 0;
  for (const tanda of trozos(trozos(porLeer, 20), 10)) {
    if (Date.now() > hastaMs) break;
    await enLotes(tanda, 5, async (grupo) => {
      try {
        const r = await cliente.get<{ code: number; body: any }[]>("/items", {
          ids: grupo.join(","),
          attributes: "id,thumbnail_id,thumbnail,pictures,variations",
        });
        for (const env of r ?? []) {
          if (env?.code === 200 && env.body?.id) {
            items[String(env.body.id)] = fotosDeItem(env.body, Date.now());
            leidos++;
          }
        }
      } catch {
        fallidos++;
      }
    });
  }
  // Lo que ya no está en el catálogo se olvida (el renglón no crece para siempre).
  const vivos = new Set(ids);
  for (const k of Object.keys(items)) if (!vivos.has(k)) delete items[k];
  return { items, leidos, fallidos };
}

export interface ResultadoFotosMeli {
  calzado?: { publicaciones: number; leidas: number; fallidas: number; error?: string };
  fundas?: { publicaciones: number; leidas: number; fallidas: number; disenos: number; error?: string };
}

/** Calzado: lee fotos de MELI y rearma el mapa de `fotos-producto`. */
export async function fotosMeliCalzado(admin: any, accountId: string, hastaMs: number): Promise<ResultadoFotosMeli["calzado"]> {
  const cliente = await clienteCalzado(admin, accountId);
  if (!cliente) return { publicaciones: 0, leidas: 0, fallidas: 0, error: "Sin tokens de MELI" };
  const renglones = await traerTodo<any>(admin, "skus", "id, item_id", (q) =>
    q.eq("account_id", accountId).eq("activo", true).not("item_id", "is", null).order("id", { ascending: true }),
  );
  const ids = [...new Set(renglones.map((r: any) => String(r.item_id)))];
  const g = await leerCacheAppGuardado<Items>(admin, accountId, CLAVE_ITEMS_MELI);
  const guardado = g.estado === "encontrado" ? (g.valor.datos ?? {}) : {};
  const t0 = Date.now();
  const r = await leerItems(cliente, ids, guardado, hastaMs);
  await guardarCacheApp(admin, accountId, CLAVE_ITEMS_MELI, r.items, Date.now() - t0);
  return { publicaciones: ids.length, leidas: r.leidos, fallidas: r.fallidos };
}

/** Para `calcularFotosProducto`: modelo + color con la foto de MELI. */
export async function respaldoMeliCalzado(admin: any, accountId: string) {
  const g = await leerCacheAppGuardado<Items>(admin, accountId, CLAVE_ITEMS_MELI).catch(() => null);
  const items = g && g.estado === "encontrado" ? (g.valor.datos ?? {}) : {};
  if (!Object.keys(items).length) return [];
  const renglones = await traerTodo<any>(admin, "skus", "id, sku, modelo, color, item_id, variation_id, activo", (q) =>
    q.eq("account_id", accountId).not("item_id", "is", null).order("id", { ascending: true }),
  );
  return fotosMeliDeCalzado(renglones, items);
}

/** Fundas: lee fotos de MELI de la cuenta de fundas y arma el mapa por diseño. */
export async function fotosMeliFundas(admin: any, hastaMs: number): Promise<ResultadoFotosMeli["fundas"]> {
  const cuenta = await cuentaFundas(admin);
  if (!cuenta) return { publicaciones: 0, leidas: 0, fallidas: 0, disenos: 0, error: "Sin cuenta de fundas" };
  const cliente = await clienteFundas(admin, cuenta.id);
  const renglones = await traerTodo<any>(admin, "yz_skus", "id, sku, diseno, item_id, variation_id, estado", (q) =>
    q.eq("account_id", cuenta.id).not("item_id", "is", null).order("id", { ascending: true }),
  );
  const ids = [...new Set(renglones.map((r: any) => String(r.item_id)))];
  const g = await leerCacheYzGuardado<Items>(admin, cuenta.id, CLAVE_ITEMS_MELI);
  const guardado = g.estado === "encontrado" ? (g.valor.datos ?? {}) : {};
  const t0 = Date.now();
  const r = await leerItems(cliente, ids, guardado, hastaMs);
  await guardarCacheYz(admin, cuenta.id, CLAVE_ITEMS_MELI, r.items, Date.now() - t0);
  const mapa = armarMapaFundas(renglones, r.items);
  await guardarCacheYz(admin, cuenta.id, CLAVE_FOTOS_FUNDAS, mapa, Date.now() - t0);
  return { publicaciones: ids.length, leidas: r.leidos, fallidas: r.fallidos, disenos: Object.keys(mapa.disenos).length };
}

const MAPA_FUNDAS_VACIO: MapaFundas = { disenos: {}, modelos: {} };

/** Lo que leen las pantallas: el mapa guardado; sin él, vacío (nunca se calcula en el clic). */
export async function leerFotosFundas(db: any): Promise<MapaFundas> {
  try {
    const cuenta = await cuentaFundas(db);
    if (!cuenta) return MAPA_FUNDAS_VACIO;
    const g = await leerCacheYzGuardado<MapaFundas>(db, cuenta.id, CLAVE_FOTOS_FUNDAS);
    return g.estado === "encontrado" ? (g.valor.datos ?? MAPA_FUNDAS_VACIO) : MAPA_FUNDAS_VACIO;
  } catch {
    return MAPA_FUNDAS_VACIO;
  }
}
