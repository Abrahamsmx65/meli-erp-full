/**
 * El despacho de TikTok por CORTES.
 *
 * "Hacer corte" es la rutina de las 9 de la mañana: todo lo que está pagado
 * y sin salir se confirma en TikTok de un jalón, queda guardado como un
 * corte numerado, y de ese corte salen dos PDF que se pueden reimprimir
 * cuantas veces haga falta:
 *
 *   · las etiquetas de TikTok, en orden de modelo → color → talla, con
 *     "#n · SKU" estampado abajo a la derecha (lo demás intacto);
 *   · la lista de empaque, en el mismo orden y con los mismos números.
 *
 * TikTok no entrega la guía hasta que el envío está confirmado, así que
 * confirmar primero no es una decisión: es el único orden posible.
 */
import { PDFDocument, StandardFonts, rgb, type PDFPage } from "pdf-lib";
import { adquirirCandado, liberarCandado, porTandas, traerTodo, type DB } from "../datos/repos";
import { conCacheApp, guardarCacheApp, leerCacheAppGuardado } from "./cache-app";
import { alPuntoDeImpresora, codificar128, moduloParaTermica } from "../etiquetas/code128";
import { mapaAmazon } from "../etiquetas/resolver";
import { codigosMeliDeSku, indexarCodigosMeli, type IndiceCodigosMeli } from "../tiktok/codigos";
import { indexarAlias, resolverFnsku, type AliasColorAmazon } from "../tiktok/fnsku";
import { contarSinTiempo, corteQueContinua, ERROR_SIN_TIEMPO, erroresAlUnir, ordenarPorAntiguedad, partirEnTandas, type PendienteConFecha } from "../tiktok/lunes";
import { diaMx } from "../tiktok/ventas";
import { compactarPdf } from "../pdf/compactar";
import { pedidosQueVencenHoy, type PlazoEnvioDeCorte } from "../tiktok/plazos";
import {
  mismoFiltro,
  normalizarModelos,
  pedidosConModelos,
  pedidosDeMuestras,
  pedidosDeSoloModelos,
  pendientesPorModelo,
  resumirRetenidos,
  type PendientesPorModelo,
  type ResumenRetenidos,
  etiquetaDeModelos,
  normalizarColor,
} from "../tiktok/corte-modelos";
import { mismoVendedor, nombreDeVendedor, partirPorVendedor, pedidosDeVendedor } from "../tiktok/externos";
import { skusExternos } from "./tiktok-externos";
import { pdfListaDeEmpaque } from "../tiktok/empaque-pdf";
import { detectarLotes, loteDePaquete, type Lote } from "../tiktok/lotes";
import { anotarExito, anotarFallo, anotarSalto, avisoDeGuardia, crearGuardia, debePreguntar } from "../tiktok/recoleccion";
import {
  cancelarRenglones,
  MOTIVOS_SIN_STOCK,
  motivosDeCancelacion,
  motivosDeVendedor,
  motivosUsadosEnCancelaciones,
  motivoSinStock,
  esErrorDeParcial,
  enviarPaquete,
  etiquetaDePaquete,
  opcionesDeEntrega,
  paquetesDePedido,
  renglonesDelPaquete,
  type HorarioRecoleccion,
  type OpcionesEnvio,
} from "../tiktok/api";
import { autoBloqueos, decidirPedido, esBloqueoAutomatico, type RenglonBloqueable, type RenglonConPedido, type StockFisico } from "../tiktok/bloqueos";
import type { Cancelacion } from "../tiktok/api";
import { avisarParcialesSinCancelar, destinatarioFaltantes, type PedidoParcialSinCancelar } from "./tiktok-faltantes-correo";
import { estadoSalidas3pl } from "./tiktok-3pl";
import { apartadoBodegaDeSku, estanteDeSku, leerEstanteTikTok, type EstanteTikTok } from "./tiktok-bodega";
import {
  agruparPorModelo,
  clavePaquete,
  faltantesDePaquetes,
  yaSeEnvio,
  cambiosDeRelectura,
  codigoDeHoja,
  codigoDeOrden,
  necesitaFranja,
  numerosPreparados,
  renglonesDeEtiqueta,
  encajarEnEtiqueta,
  ETIQUETA_4X6,
  numerarConGuardada,
  ordenDeCorte,
  esFalloDeArmado,
  paquetesQueViajan,
  conRenglonesGuardados,
  renglonesGuardados,
  contarAvanceDeCortes,
  type AvanceCorte,
  ORDEN_ACTUAL,
  type OrdenPaquetes,
  type PaqueteDespacho,
  type PaqueteNumerado,
  PAQUETES_POR_TOMO,
  rangoDeTomo,
  tomosDeCorte,
} from "../tiktok/despacho";
import { efectoDeEstado } from "../tiktok/kardex";
import { clienteDeCuenta, sincronizarPedidosPorId } from "./tiktok";
import { urlSalidasIndusther } from "./tiktok-3pl";
import { empujarSalidasAl3pl, registrarSalidasDeCorte } from "./tiktok-3pl";

/**
 * El stock FÍSICO por SKU para la defensa automática del corte: el kardex
 * (saldo, con lo apartado adentro), el estante del 3PL y las salidas que
 * el 3PL aún no descuenta. `paresFisicos` en `tiktok/bloqueos.ts` los
 * junta con la misma regla con la que se publica: gana el menor.
 */
async function stockFisicoDeCuenta(admin: any, accountId: string): Promise<Map<string, StockFisico>> {
  const [inv, estante, salidas] = await Promise.all([
    traerTodo<any>(admin, "tiktok_inventario", "sku, saldo", (q) => q.eq("account_id", accountId)),
    leerEstanteTikTok(admin, accountId).catch((): EstanteTikTok => ({ pares: null, contadosDespues: new Set<string>(), sinEstante: new Set<string>() })),
    estadoSalidas3pl(admin, accountId).catch(() => ({ pendientes: new Map<string, number>(), confirmadas: new Map<string, number>() })),
  ]);
  const stock = new Map<string, StockFisico>();
  for (const r of inv ?? []) {
    const sku = String(r.sku);
    stock.set(sku, {
      sku,
      saldo: Number(r.saldo ?? 0),
      // Un SKU de vendedor externo (David) no tiene estante: manda su kardex.
      estante: estanteDeSku(estante, sku),
      salidasPendientes: salidas.pendientes.get(sku) ?? 0,
      contadoDespues: estante.contadosDespues.has(sku),
      apartadoBodega: apartadoBodegaDeSku(estante, sku),
    });
  }
  return stock;
}

/**
 * Los renglones de los pedidos con su fecha de venta, y los bloqueos que
 * la defensa automática decide sobre ellos. Devuelve los renglones YA con
 * `bloqueado` puesto (lo de a mano y lo automático) y la lista de lo
 * automático, para dejarle constancia en la base.
 */
/** Cuántos ids caben en un `.in()` sin que la URL pase del tope del gateway (~16 KB). */
const TANDA_IDS = 300;

async function renglonesConDefensa(
  admin: any,
  accountId: string,
  pendientes: PendienteConFecha[],
  /** true = corte SIN defensa: no se bloquea nada por stock y lo bloqueado solo se libera (decisión del dueño por corte) */
  sinDefensa = false,
): Promise<{
  porPedido: Map<string, RenglonConPedido[]>;
  automaticos: ReturnType<typeof autoBloqueos>;
  /** renglones con stock EN DUDA (la bodega dejó de reportar el SKU y el kardex aún tiene pares): el pedido se queda fuera, sin cancelar */
  enDuda: ReturnType<typeof autoBloqueos>;
  /** renglones que estaban bloqueados solos y ya no hace falta: llegó stock */
  liberados: string[];
}> {
  const ids = pendientes.map((p) => p.orderId);
  const porPedido = new Map<string, RenglonConPedido[]>();
  if (!ids.length) return { porPedido, automaticos: [], enDuda: [], liberados: [] };
  const fechaDe = new Map(pendientes.map((p) => [p.orderId, p.creadoEn]));
  // Por TANDAS de ids: con más de ~1,000 pedidos pendientes (el lunes
  // 28-sep-2026, 1,400) un solo .in() ponía 28 KB de ids en la URL y el
  // gateway de Supabase contestaba «Bad Request»; el corte y la simulación
  // se caían enteros antes de tocar TikTok.
  const [filas, stock] = await Promise.all([
    porTandas(ids, TANDA_IDS, (tanda) =>
      traerTodo<any>(
        admin,
        "tiktok_orden_items",
        "order_id, line_item_id, sku_id, sku_interno, seller_sku, cantidad, estado, bloqueado_en, bloqueo_motivo, bloqueo_resuelto_en",
        (q) => q.eq("account_id", accountId).in("order_id", tanda),
      ),
    ),
    stockFisicoDeCuenta(admin, accountId),
  ]);
  // Un bloqueo AUTOMÁTICO vigente no se hereda: se vuelve a decidir con el
  // stock de hoy (si llegó mercancía, el pedido sale). Uno a mano sí se queda.
  const autoPrevio = new Set<string>(
    (filas ?? [])
      .filter((i: any) => i.bloqueado_en && !i.bloqueo_resuelto_en && esBloqueoAutomatico(i.bloqueo_motivo))
      .map((i: any) => String(i.line_item_id)),
  );
  const todos: RenglonConPedido[] = (filas ?? []).map((i: any) => ({
    orderId: String(i.order_id),
    creadoEn: fechaDe.get(String(i.order_id)) ?? null,
    lineItemId: String(i.line_item_id),
    skuId: i.sku_id ? String(i.sku_id) : null,
    sku: String(i.sku_interno ?? i.seller_sku ?? "(sin SKU)"),
    cantidad: Number(i.cantidad ?? 1),
    estado: i.estado ?? null,
    bloqueado: Boolean(i.bloqueado_en) && !i.bloqueo_resuelto_en && !esBloqueoAutomatico(i.bloqueo_motivo),
  }));
  // Sin defensa, el dueño decidió confirmar aunque el stock diga cero (los
  // pares suelen estar: un estante que Industher dejó de reportar, una
  // caja que ya llegó): ningún bloqueo automático nuevo y los vigentes se
  // liberan. Los bloqueos a mano se respetan igual.
  const decididos = sinDefensa ? [] : autoBloqueos(todos, stock);
  // Lo EN DUDA no se bloquea (bloquear = cancelar en TikTok): el pedido
  // entero se queda fuera del corte y se declara. Ver `stockEnDuda`.
  const enDuda = decididos.filter((a) => a.enDuda);
  const automaticos = decididos.filter((a) => !a.enDuda);
  const auto = new Set(automaticos.map((a) => a.lineItemId));
  for (const r of todos) {
    if (auto.has(r.lineItemId)) r.bloqueado = true;
    const l = porPedido.get(r.orderId) ?? [];
    l.push(r);
    porPedido.set(r.orderId, l);
  }
  const liberados = [...autoPrevio].filter((id) => !auto.has(id));
  return { porPedido, automaticos, enDuda, liberados };
}

/** Lo que entra en un corte: pagado sin salir, o ya salido pero sin corte. */
const ESTADOS_DESPACHABLES = new Set(["AWAITING_SHIPMENT", "PARTIALLY_SHIPPING", "AWAITING_COLLECTION"]);

export interface ResultadoCorte {
  /** null cuando NINGÚN pedido entró: no se guarda un corte vacío */
  corteId: number | null;
  numero: number | null;
  pedidos: number;
  pares: number;
  /** pedidos que NO entraron al corte, con el motivo; un `orderId` vacío es un aviso del corte entero */
  errores: { orderId: string; error: string }[];
  publicados: number;
  /** paquetes que salieron como entrega en paquetería aunque se pidió recolección */
  dropOff: number;
  /** renglones bloqueados que TikTok canceló (defensa): pedido, SKU y pares; `completo` si se canceló todo el pedido */
  cancelados: { orderId: string; sku: string; pares: number; completo: boolean }[];
  /** cómo le fue a la salida hacia el 3PL */
  al3pl: { mandadas: number; confirmadas: number; paresConfirmados?: number; error: string | null; sinEndpoint: boolean };
  /** true si este corte se UNIÓ a uno de hoy que había dejado pedidos por tiempo (no se abrió otro) */
  unido?: boolean;
  /** filtro de modelos con el que se hizo (corte por modelo); null = corte general */
  modelos?: string[] | null;
  /** filtro de color dentro del modelo (corte por color); «(revueltos)» = los del modelo con varios SKU; null = sin color */
  color?: string | null;
  /** de quién es el corte: null = el dueño, 'david' = el vendedor externo */
  vendedor?: string | null;
  /** true = corte de MUESTRAS: solo las muestras gratis (dueño, 22-oct-2026) */
  muestras?: boolean;
  /** true = corte de lo que VENCE HOY: solo los pedidos cuyo plazo de confirmación cae hoy o ya venció (dueño, 10-dic-2026) */
  venceHoy?: boolean;
}

/**
 * Cuántas guías se le piden a TikTok A LA VEZ. Con 3, cada obrero tardaba
 * ~3 s por guía (pedir el enlace, bajar el PDF del CDN, guardarlo en el
 * bucket) y el corte entero salía a ~1 guía por segundo: 611 guías eran
 * 10 minutos de descarga. Con 8 el ritmo sube a varias por segundo; si
 * TikTok limita (429), el cliente espera y reintenta solo.
 */
const GUIAS_A_LA_VEZ = 8;

/** Corre `fn` sobre `items` con a lo más `n` a la vez, en orden de arranque. */
async function enParalelo<T>(items: T[], n: number, fn: (item: T, i: number) => Promise<void>): Promise<void> {
  let siguiente = 0;
  const obreros = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (siguiente < items.length) {
      const i = siguiente++;
      await fn(items[i], i);
    }
  });
  await Promise.all(obreros);
}

/** Las equivalencias de color TikTok → Amazon de la cuenta, ya indexadas. */
export async function aliasAmazonDeCuenta(db: DB, accountId: string): Promise<Map<string, string>> {
  const filas = await traerTodo<any>(db, "tiktok_alias_amazon", "modelo, color_tiktok, color_amazon", (q) =>
    q.eq("account_id", accountId),
  );
  const alias: AliasColorAmazon[] = (filas ?? []).map((f: any) => ({
    modelo: String(f.modelo),
    colorTikTok: String(f.color_tiktok),
    colorAmazon: String(f.color_amazon),
  }));
  return indexarAlias(alias);
}

/** Clave y frescura del catálogo de códigos Full masticado. */
const CLAVE_CODIGOS_FULL = "codigos-full";
const TTL_CODIGOS_FULL = 30 * 60_000;

/** Los pares (SKU, código Full) de los DOS catálogos de MELI, tal cual. */
async function paresCodigosFull(db: DB, accountId: string): Promise<[string, string][]> {
  const vacio = () => [] as any[];
  const [calzado, fundas] = await Promise.all([
    traerTodo<any>(db, "skus", "sku, inventory_id", (q) =>
      q.eq("account_id", accountId).not("inventory_id", "is", null),
    ).catch(vacio),
    traerTodo<any>(db, "yz_skus", "sku, inventory_id", (q) => q.not("inventory_id", "is", null)).catch(vacio),
  ]);
  return [...(calzado ?? []), ...(fundas ?? [])]
    .filter((f: any) => f?.sku && f?.inventory_id)
    .map((f: any) => [String(f.sku), String(f.inventory_id)] as [string, string]);
}

/**
 * Los códigos Full de MELI de los dos catálogos: el de calzado (`skus`, de
 * esta cuenta) y el de fundas (`yz_skus`). Son la OTRA etiqueta que puede
 * traer pegada la caja, así que la estación de preparar también los acepta.
 *
 * Los DOS catálogos entran COMPLETOS y con los tres amarres del ERP
 * (canónico, ordenado y aplastado): cómo esté escrito el SKU en cada cuenta
 * no tiene por qué importar, lo que importa es que el código sea de ese
 * producto. Como son ~17 mil variantes entre las dos, el catálogo se mastica
 * y se guarda (`app_cache`, clave `codigos-full`, media hora): la pantalla
 * lee un renglón. Si el caché o alguna tabla falla, se calcula al vuelo y,
 * en el peor caso, se escanea el FNSKU como siempre.
 */
export async function codigosMeliDeCuenta(db: DB, accountId: string): Promise<IndiceCodigosMeli> {
  let pares: [string, string][] = [];
  try {
    pares = await conCacheApp(db, accountId, CLAVE_CODIGOS_FULL, TTL_CODIGOS_FULL, () =>
      paresCodigosFull(db, accountId),
    );
  } catch {
    pares = await paresCodigosFull(db, accountId).catch(() => []);
  }
  return indexarCodigosMeli(pares.map(([sku, inventoryId]) => ({ sku, inventoryId })));
}

/** Bucket privado donde se guardan las guías (una por paquete) y el PDF del corte. */
export const BUCKET_GUIAS = "tiktok-guias";

/** El primer horario que todavía no pasó; si todos pasaron, el último. */
export function primerHorario(horarios: HorarioRecoleccion[]): HorarioRecoleccion | null {
  if (!horarios.length) return null;
  const ahora = Math.floor(Date.now() / 1000);
  const ordenados = [...horarios].sort((a, b) => a.inicio - b.inicio);
  return ordenados.find((h) => h.fin > ahora) ?? ordenados[ordenados.length - 1];
}

/**
 * Los pedidos que entrarían en el siguiente corte, con la fecha en que se
 * vendieron. DE UN VENDEDOR: null = el dueño; 'david' = el vendedor externo.
 * Un pedido con ALGÚN par de un vendedor externo es suyo (el mixto también,
 * decisión del dueño, 11-oct-2026); lo demás es del dueño. Sin nada ligado,
 * todo es del dueño y no se lee nada de más.
 */
export async function pendientesDeCorte(db: DB, accountId: string, vendedor: string | null = null): Promise<PendienteConFecha[]> {
  return (await pendientesPartidos(db, accountId, vendedor)).pendientes;
}

/** Clave en `app_cache` de los modelos retenidos (preventa). */
export const CLAVE_RETENIDOS = "tiktok:retenidos";

interface ConfigRetenidos {
  modelos: string[];
  actualizadoEn: string;
}

/** Los modelos RETENIDOS de los cortes (preventa), normalizados; vacío = nada retenido. */
export async function modelosRetenidos(db: DB, accountId: string): Promise<string[]> {
  const g = await leerCacheAppGuardado<ConfigRetenidos>(db, accountId, CLAVE_RETENIDOS).catch(() => null);
  return g?.estado === "encontrado" ? normalizarModelos(g.valor.datos?.modelos) : [];
}

/** Guarda la lista de modelos retenidos (la reemplaza completa). */
export async function guardarModelosRetenidos(db: DB, accountId: string, modelos: unknown): Promise<string[]> {
  const lista = normalizarModelos(modelos);
  await guardarCacheApp(db, accountId, CLAVE_RETENIDOS, { modelos: lista, actualizadoEn: new Date().toISOString() } satisfies ConfigRetenidos, 0);
  return lista;
}

/**
 * Los pendientes de un vendedor PARTIDOS en lo que entra al corte y lo
 * RETENIDO (preventa, dueño, 23-nov-2026: «que no me lo metas a los cortes
 * de despacho por ninguna manera»): un pedido con algún par de un modelo
 * retenido se queda fuera de todo corte y de su defensa. Todo lo que arma
 * un corte pasa por `pendientesDeCorte`, así que con quitarlo aquí no hay
 * camino por el que entre; los pedidos siguen apartando en el kardex.
 */
export async function pendientesPartidos(
  db: DB,
  accountId: string,
  vendedor: string | null = null,
): Promise<{ pendientes: PendienteConFecha[]; retenidos: ResumenRetenidos; pedidosRetenidos: PendienteConFecha[] }> {
  const filas = await traerTodo<any>(db, "tiktok_ordenes", "order_id, estado, corte_id, fecha_creacion, es_muestra, vence_confirmar_en", (q) =>
    q.eq("account_id", accountId).is("corte_id", null),
  );
  // Lo más viejo primero: si el corte se queda sin tiempo, lo que sobra es
  // lo más reciente, nunca lo que ya casi cumple las 48 horas.
  const todos = ordenarPorAntiguedad(
    (filas ?? [])
      .filter((o: any) => ESTADOS_DESPACHABLES.has(String(o.estado).toUpperCase()))
      .map((o: any) => ({ orderId: o.order_id, estado: o.estado, creadoEn: o.fecha_creacion ?? null, esMuestra: o.es_muestra === true, venceConfirmarEn: o.vence_confirmar_en ?? null })),
  );
  const [externos, retenidosLista] = await Promise.all([skusExternos(db, accountId), modelosRetenidos(db, accountId)]);
  const sinRetenidos: ResumenRetenidos = { modelos: retenidosLista, pedidos: 0, pares: 0, porModelo: retenidosLista.map((m) => ({ modelo: m, pedidos: 0, pares: 0 })) };
  if (!externos.size && !retenidosLista.length) return { pendientes: vendedor ? [] : todos, retenidos: sinRetenidos, pedidosRetenidos: [] };
  const renglones = await renglonesLigerosDe(db, accountId, todos);
  let delVendedor = todos;
  if (externos.size) {
    const vendedorDe = partirPorVendedor(renglones, externos);
    delVendedor = pedidosDeVendedor(todos, vendedorDe, vendedor ?? null);
  } else if (vendedor) {
    delVendedor = [];
  }
  if (!retenidosLista.length) return { pendientes: delVendedor, retenidos: sinRetenidos, pedidosRetenidos: [] };
  const fuera = pedidosConModelos(renglones, retenidosLista);
  const renglonesDelVendedor = new Map(delVendedor.map((p) => [p.orderId, renglones.get(p.orderId) ?? []]));
  const retenidosDelVendedor = new Set([...fuera].filter((id) => renglonesDelVendedor.has(id)));
  return {
    pendientes: delVendedor.filter((p) => !fuera.has(p.orderId)),
    retenidos: resumirRetenidos(renglonesDelVendedor, retenidosLista, retenidosDelVendedor),
    // Los pedidos retenidos de este vendedor, con su plazo: la pantalla enseña
    // hasta cuándo deja TikTok confirmarlos aunque no entren a ningún corte.
    pedidosRetenidos: delVendedor.filter((p) => fuera.has(p.orderId)),
  };
}

/** Los renglones (SKU y pares) de cada pedido pendiente, sin defensa: para decidir qué modelos lleva cada uno. */
async function renglonesLigerosDe(db: DB, accountId: string, pendientes: PendienteConFecha[]): Promise<Map<string, { sku: string; cantidad: number }[]>> {
  const porPedido = new Map<string, { sku: string; cantidad: number }[]>();
  const ids = pendientes.map((p) => p.orderId);
  if (!ids.length) return porPedido;
  const filas = await porTandas(ids, TANDA_IDS, (tanda) =>
    traerTodo<any>(db, "tiktok_orden_items", "order_id, sku_interno, seller_sku, cantidad", (q) => q.eq("account_id", accountId).in("order_id", tanda)),
  );
  for (const i of filas ?? []) {
    const id = String(i.order_id);
    const lista = porPedido.get(id) ?? [];
    lista.push({ sku: String(i.sku_interno ?? i.seller_sku ?? "(sin SKU)"), cantidad: Number(i.cantidad ?? 1) });
    porPedido.set(id, lista);
  }
  for (const id of ids) if (!porPedido.has(id)) porPedido.set(id, []);
  return porPedido;
}

/**
 * Los pendientes de corte con el filtro de MODELO aplicado (corte por
 * modelo, 5-oct-2026): solo los pedidos cuyos pares son todos de UN modelo
 * de la lista; los revueltos se quedan para el corte general. Sin filtro,
 * todos.
 */
export async function pendientesDeCorteFiltrados(
  db: DB,
  accountId: string,
  soloModelos?: string[] | null,
  vendedor: string | null = null,
  /** corte de MUESTRAS: solo las muestras gratis (dueño, 22-oct-2026) */
  soloMuestras = false,
  /** corte por COLOR dentro del modelo (dueño, 7-dic-2026): un color o «(revueltos)»; solo con UN modelo */
  soloColor: string | null = null,
  /** corte de lo que VENCE HOY (dueño, 10-dic-2026): solo los pedidos cuyo plazo de confirmación cae hoy en México o ya venció */
  soloVencenHoy = false,
): Promise<{ pendientes: PendienteConFecha[]; todos: PendienteConFecha[]; modelos: string[]; muestras: boolean; color: string | null; venceHoy: boolean }> {
  const todos = await pendientesDeCorte(db, accountId, vendedor);
  const modelos = normalizarModelos(soloModelos);
  const color = colorDelFiltro(modelos, soloColor);
  const base = pedidosQueVencenHoy(pedidosDeMuestras(todos, soloMuestras), soloVencenHoy);
  if (!modelos.length) return { pendientes: base, todos, modelos, muestras: soloMuestras, color, venceHoy: soloVencenHoy };
  const renglones = await renglonesLigerosDe(db, accountId, base);
  const entran = pedidosDeSoloModelos(renglones, modelos, color);
  return { pendientes: base.filter((p) => entran.has(p.orderId)), todos, modelos, muestras: soloMuestras, color, venceHoy: soloVencenHoy };
}

/** El filtro de color solo vale con UN modelo; con varios o sin modelo se ignora. */
function colorDelFiltro(modelos: string[], soloColor: unknown): string | null {
  return modelos.length === 1 ? normalizarColor(soloColor) : null;
}

/** El aviso cuando el filtro no deja nada que cortar. */
function sinPendientesCon(modelos: string[], soloMuestras: boolean, vendedor: string | null, color: string | null = null, soloVencenHoy = false): string {
  const que = modelos.length ? (etiquetaDeModelos(modelos, color) ?? "").replace(/^solo /, "") : "";
  if (soloVencenHoy) {
    const de = modelos.length ? ` que sean solo de ${que}` : "";
    return soloMuestras ? `No hay muestras que venzan hoy${de}.` : `No hay pedidos que venzan hoy (ni vencidos)${de}; lo que no tiene plazo leído no entra.`;
  }
  if (soloMuestras) return modelos.length ? `No hay muestras por despachar que sean solo de ${que}.` : "No hay muestras por despachar.";
  if (modelos.length) return `No hay pedidos por despachar que sean solo de ${que}.`;
  return vendedor ? `No hay pedidos de ${nombreDeVendedor(vendedor)} por despachar.` : "No hay pedidos por despachar.";
}

/** Cuántos pendientes son de un solo modelo, por modelo (el selector de «corte por modelo»). */
export async function pendientesPorModeloDeCuenta(
  db: DB,
  accountId: string,
  /** los pendientes ya leídos (la pantalla los tiene): no se leen dos veces */
  yaLeidos?: PendienteConFecha[],
  vendedor: string | null = null,
): Promise<PendientesPorModelo> {
  const pendientes = yaLeidos ?? (await pendientesDeCorte(db, accountId, vendedor));
  return pendientesPorModelo(await renglonesLigerosDe(db, accountId, pendientes));
}

/** Los estados de un pedido cortado que ya no falta aunque nadie lo haya escaneado. */
const ESTADOS_RESUELTOS = ["CANCELLED", "CANCEL", "IN_TRANSIT", "DELIVERED", "COMPLETED"];

/**
 * El avance (preparados, cancelados, enviados sin escanear) de los cortes
 * que la pantalla enseña, y SOLO de esos: antes Despacho bajaba las ~16 mil
 * preparaciones y los ~16 mil pedidos cortados de toda la historia para
 * contar 30 cortes. Primero el RPC agrupado (`tiktok_avance_cortes`,
 * migración 0120); si no contesta (aún no aplicado, permisos), las mismas
 * lecturas de antes acotadas a esos cortes. Lanza si las dos fallan.
 */
export async function avanceDeCortes(db: DB, accountId: string, corteIds: number[]): Promise<Map<number, AvanceCorte>> {
  const ids = [...new Set(corteIds.filter((id) => Number.isFinite(id)))];
  if (!ids.length) return new Map();
  try {
    const { data, error } = await db.rpc("tiktok_avance_cortes", { p_account: accountId, p_cortes: ids });
    if (error) throw new Error(error.message);
    const avance = new Map<number, AvanceCorte>();
    for (const r of (data ?? []) as any[]) {
      avance.set(Number(r.corte_id), {
        preparados: Number(r.preparados ?? 0),
        cancelados: Number(r.cancelados ?? 0),
        enviados: Number(r.enviados ?? 0),
      });
    }
    return avance;
  } catch (err) {
    console.error("tiktok_avance_cortes (se cuenta renglón por renglón):", (err as Error).message);
  }
  const [prep, ordenes] = await Promise.all([
    traerTodo<{ corte_id: number; order_id: string }>(db, "tiktok_preparaciones", "corte_id, order_id", (q) =>
      q.eq("account_id", accountId).in("corte_id", ids),
    ),
    traerTodo<{ corte_id: number; order_id: string; estado: string }>(db, "tiktok_ordenes", "corte_id, order_id, estado", (q) =>
      q.eq("account_id", accountId).in("corte_id", ids).in("estado", ESTADOS_RESUELTOS),
    ),
  ]);
  return contarAvanceDeCortes(prep, ordenes);
}

/**
 * La primera y la última constancia de preparado de cada corte (RPC
 * `tiktok_tiempos_cortes`, migración 0126): Despacho enseña la diferencia
 * como el tiempo que tomó preparar el corte (dueño, 9-oct-2026). Si la
 * lectura falla, mapa vacío: el tiempo simplemente no se enseña.
 */
export async function tiemposDeCortes(
  db: DB,
  accountId: string,
  corteIds: number[],
): Promise<Map<number, { primera: string; ultima: string }>> {
  const ids = [...new Set(corteIds.filter((id) => Number.isFinite(id)))];
  const tiempos = new Map<number, { primera: string; ultima: string }>();
  if (!ids.length) return tiempos;
  try {
    const { data, error } = await db.rpc("tiktok_tiempos_cortes", { p_account: accountId, p_cortes: ids });
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as any[]) {
      if (!r.primera_prep || !r.ultima_prep) continue;
      tiempos.set(Number(r.corte_id), { primera: String(r.primera_prep), ultima: String(r.ultima_prep) });
    }
  } catch (err) {
    console.error("tiktok_tiempos_cortes:", (err as Error).message);
    return new Map();
  }
  return tiempos;
}

/**
 * FECHA MÁXIMA DE ENVÍO por corte (RPC `tiktok_plazos_cortes`, migración
 * 0173): por cada corte, cuántos pedidos vivos vencen cada día según el plazo
 * de recolección de TikTok (día de México; null = sin plazo leído). Dueño,
 * 11-dic-2026: «que diga al lado la fecha máxima de envío que se tiene que
 * mandar; si hay diferentes fechas, 100 paquetes hasta tal fecha y 100
 * hasta tal». Si la lectura falla, el mapa sale vacío y la pantalla no
 * enseña nada (nunca una fecha inventada).
 */
export async function plazosDeCortes(db: DB, accountId: string, corteIds: number[]): Promise<Map<number, PlazoEnvioDeCorte[]>> {
  const ids = [...new Set(corteIds.filter((id) => Number.isFinite(id)))];
  const salida = new Map<number, PlazoEnvioDeCorte[]>();
  if (!ids.length) return salida;
  try {
    const { data, error } = await db.rpc("tiktok_plazos_cortes", { p_account: accountId, p_cortes: ids });
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as any[]) {
      const id = Number(r.corte_id);
      const lista = salida.get(id) ?? [];
      lista.push({ dia: r.dia ? String(r.dia).slice(0, 10) : null, pedidos: Number(r.pedidos ?? 0) });
      salida.set(id, lista);
    }
  } catch (err) {
    console.error("tiktok_plazos_cortes:", (err as Error).message);
    return new Map();
  }
  return salida;
}

/**
 * Cuántos paquetes de esos cortes tienen constancia de preparado DESDE
 * `desdeIso` (el inicio de hoy en México: «paquetes preparados hoy» arriba de
 * Despacho; dueño, 11-dic-2026). Cuenta renglones de `tiktok_preparaciones`
 * por el índice (cuenta, corte); null si la lectura falla, para que la
 * pantalla lo diga en vez de pintar un cero.
 */
export async function preparadosDesde(db: DB, accountId: string, corteIds: number[], desdeIso: string): Promise<number | null> {
  const ids = [...new Set(corteIds.filter((id) => Number.isFinite(id)))];
  if (!ids.length) return 0;
  try {
    const cuentas = await porTandas(ids.map(String), 100, async (tanda) => {
      const { count, error } = await db
        .from("tiktok_preparaciones")
        .select("id", { count: "exact", head: true })
        .eq("account_id", accountId)
        .in("corte_id", tanda.map(Number))
        .gte("preparado_en", desdeIso);
      if (error) throw new Error(error.message);
      return [Number(count ?? 0)];
    });
    return cuentas.reduce((a, b) => a + b, 0);
  } catch (err) {
    console.error("preparados de hoy:", (err as Error).message);
    return null;
  }
}

/**
 * Confirma en TikTok todos los envíos pendientes y los deja en un corte.
 * Un pedido que TikTok rechace se anota y se queda fuera del corte (entra
 * al siguiente cuando se arregle); los demás siguen.
 */
export async function hacerCorte(
  admin: any,
  accountId: string,
  opciones: {
    handover: OpcionesEnvio["handover"];
    creadoPor?: string | null;
    /** si viene, el corte se hace SOLO con estos pedidos (el corte del lunes) */
    soloPedidos?: string[];
    /** cuánto tiempo puede gastar con TikTok (el corte partido reparte el rato) */
    msDisponibles?: number;
    /** confirmar TODO aunque no haya stock físico: sin bloqueos automáticos (decisión del dueño, 21-sep-2026) */
    sinDefensa?: boolean;
    /** corte por MODELO: solo los pedidos de UN solo modelo de esta lista; los revueltos se quedan para el corte general */
    soloModelos?: string[] | null;
    /**
     * false = NO unirse al corte de hoy del mismo filtro salvo que continúe
     * uno «por tiempo» (la segunda tanda del corte lunes, que es de HOY y
     * va aparte). Por omisión, un corte por modelo se une al de hoy del
     * mismo modelo si nadie le ha preparado nada.
     */
    unirAlDeHoy?: boolean;
    /** de quién es el corte: null = el dueño; 'david' = solo los pedidos con algún par del vendedor externo */
    vendedor?: string | null;
    /** corte de MUESTRAS: solo las muestras gratis; sin esto van revueltas con lo demás (dueño, 22-oct-2026) */
    soloMuestras?: boolean;
    /** corte por COLOR dentro del modelo (dueño, 7-dic-2026): un color o «(revueltos)»; solo con UN modelo en `soloModelos` */
    soloColor?: string | null;
    /** corte de lo que VENCE HOY (dueño, 10-dic-2026): solo los pedidos cuyo plazo de confirmación cae hoy en México o ya venció */
    soloVencenHoy?: boolean;
  },
): Promise<ResultadoCorte> {
  const cliente = await clienteDeCuenta(admin, accountId, opciones.msDisponibles ?? MS_CORTE);
  if (!cliente || !cliente.tienda.shopCipher) throw new Error("TikTok Shop no está conectado.");

  const vendedor = opciones.vendedor ?? null;
  const todos = await pendientesDeCorte(admin, accountId, vendedor);
  const filtro = opciones.soloPedidos ? new Set(opciones.soloPedidos) : null;
  let pendientes = filtro ? todos.filter((p) => filtro.has(p.orderId)) : todos;
  const soloModelos = normalizarModelos(opciones.soloModelos);
  const soloColor = colorDelFiltro(soloModelos, opciones.soloColor);
  const soloMuestras = opciones.soloMuestras === true;
  const soloVencenHoy = opciones.soloVencenHoy === true;
  if (!pendientes.length) throw new Error(sinPendientesCon([], false, vendedor));

  const errores: { orderId: string; error: string }[] = [];

  // Los renglones de cada pedido ANTES de confirmar, ya con la DEFENSA
  // AUTOMÁTICA aplicada: un SKU sin stock físico para todos los pedidos
  // que lo piden se bloquea solo (los más nuevos primero), se cancela en
  // TikTok y se confirma lo demás. De aquí salen también los pares del
  // corte y las salidas al 3PL, ya sin lo cancelado.
  // La defensa se decide sobre TODOS los pendientes aunque el corte sea
  // por modelo: «el que compró primero se lleva el par» vale igual si su
  // paquete va en otro corte. Luego se recorta a lo que entra.
  const defensa = await renglonesConDefensa(admin, accountId, pendientes, Boolean(opciones.sinDefensa));
  let renglonesPorPedido = defensa.porPedido;
  let automaticos = defensa.automaticos;
  let liberados = defensa.liberados;
  const enDuda = defensa.enDuda;
  if (soloModelos.length || soloMuestras || soloVencenHoy) {
    // Corte por MODELO (dueño, 5-oct-2026): solo los paquetes de UN solo
    // modelo de la lista; un paquete revuelto se va con el corte general.
    // Corte de MUESTRAS (22-oct-2026): solo las muestras gratis. La defensa
    // ya se decidió sobre TODOS; aquí solo se recorta lo que entra.
    // Corte por COLOR (7-dic-2026): dentro del modelo, solo los de un SKU de
    // ese color, o solo los revueltos del modelo (varios SKU).
    // Corte de lo que VENCE HOY (10-dic-2026): solo los pedidos cuyo plazo
    // de TikTok para confirmar cae hoy en México o ya pasó.
    const porModelo = soloModelos.length ? pedidosDeSoloModelos(renglonesPorPedido, soloModelos, soloColor) : null;
    const entran = new Set(pedidosQueVencenHoy(pedidosDeMuestras(pendientes, soloMuestras), soloVencenHoy).map((p) => p.orderId));
    if (porModelo) for (const id of [...entran]) if (!porModelo.has(id)) entran.delete(id);
    pendientes = pendientes.filter((p) => entran.has(p.orderId));
    if (!pendientes.length) throw new Error(sinPendientesCon(soloModelos, soloMuestras, vendedor, soloColor, soloVencenHoy));
    renglonesPorPedido = new Map([...renglonesPorPedido].filter(([id]) => entran.has(id)));
    automaticos = automaticos.filter((a) => entran.has(a.orderId));
    const lineasDelCorte = new Set([...renglonesPorPedido.values()].flat().map((r) => r.lineItemId));
    liberados = liberados.filter((id) => lineasDelCorte.has(id));
  }
  if (opciones.sinDefensa) {
    // Constancia en el corte: se confirmó sin mirar el stock.
    errores.push({
      orderId: "",
      error: liberados.length
        ? `Corte SIN defensa: se confirmó todo aunque no hubiera stock físico; ${liberados.length} ${liberados.length === 1 ? "renglón bloqueado se liberó" : "renglones bloqueados se liberaron"}.`
        : "Corte SIN defensa: se confirmó todo sin mirar el stock físico.",
    });
  }
  if (automaticos.length) {
    // Constancia del bloqueo automático, con su motivo, antes de tocar TikTok.
    for (const a of automaticos) {
      await admin
        .from("tiktok_orden_items")
        .update({ bloqueado_en: new Date().toISOString(), bloqueo_motivo: a.motivo, bloqueo_resultado: null, bloqueo_resuelto_en: null })
        .eq("account_id", accountId)
        .eq("line_item_id", a.lineItemId);
    }
  }
  if (liberados.length) {
    // Llegó stock: el bloqueo de la vez pasada ya no aplica y el pedido entra.
    await admin
      .from("tiktok_orden_items")
      .update({
        bloqueo_resultado: opciones.sinDefensa ? "liberado: corte sin defensa (decisión del dueño)" : "liberado: ya hay stock",
        bloqueo_resuelto_en: new Date().toISOString(),
      })
      .eq("account_id", accountId)
      .in("line_item_id", liberados);
  }
  const filasRenglones = [...renglonesPorPedido.values()].flat();
  /** lo que queda vivo de cada pedido confirmado (sin lo cancelado) */
  const vivosPorPedido = new Map<string, RenglonBloqueable[]>();
  const cancelados: ResultadoCorte["cancelados"] = [];
  /** pedidos cancelados completos: se releen para que el kardex los revierta */
  const canceladosCompletos: string[] = [];
  // El motivo de cancelación se le pregunta a TikTok POR PEDIDO (aftersale
  // eligibility); las claves fijas de su documentación quedan de respaldo
  // por si no contesta nada. La primera respuesta cruda se guarda en la
  // bitácora: su forma exacta no está documentada en ningún SDK público.
  // Los motivos que TikTok ya aceptó en esta tienda van PRIMERO: son la
  // única lista fiable para el mercado (ver `motivosUsadosEnCancelaciones`).
  // Las claves fijas de la documentación quedan al final, de respaldo.
  let aprendidos: string[] = [];
  if (automaticos.length || filasRenglones.some((r) => r.bloqueado)) {
    try {
      aprendidos = motivosDeVendedor(await motivosUsadosEnCancelaciones(cliente));
    } catch {
      aprendidos = [];
    }
  }
  const motivos = [...new Set([...aprendidos, ...MOTIVOS_SIN_STOCK])];
  let elegibilidadCruda: { orderId: string; crudo: unknown } | null = null;
  /** pedidos grandes que TikTok no dejó cancelar parcial: se avisan por correo a quien despacha */
  const parciales: PedidoParcialSinCancelar[] = [];
  const constancia = async (lineItemIds: string[], resultado: string) => {
    if (!lineItemIds.length) return;
    await admin
      .from("tiktok_orden_items")
      .update({ bloqueo_resultado: resultado.slice(0, 300), bloqueo_resuelto_en: resultado === "cancelado" ? new Date().toISOString() : null })
      .eq("account_id", accountId)
      .in("line_item_id", lineItemIds);
  };

  let dropOff = 0;
  const confirmados: string[] = [];
  // Si TikTok no da horarios, se rinde a tiempo y confirma sin él (ver
  // `tiktok/recoleccion.ts`): el 15-sep-2026 preguntar 52 veces en vano dejó
  // 203 pedidos sin confirmar.
  const guardia = crearGuardia();

  // Con 200 pedidos, uno por uno no cabe en el tiempo de Vercel: se
  // confirman VARIOS a la vez (cada pedido son 2 o 3 llamadas a TikTok).
  // El orden de `confirmados` no importa: el corte se numera después.
  // Stock EN DUDA por pedido: la bodega dejó de reportar el SKU y el kardex
  // aún tiene pares. Ni se confirma ni se cancela: fuera del corte,
  // declarado, hasta un conteo o que Industher lo regrese.
  const dudaPorPedido = new Map<string, Set<string>>();
  for (const d of enDuda) {
    const l = dudaPorPedido.get(d.orderId) ?? new Set<string>();
    l.add(d.sku);
    dudaPorPedido.set(d.orderId, l);
  }

  await enParalelo(pendientes, 4, async (p) => {
    if (cliente.msRestantes() < 30_000) {
      errores.push({ orderId: p.orderId, error: ERROR_SIN_TIEMPO });
      return;
    }
    const renglones = renglonesPorPedido.get(p.orderId) ?? [];
    const duda = dudaPorPedido.get(p.orderId);
    if (duda?.size && efectoDeEstado(p.estado) !== "salida") {
      errores.push({
        orderId: p.orderId,
        error:
          `Stock en duda de ${[...duda].join(", ")}: la bodega dejó de reportarlo y el kardex aún tiene pares. ` +
          `Se queda fuera (ni se confirma ni se cancela) hasta un conteo o que Industher lo regrese; o corte sin defensa.`,
      });
      return;
    }
    // Lo que ya salió (sin corte) no se vuelve a confirmar: solo se agrupa.
    if (efectoDeEstado(p.estado) === "salida") {
      confirmados.push(p.orderId);
      vivosPorPedido.set(p.orderId, renglones.filter((r) => efectoDeEstado(r.estado) !== "reversa"));
      return;
    }
    try {
      // DEFENSA: lo bloqueado se cancela en TikTok ANTES de confirmar. Si
      // TikTok no acepta la cancelación, el pedido entero se queda fuera
      // del corte: confirmar un par que no existe es el error caro.
      const decision = decidirPedido(renglones);
      if (decision.nadaQueConfirmar) {
        // Todos sus renglones ya están cancelados en TikTok (la defensa de
        // una ronda anterior, o el comprador) y TikTok todavía lo enseña
        // pendiente: no hay nada que confirmar ni que cancelar, y pedirle el
        // envío sería armarle guía a un pedido sin pares. Guarda defensiva
        // (6-oct-2026).
        throw new Error(
          "Todos sus renglones ya están cancelados en TikTok: no hay nada que confirmar ni que cancelar. " +
            "Si TikTok lo sigue enseñando pendiente de envío, revísalo en el Seller Center.",
        );
      }
      if (decision.sinSkuId.length) {
        throw new Error(
          `Bloqueado sin sku_id de TikTok (${decision.sinSkuId.map((r) => r.sku).join(", ")}): cancélalo en el Seller Center; el pedido se queda fuera.`,
        );
      }
      if (decision.cancelar.length) {
        const ids = decision.cancelar.flatMap((c) => c.lineItemIds);
        let r: Cancelacion;
        try {
          let motivosPedido = motivos;
          try {
            const e = await motivosDeCancelacion(cliente, p.orderId);
            if (!elegibilidadCruda) elegibilidadCruda = { orderId: p.orderId, crudo: e.crudo };
            const preferido = motivoSinStock(e.motivos);
            if (preferido) motivosPedido = [preferido, ...motivos.filter((m) => m !== preferido)];
          } catch (err) {
            if (!elegibilidadCruda) elegibilidadCruda = { orderId: p.orderId, crudo: { error: (err as Error).message } };
          }
          r = await cancelarRenglones(
            cliente,
            p.orderId,
            motivosPedido,
            decision.todoBloqueado ? undefined : decision.cancelar.map((c) => ({ skuId: c.skuId, cantidad: c.cantidad })),
          );
        } catch (err) {
          // Con el mensaje REAL de TikTok: un error tragado dejó cuatro
          // cortes diciendo «no dio motivo» sin que nadie supiera por qué.
          const m = (err as Error).message;
          await constancia(ids, m);
          if (!decision.todoBloqueado && esErrorDeParcial(err)) {
            // TikTok MX no cancela parcial por API: esto lo arregla una
            // persona en el Seller Center, y hay que decírselo.
            parciales.push({
              orderId: p.orderId,
              sinStock: decision.cancelar.map((c) => ({ sku: c.sku, pares: c.cantidad })),
              vivos: decision.quedan.map((q) => ({ sku: q.sku, pares: q.cantidad })),
              error: m,
            });
            throw new Error(`Pedido grande con un renglón sin stock: TikTok no deja cancelar parcial por API; se avisó por correo para cancelarlo a mano en el Seller Center (${m}).`);
          }
          throw new Error(`Bloqueado y TikTok no aceptó cancelarlo (${m}); el pedido se queda fuera del corte.`);
        }
        if (!r.aceptada) {
          // TikTok la dejó pendiente (del comprador): el par sigue vendido y
          // confirmarlo sería mandar lo que no hay.
          const m = `TikTok dejó la cancelación pendiente (${r.estado}); el pedido se queda fuera hasta que se resuelva.`;
          await constancia(ids, m);
          throw new Error(`Bloqueado y ${m}`);
        }
        await constancia(ids, "cancelado");
        for (const c of decision.cancelar) cancelados.push({ orderId: p.orderId, sku: c.sku, pares: c.cantidad, completo: decision.todoBloqueado });
        if (decision.todoBloqueado) {
          canceladosCompletos.push(p.orderId);
          return;
        }
      }
      vivosPorPedido.set(p.orderId, decision.quedan);

      // Confirmar los paquetes del pedido. Va en una función porque, cuando
      // la defensa acaba de cancelar un renglón, TikTok REARMA el paquete
      // (id nuevo) y el `/ship` inmediato contesta 21011027 «Arrange
      // shipment failed» (6-oct-2026, corte #54: 8 pedidos grandes de GT148
      // con un renglón CREAM sin stock); se reintenta UNA vez tras unos
      // segundos releyendo los paquetes.
      const confirmarPaquetes = async () => {
      const todos = await paquetesDePedido(cliente, p.orderId);
      if (!todos.length) throw new Error("TikTok no tiene paquete para este pedido.");
      // Con un renglón recién cancelado TikTok deja también el paquete del
      // renglón cancelado: ese no se confirma ni lleva etiqueta
      // (`paquetesQueViajan`; el #57 del 7-oct-2026 salió con 882
      // etiquetas de 875 pedidos por confirmar y numerar los dos).
      const paquetes = await paquetesVivosDelPedido(cliente, todos, decision.quedan.map((r) => r.lineItemId));
      for (const pk of paquetes) {
        // Recolección: hay que decirle a TikTok CUÁNDO. Sin horario acepta
        // la petición pero la vuelve drop-off, que es justo lo que pasó en
        // el primer corte. Se toma el primer horario que ofrezca.
        let horario: HorarioRecoleccion | null = null;
        let handover = opciones.handover;
        if (opciones.handover === "PICKUP") {
          if (!debePreguntar(guardia)) {
            // TikTok lleva varios paquetes seguidos sin contestar el
            // horario: ya no se le pregunta en este corte. Sale como
            // recolección sin hora fija (así está la tienda) y se declara
            // UNA vez al final.
            anotarSalto(guardia);
          } else {
            try {
              const e = await opcionesDeEntrega(cliente, pk.id);
              anotarExito(guardia);
              horario = primerHorario(e.horarios);
              if (!horario && e.puedeRecoleccion === false) {
                // TikTok dice que en este paquete NO hay recolección. Se
                // manda como drop-off A PROPÓSITO y se cuenta, en vez de
                // mandar PICKUP a ciegas y que TikTok lo convierta en silencio.
                handover = "DROP_OFF";
                dropOff++;
              }
              // Sin horario pero con recolección posible: la tienda tiene
              // recolección sin hora fija; se manda PICKUP sin horario.
            } catch (err) {
              // TikTok no contestó el horario (su error, no del pedido). El
              // paquete sale como lo pidió el dueño —recolección sin hora
              // fija— y el motivo se declara una sola vez para todo el corte.
              anotarFallo(guardia, (err as Error).message);
            }
          }
        }
        try {
          await enviarPaquete(cliente, pk.id, { handover, horario });
        } catch (err) {
          // Si TikTok dice que ya estaba enviado, no es error: es que alguien
          // lo confirmó a mano en el Seller Center.
          const m = (err as Error).message;
          if (!/already|ya .*enviad|shipped|SHIPPED/i.test(m)) throw err;
        }
      }
      };
      try {
        await confirmarPaquetes();
      } catch (err) {
        if (!esFalloDeArmado(err)) throw err;
        await new Promise((res) => setTimeout(res, 4000));
        await confirmarPaquetes();
      }
      confirmados.push(p.orderId);
    } catch (err) {
      errores.push({ orderId: p.orderId, error: (err as Error).message });
    }
  });

  // Un solo aviso por lo de los horarios, no uno por paquete: los pedidos
  // SÍ entraron al corte; lo que falló fue TikTok con su horario.
  const avisoHorarios = avisoDeGuardia(guardia);
  if (avisoHorarios) errores.push({ orderId: "", error: avisoHorarios });

  if (parciales.length) {
    const aviso = await avisarParcialesSinCancelar(admin, accountId, parciales);
    if (aviso.correo && !aviso.correo.enviado) {
      errores.push({ orderId: "", error: `No se pudo mandar el correo de los pedidos grandes a ${destinatarioFaltantes()}: ${aviso.correo.motivo ?? "sin detalle"}.` });
    } else if (aviso.avisados) {
      errores.push({ orderId: "", error: `Se avisó por correo a ${destinatarioFaltantes()} de ${aviso.avisados} ${aviso.avisados === 1 ? "pedido grande" : "pedidos grandes"} que hay que cancelar a mano en el Seller Center.` });
    }
  }

  if (elegibilidadCruda) {
    await admin
      .from("tiktok_sync_log")
      .insert({
        account_id: accountId,
        tarea: "diagnostico-cancelacion",
        inicio: new Date().toISOString(),
        fin: new Date().toISOString(),
        estado: "ok",
        detalle: elegibilidadCruda,
      })
      .then(() => undefined, () => undefined);
  }

  // Sin un solo pedido confirmado NO se guarda un corte: uno vacío solo
  // estorba en la lista (el 18-sep-2026 se guardaron dos seguidos con 0
  // pedidos porque los 16 pendientes estaban bloqueados y la cancelación
  // fallaba). Lo cancelado sí se relee para que el kardex libere lo
  // apartado, y el resultado dice con nombre por qué nadie entró.
  if (!confirmados.length) {
    const releerSinCorte = [...new Set([...canceladosCompletos, ...cancelados.map((c) => c.orderId)])];
    let publicadosSinCorte = 0;
    if (releerSinCorte.length) publicadosSinCorte = (await sincronizarPedidosPorId(admin, accountId, releerSinCorte)).publicados;
    return {
      corteId: null,
      numero: null,
      pedidos: 0,
      pares: 0,
      errores,
      publicados: publicadosSinCorte,
      dropOff,
      cancelados,
      al3pl: { mandadas: 0, confirmadas: 0, paresConfirmados: 0, error: null, sinEndpoint: false },
      modelos: soloModelos.length ? soloModelos : null,
      color: soloColor,
      vendedor,
      muestras: soloMuestras,
      venceHoy: soloVencenHoy,
    };
  }

  // Pares del corte: lo VIVO de cada pedido confirmado (sin lo cancelado
  // ni lo que ya venía revertido).
  const pares = confirmados.reduce(
    (a, id) => a + (vivosPorPedido.get(id) ?? []).reduce((b, r) => b + r.cantidad, 0),
    0,
  );

  // ¿Este corte CONTINÚA uno de hoy con el mismo filtro al que nadie le ha
  // preparado nada? Entonces se le une en vez de abrir otro (ver
  // `corteQueContinua`). Desde el 7-oct-2026 también el corte GENERAL: el
  // #58 (6 pedidos: uno reintentado del #57 y cinco que entraron mientras el
  // #57 corría) se abrió aparte del #57 (869) un minuto después porque el
  // #57 no había dejado nada «por tiempo»; dueño: «salieron separados, ¿qué
  // pasó ahí?». Solo la segunda tanda del corte lunes pide abrir el suyo.
  // Los cortes de un VENDEDOR EXTERNO (David) NO se juntan por ser del
  // mismo día (dueño, 22-oct-2026: «hizo un corte y luego otro y le está
  // juntando los cortes»): él despacha desde otra bodega y cada corte es un
  // trabajo aparte; solo se une la continuación de uno que quedó «por
  // tiempo», como siempre.
  const unirA = await corteDeHoyQueContinua(admin, accountId, pendientes.map((p) => p.orderId), soloModelos, {
    sinExigirTiempo: opciones.unirAlDeHoy !== false && !vendedor,
    vendedor,
    muestras: soloMuestras,
    color: soloColor,
    venceHoy: soloVencenHoy,
  });
  let corte: { id: number };
  let numero: number;
  let unido = false;
  if (unirA) {
    unido = true;
    numero = unirA.numero;
    corte = { id: unirA.id };
    // Al corte se le suman SOLO los pedidos que todavía no son suyos. El
    // 30-nov-2026 dos rondas del mismo corte corrieron encimadas (el candado
    // vencía a los 320 s y el corte vive 740): las dos confirmaron los mismos
    // 988 pedidos (TikTok contesta «ya enviado» y cuenta como confirmado), la
    // segunda se unió a la primera y el #164 decía 1,975 pedidos y 2,333
    // pares con 988 marcados (dueño: «creo que están repetidos los pedidos»).
    const yaEnCorte = new Set<string>();
    await porTandas(confirmados, TANDA_IDS, async (tanda) => {
      const { data } = await admin.from("tiktok_ordenes").select("order_id").eq("account_id", accountId).eq("corte_id", unirA.id).in("order_id", tanda);
      for (const o of data ?? []) yaEnCorte.add(String(o.order_id));
      return [];
    });
    const nuevosEnCorte = confirmados.filter((id) => !yaEnCorte.has(id));
    const paresNuevos = nuevosEnCorte.reduce((a, id) => a + (vivosPorPedido.get(id) ?? []).reduce((b, r) => b + r.cantidad, 0), 0);
    const { error } = await admin
      .from("tiktok_cortes")
      .update({
        pedidos: (unirA.pedidos ?? 0) + nuevosEnCorte.length,
        pares: (unirA.pares ?? 0) + paresNuevos,
        errores: erroresAlUnir(unirA.errores ?? [], errores, pendientes.map((p) => p.orderId)),
        // Se renumera con los paquetes nuevos (nadie ha preparado nada):
        // la numeración congelada vuelve a nacer en el siguiente armado.
        numeracion: null,
        // Y el correo del corte se manda otra vez con las etiquetas nuevas.
        correo_enviado_en: null,
      })
      .eq("id", unirA.id);
    if (error) throw new Error(`No se pudo unir al corte #${numero}: ${error.message}`);
    // El PDF del corte ya armado quedó viejo: se rearma con los paquetes
    // nuevos (las guías de cada paquete siguen guardadas).
    await admin.storage
      .from(BUCKET_GUIAS)
      .remove(rutasPdfCorte(accountId, unirA.id, (unirA.pedidos ?? 0) + nuevosEnCorte.length))
      .then(() => undefined, () => undefined);
  } else {
    // El número del corte: consecutivo por cuenta.
    const { data: ultimo } = await admin
      .from("tiktok_cortes")
      .select("numero")
      .eq("account_id", accountId)
      .order("numero", { ascending: false })
      .limit(1)
      .maybeSingle();
    numero = (ultimo?.numero ?? 0) + 1;

    const { data: nuevo, error } = await admin
      .from("tiktok_cortes")
      .insert({
        account_id: accountId,
        numero,
        creado_por: opciones.creadoPor ?? null,
        handover: opciones.handover,
        pedidos: confirmados.length,
        pares,
        errores,
        // Con qué orden nació: los cortes de antes se quedan con el suyo y se
        // vuelven a armar igual, porque sus hojas ya están impresas.
        orden_paquetes: ORDEN_ACTUAL,
        // Corte por modelo: con qué filtro nació (null = general).
        modelos: soloModelos.length ? soloModelos : null,
        // Corte por color dentro del modelo (7-dic-2026): color o «(revueltos)»; null = sin color.
        color: soloColor,
        // De quién es (null = el dueño): un corte de David nunca se mezcla con uno del dueño.
        vendedor,
        // Corte de muestras: solo muestras gratis (dueño, 22-oct-2026).
        muestras: soloMuestras,
        // Corte de lo que vence hoy (dueño, 10-dic-2026).
        vence_hoy: soloVencenHoy,
      })
      .select("id")
      .single();
    if (error || !nuevo) throw new Error(`No se pudo guardar el corte: ${error?.message ?? "sin id"}`);
    corte = nuevo;
  }

  if (confirmados.length) {
    await porTandas(confirmados, TANDA_IDS, async (tanda) => {
      await admin.from("tiktok_ordenes").update({ corte_id: corte.id }).eq("account_id", accountId).in("order_id", tanda);
      return [];
    });
  }

  // Una sola relectura para todos: TikTok ya los tiene en AWAITING_COLLECTION,
  // eso genera las salidas del kardex y republica el disponible. Los
  // cancelados (completos o por renglón) también se releen: su reversa
  // libera el apartado.
  let publicados = 0;
  const releer = [...new Set([...confirmados, ...canceladosCompletos, ...cancelados.map((c) => c.orderId)])];
  if (releer.length) {
    const r = await sincronizarPedidosPorId(admin, accountId, releer);
    publicados = r.publicados;
  }

  // Y las mismas salidas, al 3PL: que Industher también baje su número. Se
  // registran por (pedido, SKU) y se mandan; lo que no confirme se reintenta
  // en el cron. Un renglón sin SKU del ERP no se manda: el 3PL no lo conoce.
  // Un par de un vendedor externo (David) tampoco: no sale de Industher.
  const porPedidoYSku = new Map<string, { orderId: string; sku: string; pares: number }>();
  const conSkuDelErp = new Set(filasRenglones.filter((r) => !r.sku.startsWith("(")).map((r) => r.lineItemId));
  const externos = await skusExternos(admin, accountId).catch(() => new Map<string, string>());
  for (const id of confirmados) {
    for (const r of vivosPorPedido.get(id) ?? []) {
      if (!conSkuDelErp.has(r.lineItemId) || externos.has(r.sku)) continue;
      const k = `${id}|${r.sku}`;
      const prev = porPedidoYSku.get(k) ?? { orderId: id, sku: r.sku, pares: 0 };
      prev.pares += r.cantidad;
      porPedidoYSku.set(k, prev);
    }
  }
  await registrarSalidasDeCorte(admin, accountId, corte.id, [...porPedidoYSku.values()]);
  const al3pl = await empujarSalidasAl3pl(admin, accountId, corte.id);

  return {
    corteId: corte.id,
    numero,
    pedidos: confirmados.length,
    pares,
    errores,
    publicados,
    dropOff,
    cancelados,
    al3pl,
    unido,
    modelos: soloModelos.length ? soloModelos : null,
    color: soloColor,
    vendedor,
    muestras: soloMuestras,
    venceHoy: soloVencenHoy,
  };
}

/**
 * El corte de HOY (México) al que este corte se une, si alguno de los
 * pedidos que se van a cortar quedó por tiempo en él y nadie le ha
 * preparado nada todavía. Lo demás es `corteQueContinua`.
 */
async function corteDeHoyQueContinua(
  admin: any,
  accountId: string,
  orderIds: string[],
  /** filtro del corte que se está haciendo: solo se une a uno de hoy con el MISMO filtro */
  soloModelos: string[] = [],
  opciones: { sinExigirTiempo?: boolean; vendedor?: string | null; muestras?: boolean; color?: string | null; venceHoy?: boolean } = {},
): Promise<{ id: number; numero: number; pedidos: number; pares: number; errores: { orderId: string; error: string }[] } | null> {
  const ahora = new Date();
  // Desde las 00:00 de hoy en México (UTC−6 fijo, como `diaMx`).
  const desde = new Date(`${diaMx(ahora.toISOString())}T06:00:00Z`).toISOString();
  const { data } = await admin
    .from("tiktok_cortes")
    .select("id, numero, creado_en, pedidos, pares, errores, modelos, color, vendedor, muestras, vence_hoy")
    .eq("account_id", accountId)
    .gte("creado_en", desde)
    .order("id", { ascending: false })
    .limit(10);
  // Un corte por modelo nunca se une a uno general ni al de otro modelo:
  // sus hojas son de un solo producto a propósito. Y un corte de David
  // nunca se une a uno del dueño: los despacha otra bodega.
  // Y un corte de muestras solo se une a otro de muestras (y uno normal a uno normal).
  // Y un corte por color solo al de hoy del MISMO color (BLK con BLK, revueltos con revueltos).
  // Y un corte de lo que vence hoy solo a otro de lo que vence hoy.
  const cortes = ((data ?? []) as any[]).filter(
    (c) =>
      mismoFiltro(c.modelos ?? null, soloModelos, c.color ?? null, opciones.color ?? null) &&
      mismoVendedor(c.vendedor ?? null, opciones.vendedor ?? null) &&
      Boolean(c.muestras) === Boolean(opciones.muestras) &&
      Boolean(c.vence_hoy) === Boolean(opciones.venceHoy),
  );
  if (!cortes.length) return null;
  const preparados = new Map<number, number>();
  for (const c of cortes) {
    const { count } = await admin
      .from("tiktok_preparaciones")
      .select("id", { count: "exact", head: true })
      .eq("account_id", accountId)
      .eq("corte_id", c.id);
    preparados.set(c.id, count ?? 0);
  }
  const id = corteQueContinua(
    cortes.map((c) => ({ id: c.id, creadoEn: c.creado_en, errores: c.errores ?? [], preparados: preparados.get(c.id) ?? 0 })),
    orderIds,
    ahora,
    opciones,
  );
  if (id == null) return null;
  const c = cortes.find((x) => x.id === id);
  return c ? { id: c.id, numero: c.numero, pedidos: c.pedidos ?? 0, pares: c.pares ?? 0, errores: c.errores ?? [] } : null;
}

// ---------------------------------------------------------------------------
// Un solo corte a la vez
// ---------------------------------------------------------------------------

/** Recurso del candado: mientras un corte corre, otro no arranca. */
const CANDADO_CORTE = "tiktok-corte";
/**
 * El candado tiene que vivir TODO lo que vive la función del corte (800 s):
 * con 320 s vencía a medio corte y la ronda que la pantalla reintentaba (o
 * un segundo clic) entraba y confirmaba los mismos pedidos (30-nov-2026,
 * corte #164).
 */
const TTL_CANDADO_CORTE_S = 810;
/** El mensaje con el que se rechaza el segundo clic. */
export const ERROR_CORTE_EN_CURSO = "Ya hay un corte en curso: espera a que termine (la pantalla lo relanza sola si se queda sin tiempo).";

/**
 * Corre un corte con candado. Dos cortes AL MISMO TIEMPO se pisan: el
 * 23-sep-2026 a las 10:33 la ronda automática y otro clic corrieron
 * juntos sobre los mismos 118 pedidos; uno se unió al #37 y el otro,
 * que ya no encontró los «sin tiempo» en sus errores, abrió el #38 con
 * los mismos pedidos (hubo que unirlos a mano). El segundo NO espera:
 * contesta `ERROR_CORTE_EN_CURSO`, porque el primero ya se está llevando
 * esos pedidos.
 */
export async function conCandadoDeCorte<T>(admin: any, accountId: string, tarea: () => Promise<T>): Promise<T> {
  const token = await adquirirCandado(admin, accountId, CANDADO_CORTE, TTL_CANDADO_CORTE_S);
  if (!token) throw new Error(ERROR_CORTE_EN_CURSO);
  try {
    return await tarea();
  } finally {
    await liberarCandado(admin, accountId, CANDADO_CORTE, token).catch(() => false);
  }
}

// ---------------------------------------------------------------------------
// El corte del LUNES: primero lo atrasado, luego lo de ayer y hoy
// ---------------------------------------------------------------------------

export interface ResultadoCorteLunes {
  /** los cortes que se hicieron, en orden: primero el de lo atrasado */
  cortes: ResultadoCorte[];
  /** pedidos que se quedaron para el siguiente corte porque no alcanzó el tiempo */
  pendientes: number;
  aviso: string | null;
}

/** Tiempo total que se puede gastar en los dos cortes (el techo de Vercel es 300 s). */
/**
 * Cuánto rato tiene un corte con TikTok. La función vive 800 s (Fluid
 * compute, plan Pro; antes 300): se dejan ~60 s para guardar el corte,
 * releer y mandar las salidas al 3PL.
 */
const MS_CORTE = 740_000;
const MS_CORTE_LUNES = 760_000;

/**
 * El corte del lunes, partido en dos.
 *
 * El lunes se despacha lo del viernes, sábado y domingo (y lo que venga de
 * más atrás). Regla del dueño (20-sep-2026): PRIMERO un corte completo con
 * TODO lo pendiente hasta el domingo a las 23:59 de México —sale con su
 * etiqueta, su lista y su surtido, y se empaca de una vez— y luego un
 * segundo corte solo con lo del lunes, que todavía tiene tiempo.
 *
 * Si el primero se come el rato disponible, el segundo NO se hace a medias:
 * se dice cuántos pedidos quedaron y el botón normal de "Hacer corte" los
 * toma completos (son, exactamente, los que sobraron).
 */
export async function hacerCorteLunes(
  admin: any,
  accountId: string,
  opciones: { handover: OpcionesEnvio["handover"]; creadoPor?: string | null; sinDefensa?: boolean; soloModelos?: string[] | null; vendedor?: string | null; soloMuestras?: boolean; soloColor?: string | null; soloVencenHoy?: boolean },
): Promise<ResultadoCorteLunes> {
  const arranque = Date.now();
  // Corte por modelo o de muestras: las tandas se parten sobre lo que ENTRA con el filtro.
  const { pendientes, modelos, muestras, color, venceHoy } = await pendientesDeCorteFiltrados(admin, accountId, opciones.soloModelos, opciones.vendedor ?? null, opciones.soloMuestras === true, opciones.soloColor ?? null, opciones.soloVencenHoy === true);
  if (!pendientes.length) throw new Error(sinPendientesCon(modelos, muestras, opciones.vendedor ?? null, color, venceHoy));

  const { urgentes, resto } = partirEnTandas(pendientes);

  // Sin nada atrasado (o con TODO atrasado) no hay nada que partir: un solo
  // corte, igual que el botón de siempre.
  if (!urgentes.length || !resto.length) {
    const unico = await hacerCorte(admin, accountId, { ...opciones, msDisponibles: MS_CORTE_LUNES });
    return {
      cortes: [unico],
      pendientes: 0,
      aviso: urgentes.length
        ? "Todo lo pendiente era de antes de hoy: se hizo un solo corte."
        : "No hay pedidos de días anteriores: se hizo un solo corte.",
    };
  }

  // Primero lo atrasado, con TODO el rato si hace falta: lo de días
  // anteriores nunca se queda sin corte por culpa de lo de hoy. El
  // 21-sep-2026 la primera tanda tenía ~800 pedidos, con la mitad del
  // rato solo confirmó 294, y la segunda se llevó los 205 del lunes de
  // todos modos: lo de hoy salió antes que 485 del fin de semana.
  const primero = await hacerCorte(admin, accountId, {
    ...opciones,
    soloPedidos: urgentes.map((p) => p.orderId),
    msDisponibles: MS_CORTE_LUNES,
  });

  const sinTiempo = contarSinTiempo(primero.errores);
  if (sinTiempo > 0) {
    return {
      cortes: [primero],
      pendientes: sinTiempo + resto.length,
      aviso:
        `Ya salió un corte con ${primero.pedidos} pedidos de días anteriores, pero ${sinTiempo} de esos días se quedaron ` +
        `por tiempo: la pantalla vuelve a lanzar el corte sola (toma lo más viejo primero) hasta que no quede nada de antes de hoy; ` +
        `los ${resto.length} de hoy se cortan al final.`,
    };
  }

  const restante = MS_CORTE_LUNES - (Date.now() - arranque);
  if (restante < 45_000) {
    return {
      cortes: [primero],
      pendientes: resto.length,
      aviso:
        `Ya salió el corte de lo atrasado (${primero.pedidos} pedidos). No alcanzó el tiempo para el segundo: ` +
        `dale a "Hacer corte" y se lleva los ${resto.length} de hoy.`,
    };
  }

  // Lo de HOY va en su propio corte aunque sea por modelo (regla del corte
  // lunes): solo se uniría a uno que continúe «por tiempo».
  const segundo = await hacerCorte(admin, accountId, {
    ...opciones,
    soloPedidos: resto.map((p) => p.orderId),
    msDisponibles: restante,
    unirAlDeHoy: false,
  });
  return { cortes: [primero, segundo], pendientes: contarSinTiempo(segundo.errores), aviso: null };
}

// ---------------------------------------------------------------------------
// El corte de AYER: solo lo de antes de hoy, para adelantar trabajo
// ---------------------------------------------------------------------------

/**
 * "Corte ayer": UN corte con todo lo pendiente hasta ayer a las 23:59 de
 * México (y lo más viejo, si hay); lo vendido HOY se queda sin corte.
 *
 * Pedido del dueño (22-sep-2026): «quiero una que se llame corte ayer, que
 * me haga corte de todo lo que entró ayer hasta las 12 de la noche, para
 * poder ir preparándolo si tengo tiempo adelantado un día antes». Es la
 * primera tanda del corte lunes, sola: mismo día de referencia
 * (`partirEnTandas`, hora de México), sin la segunda tanda. Lo de hoy sigue
 * entrando y se corta mañana con este mismo botón o cuando sea con "Hacer
 * corte".
 */
export async function hacerCorteAyer(
  admin: any,
  accountId: string,
  opciones: { handover: OpcionesEnvio["handover"]; creadoPor?: string | null; sinDefensa?: boolean; soloModelos?: string[] | null; vendedor?: string | null; soloMuestras?: boolean; soloColor?: string | null; soloVencenHoy?: boolean },
): Promise<ResultadoCorteLunes> {
  // Corte por modelo o de muestras: las tandas se parten sobre lo que ENTRA con el filtro.
  const { pendientes, modelos, muestras, color, venceHoy } = await pendientesDeCorteFiltrados(admin, accountId, opciones.soloModelos, opciones.vendedor ?? null, opciones.soloMuestras === true, opciones.soloColor ?? null, opciones.soloVencenHoy === true);
  if (!pendientes.length) throw new Error(sinPendientesCon(modelos, muestras, opciones.vendedor ?? null, color, venceHoy));

  const { urgentes, resto, corte } = partirEnTandas(pendientes);
  if (!urgentes.length) {
    throw new Error(
      `No hay pedidos de ayer ni de antes: los ${resto.length} pendientes son de hoy. ` +
        `Se cortan mañana con "Corte ayer" o ahora con "Hacer corte".`,
    );
  }

  const unico = await hacerCorte(admin, accountId, {
    ...opciones,
    soloPedidos: urgentes.map((p) => p.orderId),
    msDisponibles: MS_CORTE_LUNES,
  });

  const sinTiempo = contarSinTiempo(unico.errores);
  const deHoy = resto.length ? ` Los ${resto.length} de hoy se quedan pendientes.` : "";
  if (sinTiempo > 0) {
    return {
      cortes: [unico],
      pendientes: sinTiempo + resto.length,
      aviso:
        `Corte ayer: ${unico.pedidos} pedidos hasta el ${corte} a las 23:59 (hora de México), pero ${sinTiempo} de esos ` +
        `días se quedaron por tiempo: la pantalla vuelve a lanzar el corte sola hasta que no quede nada de antes de hoy.${deHoy}`,
    };
  }
  return {
    cortes: [unico],
    pendientes: resto.length,
    aviso: `Corte ayer: todo lo pendiente hasta el ${corte} a las 23:59 (hora de México).${deHoy}`,
  };
}

// ---------------------------------------------------------------------------
// Los paquetes de un corte, ya ordenados y numerados
// ---------------------------------------------------------------------------

export interface CorteCargado {
  id: number;
  numero: number;
  creadoEn: string;
  /** pedidos que entraron (lo que dice el renglón del corte); decide los tomos de etiquetas */
  pedidos: number;
  /** con qué orden se numeró este corte; los viejos, "bodega" */
  orden: OrdenPaquetes;
  paquetes: PaqueteNumerado[];
}

export async function cargarCorte(admin: any, accountId: string, corteId: number): Promise<CorteCargado> {
  const { data: corte } = await admin
    .from("tiktok_cortes")
    .select("id, numero, creado_en, orden_paquetes, pedidos, numeracion")
    .eq("account_id", accountId)
    .eq("id", corteId)
    .maybeSingle();
  if (!corte) throw new Error("Ese corte no existe.");
  const orden: OrdenPaquetes = ordenDeCorte(corte.orden_paquetes);

  // Del pedido solo se ocupa el destinatario (no el `detalle` entero), y los
  // renglones se leen SOLO de los pedidos del corte, por tandas: antes se
  // bajaban los ~27 mil renglones de la cuenta para quedarse con los de un
  // corte en cada carga de la estación y de cada tomo de etiquetas. Los
  // códigos (FNSKU y Full) no dependen de los pedidos: se leen a la par.
  //
  // El FNSKU es el código de barras que ya trae la caja del zapato (las
  // etiquetas de Amazon se imprimen para todo). Es lo que se escanea.
  // El FNSKU es el que se imprime, pero la caja puede traer pegada la
  // etiqueta de Full de cualquiera de las dos cuentas de MELI: sus códigos
  // también valen para dar el par por bueno.
  const codigosP = Promise.all([
    mapaAmazon(admin),
    aliasAmazonDeCuenta(admin, accountId),
    codigosMeliDeCuenta(admin, accountId),
  ]);
  codigosP.catch(() => {}); // si los pedidos fallan primero, no queda un rechazo suelto
  const ordenes = await traerTodo<any>(
    admin,
    "tiktok_ordenes",
    "order_id, paquetes, destinatario:detalle->destinatario, paqueteria, estado",
    (q) => q.eq("account_id", accountId).eq("corte_id", corteId),
  );
  const items = await porTandas(
    [...new Set((ordenes ?? []).map((o: any) => String(o.order_id)))],
    TANDA_IDS,
    (tanda) =>
      traerTodo<any>(admin, "tiktok_orden_items", "order_id, line_item_id, sku_interno, seller_sku, cantidad, estado, bloqueo_resultado", (q) =>
        q.eq("account_id", accountId).in("order_id", tanda),
      ),
  );
  const ordenIds = new Set((ordenes ?? []).map((o: any) => o.order_id));
  const itemsPorOrden = new Map<string, any[]>();
  /** lo que TikTok canceló DESPUÉS del corte: se enseña tachado en su lugar, no se manda */
  const canceladosPorOrden = new Map<string, any[]>();
  for (const i of items ?? []) {
    if (!ordenIds.has(i.order_id)) continue;
    // Un renglón cancelado por el bloqueo del corte nunca entró: fuera.
    if (i.bloqueo_resultado === "cancelado") continue;
    // Un renglón cancelado en TikTok no va en la etiqueta ni se escanea:
    // ese par no se manda. Se guarda aparte para que un pedido cancelado
    // completo después del corte siga diciendo en la hoja QUÉ llevaba
    // (antes salía en blanco, «(sin renglones)»).
    const destino = efectoDeEstado(i.estado) === "reversa" ? canceladosPorOrden : itemsPorOrden;
    const l = destino.get(i.order_id) ?? [];
    l.push(i);
    destino.set(i.order_id, l);
  }

  const [amazon, alias, meli] = await codigosP;
  const fnskuDe = (sku: string) => resolverFnsku(amazon, alias, sku);

  const cliente = await clienteDeCuenta(admin, accountId, 120_000);
  const paquetes: PaqueteDespacho[] = [];

  for (const o of ordenes ?? []) {
    let ids: string[] = ((o.paquetes ?? []) as any[]).map((p) => String(p.id));
    if (!ids.length && cliente) {
      const desdeTikTok = await paquetesDePedido(cliente, o.order_id);
      ids = desdeTikTok.map((p) => p.id);
      if (ids.length) {
        o.paquetes = desdeTikTok; // lo que queda guardado (abajo se le pegan los renglones)
        await admin
          .from("tiktok_ordenes")
          .update({ paquetes: desdeTikTok })
          .eq("account_id", accountId)
          .eq("order_id", o.order_id);
      }
    }

    const vivos = itemsPorOrden.get(o.order_id) ?? [];
    // Sin nada vivo, el paquete se enseña con lo que llevaba (cancelado).
    const renglones = vivos.length ? vivos : (canceladosPorOrden.get(o.order_id) ?? []);
    const aPar = (lista: any[]) => {
      const porSku = new Map<string, number>();
      for (const r of lista) {
        const sku = r.sku_interno ?? r.seller_sku ?? "(sin SKU)";
        porSku.set(sku, (porSku.get(sku) ?? 0) + (r.cantidad ?? 1));
      }
      return [...porSku].map(([sku, pares]) => ({
        sku,
        pares,
        fnsku: fnskuDe(sku),
        codigos: codigosMeliDeSku(meli, sku),
      }));
    };

    // Cancelado después del corte (el pedido entero, o todos sus renglones):
    // conserva su número, pero ya no falta por preparar.
    const cancelado = efectoDeEstado(o.estado) === "reversa" || vivos.length === 0;
    // Ya se fue con el repartidor (TikTok lo tiene en camino o entregado):
    // salió aunque no se haya escaneado.
    const enviado = yaSeEnvio(o.estado);

    if (ids.length <= 1) {
      paquetes.push({
        orderId: o.order_id,
        packageId: ids[0] ?? "",
        destinatario: o.destinatario ?? null,
        paqueteria: o.paqueteria ?? null,
        pares: aPar(renglones),
        cancelado,
        enviado,
      });
      continue;
    }

    // Varios paquetes: cada uno lleva sus propios renglones. Si TikTok no
    // dice cuáles, se estampan todos en cada etiqueta antes que adivinar.
    // El paquete cuyos renglones están TODOS cancelados (el que TikTok deja
    // cuando la defensa cancela un renglón de un pedido grande) no viaja ni
    // lleva etiqueta: `paquetesQueViajan`. Lo que se le aprendió al pedido
    // se guarda para que la siguiente carga no vuelva a preguntar.
    // Lo que TikTok ya contestó de cada paquete viaja guardado en
    // `tiktok_ordenes.paquetes` (`lineIds`, `renglonesGuardados`): una
    // recarga de la estación o de un tomo ya no le vuelve a preguntar. Un
    // paquete sin respuesta (o vacía) se sigue preguntando; la
    // sincronización reescribe `paquetes` con lo de TikTok y entonces se
    // vuelve a preguntar, como antes.
    const guardados = new Map<string, string[]>(
      renglonesGuardados((o.paquetes ?? []) as any[]).map((g) => [g.id, g.lineIds]),
    );
    let aprendio = false;
    const conRenglones: { id: string; lineIds: string[] }[] = await Promise.all(
      ids.map(async (id) => {
        const yaSabido = guardados.get(id);
        if (yaSabido?.length) return { id, lineIds: yaSabido };
        let lineIds: string[] = [];
        try {
          lineIds = cliente ? await renglonesDelPaquete(cliente, id) : [];
        } catch {
          /* se estampan todos */
        }
        if (lineIds.length) aprendio = true;
        return { id, lineIds };
      }),
    );
    const viajan = paquetesQueViajan(conRenglones, renglones.map((r) => String(r.line_item_id)));
    if (viajan.length < conRenglones.length) {
      await admin
        .from("tiktok_ordenes")
        .update({ paquetes: viajan.map((v) => ({ id: v.id, estado: null, lineIds: v.lineIds })) })
        .eq("account_id", accountId)
        .eq("order_id", o.order_id);
    } else if (aprendio && ((o.paquetes ?? []) as any[]).length === ids.length) {
      await admin
        .from("tiktok_ordenes")
        .update({ paquetes: conRenglonesGuardados((o.paquetes ?? []) as any[], conRenglones) })
        .eq("account_id", accountId)
        .eq("order_id", o.order_id);
    }
    for (const { id, lineIds } of viajan) {
      let propios = renglones;
      if (lineIds.length) {
        const set = new Set(lineIds);
        propios = renglones.filter((r) => set.has(String(r.line_item_id)));
      }
      paquetes.push({
        orderId: o.order_id,
        packageId: id,
        destinatario: o.destinatario ?? null,
        paqueteria: o.paqueteria ?? null,
        pares: aPar(propios.length ? propios : renglones),
        cancelado,
        enviado,
      });
    }
  }

  // La numeración se CONGELA la primera vez que el corte se arma (es la que
  // va en las guías y en las hojas) y desde ahí manda sobre lo que diga el
  // orden de hoy: un pedido cancelado, un renglón de menos o un paquete
  // con otro id ya no corren a los demás. Al unirse una ronda se reinicia
  // (`hacerCorte`), porque ahí sí se renumera y los PDF se tiran.
  const numerados = numerarConGuardada(paquetes, orden, corte.numeracion ?? null);
  if (numerados.nueva) {
    await admin.from("tiktok_cortes").update({ numeracion: numerados.nueva }).eq("account_id", accountId).eq("id", corteId);
  }

  return {
    id: corte.id,
    numero: corte.numero,
    creadoEn: corte.creado_en,
    pedidos: Number(corte.pedidos ?? 0),
    orden,
    paquetes: numerados.paquetes,
  };
}

// ---------------------------------------------------------------------------
// PDF de etiquetas: las de TikTok, en orden, con "#n · SKU" abajo a la derecha
// ---------------------------------------------------------------------------

/**
 * La hoja de cada etiqueta: 4 × 6 pulgadas (`ETIQUETA_4X6`; dueño,
 * 11-dic-2026). TikTok entrega la guía en A6 y aquí se encaja en esta hoja
 * (`encajarEnEtiqueta`): así el PDF imprime al 100 % en la térmica de 4 × 6
 * sin que la impresora tenga que encoger nada.
 */
const A6: readonly [number, number] = ETIQUETA_4X6;

/** Sube cuando cambia el estampado de la guía (invalida los PDF de corte guardados). */
// 8 (5-oct-2026): el orden "un-color" cambió la numeración del corte #49 y
// sus tomos guardados con la versión 7 traían los números viejos.
// 11 (10-dic-2026): el número de CORTE va estampado en cada guía, arriba de
// los SKU y junto al número de pedido (dueño: «que salga el número de corte
// al que pertenece este pedido»).
// 12 (11-dic-2026): cada hoja es de 4 × 6 pulgadas con la guía de TikTok
// (A6) encajada arriba; antes la hoja era la A6 de TikTok tal cual.
const VERSION_ESTAMPA = 12;

/** Dónde va el estampado: abajo, pegado al borde (texto a la izquierda, código a la derecha). */
const ESTAMPA = { margen: 5, tamano: 7, barrasAlto: 16, barrasAnchoMax: 120, porColumna: 3 };

/**
 * La FRANJA que se le reserva abajo a una guía que no deja espacio (Cainiao
 * llena la hoja hasta el borde con su teléfono y su correo): lo justo para
 * el estampado, 34 pt ≈ 1.2 cm. Hasta el 11-dic-2026 la hoja crecía esos
 * 34 pt y la impresora encogía un 8 %; ahora la hoja es siempre de 4 × 6 y
 * la guía se encaja un poco más chica para dejar la franja libre. Encimar
 * el código del pedido sobre el pie de la guía costaba el escaneo. Pedido
 * del dueño el 15-sep-2026: «cuando no sean de J&T… lo aumentes tú abajo,
 * pero tampoco mucho».
 */
const FRANJA_ESTAMPA = 34;

/**
 * Code 128 en pdf-lib: barras negras sobre lo que haya (las guías son
 * blancas ahí). El módulo va en puntos ENTEROS de la térmica de 203 dpi y
 * el arranque alineado a su rejilla (`moduloParaTermica`,
 * `alPuntoDeImpresora`): con un módulo fraccionario (0.75 pt = 2.1 dots)
 * unas barras salían de 2 puntos y otras de 3, y el código del pedido se
 * veía borroso y a veces no escaneaba (dueño, 22-sep-2026). `escala` es
 * cuánto encoge la impresora la hoja (la franja de Cainiao, ~8 %).
 */
function dibujarBarras(page: PDFPage, texto: string, x: number, y: number, anchoTotal: number, alto: number, escala = 1) {
  const barras = codificar128(texto);
  const natural = moduloParaTermica(2, escala);
  // Si el natural no cabe en el ancho que hay, se reparte como antes.
  const modulo = natural * barras.modulos <= anchoTotal + 0.01 ? natural : anchoTotal / barras.modulos;
  let cursor = alPuntoDeImpresora(x, escala);
  let esBarra = true;
  for (const a of barras.anchos) {
    const ancho = a * modulo;
    if (esBarra) page.drawRectangle({ x: cursor, y, width: ancho, height: alto, color: rgb(0, 0, 0) });
    cursor += ancho;
    esBarra = !esBarra;
  }
}

/** Ancho natural de un Code 128 a dos puntos de térmica por módulo, topado. */
function anchoBarras(texto: string, tope: number, escala = 1): number {
  return Math.min(tope, codificar128(texto).modulos * moduloParaTermica(2, escala));
}

/** Lee un archivo del bucket de guías; null si no existe. */
async function leerGuia(admin: any, ruta: string): Promise<Uint8Array | null> {
  const { data, error } = await admin.storage.from(BUCKET_GUIAS).download(ruta);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

async function guardarGuia(admin: any, ruta: string, bytes: Uint8Array, contentType: string): Promise<string | null> {
  try {
    const { error } = await admin.storage.from(BUCKET_GUIAS).upload(ruta, bytes, { contentType, upsert: true });
    return error ? String(error.message ?? error) : null;
  } catch (err) {
    return (err as Error).message;
  }
}

/**
 * La guía de un paquete: primero del bucket (ya se bajó una vez), si no,
 * de TikTok, y se guarda para la próxima. Las URLs de TikTok caducan y
 * bajar 170 guías en cada impresión no cabe en el tiempo de Vercel.
 */
async function bytesDeGuia(
  admin: any,
  cliente: any,
  accountId: string,
  packageId: string,
): Promise<{ bytes: Uint8Array | null; error: string | null; desdeBucket?: boolean }> {
  const ruta = `${accountId}/${packageId}.pdf`;
  const guardada = await leerGuia(admin, ruta);
  if (guardada?.length) return { bytes: guardada, error: null, desdeBucket: true };
  let error = "sin guía";
  // Dos intentos con pausa: TikTok limita las llamadas y la guía de un
  // paquete recién confirmado a veces tarda unos segundos en existir.
  for (let intento = 0; intento < 2; intento++) {
    try {
      const url = await etiquetaDePaquete(cliente, packageId);
      if (!url) throw new Error("TikTok no devolvió la guía");
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`descarga ${r.status}`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      // Lo que no es PDF ni imagen NO es una guía (una página de error del
      // CDN, un enlace vencido): cuenta como SIN guía, se reintenta y el
      // tomo no se guarda. Hasta el 29-sep-2026 se devolvía como buena, la
      // hoja salía «SIN GUÍA — formato desconocido» y el tomo quedaba
      // guardado como completo, así que nunca se volvía a pedir (#347 del
      // corte #42).
      if (!esPdf(bytes) && !esPng(bytes) && !esJpg(bytes)) {
        throw new Error(`formato desconocido (${r.headers.get("content-type") ?? "sin tipo"}, ${bytes.length} bytes)`);
      }
      await guardarGuia(admin, ruta, bytes, r.headers.get("content-type") ?? "application/pdf");
      return { bytes, error: null };
    } catch (err) {
      error = (err as Error).message;
      if (intento === 0) await new Promise((res) => setTimeout(res, 2500));
    }
  }
  return { bytes: null, error };
}

/** La ruta en el bucket del PDF de etiquetas de un corte (o de uno de sus tomos). */
function rutaPdfCorte(accountId: string, corteId: number, tomo: number | null): string {
  return tomo ? `${accountId}/corte-${corteId}-e${VERSION_ESTAMPA}-t${tomo}.pdf` : `${accountId}/corte-${corteId}-e${VERSION_ESTAMPA}.pdf`;
}

/** Las rutas de TODOS los PDF guardados de un corte (entero y por tomos), para tirarlos cuando el corte cambia. */
export function rutasPdfCorte(accountId: string, corteId: number, pedidos: number): string[] {
  const rutas = [rutaPdfCorte(accountId, corteId, null)];
  for (let t = 1; t <= tomosDeCorte(pedidos); t++) rutas.push(rutaPdfCorte(accountId, corteId, t));
  return rutas;
}

export interface EstadoEtiquetas {
  tomos: number;
  /** tomos ya armados y guardados en el bucket (1-based) */
  listos: number[];
  completo: boolean;
}

/**
 * Qué tomos del PDF de etiquetas ya están guardados. Es una lista del
 * bucket, no arma nada: la pantalla lo enseña («Etiquetas listas» / «armando
 * 2 de 4») y el calentamiento decide qué le falta.
 */
export async function estadoEtiquetasDelCorte(admin: any, accountId: string, corteId: number, pedidos?: number): Promise<EstadoEtiquetas> {
  let n = pedidos;
  if (n == null) {
    const { data } = await admin.from("tiktok_cortes").select("pedidos").eq("account_id", accountId).eq("id", corteId).maybeSingle();
    n = Number(data?.pedidos ?? 0);
  }
  const tomos = tomosDeCorte(n ?? 0);
  const prefijo = `corte-${corteId}-e${VERSION_ESTAMPA}-t`;
  const { data } = await admin.storage.from(BUCKET_GUIAS).list(accountId, { limit: 1000, search: prefijo });
  const listos: number[] = [];
  for (const f of (data ?? []) as { name: string }[]) {
    if (!f.name.startsWith(prefijo) || !f.name.endsWith(".pdf")) continue;
    const t = Number(f.name.slice(prefijo.length, -".pdf".length));
    if (Number.isInteger(t)) listos.push(t);
  }
  listos.sort((a, b) => a - b);
  const dentro = listos.filter((t) => t >= 1 && t <= tomos);
  return { tomos, listos: dentro, completo: dentro.length >= tomos };
}

/** Cuánto vive el enlace firmado de un tomo: lo que tarda una impresión en bajarlo. */
const SEGUNDOS_ENLACE_TOMO = 600;

/**
 * Enlace firmado para que el NAVEGADOR baje un tomo ya guardado DIRECTO del
 * bucket, sin pasar por la función de Vercel. Servirlo por la función
 * limita el flujo a ~2 MB/s: un tomo de 200 guías (~21 MB) tardaba ~10 s
 * y el #40 (8 tomos) más de un minuto en «tomo 1 de 8» aunque ya estaban
 * todos armados (28-sep-2026, el dueño: «me metí y me sale otra vez eso»).
 * Devuelve null si el tomo no está guardado (o el bucket no contesta).
 */
export async function enlaceDeTomo(admin: any, accountId: string, corteId: number, tomo: number | null, segundos = SEGUNDOS_ENLACE_TOMO): Promise<string | null> {
  try {
    const { data, error } = await admin.storage.from(BUCKET_GUIAS).createSignedUrl(rutaPdfCorte(accountId, corteId, tomo), segundos);
    if (error || !data?.signedUrl) return null;
    return String(data.signedUrl);
  } catch {
    return null;
  }
}

/**
 * Tira los tomos guardados de un corte para que se vuelvan a armar por
 * atrás (las guías de cada paquete se quedan: rearmar es solo juntarlas y
 * estamparlas). Es el botón «Rearmar etiquetas» de Despacho, para cuando
 * una hoja salió mal y el tomo ya se había guardado como completo (el
 * 29-sep-2026 el #347 del corte #42 salió «SIN GUÍA — formato
 * desconocido» y Supabase no deja borrar objetos del bucket por SQL).
 * Contesta el estado ya vacío; la pantalla arranca el calentamiento.
 */
export async function rearmarEtiquetasDelCorte(admin: any, accountId: string, corteId: number): Promise<EstadoEtiquetas> {
  const { data } = await admin.from("tiktok_cortes").select("pedidos").eq("account_id", accountId).eq("id", corteId).maybeSingle();
  if (!data) throw new Error("Ese corte no existe.");
  const pedidos = Number(data.pedidos ?? 0);
  const { error } = await admin.storage.from(BUCKET_GUIAS).remove(rutasPdfCorte(accountId, corteId, pedidos));
  if (error) throw new Error(`No se pudieron tirar los tomos: ${String(error.message ?? error)}`);
  // Las etiquetas nuevas se vuelven a mandar por correo al quedar listas.
  await admin.from("tiktok_cortes").update({ correo_enviado_en: null }).eq("account_id", accountId).eq("id", corteId).then(() => undefined, () => undefined);
  return estadoEtiquetasDelCorte(admin, accountId, corteId, pedidos);
}

/** Recurso del candado del calentamiento de un corte: dos calentadores a la vez bajarían y armarían lo mismo. */
const candadoEtiquetas = (corteId: number) => `tiktok-etiquetas-${corteId}`;

/**
 * Deja las etiquetas del corte LISTAS por atrás: baja las guías que faltan
 * y arma y guarda cada tomo que aún no está, hasta donde alcance el
 * presupuesto. Se llama al terminar el corte (con el rato que le quede a la
 * función), desde la pantalla en bucle hasta que `completo`, y desde el
 * cron de TikTok como red de seguridad. Con candado por corte: si otro
 * calentador lo tiene, contesta `ocupado` con el estado y no hace nada.
 * Pedido del dueño (28-sep-2026): «al mismo tiempo que hace corte se hagan
 * las etiquetas, se guarde por atrás y no cada vez que genera las etiquetas
 * se vuelva a hacer todo de nuevo».
 */
export interface ResultadoCalentar extends EstadoEtiquetas {
  ocupado: boolean;
  guiasSinBajar: number;
  /** guías que esta pasada BAJÓ de TikTok */
  guiasBajadas: number;
  /** tomos que esta pasada armó y guardó */
  tomosArmados: number;
  /** paquetes que no se alcanzaron a revisar por tiempo (falta trabajo) */
  guiasSinRevisar: number;
  /** true si esta pasada avanzó algo (bajó guías o armó tomos): con eso se prende otro eslabón */
  avanzo: boolean;
}

export async function calentarEtiquetasDelCorte(
  admin: any,
  accountId: string,
  corteId: number,
  msPresupuesto: number,
  opciones: { soloGuias?: boolean } = {},
): Promise<ResultadoCalentar> {
  const inicio = Date.now();
  const restante = () => msPresupuesto - (Date.now() - inicio);
  const estado0 = await estadoEtiquetasDelCorte(admin, accountId, corteId);
  const sinAvance = (e: EstadoEtiquetas, ocupado: boolean): ResultadoCalentar => ({ ...e, ocupado, guiasSinBajar: 0, guiasBajadas: 0, tomosArmados: 0, guiasSinRevisar: 0, avanzo: false });
  if (estado0.completo && !opciones.soloGuias) {
    // Con las etiquetas listas, el correo del corte a quien prepara (si
    // todavía no se mandó y queda rato para armar los adjuntos).
    if (restante() > MS_PARA_CORREO_CORTE) await correoDelCorteSiToca(admin, accountId, corteId);
    return sinAvance(estado0, false);
  }
  const token = await adquirirCandado(admin, accountId, candadoEtiquetas(corteId), Math.ceil(msPresupuesto / 1000) + 30);
  if (!token) return sinAvance(estado0, true);
  let guiasSinBajar = 0;
  let guiasBajadas = 0;
  let guiasSinRevisar = 0;
  try {
    // 1. Las guías que faltan (las que ya están no cuestan nada).
    if (restante() > 30_000) {
      const g = await bajarGuiasDelCorte(admin, accountId, corteId, restante() - 5_000);
      guiasSinBajar = g.sinGuia;
      guiasBajadas = g.bajadas;
      guiasSinRevisar = g.sinTiempo;
    }
    const cerrar = async (): Promise<ResultadoCalentar> => {
      const e = await estadoEtiquetasDelCorte(admin, accountId, corteId);
      const tomosArmados = Math.max(0, e.listos.length - estado0.listos.length);
      // Recién completo: el correo del corte, si alcanza el rato.
      if (e.completo && !opciones.soloGuias && restante() > MS_PARA_CORREO_CORTE) await correoDelCorteSiToca(admin, accountId, corteId);
      return { ...e, ocupado: false, guiasSinBajar, guiasBajadas, tomosArmados, guiasSinRevisar, avanzo: guiasBajadas > 0 || tomosArmados > 0 };
    };
    if (opciones.soloGuias) return cerrar();
    // 2. Los tomos que faltan, en orden; cada uno se guarda al armarse si
    //    salió completo (`pdfEtiquetasDelCorte`).
    const listos = new Set(estado0.listos);
    for (let t = 1; t <= estado0.tomos; t++) {
      if (listos.has(t)) continue;
      if (restante() < 60_000) break;
      await pdfEtiquetasDelCorte(admin, accountId, corteId, t).catch(() => undefined);
    }
    return cerrar();
  } finally {
    await liberarCandado(admin, accountId, candadoEtiquetas(corteId), token).catch(() => false);
  }
}

/**
 * Cuántos eslabones seguidos puede encadenar el armado de un corte (~5 min
 * cada uno, ~2 h en total). El freno real contra un bucle es `avanzo`
 * (un eslabón que no bajó ni armó nada no prende otro); el tope es solo
 * por si TikTok contesta a cuentagotas. Un corte de 2,000 guías necesita
 * ~7 eslabones de descarga (~1.3 guías/s) y ~2 de armado de 10 tomos.
 */
export const MAX_ESLABONES_ETIQUETAS = 24;

/**
 * ¿El corte todavía va a recibir otra ronda (quedó «sin tiempo»)? Mientras
 * sí, un eslabón solo baja guías: los tomos se renumeran al unirse la ronda
 * y armarlos sería trabajo perdido.
 */
export async function corteSigueAbierto(admin: any, accountId: string, corteId: number): Promise<boolean> {
  const { data } = await admin.from("tiktok_cortes").select("errores").eq("account_id", accountId).eq("id", corteId).maybeSingle();
  const errores = Array.isArray(data?.errores) ? (data.errores as { orderId?: string; error?: string }[]) : [];
  return errores.some((e) => String(e?.error ?? "") === ERROR_SIN_TIEMPO);
}

/** Cuántos días hacia atrás el cron sigue calentando etiquetas de cortes sin armar. */
const DIAS_CALENTAR_CORTES = 2;

/**
 * Red de seguridad de los crons: los cortes recientes cuyas etiquetas aún
 * no están completas se terminan de armar aunque nadie tenga la pantalla
 * abierta y aunque el eslabón de fondo no haya prendido. Del más nuevo al
 * más viejo, hasta donde alcance el presupuesto. Un corte que todavía va a
 * recibir otra ronda («sin tiempo») solo baja guías: sus tomos se
 * renumeran al unirse la ronda. Cada corte en el que se avanzó deja un
 * renglón `etiquetas` en la bitácora con el `origen` que lo trabajó.
 */
export async function calentarCortesRecientes(
  admin: any,
  accountId: string,
  msPresupuesto: number,
  origen = "cron",
): Promise<{ cortes: number; completos: number; guiasBajadas: number; tomosArmados: number }> {
  const inicio = Date.now();
  const desde = new Date(Date.now() - DIAS_CALENTAR_CORTES * 86_400_000).toISOString();
  const { data } = await admin.from("tiktok_cortes").select("id, pedidos").eq("account_id", accountId).gte("creado_en", desde).order("id", { ascending: false });
  let cortes = 0;
  let completos = 0;
  let guiasBajadas = 0;
  let tomosArmados = 0;
  for (const c of (data ?? []) as { id: number; pedidos: number }[]) {
    if (!(c.pedidos > 0)) continue;
    const restante = msPresupuesto - (Date.now() - inicio);
    if (restante < 40_000) break;
    const e = await estadoEtiquetasDelCorte(admin, accountId, c.id, c.pedidos);
    if (e.completo) {
      // Ya armado: solo falta, si acaso, el correo del corte (se manda una
      // vez; un intento fallido se repite a la media hora).
      if (restante > MS_PARA_CORREO_CORTE) await correoDelCorteSiToca(admin, accountId, c.id);
      continue;
    }
    cortes++;
    const inicioCorte = new Date().toISOString();
    const soloGuias = await corteSigueAbierto(admin, accountId, c.id);
    const r = await calentarEtiquetasDelCorte(admin, accountId, c.id, restante - 5_000, { soloGuias }).catch(() => null);
    if (!r) continue;
    if (r.completo) completos++;
    guiasBajadas += r.guiasBajadas;
    tomosArmados += r.tomosArmados;
    if (r.avanzo) {
      await admin
        .from("tiktok_sync_log")
        .insert({
          account_id: accountId,
          tarea: "etiquetas",
          inicio: inicioCorte,
          fin: new Date().toISOString(),
          estado: "ok",
          detalle: { corteId: c.id, origen, soloGuias, ...r },
        })
        .then(() => undefined, () => undefined);
    }
  }
  return { cortes, completos, guiasBajadas, tomosArmados };
}


/**
 * Los paquetes de un pedido que de verdad viajan (ver `paquetesQueViajan`):
 * con más de un paquete se le pregunta a TikTok qué renglones lleva cada
 * uno y se descarta el que solo lleva renglones cancelados. Si TikTok no
 * contesta por alguno, ese se queda.
 */
async function paquetesVivosDelPedido<T extends { id: string }>(cliente: any, paquetes: T[], renglonesVivos: string[]): Promise<T[]> {
  if (paquetes.length <= 1) return paquetes;
  const conRenglones = await Promise.all(
    paquetes.map(async (pk) => {
      let lineIds: string[] = [];
      try {
        lineIds = await renglonesDelPaquete(cliente, pk.id);
      } catch {
        /* sin dato: viaja */
      }
      return { id: pk.id, lineIds, paquete: pk };
    }),
  );
  return paquetesQueViajan(conRenglones, renglonesVivos).map((x) => x.paquete);
}

/**
 * Baja y guarda las guías del corte que todavía no están en el bucket,
 * hasta donde alcance `msPresupuesto`. Es el calentamiento: se llama en el
 * fondo después del corte y después de cada impresión, para que el PDF de
 * cada tomo salga completo a la primera. No arma nada.
 */
export async function bajarGuiasDelCorte(
  admin: any,
  accountId: string,
  corteId: number,
  msPresupuesto: number,
): Promise<{ revisadas: number; sinGuia: number; bajadas: number; sinTiempo: number }> {
  const limite = Date.now() + msPresupuesto;
  const corte = await cargarCorte(admin, accountId, corteId);
  const cliente = await clienteDeCuenta(admin, accountId, msPresupuesto);
  if (!cliente || !cliente.tienda.shopCipher) return { revisadas: 0, sinGuia: 0, bajadas: 0, sinTiempo: 0 };
  let revisadas = 0;
  let sinGuia = 0;
  /** guías que se BAJARON de TikTok en esta pasada (las del bucket no cuentan): el avance */
  let bajadas = 0;
  /** paquetes que no se alcanzaron a revisar por tiempo */
  let sinTiempo = 0;
  await enParalelo(corte.paquetes, GUIAS_A_LA_VEZ, async (p) => {
    if (!p.packageId) return;
    if (Date.now() > limite - 25_000) {
      sinTiempo++;
      return;
    }
    revisadas++;
    const g = await bytesDeGuia(admin, cliente, accountId, p.packageId);
    if (!g.bytes) sinGuia++;
    else if (!g.desdeBucket) bajadas++;
  });
  return { revisadas, sinGuia, bajadas, sinTiempo };
}

/**
 * El PDF de etiquetas del corte, o de UNO de sus tomos (`tomo`, 1-based;
 * ver `tomosDeCorte`). Un corte de más de `PAQUETES_POR_TOMO` paquetes
 * solo sale por tomos: entero no cabe en la función de Vercel.
 */
export async function pdfEtiquetasDelCorte(admin: any, accountId: string, corteId: number, tomo: number | null = null): Promise<Uint8Array> {
  // El PDF del corte ya armado: reimprimir es leer un archivo. La versión
  // del estampado va en el nombre: si cambia lo que se imprime abajo a la
  // derecha, los cortes viejos se rearman con las guías ya guardadas.
  const rutaCorte = rutaPdfCorte(accountId, corteId, tomo);
  const listo = await leerGuia(admin, rutaCorte);
  if (listo?.length) return listo;

  const corte = await cargarCorte(admin, accountId, corteId);
  const totalTomos = tomosDeCorte(corte.pedidos);
  let paquetesDelPdf = corte.paquetes;
  let subtitulo = "";
  if (tomo != null) {
    const rango = rangoDeTomo(tomo, corte.pedidos, corte.paquetes.length);
    if (!rango) throw new Error(`El corte #${corte.numero} tiene ${totalTomos} ${totalTomos === 1 ? "tomo" : "tomos"} de etiquetas; el ${tomo} no existe.`);
    paquetesDelPdf = corte.paquetes.slice(rango.desde, rango.hasta);
    const primero = paquetesDelPdf[0]?.numero ?? rango.desde + 1;
    const ultimo = paquetesDelPdf[paquetesDelPdf.length - 1]?.numero ?? rango.hasta;
    subtitulo = ` · tomo ${tomo} de ${totalTomos} (#${primero}–#${ultimo})`;
  } else if (totalTomos > 1) {
    throw new Error(
      `El corte #${corte.numero} tiene ${corte.paquetes.length} paquetes: las etiquetas salen en ${totalTomos} tomos de ${PAQUETES_POR_TOMO} (pide ?tomo=1 a ${totalTomos}).`,
    );
  }
  const cliente = await clienteDeCuenta(admin, accountId, 240_000);
  if (!cliente || !cliente.tienda.shopCipher) throw new Error("TikTok Shop no está conectado.");

  // Todas las guías primero, varias a la vez; el armado va después, en orden.
  const guias = new Map<string, { bytes: Uint8Array | null; error: string | null }>();
  await enParalelo(paquetesDelPdf, GUIAS_A_LA_VEZ, async (p) => {
    if (!p.packageId) {
      guias.set(`${p.orderId}|${p.packageId}`, { bytes: null, error: "sin paquete en TikTok" });
      return;
    }
    guias.set(`${p.orderId}|${p.packageId}`, await bytesDeGuia(admin, cliente, accountId, p.packageId));
  });

  const doc = await PDFDocument.create();
  const fuente = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(`Corte ${corte.numero} · etiquetas TikTok${subtitulo}`);

  // Abajo: a la IZQUIERDA los SKU del paquete ("#n · SKU ×cantidad", un
  // renglón por producto) y a la DERECHA el CÓDIGO DEL PEDIDO en barras (el
  // mismo que en la hoja: escanearlo en la estación enseña qué va adentro).
  // El FNSKU se escanea de la caja del zapato, no de la guía. En una guía
  // con franja (`necesitaFranja`) el estampado cae dentro de la franja: la
  // guía se dibuja arriba, completa, y abajo queda blanco para nosotros.
  const estampar = (pagina: PDFPage, p: PaqueteNumerado) => {
    const { width } = pagina.getSize();
    const derecha = width - ESTAMPA.margen;
    const renglones = renglonesDeEtiqueta(p, corte.numero);
    const codigoOrden = codigoDeOrden(p.orderId);
    const codigo = codigoOrden || codigoDeHoja(corte.numero, p.numero);
    // La hoja es de 4 × 6 y se imprime al 100 %: el módulo del código va
    // en puntos enteros de la térmica sin compensar nada.
    const anchoCodigo = anchoBarras(codigo, ESTAMPA.barrasAnchoMax, 1);
    dibujarBarras(pagina, codigo, Math.max(ESTAMPA.margen, derecha - anchoCodigo), ESTAMPA.margen + ESTAMPA.tamano + 2, anchoCodigo, ESTAMPA.barrasAlto, 1);
    // El número de CORTE junto al pedido (dueño, 10-dic-2026): con varios
    // cortes en la mesa, la guía dice de cuál es.
    const numeroOrden = `Corte #${corte.numero} · Pedido ${p.orderId}`;
    pagina.drawText(numeroOrden, {
      x: Math.max(ESTAMPA.margen, derecha - fuente.widthOfTextAtSize(numeroOrden, 5.5)),
      y: ESTAMPA.margen,
      size: 5.5,
      font: fuente,
      color: rgb(0, 0, 0),
    });
    let y = ESTAMPA.margen;
    // Los renglones de texto a la izquierda, del primero (con el "#n") hacia arriba.
    for (const r of renglones) {
      pagina.drawText(r.texto, { x: ESTAMPA.margen, y, size: ESTAMPA.tamano, font: fuente, color: rgb(0, 0, 0) });
      y += ESTAMPA.tamano + 2;
    }
    // Y arriba de los SKU, el corte al que pertenece el paquete (dueño, 10-dic-2026).
    pagina.drawText(`CORTE #${corte.numero}`, { x: ESTAMPA.margen, y, size: ESTAMPA.tamano, font: fuente, color: rgb(0, 0, 0) });
  };

  // Un LOTE (muchos paquetes iguales de un par) lleva una hoja separadora
  // delante de sus guías, para que la pila salga ya partida y coincida con
  // la pila de cajas (dueño, 8-oct-2026). Si el lote viene del tomo
  // anterior, la hoja lo dice.
  const lotes = detectarLotes(corte.paquetes);
  const separadorDeLote = (lote: Lote, continua: boolean) => {
    const pagina = doc.addPage([A6[0], A6[1]]);
    const centrar = (texto: string, y: number, size: number) => {
      const w = fuente.widthOfTextAtSize(texto, size);
      pagina.drawText(texto, { x: Math.max(8, (A6[0] - w) / 2), y, size, font: fuente, color: rgb(0, 0, 0) });
    };
    pagina.drawRectangle({ x: 10, y: 10, width: A6[0] - 20, height: A6[1] - 20, borderColor: rgb(0, 0, 0), borderWidth: 3 });
    centrar(continua ? "LOTE (continúa)" : "LOTE", A6[1] - 90, 34);
    const sku = lote.sku;
    centrar(sku, A6[1] - 140, sku.length > 22 ? 13 : 17);
    centrar(`${lote.cantidad} guías · #${lote.desde} a #${lote.hasta}`, A6[1] - 180, 14);
    centrar(`Corte #${corte.numero}`, A6[1] - 205, 11);
    const lineas = [`Toma ${lote.cantidad} cajas de este producto`, "y pega las guías que siguen:", "cualquier guía en cualquier caja."];
    lineas.forEach((t, i) => centrar(t, A6[1] - 250 - i * 16, 10));
  };

  let sinGuia = 0;
  for (const p of paquetesDelPdf) {
    const lote = loteDePaquete(lotes, p.numero);
    if (lote && (p.numero === lote.desde || p === paquetesDelPdf[0])) separadorDeLote(lote, p.numero !== lote.desde);
    const g = guias.get(`${p.orderId}|${p.packageId}`) ?? { bytes: null, error: "sin guía" };
    const bytes = g.bytes;
    const error = g.error;
    if (!bytes) sinGuia++;

    const franja = necesitaFranja(p.paqueteria) ? FRANJA_ESTAMPA : 0;

    // Toda hoja es de 4 × 6 pulgadas (11-dic-2026): la guía de TikTok (A6)
    // se INCRUSTA encajada arriba, a escala uniforme; en una J&T sobra un
    // poco abajo (más su propio espacio en blanco) y en una con franja se
    // dejan libres los 34 pt del estampado.
    if (bytes && esPdf(bytes)) {
      const origen = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const incrustadas = await doc.embedPdf(origen, origen.getPageIndices());
      for (const guia of incrustadas) {
        const pagina = doc.addPage([A6[0], A6[1]]);
        const c = encajarEnEtiqueta(guia.width, guia.height, franja);
        pagina.drawPage(guia, { x: c.x, y: c.y, width: c.ancho, height: c.alto });
        estampar(pagina, p);
      }
      continue;
    }

    if (bytes && (esPng(bytes) || esJpg(bytes))) {
      const img = esPng(bytes) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      const pagina = doc.addPage([A6[0], A6[1]]);
      const c = encajarEnEtiqueta(img.width, img.height, franja);
      pagina.drawImage(img, { x: c.x, y: c.y, width: c.ancho, height: c.alto });
      estampar(pagina, p);
      continue;
    }

    // Sin guía: una hoja que lo diga, para que la numeración no se corra.
    const pagina = doc.addPage([A6[0], A6[1]]);
    pagina.drawText(`SIN GUÍA — pedido ${p.orderId}`, { x: 20, y: A6[1] - 60, size: 12, font: fuente });
    pagina.drawText((error ?? "formato desconocido").slice(0, 90), { x: 20, y: A6[1] - 80, size: 7, font: fuente });
    pagina.drawText("Vuelve a pedir el PDF: solo se bajan las que faltan.", { x: 20, y: A6[1] - 96, size: 7, font: fuente });
    estampar(pagina, p);
  }

  // Cada guía trae sus propias fuentes y se copian una vez por hoja: con
  // 200 iguales el tomo pesaba ~9 MB. Se dejan en una (`compactarPdf`) para
  // que el PDF completo del corte quepa adjunto en el correo.
  const compactado = await compactarPdf(doc).catch(() => null);
  const salida = await doc.save();
  // Solo se guarda el PDF del corte si salió completo: con una guía que
  // TikTok no dio, la siguiente impresión la vuelve a intentar.
  const errorGuardado = sinGuia ? null : await guardarGuia(admin, rutaCorte, salida, "application/pdf");

  // Bitácora: cuántas guías faltaron y por qué, y si el bucket falló. Es lo
  // que permite ver desde la base qué pasó con una impresión.
  const motivos = new Map<string, number>();
  for (const g of guias.values()) if (g.error) motivos.set(g.error, (motivos.get(g.error) ?? 0) + 1);
  await admin
    .from("tiktok_sync_log")
    .insert({
      account_id: accountId,
      tarea: "guias",
      inicio: new Date().toISOString(),
      fin: new Date().toISOString(),
      estado: sinGuia || errorGuardado ? "con avisos" : "ok",
      detalle: { corteId, tomo, paquetes: paquetesDelPdf.length, sinGuia, motivos: Object.fromEntries(motivos), errorGuardado, bytes: salida.length, compactado },
    })
    .then(() => undefined, () => undefined);
  return salida;
}

function esPdf(b: Uint8Array): boolean {
  return b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
}
function esPng(b: Uint8Array): boolean {
  return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
}
function esJpg(b: Uint8Array): boolean {
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

// ---------------------------------------------------------------------------
// PDF de la lista de empaque: por modelo, mismos números, sin códigos
// ---------------------------------------------------------------------------

/**
 * La lista de EMPAQUE del corte: la hoja que va en la mesa junto a las
 * guías, con el mismo orden y los mismos "#n". Se dibuja en
 * `tiktok/empaque-pdf.ts` (sin base, para poder verla antes): cada modelo
 * en su propia hoja y arriba de cada hoja lo que hay que surtir para ella.
 */
export async function pdfListaDelCorte(admin: any, accountId: string, corteId: number): Promise<Uint8Array> {
  const corte = await cargarCorte(admin, accountId, corteId);
  return pdfListaDeEmpaque(corte);
}

// ---------------------------------------------------------------------------
// Releer lo que sigue sin preparar en los cortes recientes
// ---------------------------------------------------------------------------

/** Cuántos días hacia atrás se releen los cortes; los mismos del correo de faltantes. */
export const DIAS_RELEER_CORTES = 3;
/** Tope de pedidos por corrida: TikTok contesta ~1 por llamada y esto corre de fondo. */
export const TOPE_RELEER = 80;

/**
 * Vuelve a leer en TikTok los pedidos de los cortes recientes que siguen
 * sin constancia de preparado y no están cancelados. Un pedido que se
 * canceló después del corte (en el Seller Center, o por el comprador) deja
 * de contar como faltante en cuanto se relee; sin esto dependía del aviso
 * de TikTok o de la ventana del cron, y el 586038646418343934 del corte
 * #20 siguió como faltante tres días. Corre de fondo después de cada corte
 * y antes del correo de faltantes de la mañana (pedido del dueño,
 * 18-sep-2026: «que se vaya actualizando cada vez que hago corte, también
 * los pasados»).
 */
export async function releerSinPrepararDeCortesRecientes(
  admin: any,
  accountId: string,
  opciones: { dias?: number; tope?: number } = {},
): Promise<ResultadoRelectura> {
  const dias = opciones.dias ?? DIAS_RELEER_CORTES;
  const tope = opciones.tope ?? TOPE_RELEER;
  const desde = new Date(Date.now() - dias * 86_400_000).toISOString();
  const { data: cortes } = await admin
    .from("tiktok_cortes")
    .select("id")
    .eq("account_id", accountId)
    .gte("creado_en", desde);
  const ids = (cortes ?? []).map((c: any) => c.id as number);
  const nada: ResultadoRelectura = { releidos: 0, cortes: ids.length, enviados: [], cancelados: [], avisos: [] };
  if (!ids.length) return nada;

  const [ordenes, preparados] = await Promise.all([
    traerTodo<any>(admin, "tiktok_ordenes", "order_id, corte_id, estado", (q) =>
      q.eq("account_id", accountId).in("corte_id", ids),
    ),
    traerTodo<any>(admin, "tiktok_preparaciones", "order_id, id", (q) =>
      q.eq("account_id", accountId).in("corte_id", ids),
    ),
  ]);
  const hechos = new Set((preparados ?? []).map((p: any) => String(p.order_id)));
  // Lo cancelado y lo que ya se fue con el repartidor no cambia: no se relee.
  const antes = (ordenes ?? [])
    .filter((o: any) => !hechos.has(String(o.order_id)) && efectoDeEstado(o.estado) !== "reversa" && !yaSeEnvio(o.estado))
    .map((o: any) => ({ orderId: String(o.order_id), estado: o.estado as string | null }))
    .slice(0, tope);
  if (!antes.length) return nada;
  const pendientes = antes.map((a) => a.orderId);
  const r = await sincronizarPedidosPorId(admin, accountId, pendientes);
  const avisos = [...(r.avisos ?? [])];
  if (r.ocupado) avisos.push("Otra sincronización de TikTok estaba en curso; vuelve a intentar en un momento.");

  // Se vuelve a leer lo que TikTok dijo y se compara con lo de antes: eso es
  // lo que dejó de faltar.
  const despuesRaw = await porTandas(pendientes, TANDA_IDS, async (tanda) => {
    const { data } = await admin.from("tiktok_ordenes").select("order_id, estado").eq("account_id", accountId).in("order_id", tanda);
    return (data ?? []) as any[];
  });
  const despues = new Map<string, string | null>(despuesRaw.map((o: any) => [String(o.order_id), o.estado as string | null]));
  const cambios = cambiosDeRelectura(antes, despues);
  return { releidos: pendientes.length, cortes: ids.length, ...cambios, avisos };
}

export interface ResultadoRelectura {
  /** Pedidos que se le volvieron a pedir a TikTok. */
  releidos: number;
  /** Cortes de la ventana. */
  cortes: number;
  /** Pedidos que en esta relectura resultaron ya en camino o entregados. */
  enviados: string[];
  /** Pedidos que en esta relectura resultaron cancelados. */
  cancelados: string[];
  avisos: string[];
}

/** Ventana del botón «Actualizar» de Despacho: los cortes que la pantalla enseña. */
export const DIAS_RELEER_BOTON = 14;
export const TOPE_RELEER_BOTON = 200;

// ---------------------------------------------------------------------------
// PDF de la lista de surtido: cuántos pares de cada SKU, para jalar de bodega
// ---------------------------------------------------------------------------

/**
 * La lista de SURTIDO del corte: un renglón por SKU con sus pares totales,
 * en orden alfabético. Es la hoja con la que se jala la mercancía de la
 * bodega antes de empacar: no importa de qué pedido es cada par, solo
 * cuántos de cada uno hay que traer a la mesa.
 */
export async function pdfSurtidoDelCorte(admin: any, accountId: string, corteId: number): Promise<Uint8Array> {
  const corte = await cargarCorte(admin, accountId, corteId);

  const porSku = new Map<string, { pares: number; fnsku: string | null }>();
  for (const p of corte.paquetes) {
    for (const x of p.pares) {
      const prev = porSku.get(x.sku) ?? { pares: 0, fnsku: x.fnsku ?? null };
      prev.pares += x.pares;
      if (!prev.fnsku && x.fnsku) prev.fnsku = x.fnsku;
      porSku.set(x.sku, prev);
    }
  }
  const filas = [...porSku]
    .map(([sku, d]) => ({ sku, ...d }))
    .sort((a, b) => a.sku.localeCompare(b.sku, "es", { numeric: true }));
  const totalPares = filas.reduce((a, f) => a + f.pares, 0);

  const doc = await PDFDocument.create();
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const negrita = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(`Corte ${corte.numero} · lista de surtido`);

  const CARTA: [number, number] = [612, 792];
  const M = 36;
  const ANCHO = CARTA[0] - 2 * M;
  const FILA = 22;
  const gris = rgb(0.45, 0.45, 0.45);
  const linea = rgb(0.75, 0.75, 0.75);
  // Columnas: SKU | FNSKU | pares | ☐
  const COL = [ANCHO - 130 - 70 - 18, 130, 70, 18];

  let pagina = doc.addPage(CARTA);
  let y = CARTA[1] - M;
  const xs = COL.reduce<number[]>((acc, w, i) => [...acc, (acc[i - 1] ?? M) + (i ? COL[i - 1] : 0)], []);

  const encabezado = () => {
    const titulos = ["SKU", "FNSKU", "Pares", ""];
    titulos.forEach((t, i) => pagina.drawText(t, { x: xs[i] + 2, y, size: 8, font: negrita, color: gris }));
    y -= 4;
    pagina.drawLine({ start: { x: M, y }, end: { x: M + ANCHO, y }, thickness: 0.8, color: linea });
    y -= FILA;
  };

  const fecha = new Date(corte.creadoEn).toLocaleString("es-MX", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City",
  });
  pagina.drawText(`Corte #${corte.numero} · TikTok Shop · lista de surtido`, { x: M, y, size: 15, font: negrita });
  y -= 16;
  pagina.drawText(`${fecha}   ·   ${filas.length} SKU   ·   ${totalPares} pares`, { x: M, y, size: 9, font: normal, color: gris });
  y -= 20;
  encabezado();

  for (const f of filas) {
    if (y < M) {
      pagina = doc.addPage(CARTA);
      y = CARTA[1] - M;
      encabezado();
    }
    pagina.drawText(f.sku, { x: xs[0] + 2, y, size: 10, font: negrita });
    pagina.drawText(f.fnsku ?? "—", { x: xs[1] + 2, y, size: 8.5, font: normal, color: gris });
    pagina.drawText(String(f.pares), { x: xs[2] + 2, y, size: 11, font: negrita });
    pagina.drawRectangle({ x: xs[3] + 2, y: y - 2, width: 11, height: 11, borderColor: rgb(0, 0, 0), borderWidth: 0.8 });
    pagina.drawLine({ start: { x: M, y: y - 6 }, end: { x: M + ANCHO, y: y - 6 }, thickness: 0.4, color: linea });
    y -= FILA;
  }

  return doc.save();
}

// ---------------------------------------------------------------------------
// Los faltantes del corte: qué pedidos se quedaron sin preparar
// ---------------------------------------------------------------------------

export interface PaqueteFaltante {
  numero: number;
  orderId: string;
  packageId: string;
  destinatario: string | null;
  revuelto: boolean;
  pares: { sku: string; pares: number; fnsku: string | null }[];
}

export interface FaltantesCorte {
  id: number;
  numero: number;
  creadoEn: string;
  /** paquetes del corte que siguen vivos (sin contar los cancelados después) */
  total: number;
  preparados: number;
  /** paquetes cancelados después del corte: conservan su número, no faltan */
  cancelados: number;
  /** paquetes que ya se fueron con el repartidor sin escanearse: resueltos, no faltan */
  enviados: number;
  faltantes: PaqueteFaltante[];
  /** pares que se quedaron sin salir, sumados por SKU */
  pares: { sku: string; pares: number }[];
  /** los pedidos que TikTok no aceptó al hacer el corte: nunca entraron */
  rechazados: { orderId: string; error: string }[];
}

/**
 * Lo que falta por despachar de un corte: el pedido, sus productos y el
 * número con el que salió en la hoja. Un corte que se quedó a medias no
 * dice por sí solo QUÉ se quedó; esto lo dice, para buscarlo en la mesa o
 * volverlo a jalar de bodega.
 *
 * Aparte van los pedidos que TikTok RECHAZÓ al hacer el corte: esos nunca
 * llegaron a tener etiqueta, así que también faltan, pero por otro motivo.
 */
export async function faltantesDelCorte(
  admin: any,
  accountId: string,
  corteId: number,
): Promise<FaltantesCorte> {
  const [corte, hechos, fila] = await Promise.all([
    cargarCorte(admin, accountId, corteId),
    preparadosDelCorte(admin, accountId, corteId),
    admin
      .from("tiktok_cortes")
      .select("errores")
      .eq("account_id", accountId)
      .eq("id", corteId)
      .maybeSingle(),
  ]);

  const yaNumerados = new Set(numerosPreparados(corte.paquetes, hechos));
  const vivos = faltantesDePaquetes(corte.paquetes, yaNumerados);
  const faltantes: PaqueteFaltante[] = vivos.faltantes
    .map((p) => ({
      numero: p.numero,
      orderId: p.orderId,
      packageId: p.packageId,
      destinatario: p.destinatario,
      revuelto: p.revuelto,
      pares: p.pares.map((x) => ({ sku: x.sku, pares: x.pares, fnsku: x.fnsku ?? null })),
    }));

  const porSku = new Map<string, number>();
  for (const f of faltantes) {
    for (const x of f.pares) porSku.set(x.sku, (porSku.get(x.sku) ?? 0) + x.pares);
  }

  // Solo lo que de verdad se quedó fuera: un renglón sin pedido es un aviso
  // del corte entero, y uno cuyo pedido SÍ está en el corte es una nota
  // (por ejemplo, que salió como paquetería), no un rechazo.
  const enElCorte = new Set(corte.paquetes.map((p) => p.orderId));
  const errores = ((fila?.data?.errores ?? []) as { orderId: string; error: string }[]).filter(
    (e) => e && e.orderId && !enElCorte.has(e.orderId),
  );

  return {
    id: corte.id,
    numero: corte.numero,
    creadoEn: corte.creadoEn,
    total: vivos.total,
    preparados: yaNumerados.size,
    cancelados: vivos.cancelados,
    enviados: vivos.enviados,
    faltantes,
    pares: [...porSku]
      .map(([sku, pares]) => ({ sku, pares }))
      .sort((a, b) => a.sku.localeCompare(b.sku, "es", { numeric: true })),
    rechazados: Array.isArray(errores) ? errores : [],
  };
}

/**
 * La hoja de faltantes: los pedidos del corte que no se prepararon, con el
 * mismo número que traen en la lista de empaque, el pedido en barras (se
 * escanea igual en la estación) y sus productos.
 */
export async function pdfFaltantesDelCorte(admin: any, accountId: string, corteId: number): Promise<Uint8Array> {
  const datos = await faltantesDelCorte(admin, accountId, corteId);

  const doc = await PDFDocument.create();
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const negrita = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(`Corte ${datos.numero} · faltantes`);

  const CARTA: [number, number] = [612, 792];
  const M = 36;
  const ANCHO = CARTA[0] - 2 * M;
  const FILA = 30;
  const gris = rgb(0.45, 0.45, 0.45);
  const linea = rgb(0.75, 0.75, 0.75);
  // Columnas: # | pedido (barras) | SKU × cant. | destinatario | ☐
  const COL = [26, 140, 190, ANCHO - 26 - 140 - 190 - 18, 18];
  const xs = COL.reduce<number[]>((acc, w, i) => [...acc, (acc[i - 1] ?? M) + (i ? COL[i - 1] : 0)], []);

  let pagina = doc.addPage(CARTA);
  let y = CARTA[1] - M;

  const recorta = (t: string, ancho: number, size: number, f = normal) => {
    let x = t;
    while (x.length > 1 && f.widthOfTextAtSize(x, size) > ancho - 4) x = x.slice(0, -1);
    return x === t ? t : x.slice(0, -1) + "…";
  };
  const encabezado = () => {
    ["#", "Pedido (escanear)", "SKU × cant.", "Destinatario", ""].forEach((t, i) =>
      pagina.drawText(t, { x: xs[i] + 2, y, size: 8, font: negrita, color: gris }),
    );
    y -= 4;
    pagina.drawLine({ start: { x: M, y }, end: { x: M + ANCHO, y }, thickness: 0.8, color: linea });
    y -= FILA;
  };
  const nuevaPagina = () => {
    pagina = doc.addPage(CARTA);
    y = CARTA[1] - M;
    encabezado();
  };

  const fecha = new Date(datos.creadoEn).toLocaleString("es-MX", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City",
  });
  const totalPares = datos.pares.reduce((a, x) => a + x.pares, 0);
  pagina.drawText(`Corte #${datos.numero} · TikTok Shop · faltantes`, { x: M, y, size: 15, font: negrita });
  y -= 16;
  pagina.drawText(
    `${fecha}   ·   ${datos.faltantes.length} de ${datos.total} paquetes sin preparar   ·   ${totalPares} pares`,
    { x: M, y, size: 9, font: normal, color: gris },
  );
  y -= 14;
  if (datos.pares.length) {
    pagina.drawText(
      recorta("Faltan: " + datos.pares.map((x) => `${x.sku} ×${x.pares}`).join("   ·   "), ANCHO, 9),
      { x: M, y, size: 9, font: normal },
    );
    y -= 14;
  }
  y -= 8;
  encabezado();

  for (const f of datos.faltantes) {
    const alto = FILA * Math.max(1, f.pares.length);
    if (y - alto < M) nuevaPagina();
    const arriba = y + FILA - 12;
    pagina.drawText(`#${f.numero}`, { x: xs[0] + 2, y: arriba, size: 10, font: negrita });
    const codigoOrden = codigoDeOrden(f.orderId);
    if (codigoOrden) {
      dibujarBarras(pagina, codigoOrden, xs[1] + 2, y + 9, anchoBarras(codigoOrden, COL[1] - 6), 18);
      pagina.drawText(f.orderId, { x: xs[1] + 2, y: y + 1, size: 6, font: normal, color: gris });
    } else {
      pagina.drawText(f.orderId, { x: xs[1] + 2, y: arriba, size: 8, font: normal });
    }
    pagina.drawText(recorta(f.destinatario ?? "", COL[3], 7.5), { x: xs[3] + 2, y: arriba, size: 7.5, font: normal, color: gris });
    pagina.drawRectangle({ x: xs[4] + 3, y: y + 10, width: 11, height: 11, borderColor: rgb(0, 0, 0), borderWidth: 0.8 });
    f.pares.forEach((x, i) => {
      const yy = arriba - i * FILA;
      const etiqueta = x.pares > 1 ? `${x.sku} ×${x.pares}` : x.sku;
      pagina.drawText(recorta(etiqueta, COL[2], 9.5, negrita), { x: xs[2] + 2, y: yy, size: 9.5, font: negrita });
      if (x.fnsku) {
        pagina.drawText(x.fnsku, { x: xs[2] + 2, y: yy - 9, size: 6.5, font: normal, color: gris });
      }
    });
    y -= alto;
    pagina.drawLine({ start: { x: M, y: y + FILA - 6 }, end: { x: M + ANCHO, y: y + FILA - 6 }, thickness: 0.4, color: linea });
  }

  if (!datos.faltantes.length) {
    pagina.drawText("Nada pendiente: el corte se preparó completo.", { x: M, y, size: 11, font: negrita });
    y -= FILA;
  }

  if (datos.rechazados.length) {
    if (y < M + FILA * 3) nuevaPagina();
    y -= 10;
    pagina.drawText("Pedidos que TikTok no aceptó en el corte (nunca tuvieron guía)", { x: M, y, size: 11, font: negrita });
    y -= 16;
    for (const r of datos.rechazados) {
      if (y < M) nuevaPagina();
      pagina.drawText(recorta(`${r.orderId} — ${r.error}`, ANCHO, 8.5), { x: M, y, size: 8.5, font: normal, color: gris });
      y -= 14;
    }
  }

  return doc.save();
}

// ---------------------------------------------------------------------------
// Preparar: la constancia de los tres escaneos
// ---------------------------------------------------------------------------

/**
 * Los paquetes que ya se prepararon en un corte, por su IDENTIDAD (pedido +
 * paquete), no por el "#n": el número es el lugar en la hoja de hoy y
 * cambia si cambia el orden del corte. `numerosPreparados` los traduce a
 * los números de la hoja que se está enseñando.
 */
export async function preparadosDelCorte(db: DB, accountId: string, corteId: number): Promise<Set<string>> {
  const filas = await traerTodo<any>(db, "tiktok_preparaciones", "order_id, package_id, id", (q) =>
    q.eq("account_id", accountId).eq("corte_id", corteId),
  );
  return new Set(
    (filas ?? []).map((f: any) => clavePaquete({ orderId: String(f.order_id), packageId: f.package_id ?? "" })),
  );
}

export async function marcarPreparado(
  db: DB,
  accountId: string,
  corteId: number,
  datos: { numero: number; orderId: string; packageId: string; escaneos: string[]; usuario?: string | null },
): Promise<void> {
  const { error } = await db.from("tiktok_preparaciones").upsert(
    {
      account_id: accountId,
      corte_id: corteId,
      order_id: datos.orderId,
      package_id: datos.packageId ?? "",
      numero: datos.numero,
      escaneos: datos.escaneos,
      preparado_en: new Date().toISOString(),
      preparado_por: datos.usuario ?? null,
    },
    { onConflict: "account_id,order_id,package_id" },
  );
  if (error) throw new Error(`No se pudo guardar la preparación: ${error.message}`);
}


/**
 * Da por preparados TODOS los paquetes pendientes de un corte, sin escanear.
 * Solo con la clave de supervisor (la valida la ruta): para cuando ya se
 * verificó de otra forma o el escáner no está. Cada paquete queda con
 * constancia SUPERVISOR, igual que el "sin escanear" individual.
 */
export async function prepararCorteCompleto(
  admin: any,
  accountId: string,
  corteId: number,
  usuario?: string | null,
): Promise<{ preparados: number; yaEstaban: number }> {
  const corte = await cargarCorte(admin, accountId, corteId);
  const hechos = await preparadosDelCorte(admin, accountId, corteId);
  const yaNumerados = new Set(numerosPreparados(corte.paquetes, hechos));
  const pendientes = corte.paquetes.filter((p) => !yaNumerados.has(p.numero));
  const ahora = new Date().toISOString();
  if (pendientes.length) {
    const { error } = await admin.from("tiktok_preparaciones").upsert(
      pendientes.map((p) => ({
        account_id: accountId,
        corte_id: corteId,
        order_id: p.orderId,
        package_id: p.packageId ?? "",
        numero: p.numero,
        escaneos: ["SUPERVISOR:corte completo sin escanear"],
        preparado_en: ahora,
        preparado_por: usuario ?? null,
      })),
      { onConflict: "account_id,order_id,package_id", ignoreDuplicates: true },
    );
    if (error) throw new Error(`No se pudo preparar el corte: ${error.message}`);
  }
  return { preparados: pendientes.length, yaEstaban: hechos.size };
}

// ---------------------------------------------------------------------------
// Simular el corte: qué pasaría, sin tocar nada
// ---------------------------------------------------------------------------

export interface SimulacionCorte {
  pedidos: {
    orderId: string;
    estado: string;
    paquetes: number;
    /** true = TikTok ofrece recolección con horario; false = solo drop-off; null = no se pudo saber */
    recoleccion: boolean | null;
    pares: { sku: string; pares: number }[];
    /** renglones bloqueados (defensa): se cancelan en TikTok, no se confirman */
    bloqueados: { sku: string; pares: number }[];
    aviso: string | null;
  }[];
  totalPares: number;
  /** cómo quedaría el corte del lunes: lo atrasado primero, lo de ayer y hoy después */
  tandas: { urgentes: number; resto: number; corte: string };
  /** lo que se le mandaría al 3PL */
  salidasAl3pl: { sku: string; pares: number }[];
  endpoint3pl: string | null;
  /** filtro de modelo con el que se simuló (corte por modelo); vacío = general */
  modelos: string[];
  /** filtro de color con el que se simuló (corte por color); null = sin color */
  color?: string | null;
  /** cuántos pendientes (de TODOS, sin filtro) son de un solo modelo, por modelo */
  porModelo: PendientesPorModelo;
  /** true = se simuló un corte de MUESTRAS */
  muestras?: boolean;
  /** true = se simuló un corte de lo que VENCE HOY */
  venceHoy?: boolean;
}

export async function simularCorte(
  admin: any,
  accountId: string,
  soloModelos?: string[] | null,
  vendedor: string | null = null,
  soloMuestras = false,
  soloColor: string | null = null,
  soloVencenHoy = false,
): Promise<SimulacionCorte> {
  const cliente = await clienteDeCuenta(admin, accountId, 120_000);
  if (!cliente || !cliente.tienda.shopCipher) throw new Error("TikTok Shop no está conectado.");

  const { pendientes, todos, modelos, muestras, color, venceHoy } = await pendientesDeCorteFiltrados(admin, accountId, soloModelos, vendedor, soloMuestras, soloColor, soloVencenHoy);
  const porModelo = pendientesPorModelo(await renglonesLigerosDe(admin, accountId, todos));
  // La misma defensa automática que aplicaría el corte, sin escribir nada.
  const { porPedido: renglonesSim, enDuda } = await renglonesConDefensa(admin, accountId, pendientes);
  const porOrden = new Map<string, Map<string, number>>();
  const bloqueadosPorOrden = new Map<string, Map<string, number>>();
  const dudaPorOrden = new Map<string, Set<string>>();
  for (const d of enDuda) {
    const l = dudaPorOrden.get(d.orderId) ?? new Set<string>();
    l.add(d.sku);
    dudaPorOrden.set(d.orderId, l);
  }
  for (const [orderId, lista] of renglonesSim) {
    for (const r of lista) {
      if (efectoDeEstado(r.estado) === "reversa") continue;
      const destino = r.bloqueado ? bloqueadosPorOrden : porOrden;
      const m = destino.get(orderId) ?? new Map<string, number>();
      m.set(r.sku, (m.get(r.sku) ?? 0) + r.cantidad);
      destino.set(orderId, m);
    }
  }

  const salida: SimulacionCorte["pedidos"] = [];
  const al3pl = new Map<string, number>();

  for (const p of pendientes) {
    let paquetes = 0;
    let recoleccion: boolean | null = null;
    let aviso: string | null = null;
    if (cliente.msRestantes() > 15_000) {
      try {
        const pks = await paquetesDePedido(cliente, p.orderId);
        paquetes = pks.length;
        if (pks[0] && efectoDeEstado(p.estado) !== "salida") {
          const e = await opcionesDeEntrega(cliente, pks[0].id);
          recoleccion = e.puedeRecoleccion === true || e.horarios.length > 0 ? true : e.puedeRecoleccion === false ? false : null;
          if (recoleccion === false) aviso = "TikTok solo ofrece drop-off para este paquete";
        } else if (efectoDeEstado(p.estado) === "salida") {
          aviso = "Ya está confirmado en TikTok; solo entra al corte para etiqueta y lista";
        }
      } catch (err) {
        aviso = (err as Error).message;
      }
    }
    const pares = [...(porOrden.get(p.orderId) ?? new Map())].map(([sku, n]) => ({ sku, pares: n }));
    for (const x of pares) if (!x.sku.startsWith("(")) al3pl.set(x.sku, (al3pl.get(x.sku) ?? 0) + x.pares);
    const bloqueados = [...(bloqueadosPorOrden.get(p.orderId) ?? new Map())].map(([sku, n]) => ({ sku, pares: n }));
    const duda = dudaPorOrden.get(p.orderId);
    if (duda?.size && efectoDeEstado(p.estado) !== "salida") {
      aviso = `Stock en duda de ${[...duda].join(", ")} (la bodega dejó de reportarlo y el kardex aún tiene pares): se queda fuera sin cancelar`;
    }
    if (bloqueados.length) {
      aviso = pares.length
        ? `Se cancela en TikTok ${bloqueados.map((b) => `${b.sku} ×${b.pares}`).join(", ")} y se confirma el resto`
        : "Todo el pedido está bloqueado: se cancela en TikTok, no se confirma";
    }
    salida.push({ orderId: p.orderId, estado: p.estado, paquetes, recoleccion, pares, bloqueados, aviso });
  }

  const tandas = partirEnTandas(pendientes);

  return {
    pedidos: salida,
    totalPares: salida.reduce((a, p) => a + p.pares.reduce((b, x) => b + x.pares, 0), 0),
    tandas: { urgentes: tandas.urgentes.length, resto: tandas.resto.length, corte: tandas.corte },
    salidasAl3pl: [...al3pl].map(([sku, pares]) => ({ sku, pares })).sort((a, b) => a.sku.localeCompare(b.sku, "es")),
    endpoint3pl: urlSalidasIndusther(),
    modelos,
    color,
    muestras,
    porModelo,
  };
}

/**
 * El CORREO DEL CORTE a quien prepara, si toca (dueño, 11-dic-2026): vive
 * en `tiktok-corte-correo.ts`; se importa al vuelo para no cerrar un ciclo
 * de módulos. Nunca tira el calentamiento: un correo que no sale queda en
 * la bitácora y se reintenta después.
 */
/**
 * Rato mínimo que debe quedarle a la función para intentar el correo: hay
 * que bajar los tomos del bucket, unirlos en un PDF, compactarlo y subirlo a
 * Resend (un corte de 1,000 guías son decenas de MB de ida). Las llamadas
 * cortas de la pantalla (75 s) lo saltan; lo manda el eslabón de fondo o el
 * cron de cada minuto, que tienen más de 4 minutos.
 */
export const MS_PARA_CORREO_CORTE = 120_000;

async function correoDelCorteSiToca(admin: any, accountId: string, corteId: number): Promise<void> {
  try {
    const { enviarCorreoDeCorte } = await import("./tiktok-corte-correo");
    await enviarCorreoDeCorte(admin, accountId, corteId);
  } catch {
    // La bitácora del correo ya lo dice; el calentamiento sigue.
  }
}
