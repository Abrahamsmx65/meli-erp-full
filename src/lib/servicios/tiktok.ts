/**
 * TikTok Shop de punta a punta: pedidos, kardex y disponibilidad publicada.
 *
 * Este canal es ENVÍO PROPIO, y eso cambia todo respecto a Full y a FBA. Ahí
 * el marketplace guarda el stock y lo descuenta él; el ERP solo lee. Aquí el
 * almacén es nuestro, así que el ERP es el que LLEVA la cuenta y el que se la
 * dicta a TikTok. El ciclo completo, en una vuelta:
 *
 *   1. se bajan los pedidos que se movieron desde la última corrida;
 *   2. los que ya se enviaron generan su SALIDA en el kardex (una sola vez);
 *   3. los pagados sin enviar quedan APARTADOS (no bajan el saldo todavía);
 *   4. se recalcula el disponible = saldo - apartado;
 *   5. se le ESCRIBE ese disponible a TikTok, solo para lo que cambió.
 *
 * El paso 5 es el que hace que esto sirva: sin él el kardex sería un cuaderno
 * bonito y las publicaciones seguirían vendiendo pares que ya no existen.
 */
import { tienePlazos } from "../tiktok/plazos";
import { adquirirCandado, liberarCandado, porTandas, traerRpcTodoOLanzar, traerTodo, type DB } from "../datos/repos";
import { configuracionIndusther, sincronizarInventarioIndusther } from "./industher";
import { estanteDeSku, leerEstanteTikTok, sincronizarSaldoDesdeBodega, type ResultadoBodegaTikTok } from "./tiktok-bodega";
import { empujarSalidasAl3pl, registrarSalidasDeCorte } from "./tiktok-3pl";
import { leerAfiliados, type ResultadoAfiliados } from "./tiktok-afiliados";
import { leerFuentesDeVenta, type ResultadoFuentes } from "./tiktok-fuentes";
import { leerLives, type ResultadoLives } from "./tiktok-lives";
import { leerEstadosDeCuenta } from "./tiktok-estados";
import { agregarVentasDiarias, deDesglose } from "../tiktok/ventas";
import { agruparPorPedido, estadoDePago, interpretarTransacciones, listaDeTransacciones } from "../tiktok/liquidacion";
import { indexarCatalogo } from "../etiquetas/resolver";
import { amarrarSkuTikTok } from "../tiktok/amarre";
import { amarreDeExterno } from "../tiktok/externos";
import { limpiarCacheExternos, productosExternos } from "./tiktok-externos";
import {
  bodegas,
  catalogoConEstado,
  desactivarActividad,
  enviarPaquete,
  etiquetaDePaquete,
  horariosDeRecoleccion,
  transaccionesDePedido,
  transaccionesSinLiquidar,
  VERSION_TRANSACCIONES_VIEJA,
  paquetesDePedido,
  pedidosActualizados,
  pedidosPorId,
  publicarStock,
  tiendasAutorizadas,
  type DiagnosticoPedidos,
  type OpcionesEnvio,
  type PaginaSinLiquidar,
  type PedidoTikTok,
} from "../tiktok/api";
import {
  Cliente,
  configuracionTikTok,
  ErrorTikTok,
  tiendaTikTok,
  type CredencialesApp,
} from "../tiktok/client";
import { disponibleConEstante } from "../tiktok/bodega";
import {
  avisosDeRechazos,
  disponibleParaCompradores,
  escriturasContraTikTok,
  frenarSubidasSinCausa,
  productosEnCerosRechazados,
  resumirRechazos,
  sePuedeEscribir,
  type RechazoTikTok,
  movimientosPendientes,
  type RenglonPedido,
  type TipoMovimiento,
} from "../tiktok/kardex";

/**
 * Cuánto hacia atrás mira la primera sincronización de una tienda recién
 * conectada. Después de esa, se arranca desde donde quedó el cursor.
 */
const DIAS_PRIMERA_CORRIDA = 90;

/** Un traslape sobre el cursor, para no perder un pedido que se movió justo
 *  mientras corría la sincronización anterior. Repetirlo no cuesta: el
 *  kardex es idempotente por referencia. */
const TRASLAPE_MS = 10 * 60_000;

export interface MovimientoManual {
  sku: string;
  tipo: TipoMovimiento;
  cantidad: number;
  motivo?: string | null;
  referencia?: string | null;
  nota?: string | null;
  fecha?: string;
}

// ---------------------------------------------------------------------------
// El kardex, contra la base
// ---------------------------------------------------------------------------

/**
 * Registra movimientos y deja el saldo al día.
 *
 * El `onConflict ... ignoreDuplicates` junto con el índice único de la
 * migración es lo que impide el doble descuento: si dos corridas se enciman
 * y las dos ven el mismo pedido enviado, la segunda no inserta nada.
 */
export async function registrarMovimientos(
  db: DB,
  accountId: string,
  movs: MovimientoManual[],
  creadoPor?: string | null,
): Promise<{ registrados: number; skus: string[] }> {
  const filas = movs
    .filter((m) => m.sku && Number.isFinite(m.cantidad) && m.cantidad >= 0)
    .map((m) => ({
      account_id: accountId,
      sku: m.sku,
      tipo: m.tipo,
      cantidad: Math.round(m.cantidad),
      motivo: m.motivo ?? null,
      referencia: m.referencia ?? null,
      nota: m.nota ?? null,
      fecha: m.fecha ?? new Date().toISOString(),
      creado_por: creadoPor ?? null,
    }));

  if (!filas.length) return { registrados: 0, skus: [] };

  const { error } = await db
    .from("tiktok_movimientos")
    .upsert(filas, {
      onConflict: "account_id,tipo,referencia,sku",
      ignoreDuplicates: true,
    });
  if (error) throw new Error(`No se pudo registrar el movimiento: ${error.message}`);

  const skus = [...new Set(filas.map((f) => f.sku))];
  await recalcularSaldos(db, accountId, skus);
  return { registrados: filas.length, skus };
}

/**
 * Vuelve a sumar el kardex y deja `tiktok_inventario` al día.
 *
 * Se recalcula desde los movimientos en vez de ir sumando sobre el saldo
 * guardado a propósito: así un movimiento capturado con fecha vieja, o un
 * ajuste de conteo, acomodan el saldo solos, y nunca hay dos verdades.
 */
export async function recalcularSaldos(
  db: DB,
  accountId: string,
  soloEstosSkus?: string[],
): Promise<Map<string, number>> {
  // Las sumas se hacen en la base (migración 0161): bajar el kardex y los
  // renglones de pedido completos en cada aviso fue el 15-nov-2026 la mayor
  // parte de los 570 GB de salida de Supabase.
  const p_skus = soloEstosSkus?.length ? soloEstosSkus : null;
  const [filasSaldo, filasApartado] = await Promise.all([
    traerRpcTodoOLanzar<{ sku: string; saldo: number }>(db, "tiktok_saldos_kardex", { p_account: accountId, p_skus }),
    traerRpcTodoOLanzar<{ sku: string; apartado: number }>(db, "tiktok_apartados_por_sku", { p_account: accountId, p_skus }),
  ]);
  const saldos = new Map<string, number>(filasSaldo.map((f) => [f.sku, Number(f.saldo) || 0]));
  const apartados = new Map<string, number>(filasApartado.map((f) => [f.sku, Number(f.apartado) || 0]));

  // Un SKU con apartado pero sin movimientos también tiene que aparecer: es
  // justo el caso de "se vendió algo que no está capturado", y esconderlo
  // dejaría la falla invisible.
  const todos = new Set<string>([...saldos.keys()]);
  for (const sku of apartados.keys()) {
    if (!soloEstosSkus?.length || soloEstosSkus.includes(sku)) todos.add(sku);
  }

  const filas = [...todos].map((sku) => ({
    account_id: accountId,
    sku,
    saldo: saldos.get(sku) ?? 0,
    apartado: apartados.get(sku) ?? 0,
    actualizado_en: new Date().toISOString(),
  }));

  if (filas.length) {
    // `publicado` no va en el upsert: lo escribe solo quien publica de
    // verdad, para que un recálculo no finja que TikTok ya se enteró.
    const { error } = await db
      .from("tiktok_inventario")
      .upsert(filas, { onConflict: "account_id,sku" });
    if (error) throw new Error(`No se pudo guardar el saldo: ${error.message}`);
  }

  return saldos;
}

// ---------------------------------------------------------------------------
// Sincronización con TikTok
// ---------------------------------------------------------------------------

export interface ResultadoSync {
  conectado: boolean;
  /** la foto de la bodega TikTok en Industher, si el API ya la reporta */
  bodega: ResultadoBodegaTikTok | null;
  pedidos: number;
  salidas: number;
  devoluciones: number;
  skusCatalogo: number;
  /** variantes que TikTok ya no trae en el catálogo y dejaron de estar vigentes en esta corrida */
  skusDadosDeBaja: number;
  sinAmarre: number;
  publicados: number;
  fallosPublicacion: number;
  avisos: string[];
}

const VACIO: ResultadoSync = {
  conectado: false,
  bodega: null,
  pedidos: 0,
  salidas: 0,
  devoluciones: 0,
  skusCatalogo: 0,
  skusDadosDeBaja: 0,
  sinAmarre: 0,
  publicados: 0,
  fallosPublicacion: 0,
  avisos: [],
};

/** Abre un cliente listo para hablar con TikTok, o null si no hay tienda. */
export async function clienteDeCuenta(
  admin: any,
  accountId: string,
  limiteMs = 280_000,
): Promise<Cliente | null> {
  const app = configuracionTikTok();
  if (!app) return null;

  const tienda = await tiendaTikTok(admin, accountId);
  if (!tienda) return null;

  return new Cliente(app, tienda, Date.now() + limiteMs, async (t) => {
    await admin
      .from("tiktok_tokens")
      .update({
        access_token: t.access_token,
        refresh_token: t.refresh_token,
        expira_en: new Date(t.access_token_expire_in * 1000).toISOString(),
        refresh_expira_en: new Date(t.refresh_token_expire_in * 1000).toISOString(),
        actualizado_en: new Date().toISOString(),
      })
      .eq("account_id", accountId);
  });
}

/**
 * Una vuelta completa. Cada paso guarda lo suyo antes de pasar al siguiente:
 * si el API se cae a la mitad, lo ya bajado no se pierde y la próxima corrida
 * retoma desde el cursor.
 */
/**
 * El amarre TikTok -> ERP de una cuenta: catálogo real de MELI más los
 * amarres a mano. Se arma una vez por corrida y sirve a todo.
 */
export async function amarradorDeCuenta(admin: any, accountId: string) {
  const [skusErp, mapeoRaw, catalogoRaw] = await Promise.all([
    traerTodo<any>(admin, "skus", "sku", (q) => q.eq("account_id", accountId).eq("activo", true)),
    traerTodo<any>(admin, "tiktok_mapeo_sku", "sku_tiktok, sku_interno", (q) =>
      q.eq("account_id", accountId),
    ),
    // Lo ya amarrado en el catálogo de TikTok es memoria: el nombre del
    // kardex de un SKU no cambia porque MELI escriba hoy la variante distinto.
    traerTodo<any>(admin, "tiktok_skus", "seller_sku, sku_interno", (q) =>
      q.eq("account_id", accountId).not("sku_interno", "is", null),
    ),
  ]);
  const indice = indexarCatalogo(skusErp ?? []);
  const manual = new Map(
    (mapeoRaw ?? []).map((m: any) => [String(m.sku_tiktok).toUpperCase(), m.sku_interno]),
  );
  const memoria = new Map<string, string>();
  for (const c of catalogoRaw ?? []) {
    const llave = String(c.seller_sku ?? "").trim().toUpperCase();
    if (llave && c.sku_interno && !memoria.has(llave)) memoria.set(llave, String(c.sku_interno));
  }
  return (sellerSku: string | null) => amarrarSkuTikTok(sellerSku, indice, manual, memoria);
}

/**
 * Guarda pedidos y renglones, y lleva al kardex lo que ya salió. Es el mismo
 * camino para la corrida completa, para un aviso del webhook y para la
 * confirmación de envío desde el ERP: un solo lugar donde un pedido se
 * vuelve movimiento.
 */
async function procesarPedidos(
  admin: any,
  accountId: string,
  pedidos: PedidoTikTok[],
  amarrar: (s: string | null) => { skuInterno: string | null },
): Promise<{ salidas: number; devoluciones: number; sinAmarre: number }> {
  if (!pedidos.length) return { salidas: 0, devoluciones: 0, sinAmarre: 0 };

  // Los PLAZOS solo se escriben cuando TikTok los trae: una lectura que
  // venga sin ellos (un pedido recién creado, una respuesta corta) no borra
  // el plazo que ya se tenía. Por eso van en dos upserts.
  const filaDe = (p: PedidoTikTok) => ({
    account_id: accountId,
    order_id: p.orderId,
    estado: p.estado,
    fecha_creacion: p.creadoEn,
    fecha_actualizacion: p.actualizadoEn,
    fecha_envio: p.enviadoEn,
    total: p.total,
    moneda: p.moneda,
    paqueteria: p.paqueteria,
    guia: p.guia,
    shipping_type: p.shippingType,
    paquetes: p.paquetes,
    es_muestra: p.esMuestra,
    detalle: { destinatario: p.destinatario },
    sincronizado_en: new Date().toISOString(),
  });
  const conPlazos = pedidos.filter((p) => tienePlazos(p.plazos));
  const sinPlazos = pedidos.filter((p) => !tienePlazos(p.plazos));
  if (conPlazos.length) {
    await admin.from("tiktok_ordenes").upsert(
      conPlazos.map((p) => ({ ...filaDe(p), vence_confirmar_en: p.venceConfirmarEn, plazos: p.plazos })),
      { onConflict: "account_id,order_id" },
    );
  }
  if (sinPlazos.length) {
    await admin.from("tiktok_ordenes").upsert(sinPlazos.map(filaDe), { onConflict: "account_id,order_id" });
  }

  const renglones: RenglonPedido[] = [];
  const filasItems: any[] = [];
  let sinAmarre = 0;

  for (const p of pedidos) {
    for (const r of p.renglones) {
      const a = amarrar(r.sellerSku);
      if (!a.skuInterno) sinAmarre++;
      filasItems.push({
        account_id: accountId,
        line_item_id: r.lineItemId,
        order_id: p.orderId,
        sku_id: r.skuId,
        seller_sku: r.sellerSku,
        sku_interno: a.skuInterno,
        titulo: r.titulo,
        cantidad: r.cantidad,
        precio: r.precio,
        estado: r.estado,
        // El LIVE del que salió el renglón ("" = de ninguno) solo se escribe
        // cuando TikTok lo manda: una lectura sin el campo no borra el leído.
        ...(r.roomId != null ? { room_id: r.roomId } : {}),
      });
      renglones.push({
        orderId: p.orderId,
        skuInterno: a.skuInterno,
        cantidad: r.cantidad,
        estado: r.estado,
        fecha: p.enviadoEn ?? p.actualizadoEn ?? p.creadoEn,
      });
    }
  }

  // PostgREST exige las mismas llaves en todas las filas de un upsert.
  await guardarEnLotes(admin, "tiktok_orden_items", filasItems.filter((f) => "room_id" in f), "account_id,line_item_id");
  await guardarEnLotes(admin, "tiktok_orden_items", filasItems.filter((f) => !("room_id" in f)), "account_id,line_item_id");

  const ordenIds = [...new Set(pedidos.map((p) => p.orderId))];
  const yaRegistrados = await referenciasRegistradas(admin, accountId, ordenIds);
  const { movimientos } = movimientosPendientes(renglones, yaRegistrados);

  if (movimientos.length) {
    await registrarMovimientos(
      admin,
      accountId,
      movimientos.map((m) => ({
        sku: m.sku,
        tipo: m.tipo,
        cantidad: m.cantidad,
        motivo: m.motivo,
        referencia: m.referencia,
        fecha: m.fecha,
      })),
    );
  }

  return {
    salidas: movimientos.filter((m) => m.tipo === "salida").length,
    devoluciones: movimientos.filter((m) => m.tipo === "devolucion").length,
    sinAmarre,
  };
}

/** El recurso del candado: una sola sincronización de TikTok por cuenta a la vez. */
const CANDADO_TIKTOK = "tiktok-sync";

/**
 * Corre una tarea con el candado de TikTok. Cron, webhook, botón y corte
 * pueden coincidir; el kardex aguanta (es idempotente), pero dos corridas
 * encimadas duplican llamadas a TikTok y pueden cruzar escrituras. Con
 * `esperarMs` la tarea espera un rato a que el candado se libere (el corte
 * y el webhook lo necesitan); sin él, se rinde de inmediato (el cron: la
 * siguiente corrida lo recoge).
 */
async function conCandadoTikTok<T>(
  admin: any,
  accountId: string,
  ttlSegundos: number,
  esperarMs: number,
  tarea: () => Promise<T>,
): Promise<T | null> {
  const limite = Date.now() + esperarMs;
  let token = await adquirirCandado(admin, accountId, CANDADO_TIKTOK, ttlSegundos);
  while (!token && Date.now() < limite) {
    await new Promise((r) => setTimeout(r, 2_000));
    token = await adquirirCandado(admin, accountId, CANDADO_TIKTOK, ttlSegundos);
  }
  if (!token) return null;
  try {
    return await tarea();
  } finally {
    await liberarCandado(admin, accountId, CANDADO_TIKTOK, token).catch(() => false);
  }
}

/**
 * La ventana de pedidos que se MOVIERON desde el cursor (con traslape). Es
 * la misma lectura para la corrida completa y para el camino del aviso: en
 * los dos casos, antes de escribirle a TikTok hay que tener TODOS los
 * pedidos recientes, no solo el que avisó; si no, el apartado va corto y
 * el número que se publica es más alto que el real.
 */
/** Cuántos pendientes sin plazo se releen por corrida (TikTok contesta ~1 s por 50: ~20 s). */
const RELEER_SIN_PLAZO_POR_CORRIDA = 1000;

/**
 * Desde cuándo TikTok manda `line_items[].room_id` (el LIVE del que salió el
 * renglón) en LATAM: aviso de la plataforma del 22-oct-2026. Lo anterior no
 * se relee: TikTok no lo tiene para esos pedidos.
 */
export const ROOM_ID_DESDE = "2026-10-22";
/** Pedidos por corrida a los que se les lee el `room_id` (50 por llamada a TikTok). */
const RELEER_SIN_ROOM_POR_CORRIDA = 1500;

/**
 * Lee el LIVE (`room_id`) de los renglones que aún no lo tienen: los pedidos
 * desde `ROOM_ID_DESDE` sin cancelar, los más nuevos primero (la comisión de
 * hosts mira las últimas semanas). Solo escribe `room_id` por renglón, sin
 * volver a procesar el pedido (sin kardex, sin estado, sin fecha de sync):
 * así releer no mueve nada más. Un renglón que TikTok devuelva sin el campo
 * se queda null y se vuelve a pedir en la siguiente corrida.
 */
async function releerRoomIdDeLives(admin: any, accountId: string, cliente: Cliente): Promise<{ releidos: number; conLive: number }> {
  const { data, error } = await admin.rpc("tiktok_pedidos_sin_room_id", {
    p_account: accountId,
    p_desde: `${ROOM_ID_DESDE}T00:00:00Z`,
    p_limite: RELEER_SIN_ROOM_POR_CORRIDA,
  });
  if (error) throw new Error(error.message);
  const ids = ((data ?? []) as any[]).map((r) => String(typeof r === "string" ? r : r.tiktok_pedidos_sin_room_id ?? r.order_id ?? r));
  if (!ids.length) return { releidos: 0, conLive: 0 };
  const pedidos = await pedidosPorId(cliente, ids);
  const filas: any[] = [];
  let conLive = 0;
  for (const p of pedidos) {
    for (const r of p.renglones) {
      if (r.roomId == null) continue;
      if (r.roomId) conLive++;
      filas.push({ account_id: accountId, line_item_id: r.lineItemId, order_id: p.orderId, room_id: r.roomId });
    }
  }
  await guardarEnLotes(admin, "tiktok_orden_items", filas, "account_id,line_item_id");
  return { releidos: pedidos.length, conLive };
}

/**
 * Vuelve a leer en TikTok los pedidos SIN corte que todavía no tienen su
 * plazo de confirmación (`vence_confirmar_en`): los de antes de que se
 * guardara el dato. Solo pedidos por despachar; un pedido que TikTok trae
 * sin plazo se queda sin él y se vuelve a intentar en la siguiente corrida
 * (son pocos y la lectura es barata).
 */
async function releerPendientesSinPlazo(
  admin: any,
  accountId: string,
  cliente: Cliente,
  amarrar: (s: string | null) => { skuInterno: string | null },
): Promise<{ releidos: number; conPlazo: number; avisos: string[] }> {
  const { data, error } = await admin
    .from("tiktok_ordenes")
    .select("order_id")
    .eq("account_id", accountId)
    .is("corte_id", null)
    .is("vence_confirmar_en", null)
    .in("estado", ["AWAITING_SHIPMENT", "PARTIALLY_SHIPPING", "AWAITING_COLLECTION"])
    // El que lleva más tiempo sin releerse primero: así se recorren todos
    // y uno al que TikTok aún no le pone plazo no se vuelve a pedir cada
    // corrida mientras haya otros sin leer.
    .order("sincronizado_en", { ascending: true, nullsFirst: true })
    .limit(RELEER_SIN_PLAZO_POR_CORRIDA);
  if (error) throw new Error(error.message);
  const ids = (data ?? []).map((r: any) => String(r.order_id));
  if (!ids.length) return { releidos: 0, conPlazo: 0, avisos: [] };
  const pedidos = await pedidosPorId(cliente, ids);
  await procesarPedidos(admin, accountId, pedidos, amarrar);
  const conPlazo = pedidos.filter((p) => p.venceConfirmarEn).length;
  const avisos: string[] = [];
  if (pedidos.length && !conPlazo) avisos.push(`Plazos: TikTok no trajo plazo de confirmación en ${pedidos.length} pedidos releídos.`);
  return { releidos: pedidos.length, conPlazo, avisos };
}

async function leerVentanaDePedidos(
  admin: any,
  accountId: string,
  cliente: Cliente,
): Promise<{ pedidos: PedidoTikTok[]; desdeMs: number; hastaMs: number; diag: DiagnosticoPedidos; error: string | null }> {
  const { data: estado } = await admin
    .from("tiktok_sync_estado")
    .select("cursor_ts")
    .eq("account_id", accountId)
    .eq("tarea", "pedidos")
    .maybeSingle();

  // Mientras la tabla de pedidos siga vacía se mira la ventana completa
  // aunque ya haya cursor: una primera corrida que no trajo nada (permisos a
  // medias, ventana corta) no debe dejar el cursor adelante para siempre.
  const { count: yaGuardados } = await admin
    .from("tiktok_ordenes")
    .select("order_id", { count: "exact", head: true })
    .eq("account_id", accountId);

  const desdeMs =
    estado?.cursor_ts && (yaGuardados ?? 0) > 0
      ? Date.parse(estado.cursor_ts) - TRASLAPE_MS
      : Date.now() - DIAS_PRIMERA_CORRIDA * 86_400_000;
  const hastaMs = Date.now();

  const diag: DiagnosticoPedidos = { totalCount: null, paginas: 0, llaves: [] };
  let pedidos: PedidoTikTok[] = [];
  let error: string | null = null;
  try {
    pedidos = await pedidosActualizados(cliente, Math.floor(desdeMs / 1000), Math.floor(hastaMs / 1000), 40, diag);
  } catch (err) {
    error = (err as Error).message;
  }
  return { pedidos, desdeMs, hastaMs, diag, error };
}

/** El cursor solo avanza cuando la ventana se leyó completa: si falló, se repite. */
async function avanzarCursorDePedidos(admin: any, accountId: string, hastaMs: number, pedidos: number): Promise<void> {
  await admin.from("tiktok_sync_estado").upsert(
    {
      account_id: accountId,
      tarea: "pedidos",
      cursor_ts: new Date(hastaMs).toISOString(),
      datos: { pedidos },
      actualizado_en: new Date().toISOString(),
    },
    { onConflict: "account_id,tarea" },
  );
}

export interface ResultadoPedidosPorId {
  pedidos: number;
  salidas: number;
  devoluciones: number;
  publicados: number;
  avisos: string[];
  /** true si no se pudo correr porque otra sincronización tenía el candado */
  ocupado?: boolean;
}

/**
 * Pedidos concretos, de inmediato: lo que dispara un aviso de TikTok o una
 * confirmación de envío. Jala, mueve el kardex y republica. No toca el
 * catálogo ni Industher: eso lo hace la corrida completa.
 */
export async function sincronizarPedidosPorId(
  admin: any,
  accountId: string,
  ids: string[],
  opciones: { avisosEnProceso?: number[] } = {},
): Promise<ResultadoPedidosPorId> {
  const r = await conCandadoTikTok(admin, accountId, 120, 30_000, () =>
    sincronizarPedidosPorIdSinCandado(admin, accountId, ids, opciones),
  );
  return r ?? { pedidos: 0, salidas: 0, devoluciones: 0, publicados: 0, avisos: ["Otra sincronización de TikTok está en curso; se reintenta."], ocupado: true };
}

async function sincronizarPedidosPorIdSinCandado(
  admin: any,
  accountId: string,
  ids: string[],
  opciones: { avisosEnProceso?: number[] } = {},
): Promise<ResultadoPedidosPorId> {
  const cliente = await clienteDeCuenta(admin, accountId, 60_000);
  if (!cliente || !cliente.tienda.shopCipher) {
    return { pedidos: 0, salidas: 0, devoluciones: 0, publicados: 0, avisos: ["TikTok Shop no está conectado."] };
  }
  const avisos: string[] = [];
  const amarrar = await amarradorDeCuenta(admin, accountId);

  // Los pedidos que avisaron, MÁS todos los que se movieron desde el
  // cursor: así el apartado queda completo antes de escribirle a TikTok,
  // aunque un aviso venga atrasado o se haya perdido.
  const porId = new Map<string, PedidoTikTok>();
  try {
    for (const p of await pedidosPorId(cliente, [...new Set(ids)])) porId.set(p.orderId, p);
  } catch (err) {
    avisos.push(`Pedidos: ${(err as Error).message}`);
  }
  const ventana = await leerVentanaDePedidos(admin, accountId, cliente);
  for (const p of ventana.pedidos) porId.set(p.orderId, p);
  if (ventana.error) avisos.push(`Ventana de pedidos: ${ventana.error}`);
  const pedidos = [...porId.values()];

  const r = await procesarPedidos(admin, accountId, pedidos, amarrar);
  await recalcularSaldos(admin, accountId);
  if (!ventana.error) await avanzarCursorDePedidos(admin, accountId, ventana.hastaMs, ventana.pedidos.length);
  if (pedidos.length) await reconstruirVentasDiarias(admin, accountId, { desdeDia: diaMxAtras(DIAS_VENTAS_RECIENTES) }).catch(() => undefined);
  const pub = await publicarDisponibilidad(admin, accountId, cliente, {
    pedidosCompletos: !ventana.error,
    avisosEnProceso: opciones.avisosEnProceso,
  });
  avisos.push(...pub.avisos);

  return { pedidos: pedidos.length, salidas: r.salidas, devoluciones: r.devoluciones, publicados: pub.publicados, avisos };
}

export async function sincronizarTikTok(
  admin: any,
  accountId: string,
  opciones: { limiteMs?: number; soloPedidos?: boolean } = {},
): Promise<ResultadoSync> {
  // Todos esperan el candado un rato. La corrida completa (cron cada 15
  // min) se rendía al instante si un aviso de pedido lo tenía tomado ese
  // segundo, y así se perdían corridas enteras: el 21-sep-2026 faltaron
  // las de 20:00, 20:30, 20:45, 21:00 y 22:00, y la bodega de Industher
  // tardó media hora en verse en Almacén TikTok. Un minuto de espera cabe
  // de sobra en el rato de Vercel.
  const r = await conCandadoTikTok(admin, accountId, 290, opciones.soloPedidos ? 30_000 : 60_000, () =>
    sincronizarTikTokSinCandado(admin, accountId, opciones),
  );
  return r ?? { ...VACIO, conectado: true, avisos: ["Otra sincronización de TikTok está en curso."] };
}

async function sincronizarTikTokSinCandado(
  admin: any,
  accountId: string,
  opciones: { limiteMs?: number; soloPedidos?: boolean } = {},
): Promise<ResultadoSync> {
  let cliente = await clienteDeCuenta(admin, accountId, opciones.limiteMs);
  if (!cliente) return { ...VACIO, avisos: ["TikTok Shop no está conectado."] };

  const avisos: string[] = [];
  const inicio = new Date().toISOString();

  // Si la conexión quedó a medias (sin cipher o sin bodega), se intenta
  // completar aquí con el token guardado. Sin cipher no vale la pena seguir:
  // todas las rutas de tienda contestarían 106013.
  if (!cliente.tienda.shopCipher || !cliente.tienda.warehouseId) {
    const r = await resolverTienda(admin, accountId);
    avisos.push(...r.avisos);
    cliente = (await clienteDeCuenta(admin, accountId, opciones.limiteMs)) ?? cliente;
    if (!cliente.tienda.shopCipher) {
      await admin.from("tiktok_sync_log").insert({
        account_id: accountId,
        tarea: "sincronizar",
        inicio,
        fin: new Date().toISOString(),
        estado: "sin tienda",
        detalle: { avisos },
      });
      return { ...VACIO, conectado: true, avisos };
    }
  }

  const amarrar = await amarradorDeCuenta(admin, accountId);

  // ---- 0. El saldo físico, desde la bodega TikTok de Industher ---------
  // Primero se refresca la foto del 3PL (si su API está configurado) y
  // luego se lleva al kardex. Si Industher falla, la foto anterior sigue
  // sirviendo: se avisa y lo demás continúa.
  let bodega: ResultadoBodegaTikTok | null = null;
  if (!opciones.soloPedidos && configuracionIndusther()) {
    try {
      await sincronizarInventarioIndusther(admin, accountId);
    } catch (err) {
      avisos.push(`Industher: ${(err as Error).message}`);
    }
  }
  if (!opciones.soloPedidos) try {
    bodega = await sincronizarSaldoDesdeBodega(admin, accountId);
    if (bodega.detenidas.length) {
      avisos.push(
        `${bodega.detenidas.length} SKU ${bodega.detenidas.length === 1 ? "se quedó" : "se quedaron"} sin disponibles en la bodega TikTok con pares vendidos sin despachar; ` +
          `NO se dieron de baja, confírmalo con un conteo o que Industher los regrese: ` +
          bodega.detenidas
            .slice(0, 8)
            .map((d) => `${d.sku} (${d.pares} pares, ${d.apartados} apartados en pedidos${d.apartadasBodega ? `, ${d.apartadasBodega} apartados por Industher` : ""})`)
            .join(", ") +
          (bodega.detenidas.length > 8 ? "…" : ""),
      );
    }
    if (!bodega.almacen) {
      avisos.push("Industher todavía no reporta una bodega llamada TikTok.");
      bodega = null;
    }
  } catch (err) {
    avisos.push(`Bodega TikTok: ${(err as Error).message}`);
  }

  // ---- 1. Catálogo de TikTok -------------------------------------------
  let skusCatalogo = 0;
  let skusDadosDeBaja = 0;
  if (!opciones.soloPedidos) try {
    const { skus: lista, completo } = await catalogoConEstado(cliente);
    skusCatalogo = lista.length;
    if (lista.length) {
      // Las publicaciones de un vendedor externo (David): lo que no amarra
      // con nada toma su seller_sku como nombre del kardex (`amarreDeExterno`).
      const externos = await productosExternos(admin, accountId);
      const filas = lista.map((s) => {
        const a = amarreDeExterno(s.sellerSku, amarrar(s.sellerSku), externos.has(String(s.productId)));
        return {
          account_id: accountId,
          sku_id: s.skuId,
          product_id: s.productId,
          seller_sku: s.sellerSku,
          titulo: s.titulo,
          talla: s.talla,
          precio: s.precio,
          estado: s.estado,
          sku_interno: a.skuInterno,
          origen_amarre: a.origen,
          // Lo que TikTok DICE tener. Contra esto se reconcilia.
          cantidad_tiktok: s.disponibleEnTikTok,
          activo: true,
          actualizado_en: new Date().toISOString(),
        };
      });
      await guardarEnLotes(admin, "tiktok_skus", filas, "account_id,sku_id");
      if (externos.size) limpiarCacheExternos(accountId);
      // Lo que TikTok YA NO TRAE deja de estar vigente: una variante borrada
      // (el GT125 perdió 20 el 15-oct-2026 por una edición parcial) seguía
      // `activo` para siempre, se le intentaba publicar inventario en cada
      // corrida y Publicar productos la creía todavía en TikTok. Solo con
      // el catálogo leído ENTERO: una lectura corta no da de baja a nadie.
      if (completo) {
        const vigentes = new Set(lista.map((s) => s.skuId));
        const activos = await traerTodo<{ sku_id: string }>(admin, "tiktok_skus", "sku_id", (q) =>
          q.eq("account_id", accountId).eq("activo", true),
        );
        const desaparecidos = (activos ?? []).map((r) => String(r.sku_id)).filter((id) => !vigentes.has(id));
        if (desaparecidos.length) {
          await porTandas(desaparecidos, 200, async (tanda) => {
            const { error } = await admin
              .from("tiktok_skus")
              .update({ activo: false, actualizado_en: new Date().toISOString() })
              .eq("account_id", accountId)
              .in("sku_id", tanda);
            if (error) throw new Error(error.message);
            return [];
          });
          skusDadosDeBaja = desaparecidos.length;
        }
      }
    }
  } catch (err) {
    avisos.push(`Catálogo: ${(err as Error).message}`);
  }

  // ---- 1b. Renglones que se quedaron sin amarre --------------------------
  // Un SKU que no se pudo amarrar cuando llegó el pedido (un modelo que
  // MELI no tiene, un amarre a mano que se capturó después) se vuelve a
  // intentar aquí; si ahora sí, el pedido se reprocesa para que su salida
  // entre al kardex y, si ya está en un corte, se le mande al 3PL.
  let reamarrados = 0;
  if (!opciones.soloPedidos) try {
    reamarrados = await reamarrarPendientes(admin, accountId, cliente, amarrar);
  } catch (err) {
    avisos.push(`Re-amarre: ${(err as Error).message}`);
  }

  // ---- 2. Pedidos que se movieron ---------------------------------------
  const ventana = await leerVentanaDePedidos(admin, accountId, cliente);
  const { pedidos, desdeMs, hastaMs, diag } = ventana;
  if (ventana.error) avisos.push(`Pedidos: ${ventana.error}`);

  const procesado = await procesarPedidos(admin, accountId, pedidos, amarrar);
  const { salidas, devoluciones, sinAmarre } = procesado;

  // ---- 2b. Pendientes sin PLAZO leído ----------------------------------
  // Los pedidos de antes del 2-dic-2026 (y cualquiera que entró sin el
  // dato) se releen por id, de los más viejos primero, hasta que todos los
  // pendientes de corte traigan su plazo de confirmación.
  if (!opciones.soloPedidos) try {
    const releidos = await releerPendientesSinPlazo(admin, accountId, cliente, amarrar);
    if (releidos.avisos.length) avisos.push(...releidos.avisos);
  } catch (err) {
    avisos.push(`Plazos: ${(err as Error).message}`);
  }

  // ---- 2c. El LIVE de cada renglón (`room_id`) de los pedidos de antes ---
  // Los pedidos guardados antes de leer el campo se releen por id, los más
  // nuevos primero, hasta que todos desde ROOM_ID_DESDE lo traigan.
  if (!opciones.soloPedidos) try {
    const r = await releerRoomIdDeLives(admin, accountId, cliente);
    if (r.releidos) avisos.push(`LIVE de los pedidos: se leyó el room_id de ${r.releidos} pedidos (${r.conLive} renglones salieron de un live).`);
  } catch (err) {
    avisos.push(`LIVE de los pedidos: ${(err as Error).message}`);
  }

  // Las ventas por día se rehacen en CADA corrida, traiga o no pedidos: si
  // solo se rehicieran con pedidos nuevos, una corrección (como la del día
  // en hora de México) esperaría hasta la siguiente venta para verse.
  try {
    await reconstruirVentasDiarias(
      admin,
      accountId,
      !opciones.soloPedidos && tocaVentasCompletas() ? {} : { desdeDia: diaMxAtras(DIAS_VENTAS_RECIENTES) },
    );
  } catch (err) {
    avisos.push(`Ventas por día: ${(err as Error).message}`);
  }

  // (Lo que TikTok va a pagar por cada pedido vive en SU propio cron,
  // `sincronizarPagosTikTok`: el dinero no comparte tiempo ni candado con
  // el inventario ni con el despacho; decisión del dueño, 28-sep-2026.)

  // El saldo se recalcula siempre, aunque no haya habido pedidos: los
  // apartados cambian con cada cancelación, y el disponible con ellos.
  await recalcularSaldos(admin, accountId);

  // El cursor solo avanza si la ventana se leyó bien: si TikTok falló, la
  // siguiente corrida vuelve a pedir el mismo tramo y no se pierde nada.
  if (!ventana.error) await avanzarCursorDePedidos(admin, accountId, hastaMs, pedidos.length);

  // ---- 4. Escribirle la disponibilidad a TikTok -------------------------
  // Con la ventana bien leída se tienen todos los pedidos: las subidas van con causa.
  const pub = await publicarDisponibilidad(admin, accountId, cliente, { pedidosCompletos: !ventana.error });
  avisos.push(...pub.avisos);

  await admin.from("tiktok_sync_log").insert({
    account_id: accountId,
    tarea: "sincronizar",
    inicio,
    fin: new Date().toISOString(),
    estado: avisos.length ? "con avisos" : "ok",
    detalle: {
      pedidos: pedidos.length,
      salidas,
      devoluciones,
      publicados: pub.publicados,
      rechazos: pub.rechazos ?? [],
      sinEscribir: pub.sinEscribir ?? [],
      skusCatalogo,
      skusDadosDeBaja,
      sinAmarre,
      reamarrados,
      bodega,
      ventana: { desde: new Date(desdeMs).toISOString(), hasta: new Date(hastaMs).toISOString() },
      busquedaPedidos: diag,
      avisos,
    },
  });

  return {
    conectado: true,
    bodega,
    pedidos: pedidos.length,
    salidas,
    devoluciones,
    skusCatalogo,
    skusDadosDeBaja,
    sinAmarre,
    publicados: pub.publicados,
    fallosPublicacion: pub.fallidos,
    avisos,
  };
}

// ---------------------------------------------------------------------------
// Publicar la disponibilidad. El corazón del asunto.
// ---------------------------------------------------------------------------

export interface ResultadoPublicar {
  publicados: number;
  fallidos: number;
  sinProducto: number;
  avisos: string[];
  /** lo que TikTok rechazó, agrupado por motivo (para la bitácora) */
  rechazos?: RechazoTikTok[];
  /** SKUs que no se intentaron porque su publicación está borrada o congelada en TikTok */
  sinEscribir?: string[];
}

/**
 * Le escribe a TikTok el disponible de cada SKU que cambió.
 *
 * Solo se manda la diferencia contra lo último confirmado (`publicado`), no
 * el catálogo entero: son cientos de SKUs y el API cobra por producto. Lo que
 * falle no se marca como publicado, así que la siguiente corrida lo reintenta
 * solo — el disponible se recalcula del kardex cada vez y nunca se pierde.
 */
export async function publicarDisponibilidad(
  admin: any,
  accountId: string,
  clienteDado?: Cliente | null,
  opciones: {
    /** true cuando se acaba de leer la ventana completa de pedidos */
    pedidosCompletos?: boolean;
    /** avisos que ESTA corrida ya procesó (aún sin marcar): no cuentan como pendientes */
    avisosEnProceso?: number[];
  } = {},
): Promise<ResultadoPublicar> {
  const cliente = clienteDado ?? (await clienteDeCuenta(admin, accountId));
  if (!cliente) {
    return { publicados: 0, fallidos: 0, sinProducto: 0, avisos: ["TikTok Shop no está conectado."] };
  }
  if (!cliente.tienda.warehouseId) {
    return {
      publicados: 0,
      fallidos: 0,
      sinProducto: 0,
      avisos: ["Falta elegir la bodega de TikTok: sin ella el API no acepta existencias."],
    };
  }

  const [inv, skusTikTok, contados, estante] = await Promise.all([
    traerTodo<any>(
      admin,
      "tiktok_inventario",
      "sku, saldo, apartado, apartado_web, tope_estante, contado, publicado, publicado_en",
      (q) => q.eq("account_id", accountId),
    ),
    traerTodo<any>(admin, "tiktok_skus", "sku_id, product_id, sku_interno, cantidad_tiktok, estado", (q) =>
      q.eq("account_id", accountId).eq("activo", true),
    ),
    skusContados(admin, accountId),
    // El estante del 3PL, masticado 15 min (misma clave que /tiktok/desfases).
    // Si la lectura falla se sigue sin tope: un API caído no apaga la tienda.
    leerEstanteTikTok(admin, accountId),
  ]);

  // SEGURO: solo se le escribe a TikTok un SKU que alguna vez se CONTÓ (una
  // entrada o un ajuste). Un SKU que solo tiene salidas —vendió antes de que
  // se capturara su existencia— tendría saldo negativo y disponible 0, y
  // publicarle 0 apagaría una publicación que TikTok sí estaba vendiendo.
  // Hasta que se cuente, TikTok se queda con su propio número.
  //
  // Y se le publica el MENOR entre el kardex y el ESTANTE del 3PL: mientras
  // las dos fuentes no coincidan gana la más baja (regla del dueño,
  // 14-sep-2026). Un SKU contado a mano después de la foto del 3PL no se
  // topa: ese conteo es el dato más fresco que hay.
  //
  // Lo que apartó la TIENDA EN LÍNEA (`apartado_web`, migración 0101) se
  // resta igual que lo apartado por TikTok: un par, un dueño. Y las mismas
  // dos reglas (contado, tope del estante) se le dejan escritas al renglón
  // para que la tienda ofrezca exactamente lo mismo (`tienda_disponible_de`).
  const disponibles = new Map<string, number>();
  const topados: string[] = [];
  const reglasTienda: { account_id: string; sku: string; contado: boolean; tope_estante: number | null }[] = [];
  for (const r of inv ?? []) {
    const contado = contados.has(r.sku);
    // Un SKU de vendedor externo (David) no tiene estante: `estanteDeSku` contesta null.
    const pares = !estante.contadosDespues.has(r.sku) ? estanteDeSku(estante, r.sku) : null;
    if (Boolean(r.contado) !== contado || (r.tope_estante ?? null) !== pares) {
      reglasTienda.push({ account_id: accountId, sku: r.sku, contado, tope_estante: pares });
    }
    if (!contado) continue;
    const apartado = (r.apartado ?? 0) + (r.apartado_web ?? 0);
    const sinTope = disponibleParaCompradores(r.saldo, apartado);
    const conTope = disponibleConEstante(r.saldo, apartado, pares);
    if (conTope < sinTope) topados.push(`${r.sku} (${sinTope}→${conTope})`);
    disponibles.set(r.sku, conTope);
  }
  if (reglasTienda.length) {
    try {
      await guardarEnLotes(admin, "tiktok_inventario", reglasTienda, "account_id,sku");
    } catch {
      /* la tienda sigue con las reglas de la corrida anterior; la siguiente lo reintenta */
    }
  }

  // Se compara contra lo que TikTok DICE tener (cantidad_tiktok, del
  // catálogo), no contra lo último que escribimos: si alguien editó el stock
  // en el Seller Center, aquí se corrige.
  // Una publicación BORRADA o congelada en TikTok no acepta inventario
  // (12052901): se deja fuera y se declara, en vez de rechazarse cada corrida
  // y taparle el aviso a los demás (el GT100 borrado escondió 27 horas el
  // rechazo del retiro del GT148, 22-oct-2026).
  const sinEscribir: string[] = [];
  const escribibles = (skusTikTok ?? []).filter((s: any) => {
    if (!s.sku_interno || !s.product_id) return false;
    if (sePuedeEscribir(s.estado)) return true;
    if (disponibles.has(s.sku_interno)) sinEscribir.push(`${s.sku_interno} (${String(s.estado).toLowerCase()})`);
    return false;
  });
  const escrituras = escriturasContraTikTok(
    escribibles
      .map((s: any) => ({
        skuId: s.sku_id,
        productId: s.product_id,
        skuInterno: s.sku_interno,
        cantidadTikTok: s.cantidad_tiktok ?? null,
      })),
    disponibles,
  );

  const conPublicacion = new Set((skusTikTok ?? []).map((s: any) => s.sku_interno).filter(Boolean));
  const sinProducto = [...disponibles.keys()].filter((sku) => !conPublicacion.has(sku)).length;

  // SEGURO 2: una SUBIDA solo se manda con causa (ver frenarSubidasSinCausa).
  // Con avisos de TikTok sin procesar, ni la corrida completa sube: puede
  // haber un pedido que todavía no está en el apartado.
  const subidas = escrituras.filter((e) => e.de != null && e.a > e.de);
  let frenadas: typeof escrituras = [];
  let permitidas = escrituras;
  if (subidas.length) {
    const { data: pendientesRaw } = await admin
      .from("tiktok_webhooks")
      .select("id")
      .eq("account_id", accountId)
      .is("procesado_en", null)
      .limit(500);
    const enProceso = new Set(opciones.avisosEnProceso ?? []);
    const avisosPendientes = ((pendientesRaw ?? []) as { id: number }[]).filter((w) => !enProceso.has(w.id)).length;
    const todasConCausa = Boolean(opciones.pedidosCompletos) && !avisosPendientes;
    const conCausa = todasConCausa ? new Set<string>() : await causasDeSubida(admin, accountId, subidas.map((e) => e.skuInterno), inv ?? []);
    ({ permitidas, frenadas } = frenarSubidasSinCausa(escrituras, conCausa, todasConCausa));
  }

  const avisoSinEscribir = sinEscribir.length
    ? [`${sinEscribir.length} SKU con publicación borrada o congelada en TikTok no se escriben: ${sinEscribir.slice(0, 5).join(", ")}${sinEscribir.length > 5 ? "…" : ""}`]
    : [];
  if (!permitidas.length) {
    return {
      publicados: 0,
      fallidos: 0,
      sinProducto,
      sinEscribir,
      avisos: [
        ...avisoSinEscribir,
        ...(sinProducto ? [`${sinProducto} SKU con existencia no tienen publicación en TikTok.`] : []),
        ...(topados.length ? [`${topados.length} SKU topados por la bodega (el kardex traía de más).`] : []),
        ...(frenadas.length ? [`${frenadas.length} subida${frenadas.length === 1 ? "" : "s"} sin causa no se mandaron a TikTok (se revisan en la corrida completa).`] : []),
      ],
    };
  }

  const res = await publicarStock(
    cliente,
    cliente.tienda.warehouseId,
    permitidas.map((e) => ({ productId: e.productId, skuId: e.skuId, cantidad: e.a })),
  );
  const avisos: string[] = [];

  // Un modelo que se quiere dejar EN CEROS y TikTok rechaza por el stock que
  // le reserva una relámpago (12019024): se cancelan sus relámpagos, se pausa
  // su cíclica y se vuelve a intentar el cero (dueño, 22-oct-2026).
  let fallidos = res.fallidos;
  const enCeros = productosEnCerosRechazados(
    resumirRechazos(fallidos, permitidas),
    escribibles.map((s: any) => ({ productId: String(s.product_id), skuInterno: String(s.sku_interno) })),
    disponibles,
  );
  if (enCeros.length) {
    const c = await cancelarRelampagosDePublicacionesEnCeros(admin, accountId, cliente, enCeros);
    avisos.push(...c.avisos);
    if (c.canceladas) {
      const otraVez = permitidas.filter((e) => enCeros.includes(e.productId) && fallidos.some((f) => f.skuId === e.skuId));
      const res2 = await publicarStock(
        cliente,
        cliente.tienda.warehouseId,
        otraVez.map((e) => ({ productId: e.productId, skuId: e.skuId, cantidad: e.a })),
      );
      const reintentados = new Set(otraVez.map((e) => e.skuId));
      fallidos = [...fallidos.filter((f) => !reintentados.has(f.skuId)), ...res2.fallidos];
      const entraron = otraVez.length - res2.fallidos.length;
      avisos.push(
        entraron > 0
          ? `Con las relámpagos canceladas, ${entraron} SKU ya quedaron en cero en TikTok.`
          : `TikTok todavía rechaza el cero después de cancelar las relámpagos; se reintenta en la siguiente corrida.`,
      );
    }
  }

  // Solo se da por escrito lo que TikTok aceptó de verdad: cantidad_tiktok
  // queda igual al número que se mandó, y `publicado` en el inventario.
  const fallados = new Set(fallidos.map((f) => f.skuId));
  const ahora = new Date().toISOString();
  const okSkus = permitidas.filter((e) => !fallados.has(e.skuId));

  if (okSkus.length) {
    await guardarEnLotes(
      admin,
      "tiktok_skus",
      okSkus.map((e) => ({ account_id: accountId, sku_id: e.skuId, cantidad_tiktok: e.a })),
      "account_id,sku_id",
    );
    const porInterno = new Map<string, number>();
    for (const e of okSkus) porInterno.set(e.skuInterno, e.a);
    await guardarEnLotes(
      admin,
      "tiktok_inventario",
      [...porInterno].map(([sku, cantidad]) => ({
        account_id: accountId,
        sku,
        publicado: cantidad,
        publicado_en: ahora,
      })),
      "account_id,sku",
    );
  }

  // Un aviso POR MOTIVO con los SKUs que cayeron en él: antes solo se
  // enseñaba el primer error de la tanda y el resto quedaba escondido.
  const rechazos = resumirRechazos(fallidos, permitidas);
  avisos.push(...avisosDeRechazos(rechazos));
  avisos.push(...avisoSinEscribir);
  if (sinProducto) avisos.push(`${sinProducto} SKU con existencia no tienen publicación en TikTok.`);
  // El tope contra el estante NUNCA es silencioso: si actuó es que el kardex
  // y la bodega no coinciden, y eso hay que arreglarlo en el conteo, no
  // dejarlo tapado por el tope.
  if (topados.length) {
    avisos.push(
      `${topados.length} SKU se publicaron topados por la bodega (el kardex traía de más): ${topados.slice(0, 8).join(", ")}` +
        (topados.length > 8 ? `…` : ""),
    );
  }
  if (frenadas.length) {
    avisos.push(`${frenadas.length} subida${frenadas.length === 1 ? "" : "s"} sin causa no se mandaron a TikTok (se revisan en la corrida completa).`);
  }

  return { publicados: okSkus.length, fallidos: fallidos.length, sinProducto, avisos, rechazos, sinEscribir };
}

/**
 * Cuando un modelo se quiere dejar EN CEROS y TikTok rechaza el cero por el
 * stock que una relámpago le reserva (12019024), se DESACTIVAN en TikTok
 * todas las relámpagos en curso o programadas que tienen ese producto, se
 * PAUSA su cíclica (si no, el fondo le crearía otra en un minuto) y el que
 * llama vuelve a intentar el cero. Dueño, 22-oct-2026: «si un modelo queda
 * en ceros y hay error 12019024, que todas sus relámpagos se cancelen para
 * que pueda actualizarse el stock». Constancia en `tiktok_sync_log` tarea
 * `relampagos-por-cero`. Nunca lanza: lo que falle queda en los avisos.
 */
async function cancelarRelampagosDePublicacionesEnCeros(
  admin: any,
  accountId: string,
  cliente: Cliente,
  productIds: string[],
): Promise<{ canceladas: number; avisos: string[] }> {
  const avisos: string[] = [];
  let canceladas = 0;
  const detalle: Record<string, unknown>[] = [];
  try {
    // Import dinámico: tiktok-promociones importa de este archivo.
    const { relampagosPorProducto, modelosParaOferta } = await import("./tiktok-promociones");
    const [enTikTok, catalogo] = await Promise.all([
      relampagosPorProducto(admin, accountId),
      modelosParaOferta(admin, accountId, { sinPrecios: true }).catch(() => ({ modelos: [] as { modelo: string; productId: string }[] })),
    ]);
    if (enTikTok.error) {
      avisos.push(`No se pudieron leer las relámpagos para cancelar las del modelo en cero: ${enTikTok.error}`);
      return { canceladas, avisos };
    }
    for (const productId of productIds) {
      const modelo = catalogo.modelos.find((m) => m.productId === productId)?.modelo ?? null;
      const nombre = modelo ?? `publicación ${productId}`;
      const vivas = (enTikTok.porProducto[productId] ?? []).filter((r) => r.estado === "ONGOING" || r.estado === "NOT_START");
      const hechas: string[] = [];
      const fallas: string[] = [];
      for (const r of vivas) {
        try {
          await desactivarActividad(cliente, r.activityId);
          await admin
            .from("tiktok_promociones")
            .update({ estado: "desactivada", respuesta: { desactivada: "modelo en cero", en: new Date().toISOString() } })
            .eq("account_id", accountId)
            .eq("activity_id", r.activityId)
            .then(() => undefined, () => undefined);
          hechas.push(r.titulo);
          canceladas++;
        } catch (err) {
          fallas.push(`${r.titulo}: ${(err as Error).message}`);
        }
      }
      let ciclicaPausada = false;
      if (modelo) {
        const { data } = await admin
          .from("tiktok_promociones_ciclicas")
          .update({
            activo: false,
            ultimo_error: `Pausada el ${new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City" })}: el ${modelo} quedó en cero y sus relámpagos se cancelaron para poder bajar el stock en TikTok. Actívala otra vez cuando vuelva a tener pares.`,
          })
          .eq("account_id", accountId)
          .eq("modelo", modelo)
          .eq("activo", true)
          .select("id");
        ciclicaPausada = Boolean(data?.length);
      }
      detalle.push({ productId, modelo, hechas, fallas, ciclicaPausada });
      if (hechas.length || fallas.length || ciclicaPausada) {
        avisos.push(
          `${nombre} quedó en cero: ` +
            (hechas.length ? `se cancelaron ${hechas.length} relámpago${hechas.length === 1 ? "" : "s"} (${hechas.join(", ")})` : "no había relámpagos vivas que cancelar") +
            (fallas.length ? `; no se pudieron cancelar: ${fallas.join(" · ")}` : "") +
            (ciclicaPausada ? "; su cíclica quedó pausada." : "."),
        );
      } else {
        avisos.push(`${nombre} quedó en cero y TikTok rechaza bajarlo por stock reservado, pero no se ve ninguna relámpago viva con ese producto: revísalo en el Seller Center.`);
      }
    }
    if (canceladas) {
      const { invalidarApp } = await import("./cache-app");
      await invalidarApp(admin, accountId, "relámpagos canceladas por modelo en cero", { claves: ["tiktok:promociones", "tiktok:promociones:productos"] }).catch(() => undefined);
    }
  } catch (err) {
    avisos.push(`No se pudieron cancelar las relámpagos del modelo en cero: ${(err as Error).message}`);
  }
  const ahora = new Date().toISOString();
  await admin
    .from("tiktok_sync_log")
    .insert({ account_id: accountId, tarea: "relampagos-por-cero", inicio: ahora, fin: ahora, estado: canceladas ? "ok" : "sin cambios", detalle: { productIds, canceladas, detalle, avisos } })
    .then(() => undefined, () => undefined);
  return { canceladas, avisos };
}

/**
 * Qué SKUs tienen una razón real para SUBIR su número en TikTok desde la
 * última vez que se les escribió: una entrada, devolución o ajuste en el
 * kardex, o un pedido cancelado (se soltó lo apartado). Nunca se escribió =
 * primera vez, cuenta como causa.
 */
async function causasDeSubida(
  db: DB,
  accountId: string,
  skus: string[],
  inventario: { sku: string; publicado_en: string | null }[],
): Promise<Set<string>> {
  const causa = new Set<string>();
  const desdeDe = new Map<string, string | null>();
  for (const r of inventario) if (skus.includes(r.sku)) desdeDe.set(r.sku, r.publicado_en ?? null);
  for (const sku of skus) {
    if (!desdeDe.has(sku) || desdeDe.get(sku) == null) causa.add(sku);
  }
  const pendientes = skus.filter((s) => !causa.has(s));
  if (!pendientes.length) return causa;
  const desdeMin = [...desdeDe.values()].filter(Boolean).sort()[0] as string;

  // POR TANDAS de SKUs y TODAS las páginas: con una sola consulta el API
  // entrega 1,000 renglones (en 21 días hay ~1,300 entradas/ajustes) y la
  // lista de SKUs viaja en la URL. Lo que no llegaba se leía como «sin causa»
  // y su subida se frenaba: TikTok se quedaba ofreciendo de menos.
  // Si la lectura falla, NO se tumba la publicación: sin causa probada la
  // subida se frena (bajar siempre se puede), como antes.
  let leidas: [{ sku: string; fecha: string }[], any[], any[]];
  try {
    leidas = await Promise.all([
    porTandas(pendientes, 200, (tanda) =>
      traerTodo<{ sku: string; fecha: string }>(db, "tiktok_movimientos", "id, sku, fecha", (q) =>
        q
          .eq("account_id", accountId)
          .in("sku", tanda)
          .in("tipo", ["entrada", "devolucion", "ajuste"])
          .gt("fecha", desdeMin),
      ),
    ),
    // Pedidos cancelados desde la última escritura con estos SKUs, por RPC:
    // la base NO tiene llave entre `tiktok_ordenes` y `tiktok_orden_items`,
    // así que el «!inner» de antes fallaba SIEMPRE
    // («Could not find a relationship…», cada pocos segundos en los logs
    // hasta el 11-oct-2026) y por el catch se frenaba TODA subida, también
    // las que sí traían entrada o devolución.
    pedidosCanceladosConSkus(db, accountId, desdeMin, new Set(pendientes)),
    // La tienda en línea soltó pares (pedido sin pagar que caducó o se canceló).
    porTandas(pendientes, 200, (tanda) =>
      traerTodo<any>(db, "tienda_pedidos", "id, actualizado_en, tienda_pedido_items!inner(sku_interno)", (q) =>
        q
          .eq("account_id", accountId)
          .in("estado", ["expirado", "cancelado"])
          .gt("actualizado_en", desdeMin)
          .in("tienda_pedido_items.sku_interno", tanda)
          .order("id", { ascending: true }),
      ),
    ),
    ]);
  } catch (err) {
    console.error("[tiktok] causas de subida sin leer:", (err as Error).message);
    return causa;
  }
  const [movs, cancelados, soltadosWeb] = leidas;
  for (const o of (soltadosWeb ?? []) as any[]) {
    for (const it of o.tienda_pedido_items ?? []) {
      const desde = desdeDe.get(it.sku_interno);
      if (desde && o.actualizado_en > desde) causa.add(it.sku_interno);
    }
  }
  for (const m of (movs ?? []) as { sku: string; fecha: string }[]) {
    const desde = desdeDe.get(m.sku);
    if (desde && m.fecha > desde) causa.add(m.sku);
  }
  for (const o of (cancelados ?? []) as any[]) {
    for (const it of o.tiktok_orden_items ?? []) {
      const desde = desdeDe.get(it.sku_interno);
      if (desde && o.fecha_actualizacion > desde) causa.add(it.sku_interno);
    }
  }
  return causa;
}

/**
 * Por SKU, el último pedido CANCELADO desde `desde` que lo traía (RPC
 * `tiktok_cancelados_por_sku`, migración 0137), con la forma que espera
 * `causasDeSubida` (`{ fecha_actualizacion, tiktok_orden_items[] }`).
 */
async function pedidosCanceladosConSkus(
  db: DB,
  accountId: string,
  desde: string,
  skus: Set<string>,
): Promise<{ fecha_actualizacion: string; tiktok_orden_items: { sku_interno: string }[] }[]> {
  const { data, error } = await db.rpc("tiktok_cancelados_por_sku", { p_account: accountId, p_desde: desde, p_skus: [...skus] });
  if (error) throw new Error(`tiktok_cancelados_por_sku: ${error.message}`);
  return ((data ?? []) as { sku: string; fecha: string }[]).map((r) => ({
    fecha_actualizacion: r.fecha,
    tiktok_orden_items: [{ sku_interno: r.sku }],
  }));
}

// ---------------------------------------------------------------------------
// Envío desde el ERP y avisos de TikTok
// ---------------------------------------------------------------------------

export interface ResultadoEnvio {
  paquetes: string[];
  salidas: number;
  publicados: number;
  avisos: string[];
}

/**
 * Confirma en TikTok el envío de un pedido y descuenta en el mismo acto.
 *
 * TikTok envía por paquete: se confirman todos los del pedido y en seguida
 * se vuelve a leer el pedido, que ya viene en AWAITING_COLLECTION, y eso es
 * lo que genera la salida en el kardex y la republicación. Si TikTok rechaza
 * el envío (dirección, guía, paquete ya enviado), el mensaje llega tal cual.
 */
export async function confirmarEnvio(
  admin: any,
  accountId: string,
  orderId: string,
  opciones: OpcionesEnvio,
): Promise<ResultadoEnvio> {
  const cliente = await clienteDeCuenta(admin, accountId, 60_000);
  if (!cliente || !cliente.tienda.shopCipher) {
    throw new Error("TikTok Shop no está conectado.");
  }

  const paquetes = await paquetesDePedido(cliente, orderId);
  if (!paquetes.length) {
    throw new Error("TikTok no tiene ningún paquete para este pedido; no se puede confirmar el envío.");
  }

  for (const p of paquetes) {
    let horario = opciones.horario ?? null;
    if (opciones.handover === "PICKUP" && !horario) {
      try {
        const lista = await horariosDeRecoleccion(cliente, p.id);
        horario = lista.sort((a, b) => a.inicio - b.inicio).find((h) => h.fin > Date.now() / 1000) ?? lista[0] ?? null;
      } catch {
        horario = null;
      }
    }
    await enviarPaquete(cliente, p.id, { ...opciones, horario });
  }

  const r = await sincronizarPedidosPorId(admin, accountId, [orderId]);

  await admin.from("tiktok_sync_log").insert({
    account_id: accountId,
    tarea: "enviar",
    inicio: new Date().toISOString(),
    fin: new Date().toISOString(),
    estado: r.avisos.length ? "con avisos" : "ok",
    detalle: { orderId, paquetes: paquetes.map((p) => p.id), opciones, ...r },
  });

  return { paquetes: paquetes.map((p) => p.id), salidas: r.salidas, publicados: r.publicados, avisos: r.avisos };
}

/** La guía en PDF del primer paquete del pedido. */
export async function etiquetaDePedido(admin: any, accountId: string, orderId: string): Promise<string | null> {
  const cliente = await clienteDeCuenta(admin, accountId, 60_000);
  if (!cliente || !cliente.tienda.shopCipher) return null;
  const paquetes = await paquetesDePedido(cliente, orderId);
  if (!paquetes.length) return null;
  return etiquetaDePaquete(cliente, paquetes[0].id);
}

/**
 * Procesa los avisos de TikTok que siguen sin atender: jala esos pedidos,
 * mueve el kardex y republica. Idempotente: un aviso repetido no descuenta
 * dos veces (índice único del kardex) y se marca procesado igual.
 */
export async function procesarWebhooksPendientes(
  admin: any,
  accountId: string,
): Promise<{ avisos: number; pedidos: number; salidas: number; publicados: number }> {
  const { data: pendientes } = await admin
    .from("tiktok_webhooks")
    .select("id, order_id")
    .eq("account_id", accountId)
    .is("procesado_en", null)
    .order("recibido_en", { ascending: true })
    .limit(100);

  const lista = (pendientes ?? []) as { id: number; order_id: string | null }[];
  if (!lista.length) return { avisos: 0, pedidos: 0, salidas: 0, publicados: 0 };

  const ids = [...new Set(lista.map((w) => w.order_id).filter(Boolean))] as string[];
  let r: ResultadoPedidosPorId = { pedidos: 0, salidas: 0, devoluciones: 0, publicados: 0, avisos: [] };
  let error: string | null = null;
  try {
    r = await sincronizarPedidosPorId(admin, accountId, ids, { avisosEnProceso: lista.map((w) => w.id) });
  } catch (err) {
    error = (err as Error).message;
  }

  // Si otra corrida tenía el candado, los avisos se quedan sin procesar y
  // los recoge la siguiente (el cron drena los pendientes).
  if (r.ocupado) return { avisos: lista.length, pedidos: 0, salidas: 0, publicados: 0 };

  await admin
    .from("tiktok_webhooks")
    .update({ procesado_en: new Date().toISOString(), error })
    .in("id", lista.map((w) => w.id));

  return { avisos: lista.length, pedidos: r.pedidos, salidas: r.salidas, publicados: r.publicados };
}

// ---------------------------------------------------------------------------
// Conexión de la tienda
// ---------------------------------------------------------------------------

export interface TiendaResuelta {
  shopId: string | null;
  bodega: string | null;
  avisos: string[];
}

/**
 * Resuelve lo que la tienda necesita para operar: su `shop_cipher` y su
 * bodega. Sin el cipher las rutas de tienda contestan 105002 / 106013; sin
 * la bodega no se puede escribir existencia.
 *
 * Va aparte de la autorización a propósito: si la primera vez falló (la app
 * sin permisos, TikTok caído), la sincronización lo vuelve a intentar sola
 * con el token que ya está guardado, en vez de exigir volver a autorizar
 * para algo que no depende de la autorización.
 */
export async function resolverTienda(admin: any, accountId: string): Promise<TiendaResuelta> {
  const avisos: string[] = [];
  let shopId: string | null = null;
  let cipher: string | null = null;
  let bodega: string | null = null;

  const sinCipher = await clienteDeCuenta(admin, accountId, 60_000);
  if (!sinCipher) return { shopId, bodega, avisos: ["TikTok Shop no está conectado."] };

  try {
    const tiendas = await tiendasAutorizadas(sinCipher);
    const t = tiendas[0];
    if (t) {
      shopId = t.id;
      cipher = t.cipher;
      await admin
        .from("tiktok_tienda")
        .update({
          shop_id: t.id,
          shop_cipher: t.cipher,
          nombre: t.nombre,
          region: t.region ?? "MX",
          actualizado_en: new Date().toISOString(),
        })
        .eq("account_id", accountId);
    } else {
      avisos.push("La app quedó autorizada pero TikTok no reporta ninguna tienda.");
    }
  } catch (err) {
    avisos.push(`No se pudo leer la tienda: ${(err as Error).message}`);
  }

  if (cipher) {
    try {
      // Cliente nuevo: ya con el cipher recién guardado.
      const conCipher = await clienteDeCuenta(admin, accountId, 60_000);
      const lista = conCipher ? await bodegas(conCipher) : [];
      // La predeterminada, y si no hay, la primera.
      bodega = (lista.find((b) => b.predeterminada) ?? lista[0])?.id ?? null;
      if (bodega) {
        await admin.from("tiktok_tienda").update({ warehouse_id: bodega }).eq("account_id", accountId);
      } else {
        avisos.push("TikTok no reporta bodegas: hay que darla de alta en el centro de vendedores.");
      }
    } catch (err) {
      avisos.push(`No se pudo leer la bodega: ${(err as Error).message}`);
    }
  }

  return { shopId, bodega, avisos };
}

/**
 * Después de autorizar: guarda los tokens, deja la tienda activa y resuelve
 * cipher y bodega. Cada intento queda en la bitácora con sus avisos, porque
 * el mensaje de la pantalla se pierde en cuanto se recarga y "no funciona"
 * sin ese dato es imposible de seguir.
 */
export async function completarConexion(
  admin: any,
  accountId: string,
  _app: CredencialesApp,
  tokens: { access_token: string; refresh_token: string; access_token_expire_in: number; refresh_token_expire_in: number },
): Promise<TiendaResuelta> {
  const inicio = new Date().toISOString();

  await admin.from("tiktok_tokens").upsert(
    {
      account_id: accountId,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expira_en: new Date(tokens.access_token_expire_in * 1000).toISOString(),
      refresh_expira_en: new Date(tokens.refresh_token_expire_in * 1000).toISOString(),
      actualizado_en: new Date().toISOString(),
    },
    { onConflict: "account_id" },
  );

  await admin.from("tiktok_tienda").upsert(
    { account_id: accountId, activo: true, actualizado_en: new Date().toISOString() },
    { onConflict: "account_id" },
  );

  const r = await resolverTienda(admin, accountId);

  await admin.from("tiktok_sync_log").insert({
    account_id: accountId,
    tarea: "conectar",
    inicio,
    fin: new Date().toISOString(),
    estado: r.avisos.length ? "con avisos" : "ok",
    detalle: { shopId: r.shopId, bodega: r.bodega, avisos: r.avisos },
  });

  return r;
}

// ---------------------------------------------------------------------------
// Auxiliares
// ---------------------------------------------------------------------------

/** Los SKUs con al menos una entrada o un ajuste: los que alguien ya contó. */
export async function skusContados(db: DB, accountId: string): Promise<Set<string>> {
  const filas = await traerRpcTodoOLanzar<{ sku: string }>(db, "tiktok_skus_contados", { p_account: accountId });
  return new Set(filas.map((f) => f.sku));
}

/** Las referencias que el kardex YA tiene, como `tipo|referencia|sku`. */
async function referenciasRegistradas(
  db: DB,
  accountId: string,
  ordenIds: string[],
): Promise<Set<string>> {
  const claves = new Set<string>();
  const PASO = 200;

  for (let i = 0; i < ordenIds.length; i += PASO) {
    const { data } = await db
      .from("tiktok_movimientos")
      .select("tipo, referencia, sku")
      .eq("account_id", accountId)
      .in("referencia", ordenIds.slice(i, i + PASO));
    for (const m of data ?? []) claves.add(`${m.tipo}|${m.referencia}|${m.sku}`);
  }
  return claves;
}

/** Días hacia atrás que se rehacen en cada aviso y en cada corrida del cron. */
const DIAS_VENTAS_RECIENTES = 7;

/** El día de México (UTC−6 fijo, como `diaMx`) de hace `dias` días. */
function diaMxAtras(dias: number): string {
  return new Date(Date.now() - 6 * 3_600_000 - dias * 86_400_000).toISOString().slice(0, 10);
}

/**
 * La historia COMPLETA de ventas por día se rehace solo en las corridas del
 * cron de las 4 de la mañana de México (cada 15 min: cuatro al día); las
 * demás rehacen los últimos días. Un pedido viejo que TikTok cambia tarde
 * (una devolución) se corrige ahí.
 */
function tocaVentasCompletas(): boolean {
  return new Date(Date.now() - 6 * 3_600_000).getUTCHours() === 4;
}

/**
 * Ventas por SKU y día, reconstruidas COMPLETAS desde los pedidos guardados.
 *
 * Antes se acumulaban por ventana de sincronización y con el día en UTC:
 * una corrida de 15 minutos pisaba el renglón del día con lo poco que veía,
 * y un pedido de la noche caía en el día siguiente. Ahora se rehace todo
 * (unos cientos de pedidos al mes) con el día de México, y lo que ya no
 * corresponde se borra.
 */
export async function reconstruirVentasDiarias(
  db: DB,
  accountId: string,
  opciones: { desdeDia?: string } = {},
): Promise<number> {
  // Con `desdeDia` solo se rehacen los días de México desde ese (los pedidos
  // creados desde las 00:00 de ese día y sus renglones): rehacer TODA la
  // historia en cada aviso bajaba ~48 mil pedidos y ~59 mil renglones cada
  // vez y fue parte de los 570 GB de salida de Supabase (15-nov-2026). La
  // historia completa se rehace una vez al día (`tocaVentasCompletas`).
  const desde = opciones.desdeDia;
  const eq = (q: any) => q.eq("account_id", accountId);
  const ordenes = await traerTodo<any>(
    db,
    "tiktok_ordenes",
    "order_id, estado, fecha_creacion, fecha_actualizacion, es_muestra, neto_recibido, pago_esperado, ingreso:pago_desglose->>ingreso",
    desde ? (q: any) => eq(q).gte("fecha_creacion", `${desde}T06:00:00Z`) : eq,
  );
  const [items, actuales] = await Promise.all([
    desde
      ? porTandas((ordenes ?? []).map((o: any) => o.order_id as string), 300, (tanda) =>
          traerTodo<any>(db, "tiktok_orden_items", "order_id, sku_interno, cantidad, precio, estado", (q: any) =>
            eq(q).in("order_id", tanda),
          ),
        )
      : traerTodo<any>(db, "tiktok_orden_items", "order_id, sku_interno, cantidad, precio, estado", eq),
    traerTodo<any>(db, "tiktok_ventas_diarias", "sku, fecha", desde ? (q: any) => eq(q).gte("fecha", desde) : eq),
  ]);

  const todas = agregarVentasDiarias(
    (ordenes ?? []).map((o: any) => ({
      orderId: o.order_id,
      estado: o.estado,
      creadoEn: o.fecha_creacion,
      actualizadoEn: o.fecha_actualizacion,
      esMuestra: Boolean(o.es_muestra),
      ...deDesglose({ ingreso: o.ingreso }, o.neto_recibido != null || o.pago_esperado != null),
    })),
    (items ?? []).map((i: any) => ({
      orderId: i.order_id,
      skuInterno: i.sku_interno ?? null,
      cantidad: i.cantidad ?? 0,
      precio: i.precio != null ? Number(i.precio) : null,
      estado: i.estado ?? null,
    })),
  );
  const ventas = desde ? todas.filter((v) => v.fecha >= desde) : todas;

  if (ventas.length) {
    await guardarEnLotes(
      db,
      "tiktok_ventas_diarias",
      ventas.map((v) => ({ account_id: accountId, ...v })),
      "account_id,sku,fecha",
    );
  }

  // Lo que ya no sale de los pedidos (un día en UTC de antes, un pedido
  // cancelado después) se borra: la tabla dice lo mismo que los pedidos.
  const vigentes = new Set(ventas.map((v) => `${v.sku}|${v.fecha}`));
  const sobrantes = (actuales ?? []).filter((a: any) => !vigentes.has(`${a.sku}|${a.fecha}`));
  for (const a of sobrantes) {
    await db.from("tiktok_ventas_diarias").delete().eq("account_id", accountId).eq("sku", a.sku).eq("fecha", a.fecha);
  }

  return ventas.length;
}

/**
 * Vuelve a amarrar los renglones de pedido que quedaron sin SKU interno.
 * Los que ahora sí amarran se reprocesan por id (kardex idempotente) y, si
 * su pedido ya salió en un corte, sus salidas se registran y se empujan al
 * 3PL. Devuelve cuántos renglones se resolvieron.
 */
export async function reamarrarPendientes(
  db: DB,
  accountId: string,
  cliente: Cliente,
  amarrar: (s: string | null) => { skuInterno: string | null },
): Promise<number> {
  const pendientes = await traerTodo<any>(db, "tiktok_orden_items", "line_item_id, order_id, seller_sku", (q) =>
    q.eq("account_id", accountId).is("sku_interno", null).not("seller_sku", "is", null),
  );
  const ordenes = new Set<string>();
  let resueltos = 0;
  for (const it of pendientes ?? []) {
    const a = amarrar(it.seller_sku);
    if (!a.skuInterno) continue;
    ordenes.add(it.order_id);
    resueltos++;
  }
  if (!ordenes.size) return 0;

  // Reprocesar los pedidos: procesarPedidos vuelve a escribir los renglones
  // (ya con SKU) y lleva al kardex lo que falte. El índice único evita
  // descontar dos veces lo que ya estaba.
  const ids = [...ordenes];
  const pedidos = await pedidosPorId(cliente, ids);
  await procesarPedidos(db, accountId, pedidos, amarrar);

  // Los que ya están en un corte: sus salidas al 3PL, que en su momento no
  // se pudieron registrar porque no tenían SKU.
  // Por tandas: un amarre nuevo puede resolver cientos de pedidos y la
  // lista entera en la URL rebota con «Bad Request» (pasó en el corte).
  const enCorte = await porTandas(ids, 300, async (tanda) => {
    const { data, error } = await db
      .from("tiktok_ordenes")
      .select("order_id, corte_id")
      .eq("account_id", accountId)
      .in("order_id", tanda)
      .not("corte_id", "is", null);
    if (error) throw new Error(`tiktok_ordenes: ${error.message}`);
    return (data ?? []) as { order_id: string; corte_id: number }[];
  });
  const cortes = new Set<number>();
  for (const o of (enCorte ?? []) as { order_id: string; corte_id: number }[]) {
    const { data: items } = await db
      .from("tiktok_orden_items")
      .select("sku_interno, cantidad")
      .eq("account_id", accountId)
      .eq("order_id", o.order_id)
      .not("sku_interno", "is", null);
    const porSku = new Map<string, number>();
    for (const i of (items ?? []) as { sku_interno: string; cantidad: number }[]) {
      porSku.set(i.sku_interno, (porSku.get(i.sku_interno) ?? 0) + (i.cantidad ?? 0));
    }
    await registrarSalidasDeCorte(
      db,
      accountId,
      o.corte_id,
      [...porSku].map(([sku, pares]) => ({ orderId: o.order_id, sku, pares })),
    );
    cortes.add(o.corte_id);
  }
  for (const c of cortes) await empujarSalidasAl3pl(db, accountId, c).catch(() => undefined);

  return resueltos;
}

/** Estados de un pedido EN PIE (pagado y no cancelado): a esos se les pregunta su pago. */
const ESTADOS_EN_PIE = ["AWAITING_SHIPMENT", "PARTIALLY_SHIPPING", "AWAITING_COLLECTION", "IN_TRANSIT", "DELIVERED", "COMPLETED", "ON_HOLD"];
/**
 * Los que YA SALIERON: TikTok solo publica transacciones de un pedido
 * después de que se envía (25-sep-2026: 246 pedidos del día, por surtir o
 * esperando al repartidor, contestaron todos `total_count: 0`). Estos van
 * primero; los que aún no salen se preguntan al final, por si acaso.
 */
const ESTADOS_CON_TRANSACCIONES = ["PARTIALLY_SHIPPING", "IN_TRANSIT", "DELIVERED", "COMPLETED", "ON_HOLD"];
/**
 * Cuántos pedidos se le preguntan a finanzas por corrida (una llamada cada
 * uno, ~1/s). El tope real lo pone el tiempo que le quede a la corrida
 * (`msRestantes`); este número solo evita una consulta enorme.
 */
const LIQUIDACIONES_POR_CORRIDA = 250;
/** Un pedido del que TikTok aún no tiene transacciones se vuelve a preguntar cada 12 h. */
const REINTENTO_SIN_DATO_MS = 12 * 3_600_000;
/** Uno por liquidar se relee cada día: el monto cambia con devoluciones y ajustes. */
const RELECTURA_POR_LIQUIDAR_MS = 24 * 3_600_000;
/** Uno ya liquidado se relee cada semana, por si entra un reembolso después. */
const RELECTURA_LIQUIDADO_MS = 7 * 24 * 3_600_000;

/**
 * Pregunta a finanzas de TikTok cuánto va a pagar por cada pedido EN PIE
 * (`transaccionesDePedido`, versión 202501: trae también lo no liquidado)
 * y lo guarda tal cual en `pago_esperado` / `pago_estado` /
 * `pago_afiliado` / `pago_desglose`; si ya está liquidado, también en
 * `neto_recibido`. Decisión del dueño (25-sep-2026): nada se estima, es el
 * número de TikTok. Primero lo nunca leído (los que ya salieron, y dentro
 * de eso lo más nuevo), luego lo que toca releer. Las muestras no se
 * preguntan (liquidan 0). Si TikTok contesta que no hay permiso, se avisa
 * una vez y se deja de insistir en esta corrida.
 */
/**
 * El cron de PAGOS de TikTok (`/api/cron/tiktok-pagos`, cada hora), aparte
 * del sync de inventario y pedidos: lee la lista de lo que TikTok aún no
 * liquida (`leerSinLiquidar`) y, con el rato que quede, pedido por pedido
 * lo que toque releer (`liquidarPedidos`). No toma el candado
 * `tiktok-sync`: no escribe kardex ni publica nada, solo columnas de pago
 * en `tiktok_ordenes`. Constancia en `tiktok_sync_log` tarea `pagos`.
 */
/** Rato de cada corrida de pagos para los afiliados (unos 5 tramos de 3 días). */
const MS_AFILIADOS = 130_000;
/** Rato para la analítica de fuentes de venta: cuatro llamadas a lo más (reciente + 3 tramos). */
const MS_FUENTES = 40_000;
/** Rato para los LIVE propios: la lista por ventana y cuenta, los productos de cada live y sus pedidos. */
const MS_LIVES = 45_000;

export async function sincronizarPagosTikTok(
  admin: any,
  accountId: string,
  limiteMs = 280_000,
): Promise<{ porLiquidar: number; liquidados: number; avisos: string[] }> {
  const inicio = new Date().toISOString();
  const cliente = await clienteDeCuenta(admin, accountId, limiteMs);
  if (!cliente || !cliente.tienda.shopCipher) return { porLiquidar: 0, liquidados: 0, avisos: ["TikTok Shop no está conectado."] };
  const avisos: string[] = [];
  let porLiquidar = 0;
  let liquidados = 0;
  try {
    porLiquidar = await leerSinLiquidar(admin, accountId, cliente, avisos);
  } catch (err) {
    avisos.push(`Por liquidar: ${(err as Error).message}`);
  }
  // Quién trajo cada venta (creadores vs tienda), ANTES de las
  // liquidaciones y con su propio rato (`MS_AFILIADOS`): las liquidaciones
  // por pedido se comen todo lo que les den y el fondo de afiliados nunca
  // avanzaba (dueño, 1-oct-2026: «los números están incompletos»). Deja su
  // propio renglón `afiliados` en la bitácora.
  let afiliados: ResultadoAfiliados | null = null;
  const clienteAfiliados = await clienteDeCuenta(admin, accountId, Math.min(MS_AFILIADOS, cliente.msRestantes() - 60_000));
  if (clienteAfiliados && clienteAfiliados.msRestantes() > 40_000) {
    afiliados = await leerAfiliados(admin, accountId, clienteAfiliados).catch((err) => {
      avisos.push(`Afiliados: ${(err as Error).message}`);
      return null;
    });
    if (afiliados?.error) avisos.push(`Afiliados: ${afiliados.error}`);
  }
  // Por dónde se vendió (LIVE, video, tarjeta de producto): la analítica de
  // TikTok por día, con su propio rato corto (`MS_FUENTES`); deja su renglón
  // `fuentes-venta` en la bitácora (dueño, 4-nov-2026).
  let fuentes: ResultadoFuentes | null = null;
  const clienteFuentes = await clienteDeCuenta(admin, accountId, Math.min(MS_FUENTES, cliente.msRestantes() - 60_000));
  if (clienteFuentes && clienteFuentes.msRestantes() > 20_000) {
    fuentes = await leerFuentesDeVenta(admin, accountId, clienteFuentes).catch((err) => {
      avisos.push(`Fuentes de venta: ${(err as Error).message}`);
      return null;
    });
    if (fuentes?.error) avisos.push(`Fuentes de venta: ${fuentes.error}`);
  }
  // Mis LIVE: las sesiones propias con lo vendido en cada una y los pedidos
  // de la tienda de su ventana; bitácora `lives` (dueño, 13-nov-2026).
  let lives: ResultadoLives | null = null;
  const clienteLives = await clienteDeCuenta(admin, accountId, Math.min(MS_LIVES, cliente.msRestantes() - 60_000));
  if (clienteLives && clienteLives.msRestantes() > 20_000) {
    lives = await leerLives(admin, accountId, clienteLives).catch((err) => {
      avisos.push(`Mis LIVE: ${(err as Error).message}`);
      return null;
    });
    if (lives?.error) avisos.push(`Mis LIVE: ${lives.error}`);
  }
  // Los estados de cuenta: lo que TikTok cobra o abona FUERA de los pedidos
  // (ajustes); una lectura corta cada 3 h, antes de las liquidaciones que se
  // comen el tiempo que les den.
  try {
    await leerEstadosDeCuenta(admin, accountId, cliente, avisos);
  } catch (err) {
    avisos.push(`Estados de cuenta: ${(err as Error).message}`);
  }
  try {
    liquidados = await liquidarPedidos(admin, accountId, cliente, avisos);
  } catch (err) {
    avisos.push(`Liquidaciones: ${(err as Error).message}`);
  }
  await admin.from("tiktok_sync_log").insert({
    account_id: accountId,
    tarea: "pagos",
    inicio,
    fin: new Date().toISOString(),
    estado: avisos.length ? "con avisos" : "ok",
    detalle: {
      porLiquidar,
      liquidados,
      afiliados: afiliados ? { guardados: afiliados.guardados, creadores: afiliados.creadores, fondo: afiliados.fondo, llegoAlPrimero: afiliados.llegoAlPrimero } : null,
      fuentes: fuentes ? { guardados: fuentes.guardados, version: fuentes.version, ventanas: fuentes.ventanas.length } : null,
      lives: lives ? { guardados: lives.guardados, productos: lives.productosLeidos, pedidos: lives.pedidosArmados } : null,
      avisos,
    },
  });
  return { porLiquidar, liquidados, avisos };
}

/** Versión que se anota en `pago_desglose` cuando el dato salió de la lista de la tienda, no del pedido. */
const VERSION_SIN_LIQUIDAR = "sin-liquidar";
/** Páginas de la lista de sin liquidar por corrida (100 pedidos-renglón cada una, ~1 s por página). */
const PAGINAS_SIN_LIQUIDAR = 60;
/**
 * La lista completa se relee cada hora, no en cada corrida: son ~53
 * páginas (~50 s) y el número de TikTok casi no cambia entre corridas; el
 * 28-sep-2026 leerla en cada sync de 15 min (más 5,300 UPDATE uno por uno)
 * dejó el sync en 250–316 s y dos corridas se murieron por tiempo (504).
 */
const CADA_CUANTO_SIN_LIQUIDAR_MS = 50 * 60_000;
/** Pedidos por llamada al RPC que guarda los pagos (jsonb de ~1 KB por pedido). */
const PAGOS_POR_LOTE = 500;

/**
 * Lee la lista de transacciones NO liquidadas de toda la tienda
 * (`transaccionesSinLiquidar`), la agrupa por pedido y guarda en cada
 * pedido en pie lo que TikTok dice que va a pagar (`pago_esperado`,
 * `pago_estado = por_liquidar`, `pago_afiliado`, `pago_desglose` con
 * versión `sin-liquidar`). Un pedido ya LIQUIDADO no se toca: su número
 * es el del estado de cuenta. La primera página cruda (dos renglones) y
 * lo que contestó cada ruta que no sirvió quedan en `tiktok_sync_log`
 * (tarea `sin-liquidar`): es la única forma de ver con qué forma llega
 * y afinar la lectura sin abrir nada a mano. Devuelve cuántos pedidos
 * quedaron con dato.
 */
export async function leerSinLiquidar(db: DB, accountId: string, cliente: Cliente, avisos: string[]): Promise<number> {
  const inicio = new Date().toISOString();
  // Una lectura completa reciente (ok, sin quedarse sin tiempo) vale por una hora.
  const { data: ultima } = await db
    .from("tiktok_sync_log")
    .select("inicio, estado")
    .eq("account_id", accountId)
    .eq("tarea", "sin-liquidar")
    .eq("estado", "ok")
    .gte("inicio", new Date(Date.now() - CADA_CUANTO_SIN_LIQUIDAR_MS).toISOString())
    .limit(1);
  if (ultima?.length) return 0;
  const ahoraS = Math.floor(Date.now() / 1000);
  const renglones: any[] = [];
  let token: string | undefined;
  let paginas = 0;
  let primera: PaginaSinLiquidar | null = null;
  let seAcaboElTiempo = false;
  while (paginas < PAGINAS_SIN_LIQUIDAR) {
    if (cliente.msRestantes() < 20_000) {
      seAcaboElTiempo = true;
      break;
    }
    const pagina = await transaccionesSinLiquidar(cliente, { pageToken: token, pageSize: 100, desde: ahoraS - 90 * 86_400, hasta: ahoraS });
    if (!primera) primera = pagina;
    if (!pagina.ruta) break;
    paginas++;
    renglones.push(...pagina.renglones);
    token = pagina.siguiente;
    if (!token || !pagina.renglones.length) break;
  }
  const grupos = agruparPorPedido(renglones);
  let conDato = 0;
  const sinEntender: string[] = [];
  const filas: Record<string, unknown>[] = [];
  for (const [orderId, lista] of grupos) {
    const t = interpretarTransacciones({ sku_transactions: lista });
    if (!t) {
      sinEntender.push(orderId);
      continue;
    }
    filas.push({
      order_id: orderId,
      pago_esperado: t.pago,
      pago_afiliado: t.afiliado,
      liquidacion: { unsettled: lista },
      pago_desglose: {
        version: VERSION_SIN_LIQUIDAR,
        ruta: primera?.ruta ?? null,
        transacciones: t.transacciones,
        estados: t.estados,
        ingreso: t.ingreso,
        cargos: t.cargos,
        comision: t.comision,
        servicio: t.servicio,
        porPar: t.porPar,
        comisionTikTok: t.comisionTikTok,
        anuncios: t.anuncios,
        afiliado: t.afiliado,
        envio: t.envio,
        ivaRetenido: t.ivaRetenido,
        isrRetenido: t.isrRetenido,
        reembolsos: t.reembolsos,
        statementId: t.statementId,
      },
    });
  }
  // De un jalón en la base (RPC, migración 0098): un pedido ya liquidado no
  // se toca; un pedido que el ERP no conoce no cuenta.
  for (let i = 0; i < filas.length; i += PAGOS_POR_LOTE) {
    const { data, error } = await db.rpc("tiktok_guardar_pagos_por_liquidar", { p_account_id: accountId, p_filas: filas.slice(i, i + PAGOS_POR_LOTE) });
    if (error) throw new Error(`guardar pagos por liquidar: ${error.message}`);
    conDato += Number(data ?? 0);
  }
  const crudo = primera?.crudo as any;
  const lista = crudo ? listaDeTransacciones(crudo) : [];
  await db.from("tiktok_sync_log").insert({
    account_id: accountId,
    tarea: "sin-liquidar",
    inicio,
    fin: new Date().toISOString(),
    estado: primera?.ruta ? (seAcaboElTiempo ? "con avisos" : "ok") : "error",
    detalle: {
      ruta: primera?.ruta ?? null,
      paginas,
      renglones: renglones.length,
      pedidos: grupos.size,
      conDato,
      sinEntender: sinEntender.slice(0, 20),
      seAcaboElTiempo,
      llaves: crudo && typeof crudo === "object" ? Object.keys(crudo) : null,
      total: crudo?.total_count ?? null,
      primeros: lista.slice(0, 2),
      intentos: primera?.intentos ?? [],
    },
  });
  if (!primera?.ruta) {
    const ultimo = primera?.intentos.at(-1);
    avisos.push(`Por liquidar: ninguna ruta de «transacciones sin liquidar» contestó${ultimo ? ` (última: ${ultimo.ruta} → ${ultimo.error})` : ""}.`);
  } else if (seAcaboElTiempo) {
    avisos.push(`Por liquidar: se acabó el tiempo en la página ${paginas + 1}; la siguiente corrida sigue.`);
  }
  return conDato;
}

export async function liquidarPedidos(db: DB, accountId: string, cliente: Cliente, avisos: string[], tope = LIQUIDACIONES_POR_CORRIDA): Promise<number> {
  const ahoraMs = Date.now();
  const iso = (ms: number) => new Date(ahoraMs - ms).toISOString();
  const filtroPendientes = [
    "pago_leido_en.is.null",
    `and(pago_estado.eq.sin_dato,pago_leido_en.lt.${iso(REINTENTO_SIN_DATO_MS)})`,
    `and(pago_estado.eq.por_liquidar,pago_leido_en.lt.${iso(RELECTURA_POR_LIQUIDAR_MS)})`,
    `and(pago_estado.eq.liquidado,pago_leido_en.lt.${iso(RELECTURA_LIQUIDADO_MS)})`,
  ].join(",");
  const candidatos = async (estados: string[], limite: number) => {
    if (limite <= 0) return [];
    const { data } = await db
      .from("tiktok_ordenes")
      .select("order_id, pago_estado, pago_desglose")
      .eq("account_id", accountId)
      .eq("es_muestra", false)
      .in("estado", estados)
      .or(filtroPendientes)
      // Lo nunca leído primero y, dentro de eso, lo MÁS NUEVO primero: la
      // pantalla se mira por los últimos días y tiene que llenarse por ahí.
      .order("pago_leido_en", { ascending: true, nullsFirst: true })
      .order("fecha_creacion", { ascending: false })
      .limit(limite);
    return (data ?? []) as { order_id: string; pago_estado: string | null; pago_desglose: { version?: string } | null }[];
  };
  const salidos = await candidatos(ESTADOS_CON_TRANSACCIONES, tope);
  const sinSalir = await candidatos(ESTADOS_EN_PIE.filter((e) => !ESTADOS_CON_TRANSACCIONES.includes(e)), tope - salidos.length);
  const pendientes = [...salidos, ...sinSalir];
  let leidos = 0;
  let versionVieja = false;
  for (const p of pendientes) {
    if (cliente.msRestantes() < 10_000) break;
    const ahora = new Date().toISOString();
    try {
      const { transacciones: t, crudo, version } = await transaccionesDePedido(cliente, p.order_id);
      if (version === VERSION_TRANSACCIONES_VIEJA) versionVieja = true;
      const estado = estadoDePago(t);
      // Un pedido que ya tiene su «por liquidar» de la lista de la tienda
      // no se degrada a «sin dato» porque el endpoint por pedido conteste
      // vacío: por pedido TikTok no publica nada hasta que liquida.
      const traeDeLaLista = !t && p.pago_estado === "por_liquidar" && p.pago_desglose?.version === VERSION_SIN_LIQUIDAR;
      if (traeDeLaLista) {
        await db.from("tiktok_ordenes").update({ pago_leido_en: ahora }).eq("account_id", accountId).eq("order_id", p.order_id);
        continue;
      }
      // El crudo se guarda aunque no se haya entendido: es la única forma de
      // ver qué contesta TikTok y afinar la lectura.
      const cambios: Record<string, unknown> = {
        pago_leido_en: ahora,
        pago_estado: estado,
        liquidacion: crudo ?? null,
      };
      if (t) {
        cambios.pago_esperado = t.pago;
        cambios.pago_afiliado = t.afiliado;
        cambios.pago_desglose = {
          version,
          transacciones: t.transacciones,
          estados: t.estados,
          ingreso: t.ingreso,
          cargos: t.cargos,
          comision: t.comision,
          servicio: t.servicio,
          porPar: t.porPar,
          comisionTikTok: t.comisionTikTok,
          anuncios: t.anuncios,
          afiliado: t.afiliado,
          envio: t.envio,
          ivaRetenido: t.ivaRetenido,
          isrRetenido: t.isrRetenido,
          reembolsos: t.reembolsos,
          statementId: t.statementId,
        };
        if (t.liquidado) {
          cambios.neto_recibido = t.pago;
          cambios.liquidado_en = t.liquidadoEn ?? ahora;
          cambios.liquidacion_intento_en = ahora;
        }
      }
      await db.from("tiktok_ordenes").update(cambios).eq("account_id", accountId).eq("order_id", p.order_id);
      if (t) leidos++;
    } catch (err) {
      await db.from("tiktok_ordenes").update({ pago_leido_en: ahora, pago_estado: "sin_dato" }).eq("account_id", accountId).eq("order_id", p.order_id);
      const e = err as ErrorTikTok;
      // Sin permiso de finanzas (o ruta que no existe): no tiene caso seguir
      // pedido por pedido. Se dice una vez.
      if (e instanceof ErrorTikTok && (e.codigo === 105005 || e.codigo === 105002 || e.codigo === 404)) {
        avisos.push(`Finanzas de TikTok: ${e.message}. Falta el permiso de finanzas en la app o volver a autorizar la tienda.`);
        break;
      }
      avisos.push(`Pago del pedido ${p.order_id}: ${(err as Error).message}`);
    }
  }
  if (versionVieja) avisos.push("Finanzas de TikTok contestó con la versión vieja (202309): solo se ve lo ya liquidado, no lo por liquidar.");
  return leidos;
}

/** Supabase se atraganta con upserts enormes; se mandan de 500 en 500. */
async function guardarEnLotes(
  db: DB,
  tabla: string,
  filas: any[],
  onConflict: string,
): Promise<void> {
  const PASO = 500;
  for (let i = 0; i < filas.length; i += PASO) {
    const { error } = await db.from(tabla).upsert(filas.slice(i, i + PASO), { onConflict });
    if (error) throw new Error(`${tabla}: ${error.message}`);
  }
}

export { ErrorTikTok };
