/**
 * Procesamiento de los avisos de Mercado Libre.
 *
 * El webhook solo los guarda. Aquí se convierten en datos: una venta nueva se
 * suma al día, un cambio de stock actualiza el SKU, una publicación editada
 * refresca su renglón del catálogo.
 *
 * La gracia de esto frente a la sincronización completa es el tamaño: en vez
 * de bajar 32 mil ventas y 21 mil movimientos, se toca UN registro. Por eso
 * puede correr cada pocos segundos sin despeinar a nadie.
 */
import { MeliClient } from "../meli/client";
import { camposLiquidacionMeli, netoVigente, type PagoMercadoPago } from "../meli/pagos";
import { CacheTarifas, leerPagoReal, resumirOrdenConMeli } from "../meli/pagos-api";
import { contextoDeOrden, recortarOrden, type OrdenMeliCruda } from "../meli/orden";
import { detallarItems, dedupePorSku, esEnTransito, claveItem, nuevoDiagnostico } from "../meli/sync";
import { aISO } from "../engine/fechas";
import { desglosarSku, guardarVentasDiarias, renombresDePublicacion } from "./sync";
import { invalidar } from "./cache";
import { traerTodo, type DB } from "../datos/repos";

/**
 * item+variación → SKU, desde el catálogo ya sincronizado. Es la misma
 * convención de clave que usa `obtenerVentas` en la sincronización completa.
 */
export async function mapaItemSkuDe(db: DB, accountId: string): Promise<Map<string, string>> {
  const filas = await traerTodo<{ sku: string; item_id: string | null; variation_id: string | null }>(
    db,
    "skus",
    "sku, item_id, variation_id",
    // Solo SKUs ACTIVOS: tras un renombre en MELI, la fila vieja (apagada)
    // comparte item+variación con la nueva, y cuál ganaba el mapa era
    // aleatorio — la misma venta caía en un SKU distinto según la corrida.
    (q) => q.eq("account_id", accountId).eq("activo", true).not("item_id", "is", null),
  );
  const mapa = new Map<string, string>();
  for (const f of filas ?? []) {
    if (!f.item_id) continue;
    mapa.set(claveItem(f.item_id, f.variation_id), f.sku);
    if (!f.variation_id) mapa.set(f.item_id, f.sku);
  }
  return mapa;
}

export interface ResultadoProceso {
  procesados: number;
  ventasTocadas: number;
  stockTocado: number;
  catalogoTocado: number;
  errores: string[];
  quedanPendientes: number;
}

/** Arma el cliente de MELI de una cuenta, renovando el token si hace falta. */
export async function clienteDeCuenta(db: DB, accountId: string): Promise<MeliClient | null> {
  const { data: tok } = await db
    .from("meli_tokens")
    .select("access_token, refresh_token, expira_en")
    .eq("account_id", accountId)
    .maybeSingle();
  if (!tok) return null;

  return new MeliClient({
    clientId: process.env.MELI_CLIENT_ID!,
    clientSecret: process.env.MELI_CLIENT_SECRET!,
    credenciales: {
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token,
      expiraEn: new Date(tok.expira_en).getTime(),
    },
    alRenovar: async (c) => {
      await db
        .from("meli_tokens")
        .update({
          access_token: c.accessToken,
          refresh_token: c.refreshToken,
          expira_en: new Date(c.expiraEn).toISOString(),
          actualizado_en: new Date().toISOString(),
        })
        .eq("account_id", accountId);
    },
  });
}

export async function procesarPendientes(
  db: DB,
  accountId: string,
  max = 300,
): Promise<ResultadoProceso> {
  const vacio: ResultadoProceso = {
    procesados: 0,
    ventasTocadas: 0,
    stockTocado: 0,
    catalogoTocado: 0,
    errores: [],
    quedanPendientes: 0,
  };

  const { data: pendientes } = await db
    .from("webhooks_meli")
    .select("id, topic, resource, intentos, recibido_en")
    .eq("account_id", accountId)
    .is("procesado_en", null)
    .lt("intentos", 4)
    .order("recibido_en", { ascending: true })
    .limit(max);

  if (!pendientes?.length) return vacio;

  const cliente = await clienteDeCuenta(db, accountId);
  if (!cliente) {
    return { ...vacio, errores: ["La cuenta no tiene tokens guardados."] };
  }

  const r: ResultadoProceso = { ...vacio };
  const idsListos: number[] = [];

  // --- Órdenes: por DÍA, no por aviso -------------------------------------
  // Recalcular una venta exige re-pedir el día completo a MELI (~17 páginas).
  // Hacer eso por cada aviso, cuando un día de ventas trae cientos de avisos,
  // era regalar la cuota: el mismo día se recalculaba cientos de veces. Se
  // juntan los días que estos avisos tocan y cada día se pide UNA vez. El día
  // se deduce de cuándo llegó el aviso (MELI avisa al momento), con un día de
  // colchón hacia atrás por los husos y las órdenes de medianoche.
  const avisosOrden = pendientes.filter(
    (w) => w.topic === "orders_v2" || w.topic === "orders",
  );
  if (avisosOrden.length) {
    // Los días se piensan en hora de México (-06:00), igual que las filas
    // de ventas_diarias que estos barridos reescriben.
    const dias = new Set<string>();
    for (const w of avisosOrden) {
      const t = new Date(w.recibido_en as string).getTime() - 6 * 3_600_000;
      dias.add(new Date(t).toISOString().slice(0, 10));
      dias.add(new Date(t - 24 * 3600 * 1000).toISOString().slice(0, 10));
    }
    try {
      // El mapa item+variación → SKU: muchas órdenes vienen SIN seller_sku
      // (el SKU vive en /user-products), y sin este amarre esas ventas se
      // perdían del panel. Es el mismo mapa que usa la sincronización.
      const mapaItemSku = await mapaItemSkuDe(db, accountId);
      for (const fecha of [...dias].sort()) {
        r.ventasTocadas += (await recalcularDiaVentas(db, accountId, cliente, fecha, mapaItemSku)).filas;
      }
      for (const w of avisosOrden) idsListos.push(w.id);
      r.procesados += avisosOrden.length;
    } catch (err) {
      // Si MELI no dejó terminar, estos avisos se quedan y se reintentan en
      // el siguiente latido; los días son idempotentes, repetirlos no daña.
      if (r.errores.length < 5) r.errores.push(`ordenes: ${(err as Error).message}`);
    }
  }

  // --- Stock y catálogo: por recurso, deduplicado --------------------------
  const vistos = new Set<string>();

  for (const w of pendientes) {
    if (w.topic === "orders_v2" || w.topic === "orders") continue;

    const clave = `${w.topic}|${w.resource}`;
    if (vistos.has(clave)) {
      idsListos.push(w.id);
      continue;
    }
    vistos.add(clave);

    try {
      if (w.topic.includes("stock")) {
        if (await procesarStock(db, accountId, cliente, w.resource)) r.stockTocado++;
      } else if (w.topic === "items") {
        if (await procesarItem(db, accountId, cliente, w.resource)) r.catalogoTocado++;
      }
      idsListos.push(w.id);
      r.procesados++;
    } catch (err) {
      if (r.errores.length < 5) r.errores.push(`${w.topic}: ${(err as Error).message}`);
      await db
        .from("webhooks_meli")
        .update({ intentos: (w.intentos ?? 0) + 1, error: (err as Error).message })
        .eq("id", w.id);
    }
  }

  if (idsListos.length) {
    await db
      .from("webhooks_meli")
      .update({ procesado_en: new Date().toISOString() })
      .in("id", idsListos);
  }

  // El plan que estaba guardado ya no refleja la realidad.
  if (r.ventasTocadas || r.stockTocado || r.catalogoTocado) {
    await invalidar(db, accountId, "Llegaron novedades de Mercado Libre.");
  }

  const { count } = await db
    .from("webhooks_meli")
    .select("id", { count: "exact", head: true })
    .eq("account_id", accountId)
    .is("procesado_en", null);

  r.quedanPendientes = count ?? 0;
  return r;
}

// ---------------------------------------------------------------------------
/** La orden tal como la devuelve /orders/search (solo lo que se lee). */
type OrdenMeli = OrdenMeliCruda;

/** Un renglón de la orden ya amarrado a SKU, con lo que la cascada necesita. */
interface RenglonOrden {
  clave: string;
  sku: string;
  unidades: number;
  importe: number;
  comision: number;
  categoria: string | null;
  listing: string | null;
}

/** Lo que el barrido guarda de cada orden para leer su pago después. */
interface OrdenDelBarrido {
  dia: string;
  paymentIds: number[];
  total: number;
  renglones: RenglonOrden[];
  orden: OrdenMeli;
}

/**
 * Recalcula las ventas de UN día completo, para todos los SKUs.
 *
 * Se re-pide el día entero a MELI y se reescribe lo encontrado: si el mismo
 * aviso llega dos veces —y MELI reintenta— el resultado es idéntico.
 * Recalcular es idempotente, y un solo barrido cubre todos los avisos de
 * órdenes de ese día, sean tres o trescientos.
 */
/**
 * Reparación del historial de ventas, una sola vez y en abonos.
 *
 * Durante un tiempo el barrido de avisos descartó las órdenes sin
 * seller_sku, así que los días que él reescribió quedaron con MENOS venta
 * de la real. Esto los vuelve a barrer — de ayer hacia atrás, hasta 60
 * días — unos cuantos por latido para no comerse la cuota ni el tiempo.
 * El avance vive en sync_log (tarea `reparacion_ventas_v7`): cuando llega
 * al fondo se marca completo y no vuelve a correr.
 */
export async function repararVentasHistoricas(
  db: DB,
  accountId: string,
  finMs: number,
): Promise<{ dias: number; completo: boolean }> {
  const { data: marca } = await db
    .from("sync_log")
    .select("detalle")
    .eq("account_id", accountId)
    .eq("tarea", "reparacion_ventas_v7")
    .eq("estado", "ok")
    .order("inicio", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (marca?.detalle?.completo) return { dias: 0, completo: true };

  const ahoraMx = Date.now() - 6 * 3_600_000;
  const hoy = new Date(ahoraMx).toISOString().slice(0, 10);
  const fondo = new Date(ahoraMx - 60 * 86_400_000).toISOString().slice(0, 10);
  let fecha: string =
    typeof marca?.detalle?.siguiente === "string"
      ? marca.detalle.siguiente
      : new Date(ahoraMx - 86_400_000).toISOString().slice(0, 10);
  if (fecha >= hoy) fecha = new Date(ahoraMx - 86_400_000).toISOString().slice(0, 10);

  const cliente = await clienteDeCuenta(db, accountId);
  if (!cliente) return { dias: 0, completo: false };
  const mapaItemSku = await mapaItemSkuDe(db, accountId);

  let dias = 0;
  const bitacora: Record<string, unknown>[] = [];
  // Máximo 3 días por latido: cada día re-pide sus órdenes a MELI y sus
  // netos a Mercado Pago, y el latido tiene más cosas que hacer.
  while (fecha >= fondo && dias < 3 && Date.now() < finMs) {
    const r = await recalcularDiaVentas(db, accountId, cliente, fecha, mapaItemSku);
    // Leer de vuelta lo que QUEDÓ en la base: si el barrido dice 468 filas
    // y aquí aparecen 0, el problema es la escritura, no la lectura.
    const eco = await filasDelDia(db, accountId, fecha, "sku, unidades", { siFalla: "vacio" });
    const enBase = (eco ?? []).length;
    const unidadesEnBase = (eco ?? []).reduce((a: number, f: any) => a + (f.unidades ?? 0), 0);
    bitacora.push({
      fecha,
      filas: r.filas,
      ordenes: r.ordenesLeidas,
      total: r.totalSegunMeli,
      enBase,
      unidadesEnBase,
    } as any);
    fecha = new Date(Date.parse(fecha) - 86_400_000).toISOString().slice(0, 10);
    dias++;
  }

  const completo = fecha < fondo;
  await db.from("sync_log").insert({
    account_id: accountId,
    tarea: "reparacion_ventas_v7",
    estado: "ok",
    fin: new Date().toISOString(),
    detalle: { siguiente: fecha, completo, dias, bitacora },
  });
  return { dias, completo };
}

interface ResultadoDia {
  filas: number;
  ordenesLeidas: number;
  totalSegunMeli: number | null;
  /** órdenes del día que se quedaron sin registrar su neto por el tope del barrido */
  netosPendientes: number;
}

/**
 * ¿Al día le faltan órdenes registradas? `ordenesVenta` sale de ventas
 * diarias (cuenta una orden por SKU que tocó, así que sobrecuenta un poco):
 * por eso el umbral es holgado. Un día sin venta no necesita nada.
 */
export function diaNecesitaRegistro(registradas: number, ordenesVenta: number): boolean {
  if (ordenesVenta <= 0) return false;
  return registradas < ordenesVenta * 0.7;
}

const TAREA_REGISTRO_ORDENES = "registro_ordenes_v1";


/**
 * Los renglones de UN día de `ventas_diarias`, TODOS: un día trae un renglón
 * por SKU vendido (~470, 554 el día más alto) y un `.limit(2000)` solo trae
 * 1,000. Un día de Hot Sale con más de mil SKUs dejaba fuera de la cuenta
 * los sobrantes a borrar y el candado de plausibilidad. Con `siFalla:
 * "vacio"` un error se lee como día vacío (bitácoras y la limpieza de
 * sobrantes, que entonces no borra nada); sin él, el error sube: el candado
 * de plausibilidad no puede decidir a ciegas.
 */
async function filasDelDia(
  db: DB,
  accountId: string,
  fecha: string,
  columnas: string,
  opts: { siFalla?: "vacio" | "lanzar" } = {},
): Promise<any[]> {
  try {
    return await traerTodo<any>(db, "ventas_diarias", columnas, (q) => q.eq("account_id", accountId).eq("fecha", fecha));
  } catch (err) {
    if (opts.siFalla === "vacio") return [];
    throw err;
  }
}

/**
 * Registra hacia atrás las órdenes que el barrido diario nunca guardó en
 * `ordenes_neto` (el registro por orden nació el 20-jun-2026 y solo miró
 * hacia adelante: mayo de calzado quedó con venta y CERO órdenes, así que
 * sin depósitos, sin neto y fuera del corte). Camina de ayer hacia el primer
 * día con venta; un día con sus órdenes ya registradas se salta en una
 * consulta; uno que no, se barre tantas veces como haga falta para que el
 * tope de 150 pagos por barrido no lo deje a medias. Cursor en sync_log.
 */
export async function registrarOrdenesFaltantes(
  db: DB,
  accountId: string,
  finMs: number,
): Promise<{ dias: number; saltados: number; completo: boolean }> {
  const { data: marca } = await db
    .from("sync_log")
    .select("detalle")
    .eq("account_id", accountId)
    .eq("tarea", TAREA_REGISTRO_ORDENES)
    .eq("estado", "ok")
    .order("inicio", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (marca?.detalle?.completo) return { dias: 0, saltados: 0, completo: true };

  const { data: primera } = await db
    .from("ventas_diarias")
    .select("fecha")
    .eq("account_id", accountId)
    .order("fecha", { ascending: true })
    .limit(1)
    .maybeSingle();
  const fondo: string | null = primera?.fecha ?? null;
  if (!fondo) return { dias: 0, saltados: 0, completo: true };

  const ahoraMx = Date.now() - 6 * 3_600_000;
  const ayer = new Date(ahoraMx - 86_400_000).toISOString().slice(0, 10);
  let fecha: string = typeof marca?.detalle?.siguiente === "string" ? marca.detalle.siguiente : ayer;
  if (fecha > ayer) fecha = ayer;

  const cliente = await clienteDeCuenta(db, accountId);
  if (!cliente) return { dias: 0, saltados: 0, completo: false };
  const mapaItemSku = await mapaItemSkuDe(db, accountId);

  let dias = 0;
  let saltados = 0;
  const bitacora: Record<string, unknown>[] = [];
  // Hasta 3 días barridos o 40 saltados por latido: el latido tiene más que hacer.
  while (fecha >= fondo && dias < 3 && saltados < 40 && Date.now() < finMs) {
    const [{ data: venta }, { count: registradas }] = await Promise.all([
      filasDelDia(db, accountId, fecha, "sku, ordenes", { siFalla: "vacio" }).then((data) => ({ data })),
      db.from("ordenes_neto").select("order_id", { count: "exact", head: true }).eq("account_id", accountId).eq("fecha", fecha),
    ]);
    const ordenesVenta = (venta ?? []).reduce((a: number, f: any) => a + (f.ordenes ?? 0), 0);
    if (!diaNecesitaRegistro(registradas ?? 0, ordenesVenta)) {
      saltados++;
      fecha = new Date(Date.parse(fecha) - 86_400_000).toISOString().slice(0, 10);
      continue;
    }
    // El mismo día las veces que haga falta: cada barrido registra hasta
    // 150 netos y dice cuántos quedaron.
    let pendientes = Infinity;
    let pasadas = 0;
    let error: string | null = null;
    while (pendientes > 0 && pasadas < 6 && Date.now() < finMs) {
      try {
        const r = await recalcularDiaVentas(db, accountId, cliente, fecha, mapaItemSku);
        pendientes = r.netosPendientes;
      } catch (err) {
        error = (err as Error).message.slice(0, 200);
        break;
      }
      pasadas++;
    }
    bitacora.push({ fecha, ordenesVenta, registradasAntes: registradas ?? 0, pasadas, pendientes: Number.isFinite(pendientes) ? pendientes : null, error });
    dias++;
    // Un día que no se pudo cerrar se queda como cursor y se reintenta en el
    // siguiente latido; si tronó, se avanza para no atorarse para siempre.
    if (pendientes > 0 && !error) break;
    fecha = new Date(Date.parse(fecha) - 86_400_000).toISOString().slice(0, 10);
  }

  const completo = fecha < fondo;
  await db.from("sync_log").insert({
    account_id: accountId,
    tarea: TAREA_REGISTRO_ORDENES,
    estado: "ok",
    fin: new Date().toISOString(),
    detalle: { siguiente: fecha, fondo, completo, dias, saltados, bitacora },
  });
  return { dias, saltados, completo };
}

export async function recalcularDiaVentas(
  db: DB,
  accountId: string,
  cliente: MeliClient,
  fecha: string,
  mapaItemSku?: Map<string, string>,
): Promise<ResultadoDia> {
  const { data: cuenta } = await db
    .from("meli_accounts")
    .select("meli_user_id")
    .eq("id", accountId)
    .maybeSingle();
  if (!cuenta) return { filas: 0, ordenesLeidas: 0, totalSegunMeli: null, netosPendientes: 0 };

  // La ventana cubre el día COMPLETO en hora de México (-06:00), que es el
  // día del negocio y el del monitor, pero se manda en formato UTC (Z): es
  // el formato con el que la paginación de MELI está probada — con el
  // offset -06:00 en el texto, MELI regresaba bien la primera página y
  // cortaba las siguientes.
  const desde = new Date(`${fecha}T00:00:00.000-06:00`).toISOString();
  const hasta = new Date(`${fecha}T23:59:59.999-06:00`).toISOString();
  const acumulado = new Map<
    string,
    { unidades: number; ordenes: number; importe: number; comision: number }
  >();
  // Por orden, para el neto real: qué renglones (sku|día) la componen y con
  // qué peso, para repartir el depósito de la orden entre sus SKUs.
  const ordenes = new Map<number, OrdenDelBarrido>();
  // Una orden nueva que entra a media paginación recorre las demás: sin
  // esto, la misma orden puede salir en dos páginas y contarse doble.
  const vistas = new Set<number>();

  // Radiografía previa del día guardado (solo días viejos): si MELI declara
  // muchísimas menos órdenes de las que el día ya tiene, es su respuesta
  // degradada (solo las órdenes modificadas hace poco, con un paging.total
  // chico pero consistente). Con esto se aborta ANTES de paginar y de tocar
  // nada — el candado tardío de abajo dependía de leer lo guardado justo
  // antes de escribir, y en una carrera con la reparación llegó a perder.
  const hace2dias = new Date(Date.now() - 6 * 3_600_000 - 2 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  let ordenesGuardadas = 0;
  if (fecha <= hace2dias) {
    const previas = await filasDelDia(db, accountId, fecha, "sku, ordenes");
    ordenesGuardadas = (previas ?? []).reduce((a: number, f: any) => a + (f.ordenes ?? 0), 0);
  }

  let totalSegunMeli: number | null = null;
  for (let offset = 0; offset < 5000; offset += 51) {
    const pagina = await cliente.get<{ results: OrdenMeli[]; paging?: { total?: number } }>("/orders/search", {
      seller: cuenta.meli_user_id,
      "order.date_created.from": desde,
      "order.date_created.to": hasta,
      "order.status": "paid",
      sort: "date_asc",
      limit: 51,
      offset,
    });
    const lote = pagina.results ?? [];
    if (offset === 0 && typeof pagina.paging?.total === "number") {
      totalSegunMeli = pagina.paging.total;
      // ordenesGuardadas sobrecuenta un poco (una orden con dos SKUs cuenta
      // dos veces), pero para un umbral del 50% sobra: una cancelación real
      // jamás desaparece medio día de órdenes.
      if (ordenesGuardadas > 20 && totalSegunMeli < ordenesGuardadas * 0.5) {
        throw new Error(
          `Respuesta degradada de MELI para el ${fecha}: declara ${totalSegunMeli} órdenes y el día tiene ~${ordenesGuardadas} guardadas. No se toca.`,
        );
      }
    }
    if (!lote.length) break;

    for (const o of lote) {
      if (vistas.has(o.id)) continue;
      vistas.add(o.id);
      const info: OrdenDelBarrido = {
        dia: fecha,
        paymentIds: (o.payments ?? []).map((p) => p.id).filter((x): x is number => x != null),
        total: o.total_amount ?? 0,
        renglones: [],
        orden: o,
      };
      // Los renglones se juntan por SKU DENTRO de la orden: así "ordenes"
      // cuenta órdenes que tocaron al SKU, no renglones de item.
      const porSku = new Map<string, { unidades: number; importe: number; comision: number; categoria: string | null; listing: string | null }>();
      for (const oi of o.order_items ?? []) {
        // El mismo orden de amarre que la sincronización completa: el SKU de
        // la orden, y si no viene (variantes cuyo SKU vive en /user-products),
        // el catálogo por item+variación.
        const sku =
          oi.item?.seller_sku?.trim() ||
          oi.item?.seller_custom_field?.trim() ||
          (oi.item?.id ? mapaItemSku?.get(claveItem(oi.item.id, oi.item.variation_id)) : undefined) ||
          (oi.item?.id ? mapaItemSku?.get(oi.item.id) : undefined);
        if (!sku) continue;
        const s = porSku.get(sku) ?? {
          unidades: 0,
          importe: 0,
          comision: 0,
          categoria: oi.item?.category_id ?? null,
          listing: oi.listing_type_id ?? null,
        };
        s.unidades += oi.quantity ?? 0;
        s.importe += (oi.quantity ?? 0) * (oi.unit_price ?? 0);
        s.comision += (oi.quantity ?? 0) * (oi.sale_fee ?? 0);
        porSku.set(sku, s);
      }
      for (const [sku, s] of porSku) {
        const clave = `${sku}|${fecha}`;
        const prev = acumulado.get(clave) ?? { unidades: 0, ordenes: 0, importe: 0, comision: 0 };
        prev.unidades += s.unidades;
        prev.ordenes += 1;
        prev.importe += s.importe;
        prev.comision += s.comision;
        acumulado.set(clave, prev);
        info.renglones.push({ clave, sku, unidades: s.unidades, importe: s.importe, comision: s.comision, categoria: s.categoria, listing: s.listing });
      }
      if (info.renglones.length) ordenes.set(o.id, info);
    }
    if (lote.length < 51) break;
  }

  // CANDADO: si MELI reporta más órdenes de las que llegaron, la paginación
  // se quedó corta. Escribir (y sobre todo BORRAR faltantes) con un barrido
  // incompleto destruye días buenos: mejor tronar y que el siguiente latido
  // reintente. Margen de 2 por órdenes que entran a media paginación.
  if (totalSegunMeli !== null && vistas.size + 2 < totalSegunMeli) {
    throw new Error(
      `Barrido incompleto del ${fecha}: MELI reporta ${totalSegunMeli} órdenes y llegaron ${vistas.size}. No se escribe nada.`,
    );
  }
  // Sin total declarado y sin órdenes tampoco se confía: puede ser una
  // respuesta degradada de MELI, y "día vacío" borraría un día bueno.
  if (totalSegunMeli === null && vistas.size === 0) {
    const { count } = await db
      .from("ventas_diarias")
      .select("sku", { count: "exact", head: true })
      .eq("account_id", accountId)
      .eq("fecha", fecha);
    if ((count ?? 0) > 0) {
      throw new Error(
        `MELI contestó vacío y sin total para el ${fecha}, pero el día tiene ${count} filas guardadas: no se toca.`,
      );
    }
  }

  // --- Neto real por orden (lo que MELI deposita) --------------------------
  const { porClave: netoPorClave, pendientes: netosPendientes } = await netosDelDia(db, accountId, cliente, ordenes);

  const filas = [...acumulado].map(([clave, v]) => {
    const sku = clave.slice(0, clave.lastIndexOf("|"));
    const base: Record<string, unknown> = {
      account_id: accountId,
      sku,
      fecha,
      unidades: v.unidades,
      ordenes: v.ordenes,
      importe: v.importe,
      comision: v.comision,
      neto_confirmado: false,
    };
    // El neto solo se escribe cuando el día quedó completo: escribir un
    // parcial pisaría un valor bueno con uno a medias.
    const neto = netoPorClave.get(clave);
    if (neto !== undefined) {
      base.neto = Math.round(neto * 100) / 100;
      base.neto_confirmado = true;
    }
    return base;
  });

  // CANDADO DE PLAUSIBILIDAD (segunda línea de defensa, ya con las filas
  // armadas): un día de hace 2 o más días nunca puede encoger a menos de la
  // mitad de lo guardado. Se relee lo guardado AQUÍ, justo antes de
  // escribir, para achicar la ventana de carrera con la reparación.
  if (fecha <= hace2dias) {
    const guardadas = await filasDelDia(db, accountId, fecha, "sku, unidades");
    const unidadesGuardadas = (guardadas ?? []).reduce(
      (a: number, f: any) => a + (f.unidades ?? 0),
      0,
    );
    const unidadesNuevas = filas.reduce((a, f) => a + ((f.unidades as number) ?? 0), 0);
    if (unidadesGuardadas > 20 && unidadesNuevas < unidadesGuardadas * 0.5) {
      throw new Error(
        `Barrido implausible del ${fecha}: trae ${unidadesNuevas} unidades y el día tiene ${unidadesGuardadas} guardadas. Se descarta.`,
      );
    }
  }

  // El upsert de Supabase manda la UNIÓN de columnas de todo el lote y
  // rellena con NULL las ausentes: mezclar filas con y sin neto borraría
  // netos buenos. Se guardan por separado.
  const conNeto = filas.filter((f) => "neto" in f);
  const sinNeto = filas.filter((f) => !("neto" in f));
  if (conNeto.length) await guardarVentasDiarias(db, conNeto);
  if (sinNeto.length) await guardarVentasDiarias(db, sinNeto);

  // Las filas del día que YA no aparecen en el barrido son órdenes que se
  // cancelaron o reembolsaron: sin esto, contaban para siempre. SOLO se
  // borra cuando MELI declaró el total y el barrido lo cubrió: borrar con
  // una respuesta degradada vació días buenos.
  if (totalSegunMeli === null) {
    return { filas: filas.length, ordenesLeidas: vistas.size, totalSegunMeli, netosPendientes };
  }
  const skusBarridos = new Set(filas.map((f) => f.sku as string));
  const existentes = await filasDelDia(db, accountId, fecha, "sku", { siFalla: "vacio" });
  const sobrantes = (existentes ?? [])
    .map((e: any) => e.sku as string)
    .filter((s) => !skusBarridos.has(s));
  for (let i = 0; i < sobrantes.length; i += 100) {
    await db
      .from("ventas_diarias")
      .delete()
      .eq("account_id", accountId)
      .eq("fecha", fecha)
      .in("sku", sobrantes.slice(i, i + 100));
  }

  await db.from("sync_log").insert({
    account_id: accountId,
    tarea: "barrido_dia",
    estado: "ok",
    fin: new Date().toISOString(),
    detalle: {
      fecha,
      total: totalSegunMeli,
      ordenes: vistas.size,
      filas: filas.length,
      borradas: sobrantes.length,
    },
  });

  return { filas: filas.length, ordenesLeidas: vistas.size, totalSegunMeli, netosPendientes };
}

/**
 * El neto real (net_received_amount) de cada orden del barrido, repartido a
 * los renglones sku|día en proporción a su importe.
 *
 * Va con caché en `ordenes_neto` porque cada consulta a Mercado Pago cuesta
 * una llamada: solo se piden las órdenes nuevas y las recientes (los cargos
 * de envío y retenciones llegan DIFERIDOS, minutos después del pago, así que
   * una orden se re-lee hasta que cumple un día). Devuelve el neto por clave
   * solo cuando TODAS las órdenes de ese SKU|día tienen neto conocido.
 */
async function netosDelDia(
  db: DB,
  accountId: string,
  cliente: MeliClient,
  ordenes: Map<number, OrdenDelBarrido>,
): Promise<{ porClave: Map<string, number>; pendientes: number }> {
  const vacio = new Map<string, number>();
  if (!ordenes.size) return { porClave: vacio, pendientes: 0 };

  // Caché existente. Si la tabla no existe (migración 0012 pendiente), el
  // neto simplemente no se calcula todavía.
  const ids = [...ordenes.keys()];
  const cache = new Map<number, {
    neto: number;
    netoActual: number | null;
    actualizadoEn: string;
    cargosLeidos: boolean;
    /** el desglose ya se leyó del pago real (/v1/payments), no de la forma vieja */
    conPagoReal: boolean;
    netoLeido: boolean;
    reembolsoBase: number | null;
    reembolsoBaseConfiable: boolean | null;
    /** el depósito crudo de la primera liquidación (sin ajuste de envío); null en filas viejas */
    netoPago: number | null;
    envioLeido: boolean;
  }>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db
      .from("ordenes_neto")
      .select("order_id, neto, neto_actual, neto_en, actualizado_en, cargos_leidos_en, cargos_fuente, reembolso_incluido_neto_base, reembolso_base_confiable, neto_pago, envio_leido_en")
      .eq("account_id", accountId)
      .in("order_id", ids.slice(i, i + 200));
    if (error) return { porClave: vacio, pendientes: 0 };
    for (const f of data ?? []) {
      cache.set(Number(f.order_id), {
        neto: Number(f.neto),
        netoActual: f.neto_actual == null ? null : Number(f.neto_actual),
        actualizadoEn: f.actualizado_en,
        cargosLeidos: f.cargos_leidos_en != null,
        conPagoReal: f.cargos_fuente != null,
        netoLeido: f.neto_en != null,
        reembolsoBase: f.reembolso_incluido_neto_base == null ? null : Number(f.reembolso_incluido_neto_base),
        reembolsoBaseConfiable: f.reembolso_base_confiable == null ? null : Boolean(f.reembolso_base_confiable),
        netoPago: f.neto_pago == null ? null : Number(f.neto_pago),
        envioLeido: f.envio_leido_en != null,
      });
    }
  }

  // ¿Cuáles hay que pedir? Las que no están, las que nunca se leyeron con
  // el pago real, y las recientes con caché de hace más de 3 horas (por los
  // cargos diferidos).
  const ayer = new Date(Date.now() - 36 * 3_600_000).toISOString().slice(0, 10);
  const hace3h = Date.now() - 3 * 3_600_000;
  const porPedir: number[] = [];
  for (const [id, o] of ordenes) {
    if (!o.paymentIds.length) continue;
    const c = cache.get(id);
    if (!c) porPedir.push(id);
    else if (!c.cargosLeidos || !c.conPagoReal || !c.envioLeido) porPedir.push(id);
    else if (o.dia >= ayer && Date.parse(c.actualizadoEn) < hace3h) porPedir.push(id);
    // Un neto cacheado en 0 con la orden cobrada es basura del error viejo
    // de multipagos (se guardaba solo el primer pago, aunque estuviera
    // rechazado): se vuelve a pedir sin importar la edad.
    else if (!c.netoLeido && o.total > 0) porPedir.push(id);
  }

  // Tope por barrido para no comerse el tiempo: lo que falte lo recoge el
  // siguiente latido (corre cada pocos minutos).
  const nuevas: Record<string, unknown>[] = [];
  const tarifas = new CacheTarifas(cliente, ordenes.values().next().value?.orden.context?.site || "MLM");
  const ahora = Date.now();
  for (const id of porPedir.slice(0, 150)) {
    const o = ordenes.get(id)!;
    try {
      // Una orden puede tener VARIOS pagos (dos tarjetas, o un intento
      // rechazado y el bueno): el neto de la orden es la suma de todos.
      const pagos: PagoMercadoPago[] = [];
      for (const paymentId of o.paymentIds) pagos.push(await leerPagoReal(cliente, paymentId));
      const comisionOrden = o.renglones.reduce((a, r) => a + r.comision, 0);
      const previo = cache.get(id);
      // El control es el depósito CRUDO de la primera liquidación; las
      // filas de antes del ajuste de envío guardaban ese crudo en `neto`.
      const netoControl = previo?.netoLeido ? (previo.netoPago ?? previo.neto) : undefined;
      const contexto = contextoDeOrden(o.orden, ahora);
      const resumen = await resumirOrdenConMeli(cliente, {
        pagos,
        total: o.total,
        comisionOrden,
        netoControl,
        reembolsoIncluidoNetoBase: previo?.reembolsoBase,
        reembolsoBaseConfiable: previo?.reembolsoBaseConfiable,
        contexto,
        renglones: o.renglones.map((r) => ({ sku: r.sku, unidades: r.unidades, importe: r.importe, categoria: r.categoria, listing: r.listing })),
        tarifas,
      });
      if (resumen.neto == null) continue;
      // `neto` es la cifra original de control (con el ajuste de envío). Una
      // relectura posterior se guarda en `neto_actual`: alimenta ventas
      // diarias sin pisar el original que el corte necesita para conciliar
      // devoluciones y ajustes.
      const neto = resumen.netoBase ?? resumen.neto;
      cache.set(id, {
        neto,
        netoActual: resumen.neto,
        actualizadoEn: new Date().toISOString(),
        // Con la comisión a medias (orden de menos de 24 h) la orden se
        // vuelve a pedir en el siguiente barrido hasta que MP la publique.
        cargosLeidos: resumen.cargosCompletos,
        conPagoReal: true,
        netoLeido: true,
        reembolsoBase: resumen.reembolsoIncluidoNetoBase,
        reembolsoBaseConfiable: resumen.reembolsoBaseConfiable,
        netoPago: netoControl ?? resumen.netoPago,
        envioLeido: resumen.envioLeido,
      });
      nuevas.push({
        account_id: accountId,
        order_id: id,
        payment_id: o.paymentIds[0],
        // Todos los pagos de la orden: la revisión de devoluciones los
        // relee uno por uno (un reembolso puede caer en el segundo pago).
        payment_ids: o.paymentIds,
        // Qué pares llevaba (con categoría y tipo de publicación: con eso
        // una devolución recupera el costo exacto y una reventa se
        // reconstruye sin volver a pedir la orden).
        renglones: o.renglones.map((r) => ({
          sku: r.sku,
          unidades: r.unidades,
          importe: Math.round(r.importe * 100) / 100,
          comision: Math.round(r.comision * 100) / 100,
          categoria: r.categoria,
          listing: r.listing,
        })),
        fecha: o.dia,
        total: o.total,
        neto,
        ...(netoControl != null ? { neto_actual: resumen.neto } : {}),
        ...camposLiquidacionMeli(resumen),
        pack_id: contexto.packId,
        shipping_id: contexto.shippingId,
        static_tags: contexto.staticTags ?? [],
        pagado: contexto.pagado ?? null,
        orden_cruda: recortarOrden(o.orden),
        neto_en: new Date().toISOString(),
        cargos_leidos_en: resumen.cargosCompletos ? new Date().toISOString() : null,
        actualizado_en: new Date().toISOString(),
      });
    } catch {
      // Sin drama: se reintenta en el siguiente barrido.
    }
  }
  if (nuevas.length) {
    await db.from("ordenes_neto").upsert(nuevas, { onConflict: "account_id,order_id" });
  }

  // Repartir el neto de cada orden entre sus renglones. Un SKU pendiente no
  // borra el cero/negativo confirmado de otro SKU del mismo día.
  const porClave = new Map<string, number>();
  const clavesIncompletas = new Set<string>();
  for (const [id, o] of ordenes) {
    const c = cache.get(id);
    if (!c || !c.netoLeido) {
      for (const r of o.renglones) clavesIncompletas.add(r.clave);
      continue;
    }
    const importeOrden = o.renglones.reduce((a, r) => a + r.importe, 0);
    if (importeOrden <= 0) continue;
    for (const r of o.renglones) {
      porClave.set(r.clave, (porClave.get(r.clave) ?? 0) + netoVigente(c.neto, c.netoActual) * (r.importe / importeOrden));
    }
  }
  for (const clave of clavesIncompletas) porClave.delete(clave);
  // Cuántas órdenes del día se quedaron SIN pedir por el tope de 150: el
  // registro hacia atrás vuelve a pasar por el día hasta que sean cero.
  return { porClave, pendientes: Math.max(0, porPedir.length - 150) };
}

/** Cambio de stock en Full de un inventario. */
async function procesarStock(
  db: DB,
  accountId: string,
  cliente: MeliClient,
  resource: string,
): Promise<boolean> {
  // El recurso viene como /inventories/CDID70757/stock/fulfillment o similar.
  const m = resource.match(/inventories\/([^/]+)/i);
  const inventoryId = m?.[1];
  if (!inventoryId) return false;

  const { data: sku } = await db
    .from("skus")
    .select("sku")
    .eq("account_id", accountId)
    .eq("inventory_id", inventoryId)
    .maybeSingle();
  if (!sku) return false;

  const { data: cuenta } = await db
    .from("meli_accounts")
    .select("meli_user_id")
    .eq("id", accountId)
    .maybeSingle();
  if (!cuenta) return false;

  const r = await cliente.get<{
    total?: number;
    available_quantity?: number;
    not_available_quantity?: number;
    not_available_detail?: { status?: string; quantity?: number }[];
  }>(`/inventories/${inventoryId}/stock/fulfillment`, { seller_id: cuenta.meli_user_id });

  let enTransferencia = 0;
  let noDisponible = 0;
  for (const d of r.not_available_detail ?? []) {
    const q = d.quantity ?? 0;
    // La misma clasificación que usa la sincronización: si divergen, el
    // webhook y el sync escriben cifras distintas sobre la misma tabla.
    if (esEnTransito(d.status)) enTransferencia += q;
    else noDisponible += q;
  }

  const disponible = r.available_quantity ?? 0;
  const ahora = new Date().toISOString();

  await db.from("stock_full").upsert(
    {
      account_id: accountId,
      sku: sku.sku,
      disponible,
      en_transferencia: enTransferencia,
      no_disponible: noDisponible,
      total: r.total ?? disponible + (r.not_available_quantity ?? 0),
      actualizado_en: ahora,
    },
    { onConflict: "account_id,sku" },
  );

  // La foto del día se actualiza con el último valor conocido: así el cierre
  // del día queda con el nivel real y no con el de la mañana.
  await db.from("stock_snapshots").upsert(
    {
      account_id: accountId,
      sku: sku.sku,
      fecha: aISO(new Date()),
      disponible,
      en_transferencia: enTransferencia,
      origen: "snapshot",
    },
    { onConflict: "account_id,sku,fecha" },
  );

  return true;
}

/** Una publicación cambió: precio, estado, o su SKU. */
export async function procesarItem(
  db: DB,
  accountId: string,
  cliente: MeliClient,
  resource: string,
): Promise<boolean> {
  const itemId = resource.split("/").filter(Boolean).pop();
  if (!itemId) return false;

  // Si MELI no dejó leer la publicación (lote caído, 429 en el user
  // product que trae el SKU, o se acabó el tiempo), NO se da por procesado:
  // se lanza para que el aviso quede pendiente con su error y se reintente
  // en el siguiente latido (hasta 4 intentos). Antes se devolvía `false` y el
  // aviso se marcaba como hecho sin tocar el SKU: así se perdieron códigos
  // Full y renombres (GT361/GT363 el 19-nov, GT377 el 30-nov, GT384 el
  // 2-dic, todos en ráfagas de avisos).
  const diag = nuevoDiagnostico();
  const filas = dedupePorSku(
    await detallarItems(cliente, [itemId], { diag, limiteUserProductsMs: 20_000 }),
  );
  const fallas = falloDeLectura(diag);
  if (fallas) {
    // Antes del upsert y del apagado de renombres: con una lectura a medias
    // se apagaría un SKU vigente que solo no se alcanzó a resolver.
    throw new Error(`No se pudo leer ${itemId} completo en MELI (${fallas}); se reintenta.`);
  }
  if (!filas.length) return false;

  const ahora = new Date().toISOString();
  await db.from("skus").upsert(
    filas.map((f) => {
      const d = desglosarSku(f.sku);
      return {
        account_id: accountId,
        sku: f.sku,
        item_id: f.itemId,
        variation_id: f.variationId,
        inventory_id: f.inventoryId,
        user_product_id: f.userProductId,
        titulo: f.titulo,
        logistica: f.logistica,
        estado: f.estado,
        precio: f.precio,
        modelo: d.modelo,
        color: d.color,
        talla: d.talla,
        activo: true,
        actualizado_en: ahora,
      };
    }),
    { onConflict: "account_id,sku" },
  );

  // Si el SKU de una variante CAMBIÓ, el nombre anterior se apaga aquí
  // mismo. Dejarlo vivo hasta el barrido del día siguiente dejaba dos
  // renglones activos para la misma publicación, y con eso la bodega de
  // TikTok mandaba los pares de un nombre al otro (saldo en −1 el 10-sep).
  const { data: activos } = await db
    .from("skus")
    .select("sku, item_id, variation_id, user_product_id")
    .eq("account_id", accountId)
    .eq("item_id", itemId)
    .eq("activo", true);
  const viejos = renombresDePublicacion((activos ?? []) as any[], filas);
  if (viejos.length) {
    await db
      .from("skus")
      .update({ activo: false, actualizado_en: ahora })
      .eq("account_id", accountId)
      .in("sku", viejos);
  }

  return true;
}

/**
 * Resume lo que impidió leer completa una publicación, o `null` si la lectura
 * salió entera. Una variante que MELI devolvió genuinamente sin SKU no cuenta:
 * eso no se arregla reintentando (lo atiende el proceso de pendientes).
 */
export function falloDeLectura(diag: ReturnType<typeof nuevoDiagnostico>): string | null {
  const partes: string[] = [];
  if (diag.lotesFallidos) partes.push(`${diag.lotesFallidos} lote(s) sin respuesta`);
  if (diag.userProductsFallidos) partes.push(`${diag.userProductsFallidos} user product(s) con error`);
  if (diag.userProductsPendientes) partes.push(`${diag.userProductsPendientes} user product(s) sin tiempo`);
  return partes.length ? partes.join(", ") : null;
}
