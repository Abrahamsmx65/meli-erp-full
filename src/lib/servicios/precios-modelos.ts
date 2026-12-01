/**
 * Lleva los precios de Números a MELI (relámpago, Buen Fin, oferta de todos
 * los días) y a Amazon (PVP deal). Motor en `precios/promociones.ts`.
 *
 * Primero se REVISA (se lee en vivo lo que cada publicación tiene hoy y se
 * enseña contra lo nuevo) y solo con la confirmación del dueño se APLICA,
 * en el orden que pidió: relámpago, Buen Fin, todos los días y al final
 * Amazon. Cada renglón regresa con el mensaje real de MELI o Amazon.
 */
import type { DB } from "../datos/repos";
import { traerTodo } from "../datos/repos";
import { calcularNumeros, type NumerosVivo } from "../finanzas/numeros";
import { numerosEnVivo } from "./numeros-vivo";
import { enLotes, type MeliClient } from "../meli/client";
import { Cliente, ErrorAmazon, cuentasAmazon } from "../amazon/spapi";
import {
  modeloDeSku,
  ordenarPlan,
  planDePromo,
  redondear99,
  claveRenglon,
  ofertaAmazon,
  precioMinimoAmazon,
  stockParaRelampago,
  maximoDePares,
  esSinCandidatas,
  precioPropuestoAceptable,
  esPrecioNoCreible,
  esErrorDePares,
  estaInscrita,
  minimoCreible,
  type Asignaciones,
  type ClasePromo,
  type Objetivos,
  type PromoMeli,
  type RenglonPromo,
} from "../precios/promociones";
import { mensajeMeli } from "./listados";
import { listarNumeros } from "./numeros";
import { leerCacheAppGuardado } from "./cache-app";
import { CLAVE_TARIFAS, type TarifasGuardadas } from "./tarifas-reales";
import { cuentaAmazon } from "./amazon";
import { bitacoraCalzado, type Bitacora } from "./bitacora-ofertas";

export interface RenglonAmazon {
  sku: string;
  estado: string | null;
  actual: number | null;
  nuevo: number | null;
  accion: "cambiar" | "igual" | "sin_precio";
}

/** En qué marketplace se aplican los precios (dueño, 8-nov-2026: «solo Amazon o solo MELI»). */
export type CanalPrecios = "ambos" | "meli" | "amazon";

export function leerCanal(x: unknown): CanalPrecios {
  return x === "meli" || x === "amazon" ? x : "ambos";
}

export interface RevisionPrecios {
  objetivos: Objetivos[];
  meli: RenglonPromo[];
  amazon: RenglonAmazon[];
  avisos: string[];
}

export interface ResultadoPrecio {
  donde: string;
  detalle: string;
  ok: boolean;
  /** Buen Fin que MELI rechazó por precio: con qué aceptarla a su mínimo */
  aceptar?: AceptarBuenFin;
}

/**
 * Lo que hace falta para aceptar a mano una promoción de Buen Fin que MELI
 * rechazó por precio (dueño, 22-oct-2026): `credibilidad` = el nuestro es
 * «no creíble» y `precio` es el mínimo que MELI acepta (null si no lo dijo);
 * `mayor_que_actual` = ya está inscrita más barata y MELI no deja subirla.
 */
export interface AceptarBuenFin {
  razon: "credibilidad" | "mayor_que_actual";
  itemId: string;
  promoId: string | null;
  tipo: string;
  offerId: string | null;
  accion: "inscribir" | "cambiar";
  queriamos: number;
  precio: number | null;
  actual: number | null;
}

const PLAZO_MS = 240_000;

export function normalizarModelos(x: unknown): string[] {
  const lista = Array.isArray(x) ? x : String(x ?? "").split(/[\s,;]+/);
  return [...new Set(lista.map((m) => String(m).trim().toUpperCase()).filter((m) => /^[A-Z]{1,4}\d{2,5}[A-Z]?$/.test(m)))];
}

export async function objetivosDe(db: DB, accountId: string, modelos: string[], vivos: Map<string, NumerosVivo> = new Map()): Promise<Objetivos[]> {
  const tarifas = await leerCacheAppGuardado<TarifasGuardadas>(db, accountId, CLAVE_TARIFAS).catch(() => null);
  const porModelo = tarifas && tarifas.estado === "encontrado" ? tarifas.valor.datos.porModelo : {};
  const { renglones } = await listarNumeros(db, accountId, porModelo);
  return modelos.map((modelo) => {
    const r = renglones.find((x) => x.entrada.modelo === modelo);
    if (!r) return { modelo, relampago: null, normal: null, pvpDeal: null };
    const c = calcularNumeros(r.entrada, r.costo, r.reales, vivos.get(modelo) ?? null);
    return {
      modelo,
      relampago: r.entrada.precioRelampago,
      normal: redondear99(c.pvNormal),
      pvpDeal: redondear99(c.pvpDeal),
    };
  });
}

async function vivosDe(db: DB, admin: DB, cliente: MeliClient, accountId: string, modelos: string[], avisos: string[]): Promise<Map<string, NumerosVivo>> {
  const salida = new Map<string, NumerosVivo>();
  const { data: cuenta } = await db.from("meli_accounts").select("meli_user_id").eq("id", accountId).maybeSingle();
  const userId = Number((cuenta as { meli_user_id?: unknown } | null)?.meli_user_id);
  if (!Number.isFinite(userId)) return salida;
  const tarifas = await leerCacheAppGuardado<TarifasGuardadas>(db, accountId, CLAVE_TARIFAS).catch(() => null);
  const { renglones } = await listarNumeros(db, accountId, tarifas && tarifas.estado === "encontrado" ? tarifas.valor.datos.porModelo : {});
  for (const modelo of modelos) {
    const r = renglones.find((x) => x.entrada.modelo === modelo);
    if (!r || r.entrada.precioRelampago == null) continue;
    try {
      const v = await numerosEnVivo(db, admin, cliente, accountId, userId, r.entrada);
      salida.set(modelo, v);
      if (!v.amazon) avisos.push(`${modelo}: Amazon no se leyó en vivo (${v.avisos.join("; ") || "sin respuesta"}); su PVP sale con lo de 30 días.`);
    } catch (err) {
      avisos.push(`${modelo}: no se pudo leer en vivo — ${(err as Error).message}`);
    }
  }
  return salida;
}

async function itemsDeModelos(db: DB, accountId: string, modelos: string[]): Promise<Map<string, string>> {
  const filas = await traerTodo<{ item_id: string | null; modelo: string | null }>(db, "skus", "item_id, modelo, sku", (q) =>
    q.eq("account_id", accountId).eq("activo", true).in("modelo", modelos).not("item_id", "is", null),
  );
  const items = new Map<string, string>();
  for (const f of filas) if (f.item_id && f.modelo) items.set(f.item_id, f.modelo.toUpperCase());
  return items;
}

export async function promosDe(cliente: MeliClient, itemId: string): Promise<PromoMeli[]> {
  const r = await cliente.get<PromoMeli[] | { results?: PromoMeli[] }>(`/seller-promotions/items/${itemId}`, { app_version: "v2" });
  return Array.isArray(r) ? r : r?.results ?? [];
}

interface PublicacionAmazon {
  sku: string;
  estado: string | null;
  precio: number | null;
  modelo: string;
}

async function publicacionesAmazon(admin: DB, modelos: string[]): Promise<{ cuentaId: string | null; filas: PublicacionAmazon[] }> {
  const cuenta = await cuentaAmazon(admin).catch(() => null);
  if (!cuenta) return { cuentaId: null, filas: [] };
  const filas: PublicacionAmazon[] = [];
  for (const modelo of modelos) {
    const datos = await traerTodo<{ seller_sku: string; estado: string | null; precio: unknown }>(
      admin,
      "amazon_listings",
      "seller_sku, estado, precio",
      (q) => q.eq("account_id", (cuenta as { id: string }).id).ilike("seller_sku", `${modelo}-%`),
    );
    for (const d of datos) {
      if (modeloDeSku(d.seller_sku) !== modelo) continue;
      const p = Number(d.precio);
      filas.push({ sku: d.seller_sku, estado: d.estado, precio: d.precio == null || !Number.isFinite(p) ? null : p, modelo });
    }
  }
  return { cuentaId: (cuenta as { id: string }).id, filas };
}

/**
 * Las promociones de MELI de cada publicación (`items`: publicación → clave
 * del precio, el modelo en calzado o el diseño en fundas) contra su precio
 * objetivo. De cinco en cinco: con todo el catálogo (el cron diario) son
 * cientos de publicaciones y en serie no cabían en la función.
 */
export async function promosDeItems(
  cliente: MeliClient,
  items: Map<string, string>,
  objetivos: Map<string, Objetivos>,
  asignadas: Asignaciones = {},
): Promise<{ meli: RenglonPromo[]; avisos: string[] }> {
  const avisos: string[] = [];
  const meli: RenglonPromo[] = [];
  const leidas = await enLotes([...items], 5, async ([itemId, modelo]) => {
    try {
      return { itemId, modelo, promos: await promosDe(cliente, itemId), error: null as string | null };
    } catch (err) {
      return { itemId, modelo, promos: [] as PromoMeli[], error: mensajeMeli(err) };
    }
  });
  for (const { itemId, modelo, promos, error } of leidas) {
    const o = objetivos.get(modelo);
    if (!o) continue;
    if (error) avisos.push(`${itemId} (${modelo}): MELI no contestó sus promociones — ${error}`);
    for (const p of promos) meli.push({ ...planDePromo(itemId, p, o, asignadas), nombre: `${modelo} · ${p.name || "(sin nombre)"}` });
  }
  return { meli: ordenarPlan(meli), avisos };
}

export async function revisarPrecios(
  db: DB,
  admin: DB,
  cliente: MeliClient,
  accountId: string,
  modelos: string[],
  asignadas: Asignaciones = {},
  opciones: { soloMeli?: boolean; canal?: CanalPrecios } = {},
): Promise<RevisionPrecios> {
  const canal: CanalPrecios = opciones.soloMeli ? "meli" : opciones.canal ?? "ambos";
  const avisos: string[] = [];
  // A Amazon va el PVP con lo que Amazon y MELI cobran HOY a esos precios
  // (lo mismo que enseña Números en vivo; dueño, 8-nov-2026).
  const vivos = canal !== "meli" ? await vivosDe(db, admin, cliente, accountId, modelos, avisos) : new Map<string, NumerosVivo>();
  const objetivos = await objetivosDe(db, accountId, modelos, vivos);
  const porModelo = new Map(objetivos.map((o) => [o.modelo, o]));
  for (const o of objetivos) {
    if (o.relampago == null) avisos.push(`${o.modelo}: no tiene precio relámpago en Números.`);
  }

  let meli: RenglonPromo[] = [];
  if (canal !== "amazon") {
    const items = await itemsDeModelos(db, accountId, modelos);
    const leidas = await promosDeItems(cliente, items, porModelo, asignadas);
    meli = leidas.meli;
    avisos.push(...leidas.avisos);
  }

  if (canal === "meli") return { objetivos, meli: ordenarPlan(meli), amazon: [], avisos };

  const { filas } = await publicacionesAmazon(admin, modelos);
  const amazon: RenglonAmazon[] = filas.map((f) => {
    const nuevo = porModelo.get(f.modelo)?.pvpDeal ?? null;
    const igual = nuevo != null && f.precio != null && Math.round(f.precio * 100) === Math.round(nuevo * 100);
    return { sku: f.sku, estado: f.estado, actual: f.precio, nuevo, accion: nuevo == null ? "sin_precio" : igual ? "igual" : "cambiar" };
  });
  if (!filas.length) avisos.push("No encontré publicaciones de Amazon de estos modelos.");

  return { objetivos, meli: ordenarPlan(meli), amazon, avisos };
}

export async function aplicarPrecios(
  db: DB,
  admin: DB,
  cliente: MeliClient,
  accountId: string,
  modelos: string[],
  asignadas: Asignaciones = {},
  stocks: Record<string, number> = {},
  canal: CanalPrecios = "ambos",
): Promise<{ revision: RevisionPrecios; resultados: ResultadoPrecio[] }> {
  // Se relee justo antes: lo que se aplica es lo que MELI y Amazon tienen ahora
  // (solo el marketplace elegido: lo del otro ni se lee ni se toca).
  const revision = await revisarPrecios(db, admin, cliente, accountId, modelos, asignadas, { canal });
  const resultados: ResultadoPrecio[] = [];

  for (const r of revision.meli) {
    if ((r.accion !== "cambiar" && r.accion !== "inscribir") || r.nuevo == null) continue;
    const donde = `${r.itemId} · ${r.nombre}`;
    const cuerpo: Record<string, unknown> = { promotion_type: r.tipo, deal_price: r.nuevo };
    if (r.promoId) cuerpo.promotion_id = r.promoId;
    // Inscribir en un relámpago (las que programa el asesor, con fecha) pide
    // reservar pares; modificar una ya inscrita no.
    if (r.accion === "inscribir" && r.tipo.toUpperCase() === "LIGHTNING") {
      const s = stockParaRelampago(r, stocks[claveRenglon(r)]);
      if ("error" in s) {
        resultados.push({ donde, ok: false, detalle: s.error });
      } else {
        const hecho = await inscribirRelampago(cliente, r, s.intentos);
        resultados.push({ donde, ok: hecho.ok, detalle: hecho.detalle });
      }
      continue;
    }
    try {
      const ruta = `/seller-promotions/items/${r.itemId}?app_version=v2`;
      if (r.accion === "cambiar" && cambiaPorPost(r.tipo)) {
        const hecho = await cambiarRelampago(cliente, r);
        resultados.push({ donde, ok: hecho.ok, detalle: hecho.detalle });
        continue;
      } else if (r.accion === "cambiar") await cliente.put(ruta, cuerpo, { reintentos: 1 });
      else await cliente.post(ruta, cuerpo);
      resultados.push({ donde, ok: true, detalle: `${r.accion === "cambiar" ? "cambiado" : "inscrito"} a $${r.nuevo.toFixed(2)}` });
    } catch (err) {
      resultados.push({ donde, ok: false, detalle: mensajeMeli(err) });
    }
  }

  const porCambiar = revision.amazon.filter((a) => a.accion === "cambiar" && a.nuevo != null);
  if (porCambiar.length) {
    const cuentaId = (await publicacionesAmazon(admin, [])).cuentaId;
    const credenciales = (await cuentasAmazon(admin)).find((c) => c.accountId === cuentaId);
    if (!credenciales?.sellingPartnerId) {
      resultados.push({ donde: "Amazon", ok: false, detalle: "La cuenta de Amazon no tiene credenciales o Seller ID guardado." });
    } else {
      const amz = new Cliente(credenciales, Date.now() + PLAZO_MS);
      const base = `/listings/2021-08-01/items/${encodeURIComponent(credenciales.sellingPartnerId)}`;
      for (const a of porCambiar) {
        const donde = `Amazon ${a.sku}`;
        try {
          const ruta = `${base}/${encodeURIComponent(a.sku)}`;
          const actual = await amz.llamar<{
            summaries?: { productType?: string }[];
            attributes?: { purchasable_offer?: Record<string, unknown>[] };
          }>("GET", ruta, "getListingsItem", {
            params: { marketplaceIds: credenciales.marketplaceId, includedData: "summaries,attributes" },
          });
          const productType = actual?.summaries?.[0]?.productType;
          if (!productType) {
            resultados.push({ donde, ok: false, detalle: "Amazon no dijo el tipo de producto de la publicación." });
            continue;
          }
          const r = await amz.llamar<{ status?: string; issues?: { message?: string; severity?: string }[] }>("PATCH", ruta, "patchListingsItem", {
            params: { marketplaceIds: credenciales.marketplaceId },
            cuerpo: {
              productType,
              patches: [
                {
                  op: "replace",
                  path: "/attributes/purchasable_offer",
                  value: ofertaAmazon(actual?.attributes?.purchasable_offer, credenciales.marketplaceId, a.nuevo as number),
                },
              ],
            },
          });
          const errores = (r?.issues ?? []).filter((i) => (i.severity ?? "").toUpperCase() === "ERROR");
          if (!r) resultados.push({ donde, ok: false, detalle: "Amazon no contestó a tiempo." });
          else if (r.status !== "ACCEPTED" || errores.length)
            resultados.push({ donde, ok: false, detalle: errores.map((e) => e.message).join("; ") || `Amazon contestó ${r.status}` });
          else
            resultados.push({
              donde,
              ok: true,
              detalle: `precio a $${(a.nuevo as number).toFixed(2)} y mínimo a $${precioMinimoAmazon(a.nuevo as number).toFixed(2)} (Amazon lo aplica en unos minutos)`,
            });
        } catch (err) {
          resultados.push({ donde, ok: false, detalle: err instanceof ErrorAmazon ? err.detalle.slice(0, 300) : (err as Error).message });
        }
      }
    }
  }

  return { revision, resultados };
}

/**
 * El precio de una relámpago YA programada no se cambia con PUT: MELI contesta
 * «Invalid promotion type» (GT230, 1-dic-2026). Se vuelve a mandar el POST de
 * inscripción: MELI conserva la misma oferta y solo le cambia el precio
 * (visto el 20-oct-2026 con el GT130).
 */
function cambiaPorPost(tipo: string): boolean {
  return tipo.toUpperCase() === "LIGHTNING";
}

/**
 * Cambia el precio de una relámpago ya inscrita: POST con el MÁXIMO de pares
 * que MELI acepte (dueño, 1-dic-2026: «que siempre sea el máximo de stock»).
 * Si MELI dice que no hay propuesta («No candidates found») y la relámpago
 * aún no empieza, se quita y se vuelve a inscribir al precio nuevo.
 */
async function cambiarRelampago(cliente: MeliClient, r: RenglonPromo): Promise<{ ok: boolean; detalle: string }> {
  const primero = await inscribirRelampagoA(cliente, r, [null], r.nuevo as number);
  if (primero.ok) return { ok: true, detalle: primero.detalle.replace("inscrita", "cambiada") };
  const programada = ["pending", "programmed"].includes(r.estado.toLowerCase());
  if (!esSinCandidatas(primero.detalle) || !programada || !r.offerId) return primero;
  const q = new URLSearchParams({ app_version: "v2", promotion_type: r.tipo, promotion_id: r.promoId ?? "", offer_id: r.offerId });
  try {
    await cliente.borrar(`/seller-promotions/items/${r.itemId}?${q.toString()}`);
  } catch (err) {
    return { ok: false, detalle: `MELI no deja cambiarla ni quitarla: ${mensajeMeli(err)}` };
  }
  const otra = await inscribirRelampagoA(cliente, { ...r, offerId: null }, [null], r.nuevo as number);
  if (otra.ok) return { ok: true, detalle: `quitada y vuelta a inscribir: ${otra.detalle}` };
  return { ok: false, detalle: `se quitó la de $${(r.actual ?? 0).toFixed(2)} y MELI no la volvió a inscribir: ${otra.detalle}` };
}

/**
 * Inscribe un relámpago probando los pares en orden (`stockParaRelampago`):
 * si MELI rechaza un número, se prueba el siguiente; regresa el mensaje del
 * último rechazo si ninguno entra.
 */
async function inscribirRelampago(
  cliente: MeliClient,
  r: RenglonPromo,
  intentos: (number | null)[],
): Promise<{ ok: boolean; detalle: string }> {
  const primero = await inscribirRelampagoA(cliente, r, intentos, r.nuevo as number);
  if (primero.ok || !esPrecioNoCreible(primero.detalle)) return primero;
  // MELI no cree el precio de Números: se prueba el que ella propone si queda
  // a 2 % o menos abajo, o si es más alto (`precioPropuestoAceptable`); más abajo se declara.
  const propuesto = precioPropuestoAceptable(r);
  const nuestro = `$${(r.nuevo as number).toFixed(2)}`;
  if (propuesto == null) {
    const pide = r.propuesto != null ? `; MELI propone $${r.propuesto.toFixed(2)}` : "";
    return { ok: false, detalle: `MELI no acepta ${nuestro} (precio no creíble)${pide}` };
  }
  const segundo = await inscribirRelampagoA(cliente, r, intentos, propuesto);
  if (segundo.ok) return { ok: true, detalle: `${segundo.detalle} (MELI no aceptó ${nuestro}; es el precio que propone)` };
  return { ok: false, detalle: `MELI no acepta ${nuestro} (precio no creíble) ni su propuesta de $${propuesto.toFixed(2)}: ${segundo.detalle}` };
}

async function inscribirRelampagoA(
  cliente: MeliClient,
  r: RenglonPromo,
  intentos: (number | null)[],
  precio: number,
): Promise<{ ok: boolean; detalle: string }> {
  let ultimo = "";
  // El motivo que se enseña es el primero que NO es de pares: el de pares del
  // último intento tapaba el rechazo de verdad (16-nov-2026).
  let motivo = "";
  const anotar = (m: string) => {
    ultimo = m;
    if (!motivo && !esErrorDePares(m)) motivo = m;
  };
  // La lista crece: si MELI contesta «Stock must be between 5 and 53», el
  // siguiente intento es ese máximo.
  const cola = [...intentos];
  for (let i = 0; i < cola.length && i < 6; i++) {
    const stock = cola[i];
    // `null` = sin `stock`: la propuesta con fecha del asesor entra con todo
    // el inventario; con `stock` MELI inscribe la genérica (ver `stockParaRelampago`).
    const cuerpo: Record<string, unknown> = { promotion_id: r.promoId, promotion_type: r.tipo, deal_price: precio };
    if (stock != null) cuerpo.stock = stock;
    const con = stock == null ? "con todo el stock" : `con ${stock} pares`;
    try {
      // El folio de la propuesta se manda por si MELI lo llega a obedecer; hoy
      // lo ignora y elige ella la fecha (13-nov-2026, 13 formas probadas).
      await cliente.post(`/seller-promotions/items/${r.itemId}?app_version=v2`, { ...cuerpo, ...(r.offerId ? { offer_id: r.offerId } : {}) });
      return { ok: true, detalle: `inscrita a $${precio.toFixed(2)} ${con}` };
    } catch (err) {
      anotar(mensajeMeli(err));
      // Si MELI no acepta el folio, se intenta como antes (sin él).
      if (r.offerId && /offer/i.test(ultimo)) {
        try {
          await cliente.post(`/seller-promotions/items/${r.itemId}?app_version=v2`, cuerpo);
          return { ok: true, detalle: `inscrita a $${precio.toFixed(2)} ${con} (MELI no aceptó el folio: ${ultimo})` };
        } catch (err2) {
          anotar(mensajeMeli(err2));
        }
      }
      const tope = maximoDePares(ultimo);
      if (tope != null && !cola.includes(tope)) cola.splice(i + 1, 0, tope);
      // Un rechazo por precio no cambia con otros pares: no se insiste.
      if (esPrecioNoCreible(ultimo)) break;
    }
  }
  return { ok: false, detalle: motivo || ultimo };
}

export const TAREA_RELAMPAGOS = "relampagos-auto";
export const TAREA_BUEN_FIN = "buen-fin-auto";
export const TAREA_BUEN_FIN_ACEPTAR = "buen-fin-aceptar";
export const TAREA_TODOS_LOS_DIAS = "todos-los-dias-auto";

/**
 * Lo que el dueño ya aceptó a mano al máximo de MELI (bitácora
 * `buen-fin-aceptar`), lo más nuevo por publicación (23-oct-2026: aceptó 501
 * después de la corrida y la pantalla las seguía enseñando como rechazadas).
 * `desde` recorta a lo aceptado después de esa hora.
 */
export async function leerAceptadasBuenFin(
  admin: DB,
  accountId: string,
  desde?: string,
  bitacora: Bitacora = bitacoraCalzado(admin, accountId),
): Promise<ResultadoPrecio[]> {
  const renglones = await bitacora.leer(TAREA_BUEN_FIN_ACEPTAR, {
    desde: desde ?? new Date(Date.now() - 45 * 86_400_000).toISOString(),
    limite: 200,
    ascendente: true,
  });
  const porDonde = new Map<string, ResultadoPrecio>();
  for (const renglon of renglones) {
    for (const x of ((renglon.detalle as { resultados?: ResultadoPrecio[] }).resultados ?? [])) if (x?.donde) porDonde.set(x.donde, x);
  }
  return [...porDonde.values()];
}

/** Precio con que se aceptó, de «aceptada a $212.99». */
export function precioAceptado(r: ResultadoPrecio): number | null {
  const m = r.ok ? /\$([\d,.]+)/.exec(r.detalle) : null;
  return m ? Number(m[1].replace(/,/g, "")) : null;
}


export interface RevisionDeNumeros {
  modelos: string[];
  revision: RevisionPrecios;
}

/** Las promociones de MELI de TODOS los modelos de Números (lo comparten relámpagos y Buen Fin). */
export async function revisarTodoNumeros(admin: DB, cliente: MeliClient, accountId: string): Promise<RevisionDeNumeros> {
  const filas = await traerTodo<{ modelo: string }>(admin, "numeros_modelos", "modelo", (q) => q.eq("account_id", accountId));
  const modelos = normalizarModelos(filas.map((f) => f.modelo));
  return { modelos, revision: await revisarPrecios(admin, admin, cliente, accountId, modelos, {}, { soloMeli: true }) };
}

/**
 * Cron de las 10:00 de México (dueño, 14-oct-2026: «un cron que todos los
 * días a las 10 am revise los precios y, si ve alguna relámpago que no se
 * aplicó y que cumple con el precio mínimo, la confirme»): en TODOS los
 * modelos con precio relámpago en Números, cada relámpago CANDIDATA (las
 * que programa el asesor, con fecha) cuyo precio relámpago cabe en el rango
 * de MELI se inscribe reservando el MÍNIMO de pares que pide MELI. Nada más
 * se toca: ni Buen Fin, ni todos los días, ni Amazon, ni una relámpago ya
 * inscrita. Lo hecho queda en `sync_log` (tarea `relampagos-auto`).
 * El botón «Confirmar relámpagos» de Números corre esto mismo a mano
 * (`origen: "manual"`; dueño, 16-oct-2026: «cuando mi asesor me carga
 * ofertas, que solo confirme las que pasan los precios de relámpago»).
 */
export async function confirmarRelampagosPendientes(
  admin: DB,
  cliente: MeliClient,
  accountId: string,
  origen: "cron" | "manual" = "cron",
  previa?: RevisionDeNumeros,
  bitacora: Bitacora = bitacoraCalzado(admin, accountId),
): Promise<{ modelos: number; inscritas: ResultadoPrecio[]; fallidas: ResultadoPrecio[]; omitidas: string[]; avisos: string[] }> {
  const { modelos, revision } = previa ?? (await revisarTodoNumeros(admin, cliente, accountId));

  const inscritas: ResultadoPrecio[] = [];
  const fallidas: ResultadoPrecio[] = [];
  const omitidas: string[] = [];
  const porItem = new Map<string, ResultadoPrecio[]>();
  // Por el API, MELI deja UNA relámpago programada por publicación: con una
  // ya «pending», el POST de otra fecha le contesta «sí» y solo le cambia el
  // precio a la programada (prueba del 20-oct-2026, GT130: las seis formas
  // devolvieron la misma OFFER del 21-oct y la del 23-oct siguió candidata).
  // Esas publicaciones esperan a que pase su relámpago, y de las que no
  // tienen ninguna se inscribe solo una fecha por corrida.
  const conProgramada = new Set(
    revision.meli
      .filter((r) => r.tipo.toUpperCase() === "LIGHTNING" && ["pending", "started", "active", "programmed"].includes(r.estado.toLowerCase()))
      .map((r) => r.itemId),
  );
  // Las propuestas de `/seller-promotions/items` no traen fecha: se leen del
  // listado de la promoción para inscribir PRIMERO la más próxima (así la
  // corrida de las 00:30 encadena la del día en cuanto termina la de ayer).
  const candidatas = revision.meli.filter(
    (r) => r.tipo.toUpperCase() === "LIGHTNING" && r.estado.toLowerCase() === "candidate" && r.accion === "inscribir" && r.nuevo != null,
  );
  const fechaDe = new Map<string, string>();
  const itemsSinFecha = [...new Set(candidatas.filter((r) => !conProgramada.has(r.itemId)).map((r) => r.itemId))];
  await enLotes(itemsSinFecha, 5, async (itemId) => {
    const promo = candidatas.find((r) => r.itemId === itemId)?.promoId ?? "LGH-MLM1000";
    try {
      const lista = await cliente.get<{ results?: { id?: string; ref_id?: string; status?: string; start_date?: string }[] }>(
        `/seller-promotions/promotions/${promo}/items`,
        { app_version: "v2", promotion_type: "LIGHTNING", item_id: itemId, limit: 50 },
        { reintentos: 1 },
      );
      for (const x of lista?.results ?? []) {
        if (x.id && x.id !== itemId) continue;
        const estado = (x.status ?? "").toLowerCase();
        if (["pending", "started", "active", "programmed"].includes(estado)) conProgramada.add(itemId);
        if (x.ref_id && x.start_date) fechaDe.set(`${itemId}|${x.ref_id}`, x.start_date);
      }
    } catch {
      // sin fechas se queda el orden de MELI
    }
  });
  const fecha = (r: RenglonPromo) => r.inicio ?? (r.offerId ? fechaDe.get(`${r.itemId}|${r.offerId}`) : undefined) ?? "9999";
  const enOrden = [...revision.meli].sort((a, b) => a.itemId.localeCompare(b.itemId) || fecha(a).localeCompare(fecha(b)));

  const yaAvisadas = new Set<string>();
  const intentadas = new Set<string>();
  for (const r of enOrden) {
    if (r.tipo.toUpperCase() !== "LIGHTNING" || r.estado.toLowerCase() !== "candidate") continue;
    const dia = fecha(r) === "9999" ? null : fecha(r).slice(0, 10);
    const donde = `${r.itemId} · ${r.nombre}${dia ? ` · ${dia}` : ""}`;
    if (r.accion !== "inscribir" || r.nuevo == null) continue;
    if (conProgramada.has(r.itemId) || intentadas.has(r.itemId)) {
      if (!yaAvisadas.has(r.itemId)) {
        yaAvisadas.add(r.itemId);
        omitidas.push(`${donde}: ya tiene una relámpago programada; MELI solo deja una por el API (y ella elige la fecha) y la siguiente entra cuando pase esa`);
      }
      continue;
    }
    intentadas.add(r.itemId);
    const s = stockParaRelampago(r, undefined);
    if ("error" in s) {
      omitidas.push(`${donde}: ${s.error}`);
      continue;
    }
    const hecho = await inscribirRelampago(cliente, r, s.intentos);
    (hecho.ok ? inscritas : fallidas).push({ donde, ok: hecho.ok, detalle: hecho.detalle });
    if (hecho.ok) porItem.set(r.itemId, [...(porItem.get(r.itemId) ?? []), inscritas[inscritas.length - 1]]);
  }

  // MELI contesta «sí» aunque no inscriba la fecha (ver `inscribirRelampago`):
  // se relee cada publicación y, si le quedan más propuestas de relámpago de
  // las que debían quedar, las «inscritas» de más pasan a fallidas.
  const muestra: unknown[] = [];
  await enLotes([...porItem], 5, async ([itemId, hechas]) => {
    const antes = revision.meli.filter(
      (r) => r.itemId === itemId && r.tipo.toUpperCase() === "LIGHTNING" && r.estado.toLowerCase() === "candidate",
    ).length;
    let despues: PromoMeli[];
    try {
      despues = (await promosDe(cliente, itemId)).filter(
        (p) => (p.type ?? "").toUpperCase() === "LIGHTNING" && (p.status ?? "").toLowerCase() === "candidate",
      );
    } catch {
      return;
    }
    if (despues.length && muestra.length < 5) muestra.push(...despues.slice(0, 2));
    const sinEntrar = Math.min(hechas.length, despues.length - (antes - hechas.length));
    for (const h of hechas.slice(hechas.length - Math.max(0, sinEntrar))) {
      inscritas.splice(inscritas.indexOf(h), 1);
      fallidas.push({ ...h, ok: false, detalle: `MELI contestó que sí pero la relámpago sigue como propuesta (${h.detalle})` });
    }
  });

  await bitacora.anotar(TAREA_RELAMPAGOS, fallidas.length ? "error" : "ok", {
    origen,
    modelos: modelos.length,
    inscritas,
    fallidas,
    omitidas,
    avisos: revision.avisos.slice(0, 50),
    muestra,
  });
  return { modelos: modelos.length, inscritas, fallidas, omitidas, avisos: revision.avisos };
}

export interface ConteoRelampagos {
  publicaciones: number;
  propuestas: number;
  programadas: number;
  conProgramada: number;
  /** propuestas por día de inicio (México) */
  porFecha: Record<string, number>;
  /** propuestas que empiezan antes de que termine la programada: el API no las alcanza */
  sePierden: { itemId: string; nombre: string; inicio: string; programadaHasta: string }[];
  sinFecha: number;
}

/**
 * Cuántas relámpago propuestas siguen sin confirmar (dueño, 21-oct-2026:
 * «creo que no está funcionando, ¿cuántas tenemos con opción pendiente de
 * confirmar?»). Solo lee: de cada publicación con relámpago, el listado de
 * la promoción da las fechas de las propuestas y de la programada, y una
 * propuesta que empieza antes de que termine la programada no la alcanza
 * el cron (MELI deja una por el API).
 */
export async function contarRelampagosPendientes(admin: DB, cliente: MeliClient, accountId: string): Promise<ConteoRelampagos> {
  const filas = await traerTodo<{ modelo: string; precio_relampago: unknown }>(admin, "numeros_modelos", "modelo, precio_relampago", (q) =>
    q.eq("account_id", accountId).not("precio_relampago", "is", null),
  );
  const revision = await revisarPrecios(admin, admin, cliente, accountId, normalizarModelos(filas.map((f) => f.modelo)), {}, { soloMeli: true });
  const relampagos = revision.meli.filter((r) => r.tipo.toUpperCase() === "LIGHTNING");
  const nombres = new Map(relampagos.map((r) => [r.itemId, r.nombre]));
  const items = [...new Set(relampagos.map((r) => r.itemId))];
  const dia = (x: string) => new Date(new Date(x).getTime() - 6 * 3600_000).toISOString().slice(0, 10);
  const conteo: ConteoRelampagos = { publicaciones: items.length, propuestas: 0, programadas: 0, conProgramada: 0, porFecha: {}, sePierden: [], sinFecha: 0 };
  await enLotes(items, 5, async (itemId) => {
    const promo = relampagos.find((r) => r.itemId === itemId)?.promoId ?? "LGH-MLM1000";
    let lista: { id?: string; status?: string; start_date?: string; finish_date?: string }[] = [];
    try {
      const r = await cliente.get<{ results?: typeof lista }>(
        `/seller-promotions/promotions/${promo}/items`,
        { app_version: "v2", promotion_type: "LIGHTNING", item_id: itemId, limit: 50 },
        { reintentos: 1 },
      );
      lista = (r?.results ?? []).filter((x) => !x.id || x.id === itemId);
    } catch {
      const n = relampagos.filter((r) => r.itemId === itemId && r.estado.toLowerCase() === "candidate").length;
      conteo.propuestas += n;
      conteo.sinFecha += n;
      return;
    }
    const programadas = lista.filter((x) => ["pending", "started", "active", "programmed"].includes((x.status ?? "").toLowerCase()));
    const propuestas = lista.filter((x) => (x.status ?? "").toLowerCase() === "candidate");
    conteo.programadas += programadas.length;
    conteo.propuestas += propuestas.length;
    if (programadas.length) conteo.conProgramada++;
    const hasta = programadas.map((x) => x.finish_date ?? "").sort().pop() ?? "";
    for (const p of propuestas) {
      if (!p.start_date) {
        conteo.sinFecha++;
        continue;
      }
      const d = dia(p.start_date);
      conteo.porFecha[d] = (conteo.porFecha[d] ?? 0) + 1;
      if (hasta && p.start_date < hasta)
        conteo.sePierden.push({ itemId, nombre: nombres.get(itemId) ?? "", inicio: p.start_date, programadaHasta: hasta });
    }
  });
  conteo.porFecha = Object.fromEntries(Object.entries(conteo.porFecha).sort());
  return conteo;
}

/**
 * Buen Fin de golpe (dueño, 22-oct-2026: «quiero activar todo lo de Buen Fin
 * de golpe, que el sistema revise todo lo que tengo de Buen Fin y lo active
 * si cumple con los criterios, igual que con las relámpago»): en TODOS los
 * modelos de Números, cada promoción reconocida como Buen Fin
 * (`clasificarPromo`) se inscribe o se corrige al PV NORMAL a .99, con las
 * mismas reglas de «Llevar precios»: lo que ya está a ese precio no se toca,
 * ni la que con el aporte de MELI cruza los $299 (`pagarias_envio`), ni un
 * modelo sin precio en Números. Luego se relee cada publicación: la que MELI
 * dijo que sí pero sigue como propuesta, o con otro precio, pasa a fallida.
 * Corre en el cron de relámpagos y con el botón; bitácora `buen-fin-auto`.
 */
export async function confirmarBuenFinPendientes(
  admin: DB,
  cliente: MeliClient,
  accountId: string,
  origen: "cron" | "manual" = "cron",
  previa?: RevisionDeNumeros,
  opciones: { bitacora?: Bitacora; clases?: ClasePromo[]; tarea?: string } = {},
): Promise<{ modelos: number; inscritas: ResultadoPrecio[]; fallidas: ResultadoPrecio[]; omitidas: string[]; avisos: string[] }> {
  const { modelos, revision } = previa ?? (await revisarTodoNumeros(admin, cliente, accountId));
  const bitacora = opciones.bitacora ?? bitacoraCalzado(admin, accountId);
  // Fundas confirma también la oferta de todos los días (dueño, 23-oct-2026).
  const clases = opciones.clases ?? ["buen_fin"];
  const inscritas: ResultadoPrecio[] = [];
  const fallidas: ResultadoPrecio[] = [];
  const omitidas: string[] = [];
  const hechas: { r: RenglonPromo; res: ResultadoPrecio }[] = [];
  const buenFin = revision.meli.filter((r) => r.clase != null && clases.includes(r.clase));
  // Lo que el dueño ya aceptó al máximo de MELI no se vuelve a subir al PV
  // de Números: MELI lo rechazaría otra vez y saldría como fallida.
  const aceptadas = new Map<string, number>();
  for (const a of await leerAceptadasBuenFin(admin, accountId, undefined, bitacora).catch(() => [])) {
    const precio = precioAceptado(a);
    if (precio != null) aceptadas.set(a.donde, precio);
  }
  const porMandar: RenglonPromo[] = [];
  for (const r of buenFin) {
    const donde = `${r.itemId} · ${r.nombre}`;
    if (r.accion === "igual") continue;
    const aceptado = aceptadas.get(donde);
    if (r.accion === "cambiar" && aceptado != null && r.actual != null && Math.abs(r.actual - aceptado) < 0.01) {
      omitidas.push(`${donde}: ya aceptada a $${aceptado.toFixed(2)}, el máximo que deja MELI`);
      continue;
    }
    if (r.accion === "pagarias_envio") omitidas.push(`${donde}: con el aporte de MELI se cobra como ≥ $299 y pagarías el envío`);
    else if (r.accion === "sin_precio" || r.nuevo == null) omitidas.push(`${donde}: el modelo no tiene PV normal en Números`);
    else if (r.accion === "inscribir" || r.accion === "cambiar") porMandar.push(r);
  }
  // De cinco en cinco, como la lectura: en serie no cabe con las relámpago en el cron.
  await enLotes(porMandar, 5, async (r) => {
    const donde = `${r.itemId} · ${r.nombre}`;
    const nuevo = r.nuevo as number;
    const ruta = `/seller-promotions/items/${r.itemId}?app_version=v2`;
    const cuerpo: Record<string, unknown> = { promotion_type: r.tipo, deal_price: nuevo };
    if (r.promoId) cuerpo.promotion_id = r.promoId;
    try {
      if (r.accion === "cambiar") await cliente.put(ruta, cuerpo, { reintentos: 1 });
      else {
        try {
          await cliente.post(ruta, r.offerId ? { ...cuerpo, offer_id: r.offerId } : cuerpo);
        } catch (err) {
          // Si MELI no acepta el folio, como «Llevar precios»: sin él.
          if (!r.offerId || !/offer/i.test(mensajeMeli(err))) throw err;
          await cliente.post(ruta, cuerpo);
        }
      }
      const res = { donde, ok: true, detalle: `${r.accion === "cambiar" ? "cambiado" : "inscrito"} a $${nuevo.toFixed(2)}` };
      inscritas.push(res);
      hechas.push({ r, res });
    } catch (err) {
      const detalle = mensajeMeli(err);
      const base = {
        itemId: r.itemId,
        promoId: r.promoId,
        tipo: r.tipo,
        offerId: r.offerId,
        accion: r.accion as "inscribir" | "cambiar",
        queriamos: nuevo,
        actual: r.actual,
      };
      let aceptar: AceptarBuenFin | undefined;
      if (/CREDIBILITY/i.test(detalle)) {
        aceptar = {
          ...base,
          razon: "credibilidad",
          precio: minimoCreible(
            { min_discounted_price: r.minimo, max_discounted_price: r.maximo },
            nuevo,
          ),
        };
      } else if (/PRICE_GT_CURRENT/i.test(detalle)) {
        aceptar = { ...base, razon: "mayor_que_actual", precio: r.actual };
      }
      fallidas.push({ donde, ok: false, detalle, ...(aceptar ? { aceptar } : {}) });
    }
  });

  // Sin mínimo en la lectura, se le vuelve a preguntar a MELI por esa promoción.
  const sinMinimo = fallidas.filter((f) => f.aceptar?.razon === "credibilidad" && f.aceptar.precio == null);
  await enLotes(sinMinimo, 5, async (f) => {
    const a = f.aceptar as AceptarBuenFin;
    try {
      const p = (await promosDe(cliente, a.itemId)).find((x) => (x.id ?? null) === a.promoId && (x.type ?? "") === a.tipo);
      if (p) a.precio = minimoCreible(p, a.queriamos);
    } catch {
      // sin dato: se queda sin precio y la pantalla lo dice
    }
  });

  // MELI a veces contesta «sí» sin hacerlo: se relee y lo que no quedó, falla.
  const porItem = new Map<string, { r: RenglonPromo; res: ResultadoPrecio }[]>();
  for (const h of hechas) porItem.set(h.r.itemId, [...(porItem.get(h.r.itemId) ?? []), h]);
  await enLotes([...porItem], 5, async ([itemId, lista]) => {
    let promos: PromoMeli[];
    try {
      promos = await promosDe(cliente, itemId);
    } catch {
      return;
    }
    for (const { r, res } of lista) {
      const p = promos.find((x) => (x.id ?? null) === r.promoId && (x.type ?? "") === r.tipo);
      if (!p) continue;
      const quedo = estaInscrita(p) && p.price != null && Math.round(p.price * 100) === Math.round((r.nuevo as number) * 100);
      if (quedo) continue;
      inscritas.splice(inscritas.indexOf(res), 1);
      fallidas.push({
        ...res,
        ok: false,
        detalle: `MELI contestó que sí pero quedó ${estaInscrita(p) ? `a $${p.price ?? "?"}` : "como propuesta"} (${res.detalle})`,
      });
    }
  });

  await bitacora.anotar(opciones.tarea ?? TAREA_BUEN_FIN, fallidas.length ? "error" : "ok", {
    origen,
    clases,
    modelos: modelos.length,
    buenFin: buenFin.length,
    inscritas,
    fallidas,
    omitidas,
    avisos: revision.avisos.slice(0, 50),
  });
  return { modelos: modelos.length, inscritas, fallidas, omitidas, avisos: revision.avisos };
}

/**
 * Acepta a mano, al precio que el dueño eligió (el mínimo de MELI), las
 * promociones de Buen Fin que MELI rechazó por «no creíble» (dueño,
 * 22-oct-2026). De cinco en cinco; cada una contesta lo que dijo MELI.
 */
export async function aceptarBuenFinAMinimo(
  admin: DB,
  cliente: MeliClient,
  accountId: string,
  renglones: { itemId: string; promoId: string | null; tipo: string; offerId: string | null; accion: string; precio: number; donde?: string }[],
  bitacora: Bitacora = bitacoraCalzado(admin, accountId),
): Promise<ResultadoPrecio[]> {
  const resultados: ResultadoPrecio[] = [];
  await enLotes(renglones, 5, async (r) => {
    const donde = r.donde ?? r.itemId;
    const ruta = `/seller-promotions/items/${r.itemId}?app_version=v2`;
    const cuerpo: Record<string, unknown> = { promotion_type: r.tipo, deal_price: r.precio };
    if (r.promoId) cuerpo.promotion_id = r.promoId;
    try {
      if (r.accion === "cambiar") await cliente.put(ruta, cuerpo, { reintentos: 1 });
      else {
        try {
          await cliente.post(ruta, r.offerId ? { ...cuerpo, offer_id: r.offerId } : cuerpo);
        } catch (err) {
          if (!r.offerId || !/offer/i.test(mensajeMeli(err))) throw err;
          await cliente.post(ruta, cuerpo);
        }
      }
      resultados.push({ donde, ok: true, detalle: `aceptada a $${r.precio.toFixed(2)}` });
    } catch (err) {
      resultados.push({ donde, ok: false, detalle: mensajeMeli(err) });
    }
  });
  await bitacora.anotar(TAREA_BUEN_FIN_ACEPTAR, resultados.some((x) => !x.ok) ? "error" : "ok", { resultados });
  return resultados;
}
