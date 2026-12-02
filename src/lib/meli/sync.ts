/**
 * ETL: baja de Mercado Libre todo lo que el motor necesita.
 *
 *   catálogo  -> qué SKUs existen y cuál es su inventory_id en Full
 *   stock     -> qué hay disponible y qué viene en camino AHORA
 *   ventas    -> unidades por SKU y por día de los últimos N días
 *   movimientos -> el historial que permite saber qué días estuvo agotado
 */
import { MeliClient, enLotes, trozos } from "./client";
import type { OperacionStock, StockFull, VentaDiaria } from "../engine/types";

// ---------------------------------------------------------------------------
// Tipos crudos (solo lo que usamos de cada respuesta)
// ---------------------------------------------------------------------------
interface AtributoMeli {
  id?: string;
  value_name?: string | null;
  /**
   * Según por dónde se haya capturado el SKU, MELI lo deja en `value_name` o
   * lo mete aquí y deja `value_name` en null. Hay publicaciones con las dos
   * formas mezcladas entre variantes de un mismo producto.
   */
  values?: { name?: string | null }[];
}

interface VariacionMeli {
  id?: number | string;
  inventory_id?: string | null;
  seller_custom_field?: string | null;
  attributes?: AtributoMeli[];
  /** Donde vive de verdad el SKU en las publicaciones modernas de Full. */
  user_product_id?: string | null;
  available_quantity?: number;
  price?: number;
}

interface ItemMeli {
  id: string;
  title?: string;
  date_created?: string;
  category_id?: string | null;
  status?: string;
  price?: number;
  inventory_id?: string | null;
  seller_custom_field?: string | null;
  attributes?: AtributoMeli[];
  variations?: VariacionMeli[];
  shipping?: { logistic_type?: string };
  user_product_id?: string | null;
}

/**
 * El "producto del vendedor": la entidad que MELI creó para Full y donde
 * ahora guarda el SKU. La publicación solo apunta a ella con un id.
 */
interface UserProductMeli {
  attributes?: AtributoMeli[];
}

export interface FilaSku {
  sku: string;
  itemId: string;
  variationId: string | null;
  /** categoría de MELI de la publicación (MLM…): la base de la sugerencia fiscal */
  categoriaId: string | null;
  inventoryId: string | null;
  /** de qué user product salió el SKU; null si vino en la publicación */
  userProductId: string | null;
  titulo: string;
  logistica: string | null;
  estado: string | null;
  precio: number | null;
  /** cuándo se publicó (date_created de MELI); distingue "nuevo" de "muerto" */
  dateCreated?: string | null;
}

/**
 * Lo que el recorrido del catálogo tuvo que descartar.
 *
 * Antes esto se tiraba en silencio y el SKU simplemente no aparecía, lo que
 * desde la pantalla se ve idéntico a "ese producto no está publicado". Son
 * cosas muy distintas y hay que poder distinguirlas sin adivinar.
 */
/**
 * Una variante que quedó sin SKU, con todo lo necesario para resolverla
 * después sin volver a bajar la publicación.
 */
export interface VarianteSinSku {
  itemId: string;
  variationId: string | null;
  userProductId: string | null;
  inventoryId: string | null;
  titulo: string;
  logistica: string | null;
  estado: string | null;
  precio: number | null;
  dateCreated?: string | null;
}

export interface DiagnosticoCatalogo {
  /** Variantes que MELI devolvió sin SKU por ningún lado. */
  variantesSinSku: VarianteSinSku[];
  /** Dos variantes con el mismo SKU: una pisa a la otra. */
  skusRepetidos: { sku: string; itemId: string; variationId: string | null }[];
  /** Lotes de /items que MELI no contestó. */
  lotesFallidos: number;
  /** user products que no se pudieron consultar. */
  userProductsFallidos: number;
  /** los que ni se intentaron porque se acabó el presupuesto de tiempo. */
  userProductsPendientes: number;
}

export function nuevoDiagnostico(): DiagnosticoCatalogo {
  return {
    variantesSinSku: [],
    skusRepetidos: [],
    lotesFallidos: 0,
    userProductsFallidos: 0,
    userProductsPendientes: 0,
  };
}

export interface UsuarioMeli {
  id: number;
  nickname: string;
  siteId: string;
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

/** El SKU del vendedor puede venir en dos lugares según la antigüedad de la publicación. */
export function extraerSku(
  fuente: { seller_custom_field?: string | null; attributes?: AtributoMeli[] } | undefined,
): string | null {
  if (!fuente) return null;
  const attr = fuente.attributes?.find((a) => a.id === "SELLER_SKU");
  const v = attr?.value_name?.trim();
  if (v) return v;
  for (const valor of attr?.values ?? []) {
    const n = valor?.name?.trim();
    if (n) return n;
  }
  const scf = fuente.seller_custom_field?.trim();
  return scf || null;
}

/**
 * El día de venta del NEGOCIO: hora de la Ciudad de México (UTC-6 fijo).
 * OJO: MELI manda las fechas con offset -04:00 (no -06:00), así que cortar
 * los primeros 10 caracteres corría al día siguiente toda venta posterior a
 * las 22:00 de México. Se convierte desde el instante real.
 */
function diaLocal(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso.slice(0, 10);
  return new Date(t - 6 * 3_600_000).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// 1. Usuario
// ---------------------------------------------------------------------------
export async function obtenerUsuario(c: MeliClient): Promise<UsuarioMeli> {
  const u = await c.get<{ id: number; nickname: string; site_id: string }>("/users/me");
  return { id: u.id, nickname: u.nickname, siteId: u.site_id };
}

// ---------------------------------------------------------------------------
// 2. Catálogo
// ---------------------------------------------------------------------------

/**
 * Estados de publicación que hay que recorrer.
 *
 * El scan sin filtro no devuelve todo: se queda corto justo con las
 * publicaciones pausadas y cerradas, que son las de los productos agotados
 * en Full — o sea, precisamente las que urge reponer. Se recorre estado por
 * estado y se unen los resultados.
 */
const ESTADOS_PUBLICACION = ["active", "paused", "closed", "under_review"];

/** Recorre TODAS las publicaciones del vendedor, en todos sus estados. */
export async function listarIdsDeItems(c: MeliClient, userId: number): Promise<string[]> {
  const ids = new Set<string>();

  for (const status of ESTADOS_PUBLICACION) {
    let scrollId: string | undefined;

    for (let vuelta = 0; vuelta < 500; vuelta++) {
      let r: { results?: string[]; scroll_id?: string };
      try {
        r = await c.get<{ results: string[]; scroll_id?: string }>(
          `/users/${userId}/items/search`,
          { search_type: "scan", limit: 100, status, scroll_id: scrollId },
        );
      } catch {
        // Un estado que el sitio no soporte no debe tumbar el recorrido.
        break;
      }
      if (!r.results?.length) break;
      for (const id of r.results) ids.add(id);
      scrollId = r.scroll_id;
      if (!scrollId) break;
    }
  }

  return [...ids];
}

/**
 * Descarga cruda de publicaciones por id, sin interpretar nada.
 *
 * La publicación se pide COMPLETA, sin recortar campos. Antes se mandaba
 * `attributes=id,title,...,variations,...` para bajar menos datos, pero esa
 * proyección aplica al nivel de arriba: las variantes regresan sin su propio
 * arreglo `attributes`, y ahí es donde MELI guarda el SKU de las
 * publicaciones capturadas con el editor nuevo.
 *
 * El resultado era que muchas tallas se quedaban sin SKU, se descartaban, y
 * en pantalla se veían igual que un producto no publicado. Solo sobrevivían
 * las que traían el campo viejo `seller_custom_field`, y por eso dentro de
 * una misma publicación unas tallas sí salían y otras no.
 */
export async function traerItems(
  c: MeliClient,
  ids: string[],
): Promise<{ items: Map<string, ItemMeli>; lotesFallidos: number }> {
  const items = new Map<string, ItemMeli>();
  let lotesFallidos = 0;
  if (!ids.length) return { items, lotesFallidos };

  const grupos = trozos(ids, 20);   // /items?ids= acepta 20 por llamada

  const respuestas = await enLotes(grupos, 5, async (grupo) => {
    try {
      return await c.get<{ code: number; body: ItemMeli }[]>("/items", {
        ids: grupo.join(","),
      });
    } catch {
      // Un lote que truena no tumba el catálogo entero, pero sí se cuenta.
      lotesFallidos++;
      return [] as { code: number; body: ItemMeli }[];
    }
  });

  for (const lote of respuestas) {
    for (const envoltura of lote ?? []) {
      if (envoltura?.code === 200 && envoltura.body?.id) {
        items.set(envoltura.body.id, envoltura.body);
      } else if (envoltura && (envoltura.code === 429 || envoltura.code >= 500)) {
        // MELI contesta el lote pero rechaza una publicación por límite o
        // falla suya: no es que no exista, es que hay que volver a pedirla.
        lotesFallidos++;
      }
    }
  }

  return { items, lotesFallidos };
}

/**
 * Resuelve el SKU de un conjunto de user products.
 *
 * En las publicaciones de Full la variante ya no trae el SKU: trae un
 * `user_product_id` y el SKU es un atributo SELLER_SKU de esa entidad, con el
 * texto adentro de `values[].name` (ni siquiera hay `value_name`). Sin esta
 * consulta, las tallas que no han vendido son invisibles para el sistema.
 *
 * Es una llamada por producto, así que se piden solo los que hacen falta y
 * cada id una sola vez.
 */
export async function traerSkusDeUserProducts(
  c: MeliClient,
  ids: string[],
  diag?: DiagnosticoCatalogo,
  limiteMs = 90_000,
): Promise<Map<string, string>> {
  const mapa = new Map<string, string>();
  if (!ids.length) return mapa;

  // Presupuesto de tiempo: la sincronización entera vive dentro del límite
  // de la función de Vercel, y con miles de productos esta parte sola se lo
  // comía y tumbaba la corrida completa. Lo que no alcance se resuelve en la
  // siguiente pasada: como el amarre se guarda, cada corrida avanza.
  const t0 = Date.now();
  let sinTiempo = 0;

  // Concurrencia baja a propósito. Con diez en paralelo MELI contesta 429 y
  // el cliente entra en esperas de hasta 15 s: se atoran todas y el
  // rendimiento se desploma. Yendo de cuatro en cuatro no se provoca el
  // límite y salen muchas más por minuto.
  const resultados = await enLotes(ids, 4, async (id) => {
    if (Date.now() - t0 > limiteMs) {
      sinTiempo++;
      return { id, sku: null };
    }
    try {
      const up = await c.get<UserProductMeli>(`/user-products/${id}`);
      return { id, sku: extraerSku(up) };
    } catch {
      // Uno que no baje no debe tumbar el catálogo: esa talla se queda como
      // estaba y queda contada en el diagnóstico.
      if (diag) diag.userProductsFallidos++;
      return { id, sku: null };
    }
  });

  if (diag) diag.userProductsPendientes += sinTiempo;

  for (const r of resultados) {
    if (r?.sku) mapa.set(r.id, r.sku);
  }
  return mapa;
}

/** Trae el detalle de un conjunto de publicaciones y lo aplana a un renglón por SKU. */
export async function detallarItems(
  c: MeliClient,
  ids: string[],
  opts?: {
    soloFulfillment?: boolean;
    diag?: DiagnosticoCatalogo;
    /** amarres user_product -> SKU que ya se conocen de corridas anteriores */
    cache?: Map<string, string>;
    limiteUserProductsMs?: number;
  },
): Promise<FilaSku[]> {
  if (!ids.length) return [];

  const { items, lotesFallidos } = await traerItems(c, ids);
  if (opts?.diag) opts.diag.lotesFallidos += lotesFallidos;

  const publicaciones = [...items.values()].filter(
    (item) =>
      !opts?.soloFulfillment || (item.shipping?.logistic_type ?? null) === "fulfillment",
  );

  // Primera pasada: juntar los user products que hagan falta. Solo se piden
  // los de las variantes que no traen SKU en la publicación, y cada id una
  // sola vez aunque lo compartan varias.
  const porResolver = new Set<string>();
  for (const item of publicaciones) {
    if (item.variations?.length) {
      for (const v of item.variations) {
        if (extraerSku(v) ?? extraerSku(item)) continue;
        if (v.user_product_id && !opts?.cache?.has(v.user_product_id)) {
          porResolver.add(v.user_product_id);
        }
      }
    } else if (!extraerSku(item) && item.user_product_id) {
      if (!opts?.cache?.has(item.user_product_id)) porResolver.add(item.user_product_id);
    }
  }

  const recienResueltos = await traerSkusDeUserProducts(
    c,
    [...porResolver],
    opts?.diag,
    opts?.limiteUserProductsMs,
  );

  const deUserProduct = (id: string | null | undefined) => {
    if (!id) return null;
    return recienResueltos.get(id) ?? opts?.cache?.get(id) ?? null;
  };

  // Segunda pasada: ya con los SKUs resueltos, armar los renglones. Lo que
  // siga sin SKU se apunta con todo su contexto: NO se inventa nada, lo
  // resuelve después el proceso de pendientes con el dato real de MELI.
  const filas: FilaSku[] = [];

  for (const item of publicaciones) {
    const logistica = item.shipping?.logistic_type ?? null;

    if (item.variations?.length) {
      for (const v of item.variations) {
        const sku = extraerSku(v) ?? deUserProduct(v.user_product_id) ?? extraerSku(item);
        if (!sku) {
          opts?.diag?.variantesSinSku.push({
            itemId: item.id,
            variationId: v.id != null ? String(v.id) : null,
            userProductId: v.user_product_id ?? null,
            inventoryId: v.inventory_id ?? null,
            titulo: item.title ?? "",
            dateCreated: item.date_created ?? null,
            logistica,
            estado: item.status ?? null,
            precio: v.price ?? item.price ?? null,
          });
          continue;
        }
        filas.push({
          sku,
          itemId: item.id,
          variationId: v.id != null ? String(v.id) : null,
          categoriaId: item.category_id ?? null,
          inventoryId: v.inventory_id ?? null,
          userProductId: v.user_product_id ?? null,
          titulo: item.title ?? "",
          dateCreated: item.date_created ?? null,
          logistica,
          estado: item.status ?? null,
          precio: v.price ?? item.price ?? null,
        });
      }
    } else {
      const sku = extraerSku(item) ?? deUserProduct(item.user_product_id);
      if (!sku) {
        if (item.user_product_id) {
          opts?.diag?.variantesSinSku.push({
            itemId: item.id,
            variationId: null,
            userProductId: item.user_product_id,
            inventoryId: item.inventory_id ?? null,
            titulo: item.title ?? "",
            dateCreated: item.date_created ?? null,
            logistica,
            estado: item.status ?? null,
            precio: item.price ?? null,
          });
        }
        continue;
      }
      filas.push({
        sku,
        itemId: item.id,
        variationId: null,
        categoriaId: item.category_id ?? null,
        inventoryId: item.inventory_id ?? null,
        userProductId: item.user_product_id ?? null,
        titulo: item.title ?? "",
        dateCreated: item.date_created ?? null,
        logistica,
        estado: item.status ?? null,
        precio: item.price ?? null,
      });
    }
  }

  return filas;
}

/**
 * Un mismo SKU puede estar en varias publicaciones. Se conserva la que sí
 * tiene inventory_id de Full y está activa.
 */
export function dedupePorSku(filas: FilaSku[], diag?: DiagnosticoCatalogo): FilaSku[] {
  const porSku = new Map<string, FilaSku>();
  for (const f of filas) {
    const previa = porSku.get(f.sku);
    if (!previa) {
      porSku.set(f.sku, f);
      continue;
    }
    // Mismo SKU en dos variantes: una se pierde. Casi siempre es un SKU
    // capturado de más en la publicación, y deja a la otra talla huérfana.
    if (previa.itemId === f.itemId) {
      diag?.skusRepetidos.push({ sku: f.sku, itemId: f.itemId, variationId: f.variationId });
    }
    const puntaje = (x: FilaSku) =>
      (x.inventoryId ? 4 : 0) +
      (x.logistica === "fulfillment" ? 2 : 0) +
      (x.estado === "active" ? 1 : 0);
    if (puntaje(f) > puntaje(previa)) porSku.set(f.sku, f);
  }
  return [...porSku.values()];
}

export async function obtenerCatalogo(
  c: MeliClient,
  userId: number,
  opts?: {
    soloFulfillment?: boolean;
    diag?: DiagnosticoCatalogo;
    cache?: Map<string, string>;
    limiteUserProductsMs?: number;
  },
): Promise<FilaSku[]> {
  const ids = await listarIdsDeItems(c, userId);
  return dedupePorSku(await detallarItems(c, ids, opts), opts?.diag);
}

// ---------------------------------------------------------------------------
// 3. Stock en Full
// ---------------------------------------------------------------------------
interface RespuestaStock {
  inventory_id?: string;
  total?: number;
  available_quantity?: number;
  not_available_quantity?: number;
  not_available_detail?: { status?: string; quantity?: number }[];
}

/**
 * Estados de `not_available_detail` que significan "viene en camino".
 * Ese inventario ya es tuyo y hay que contarlo: si no, el sistema te haría
 * mandar de nuevo algo que ya va en la carretera.
 */
export const ESTADOS_EN_TRANSITO = ["transfer", "inbound", "in_transit", "receiving", "pending"];

export function esEnTransito(estado?: string): boolean {
  if (!estado) return false;
  const e = estado.toLowerCase();
  return ESTADOS_EN_TRANSITO.some((t) => e.includes(t));
}

export async function obtenerStockFull(
  c: MeliClient,
  sellerId: number,
  skus: { sku: string; inventoryId: string | null }[],
): Promise<{ stock: StockFull[]; errores: string[] }> {
  const conInventario = skus.filter((s) => s.inventoryId);
  const errores: string[] = [];

  const resultados = await enLotes(conInventario, 5, async (s) => {
    try {
      const r = await c.get<RespuestaStock>(
        `/inventories/${s.inventoryId}/stock/fulfillment`,
        { seller_id: sellerId },
      );

      let enTransferencia = 0;
      let noDisponible = 0;
      for (const d of r.not_available_detail ?? []) {
        const q = d.quantity ?? 0;
        if (esEnTransito(d.status)) enTransferencia += q;
        else noDisponible += q;
      }

      const fila: StockFull = {
        sku: s.sku,
        disponible: r.available_quantity ?? 0,
        enTransferencia,
        noDisponible,
        total: r.total ?? (r.available_quantity ?? 0) + (r.not_available_quantity ?? 0),
      };
      return fila;
    } catch (err) {
      errores.push(`${s.sku}: ${(err as Error).message}`);
      return null;
    }
  });

  return {
    stock: resultados.filter((x): x is StockFull => x !== null),
    errores,
  };
}

// ---------------------------------------------------------------------------
// 4. Ventas
// ---------------------------------------------------------------------------
interface OrdenMeli {
  id: number;
  status?: string;
  date_created: string;
  order_items?: {
    quantity?: number;
    unit_price?: number;
    /** comisión de MELI por unidad; lo que se recibe es precio - sale_fee */
    sale_fee?: number;
    item?: {
      id?: string;
      seller_sku?: string | null;
      seller_custom_field?: string | null;
      variation_id?: number | string | null;
    };
  }[];
}

/**
 * Baja las órdenes pagadas del periodo y las agrega a unidades por SKU y día.
 *
 * Se recorre en ventanas de 7 días porque `offset` topa en 10 000: con un
 * catálogo grande una sola ventana de 90 días se queda corta y perderías
 * ventas sin darte cuenta.
 */
export async function obtenerVentas(
  c: MeliClient,
  sellerId: number,
  desde: string,
  hasta: string,
  mapaItemSku?: Map<string, string>,
): Promise<{
  ventas: VentaDiaria[];
  ordenesLeidas: number;
  sinSku: number;
  /**
   * SKU -> id de publicación, sacado de las órdenes.
   *
   * Es la red de seguridad del catálogo: si el recorrido de publicaciones se
   * saltó una, la orden sí trae su id y con eso se puede recuperar. Vender
   * es prueba irrefutable de que la publicación existe.
   */
  itemsPorSku: Map<string, RefOrden>;
  /** Alguna ventana chocó con el tope de ~10 mil órdenes de MELI: la foto está incompleta. */
  truncado: boolean;
}> {
  const acumulado = new Map<string, VentaDiaria>();
  const itemsPorSku = new Map<string, RefOrden>();
  let ordenesLeidas = 0;
  let sinSku = 0;
  let truncado = false;
  const vistas = new Set<number>();

  // Las ventanas cubren los días COMPLETOS en hora de México (-06:00): si se
  // pidieran en UTC, el primer y el último día del rango quedarían partidos
  // y se escribirían filas parciales.
  const ventanas: [string, string][] = [];
  let cursor = new Date(`${desde}T00:00:00.000-06:00`);
  const fin = new Date(`${hasta}T23:59:59.999-06:00`);
  while (cursor < fin) {
    const sig = new Date(cursor);
    sig.setUTCDate(sig.getUTCDate() + 7);
    ventanas.push([cursor.toISOString(), new Date(Math.min(+sig, +fin)).toISOString()]);
    cursor = sig;
  }

  for (const [ini, fin2] of ventanas) {
    let offset = 0;
    for (let pagina = 0; pagina < 200; pagina++) {
      const r = await c.get<{ results: OrdenMeli[]; paging?: { total?: number } }>(
        "/orders/search",
        {
          seller: sellerId,
          "order.date_created.from": ini,
          "order.date_created.to": fin2,
          "order.status": "paid",
          sort: "date_asc",
          limit: 51,
          offset,
        },
      );

      const lote = r.results ?? [];
      if (!lote.length) break;

      for (const o of lote) {
        if (vistas.has(o.id)) continue;
        vistas.add(o.id);
        if (o.status && o.status !== "paid") continue;
        ordenesLeidas++;

        const fecha = diaLocal(o.date_created);

        // Los renglones de la orden se juntan por SKU ANTES de acumular: dos
        // variantes que comparten SKU en la misma orden son UNA orden de ese
        // SKU, no dos. Sumar +1 por renglón inflaba la columna `ordenes` y
        // desempataba con el barrido de webhooks, que sí agrupa.
        const porSkuOrden = new Map<
          string,
          { unidades: number; importe: number; comision: number }
        >();

        for (const oi of o.order_items ?? []) {
          const sku =
            oi.item?.seller_sku?.trim() ||
            oi.item?.seller_custom_field?.trim() ||
            (oi.item?.id ? mapaItemSku?.get(claveItem(oi.item.id, oi.item.variation_id)) : undefined) ||
            (oi.item?.id ? mapaItemSku?.get(oi.item.id) : undefined);

          if (!sku) {
            sinSku++;
            continue;
          }

          if (oi.item?.id && !itemsPorSku.has(sku)) {
            itemsPorSku.set(sku, {
              sku,
              itemId: oi.item.id,
              variationId: oi.item.variation_id != null ? String(oi.item.variation_id) : null,
            });
          }

          const unidades = oi.quantity ?? 0;
          const s = porSkuOrden.get(sku) ?? { unidades: 0, importe: 0, comision: 0 };
          s.unidades += unidades;
          s.importe += unidades * (oi.unit_price ?? 0);
          s.comision += unidades * (oi.sale_fee ?? 0);
          porSkuOrden.set(sku, s);
        }

        for (const [sku, s] of porSkuOrden) {
          const clave = `${sku}|${fecha}`;
          const prev = acumulado.get(clave);
          if (prev) {
            prev.unidades += s.unidades;
            prev.ordenes = (prev.ordenes ?? 0) + 1;
            prev.importe = (prev.importe ?? 0) + s.importe;
            prev.comision = (prev.comision ?? 0) + s.comision;
          } else {
            acumulado.set(clave, {
              sku,
              fecha,
              unidades: s.unidades,
              ordenes: 1,
              importe: s.importe,
              comision: s.comision,
            });
          }
        }
      }

      offset += lote.length;
      if (lote.length < 51) break;
      if (offset >= 9_950) {
        // MELI no deja pasar de ~10 mil por búsqueda: la ventana quedó CORTA.
        // Quien reconcilie contra esta foto debe saber que está incompleta.
        truncado = true;
        break;
      }
    }
  }

  return { ventas: [...acumulado.values()], ordenesLeidas, sinSku, itemsPorSku, truncado };
}

/** Lo que una orden nos dice de una publicación. */
export interface RefOrden {
  sku: string;
  itemId: string;
  variationId: string | null;
}

export interface ResultadoRecuperacion {
  filas: FilaSku[];
  intentados: number;
  recuperados: number;
  sinPublicacion: number;
  lotesFallidos: number;
}

/**
 * Reconstruye del catálogo lo que el recorrido de publicaciones se saltó.
 *
 * La diferencia con `detallarItems` es de dónde sale el SKU: aquí NO se
 * intenta deducir de la publicación —las viejas no siempre lo traen donde
 * uno espera— sino que se usa el que la propia orden ya reportó. De la
 * publicación solo se toma lo que la orden no sabe: el inventory_id de Full,
 * la modalidad de envío y el estado.
 */
export async function recuperarDesdeOrdenes(
  c: MeliClient,
  refs: RefOrden[],
): Promise<ResultadoRecuperacion> {
  const ids = [...new Set(refs.map((r) => r.itemId))];
  const { items, lotesFallidos } = await traerItems(c, ids);

  const filas: FilaSku[] = [];
  let sinPublicacion = 0;

  for (const r of refs) {
    const item = items.get(r.itemId);
    if (!item) {
      sinPublicacion++;
      continue;
    }

    const variacion = r.variationId
      ? item.variations?.find((v) => String(v.id) === String(r.variationId))
      : undefined;

    filas.push({
      sku: r.sku,
      itemId: item.id,
      variationId: r.variationId,
      categoriaId: item.category_id ?? null,
      inventoryId: variacion?.inventory_id ?? item.inventory_id ?? null,
      userProductId: variacion?.user_product_id ?? item.user_product_id ?? null,
      titulo: item.title ?? "",
      logistica: item.shipping?.logistic_type ?? null,
      estado: item.status ?? null,
      precio: variacion?.price ?? item.price ?? null,
    });
  }

  return {
    filas,
    intentados: refs.length,
    recuperados: filas.length,
    sinPublicacion,
    lotesFallidos,
  };
}

export function claveItem(itemId: string, variationId?: number | string | null): string {
  return variationId ? `${itemId}#${variationId}` : itemId;
}

// ---------------------------------------------------------------------------
// 5. Movimientos de inventario
// ---------------------------------------------------------------------------
interface OperacionMeli {
  id?: string;
  inventory_id?: string;
  date_created?: string;
  type?: string;
  detail?: { available_quantity?: number };
  result?: { available_quantity?: number; total?: number };
}

/**
 * Historial de movimientos en Full. De aquí sale la reconstrucción del stock
 * día por día, que es lo que permite saber qué días estuvo agotado cada SKU.
 *
 * La API topa cada consulta en 60 días, así que el periodo se parte en tramos.
 */
export interface ResultadoOperaciones {
  operaciones: OperacionStock[];
  errores: string[];
  lotesTotales: number;
  lotesFallidos: number;
}

export async function obtenerOperaciones(
  c: MeliClient,
  sellerId: number,
  desde: string,
  hasta: string,
  mapaInventarioSku: Map<string, string>,
): Promise<ResultadoOperaciones> {
  // `inventory_id` es OBLIGATORIO en este endpoint: sin él, MELI responde
  // 400 missing_parameter. Como acepta una lista separada por comas pero la
  // URL no puede crecer sin límite, los inventarios se piden por tandas.
  const inventarios = [...mapaInventarioSku.keys()];
  if (!inventarios.length) {
    return { operaciones: [], errores: [], lotesTotales: 0, lotesFallidos: 0 };
  }

  const tramos: [string, string][] = [];
  let cursor = new Date(`${desde}T00:00:00.000Z`);
  const fin = new Date(`${hasta}T23:59:59.999Z`);
  while (cursor < fin) {
    const sig = new Date(cursor);
    sig.setUTCDate(sig.getUTCDate() + 55);   // margen bajo el tope de 60 días
    tramos.push([cursor.toISOString(), new Date(Math.min(+sig, +fin)).toISOString()]);
    cursor = sig;
  }

  // Cada tarea es una combinación de (tanda de inventarios × tramo de fechas).
  const tareas: { ids: string[]; ini: string; fin: string }[] = [];
  for (const grupo of trozos(inventarios, 20)) {
    for (const [ini, fin2] of tramos) tareas.push({ ids: grupo, ini, fin: fin2 });
  }

  const errores: string[] = [];
  let lotesFallidos = 0;

  // Concurrencia 3 (no 5): este endpoint tiene cuota propia y con 5 en vuelo
  // MELI responde 429 "over_quota" a media sincronización.
  const porTarea = await enLotes(tareas, 3, async (t) => {
    const acumulado: OperacionStock[] = [];
    let scroll: string | undefined;

    try {
      for (let pagina = 0; pagina < 200; pagina++) {
        const r = await c.get<{
          results: OperacionMeli[];
          paging?: { scroll?: string; total?: number };
        }>("/stock/fulfillment/operations/search", {
          seller_id: sellerId,
          inventory_id: t.ids.join(","),
          date_from: t.ini,
          date_to: t.fin,
          limit: 1000,
          scroll,
        });

        const lote = r.results ?? [];
        if (!lote.length) break;

        for (const op of lote) {
          const sku = op.inventory_id ? mapaInventarioSku.get(op.inventory_id) : undefined;
          if (!sku || !op.date_created) continue;
          acumulado.push({
            id: op.id ?? null,
            sku,
            fecha: op.date_created,
            tipo: op.type ?? null,
            deltaDisponible: op.detail?.available_quantity ?? null,
            resultadoDisponible: op.result?.available_quantity ?? null,
          });
        }

        scroll = r.paging?.scroll;
        if (!scroll || lote.length < 1000) break;
      }
    } catch (err) {
      // Un lote que truena NO tira la sincronización entera. Lo que ya se
      // bajó se guarda; lo que faltó se reporta y se recupera en la
      // siguiente corrida, que además ya arranca desde donde quedó.
      lotesFallidos++;
      if (errores.length < 5) errores.push((err as Error).message);
    }

    return acumulado;
  });

  const operaciones = porTarea.flat();
  operaciones.sort((a, b) => a.fecha.localeCompare(b.fecha));

  return { operaciones, errores, lotesTotales: tareas.length, lotesFallidos };
}
