/**
 * COMISIÓN DE HOSTS de los LIVE propios: el GMV que se vendió en los
 * HORARIOS en que cada host estuvo al aire, para pagarle su comisión.
 * Motor puro (sin red ni base).
 *
 * Pedido del dueño (3-dic-2026): «quiero hacer algo para pagarle a los host
 * de mi live su comisión: elegir un rango de fechas y la hora en esas fechas
 * (en algunos días serían diferentes horas) y que me salga cuál fue el GMV
 * de las ventas confirmadas y pagadas, no canceladas ni reembolsos; solo los
 * pedidos atribuidos a los live propios de mi cuenta en esos horarios».
 *
 * Reglas:
 *  · Los TRAMOS son fecha + hora de inicio + hora de fin en hora de MÉXICO
 *    (UTC−6 fijo, como `diaMx` en todo el ERP). Un tramo cuyo fin es menor
 *    que su inicio cruza la medianoche («22:00 a 01:00» termina al día
 *    siguiente). Los horarios se pueden precargar con los LIVE propios que
 *    TikTok registró en el rango (`tramosDeLives`, inicio a fin + 30 min
 *    como en Mis LIVE) y corregirse a mano.
 *  · TikTok SÍ dice de qué live salió cada renglón (dueño, 4-dic-2026:
 *    «TikTok sí dice cuáles pedidos son de nuestro live, revísalo bien»):
 *    desde el 22-oct-2026 los pedidos traen `line_items[].room_id`, el id de
 *    la sesión de LIVE donde se creó el renglón («» si no salió de un live),
 *    y ese id es el mismo `live_id` de la analítica de Mis LIVE. Un tramo
 *    que viene de un LIVE propio (con `liveId`) y es de esa fecha en
 *    adelante cuenta los pedidos cuyo algún renglón trae ESE `room_id`,
 *    estén a la hora que estén (fuente `live`); el horario solo sirve para
 *    enseñar, aparte, cuántos pedidos de la tienda cayeron en la ventana sin
 *    ser del live (`enHorarioSinLive`) y cuántos aún no tienen el dato leído
 *    (`sinLeerLive`: el fondo los relee por id). Un tramo a mano, o anterior
 *    al 22-oct-2026, sigue con la regla vieja de Mis LIVE (fuente `horario`):
 *    pedido de la TIENDA —sin creador afiliado y ya revisado contra la lista
 *    de afiliados— que entró dentro del tramo; los de creadores no son del
 *    host, los sin revisar no se cuentan y se declaran.
 *  · Confirmado y pagado = pagado y no cancelado (`UNPAID`, `CANCELLED` y
 *    `ON_HOLD` quedan fuera); las muestras gratis no son venta; lo de los
 *    vendedores externos ya viene quitado por `sinVentasExternas`.
 *  · Sin REEMBOLSOS: un pedido con una devolución o reembolso que TikTok ya
 *    dio por bueno (`RETURN_OR_REFUND_REQUEST_SUCCESS` / `_COMPLETE`) sale
 *    completo del GMV y se declara; una solicitud todavía en proceso cuenta y
 *    se avisa cuántos son (cuando TikTok la cierre, al recalcular saldrá).
 *  · El GMV es lo que TikTok cuenta como venta del pedido (`ventaDeOrden`:
 *    su `revenue_amount`; sin número de TikTok, precio × cantidad), la misma
 *    cifra de Ventas TikTok. Aparte va lo que PAGÓ EL CLIENTE (precio ×
 *    cantidad), por si el acuerdo con el host es sobre eso.
 *  · Un pedido que cae en dos tramos encimados cuenta UNA vez, en el primero.
 *  · Junto a cada tramo que salió de un LIVE va lo que la ANALÍTICA de
 *    TikTok le atribuye a ese live (sus pedidos y su venta en pesos,
 *    `ventaEnPesos` de Mis LIVE), como segunda base para la comisión: esa
 *    cifra no quita cancelados ni reembolsos y puede sumar la venta
 *    indirecta; el dueño elige en la pantalla sobre cuál de las dos pagar.
 *    (El 3-dic-2026, antes del `room_id`, el ERP contaba 149 pedidos de la
 *    tienda en la ventana del live y TikTok le atribuía 108.)
 */
import { ESTADO_COMPLETA, ESTADO_EXITOSA } from "./devoluciones";
import { type OrdenDeLive } from "./lives";
import { ventaDeOrden, type RenglonParaVentas } from "./ventas";

/** Horas de desfase de México contra UTC (fijo, sin horario de verano). */
const DESFASE_MX_MS = 6 * 3_600_000;

/** Lo que nunca cuenta: sin pagar, cancelado o detenido. */
const NO_CUENTAN = new Set(["UNPAID", "CANCELLED", "CANCEL", "ON_HOLD"]);

/** Estados de una devolución que YA reembolsaron: el pedido sale del GMV. */
const REEMBOLSADA = new Set([ESTADO_EXITOSA, ESTADO_COMPLETA]);
/** Estados de una devolución que ya no va a reembolsar nada. */
const SIN_EFECTO = new Set(["RETURN_OR_REFUND_REQUEST_CANCEL", "REFUND_OR_RETURN_REQUEST_REJECT"]);

/**
 * Desde qué día (México) los pedidos traen `room_id` en LATAM (aviso de
 * TikTok del 22-oct-2026). Un tramo de un live anterior no tiene con qué
 * atribuir y usa el horario.
 */
export const ROOM_ID_DESDE = "2026-10-22";

/** Cómo se decidió qué pedidos son del tramo. */
export type FuenteDeTramo = "live" | "horario";

export interface Tramo {
  /** YYYY-MM-DD en hora de México */
  fecha: string;
  /** HH:MM, hora de México */
  desde: string;
  /** HH:MM, hora de México; menor que `desde` = termina al día siguiente */
  hasta: string;
  /** de qué live salió (si se precargó), para enseñarlo */
  liveId?: string | null;
  titulo?: string | null;
}

export interface DevolucionDePedido {
  orderId: string;
  estado: string | null;
  reembolso: number | null;
}

export interface PedidoDeTramo {
  orderId: string;
  /** ISO UTC */
  creadoEn: string;
  /** HH:MM en hora de México */
  hora: string;
  pares: number;
  gmv: number;
  pagoCliente: number;
  skus: { sku: string; cantidad: number }[];
}

/** Lo que TikTok le atribuye a un live (de `tiktok_lives`), para comparar. */
export interface AtribuidoTikTok {
  pedidos: number;
  /** venta en pesos según TikTok; null si la sesión vino en otra moneda y sin productos */
  gmv: number | null;
}

export interface TotalesComision {
  pedidos: number;
  pares: number;
  gmv: number;
  pagoCliente: number;
  comision: number;
  /** fuera: pedidos de creadores en el tramo (no son del host) */
  deCreadores: number;
  /** fuera: pedidos de la tienda aún sin revisar contra afiliados */
  sinRevisar: number;
  /** fuera: con reembolso ya hecho */
  reembolsados: number;
  gmvReembolsado: number;
  /** dentro, pero con una devolución en proceso */
  conDevolucionEnProceso: number;
  /** solo con fuente `live`: pedidos de la tienda que cayeron en el horario sin ser de ese live (tarjeta de producto…) */
  enHorarioSinLive: number;
  /** solo con fuente `live`: pedidos del horario a los que aún no se les leyó de qué live salieron */
  sinLeerLive: number;
  /** lo que TikTok atribuye a los LIVE de los tramos (suma de los que lo tienen); null si ninguno */
  gmvTikTok: number | null;
  pedidosTikTok: number;
  /** tramos a los que TikTok no les da venta en pesos (a mano, live en curso o sesión en dólares sin productos) */
  tramosSinTikTok: number;
  /** comisión sobre `gmvTikTok`; null sin él */
  comisionTikTok: number | null;
}

export interface TramoCalculado {
  tramo: Tramo;
  /** `live` = por el `room_id` de TikTok; `horario` = pedidos de la tienda dentro de la ventana */
  fuente: FuenteDeTramo;
  /** ventana en UTC */
  desdeUtc: string;
  hastaUtc: string;
  totales: TotalesComision;
  pedidos: PedidoDeTramo[];
  /** lo que TikTok atribuye al live del tramo; null si el tramo no viene de un live o TikTok no lo tiene */
  tiktok: AtribuidoTikTok | null;
  /** tramo inválido (hora mal escrita): no se contó */
  error?: string;
}

export interface ResultadoComision {
  tramos: TramoCalculado[];
  total: TotalesComision;
  /** la comisión aplicada, 0–100 */
  porcentaje: number;
}

const RE_HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;
const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;

/** Minutos desde la medianoche de una «HH:MM»; null si no es hora. */
function minutosDe(hhmm: string): number | null {
  const m = RE_HORA.exec(String(hhmm ?? "").trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Lee un tramo tal como llega del navegador; null si no sirve. */
export function normalizarTramo(crudo: unknown): Tramo | null {
  if (!crudo || typeof crudo !== "object") return null;
  const t = crudo as Record<string, unknown>;
  const fecha = String(t.fecha ?? "").trim();
  const desde = String(t.desde ?? "").trim();
  const hasta = String(t.hasta ?? "").trim();
  if (!RE_FECHA.test(fecha) || Number.isNaN(Date.parse(`${fecha}T00:00:00Z`))) return null;
  if (minutosDe(desde) == null || minutosDe(hasta) == null) return null;
  return {
    fecha,
    desde,
    hasta,
    liveId: t.liveId != null && t.liveId !== "" ? String(t.liveId) : null,
    titulo: t.titulo != null && t.titulo !== "" ? String(t.titulo) : null,
  };
}

/**
 * La ventana UTC de un tramo: la fecha y las horas son de México; si `hasta`
 * es menor o igual que `desde`, el tramo termina al día siguiente.
 */
export function ventanaDeTramo(t: Tramo): { desdeMs: number; hastaMs: number } | null {
  const d = minutosDe(t.desde);
  const h = minutosDe(t.hasta);
  if (!RE_FECHA.test(t.fecha) || d == null || h == null) return null;
  const medianocheMx = Date.parse(`${t.fecha}T00:00:00Z`) + DESFASE_MX_MS;
  if (!Number.isFinite(medianocheMx)) return null;
  const desdeMs = medianocheMx + d * 60_000;
  let hastaMs = medianocheMx + h * 60_000;
  if (hastaMs <= desdeMs) hastaMs += 86_400_000;
  return { desdeMs, hastaMs };
}

/** «HH:MM» de un instante en hora de México. */
export function horaMx(iso: string | number): string {
  const ms = typeof iso === "number" ? iso : Date.parse(iso);
  return new Date(ms - DESFASE_MX_MS).toISOString().slice(11, 16);
}

/** «YYYY-MM-DD» de un instante en hora de México. */
export function fechaMxDe(iso: string | number): string {
  const ms = typeof iso === "number" ? iso : Date.parse(iso);
  return new Date(ms - DESFASE_MX_MS).toISOString().slice(0, 10);
}

/**
 * Los tramos que salen de los LIVE propios registrados por TikTok: cada
 * sesión de su inicio a su fin más `minutosDespues` (los mismos 30 de Mis
 * LIVE), en hora de México, del más viejo al más nuevo.
 */
export function tramosDeLives(
  lives: { liveId: string; titulo: string | null; inicio: string | null; fin: string | null }[],
  minutosDespues = 30,
): Tramo[] {
  const salida: Tramo[] = [];
  for (const l of lives) {
    if (!l.inicio || !l.fin) continue;
    const ini = Date.parse(l.inicio);
    const fin = Date.parse(l.fin) + minutosDespues * 60_000;
    if (!Number.isFinite(ini) || !Number.isFinite(fin) || fin <= ini) continue;
    salida.push({ fecha: fechaMxDe(ini), desde: horaMx(ini), hasta: horaMx(fin), liveId: l.liveId, titulo: l.titulo });
  }
  return salida.sort((a, b) => `${a.fecha} ${a.desde}`.localeCompare(`${b.fecha} ${b.desde}`));
}

function totalesVacios(): TotalesComision {
  return {
    pedidos: 0, pares: 0, gmv: 0, pagoCliente: 0, comision: 0, deCreadores: 0, sinRevisar: 0, reembolsados: 0, gmvReembolsado: 0, conDevolucionEnProceso: 0,
    enHorarioSinLive: 0, sinLeerLive: 0, gmvTikTok: null, pedidosTikTok: 0, tramosSinTikTok: 0, comisionTikTok: null,
  };
}

/** Suma `b` en `a` renglón por renglón; lo de TikTok se suma solo donde lo hay. */
function sumar(a: TotalesComision, b: TotalesComision): void {
  for (const k of ["pedidos", "pares", "gmv", "pagoCliente", "comision", "deCreadores", "sinRevisar", "reembolsados", "gmvReembolsado", "conDevolucionEnProceso", "enHorarioSinLive", "sinLeerLive", "pedidosTikTok", "tramosSinTikTok"] as const) {
    a[k] += b[k];
  }
  if (b.gmvTikTok != null) a.gmvTikTok = (a.gmvTikTok ?? 0) + b.gmvTikTok;
}

function redondear(x: number): number {
  return Math.round(x * 100) / 100;
}

/** Si un tramo se decide por el `room_id` de TikTok (live propio de la fecha en que ya se manda). */
export function tramoVaPorLive(t: Tramo, roomIdDesde = ROOM_ID_DESDE): boolean {
  return Boolean(t.liveId) && t.fecha >= roomIdDesde;
}

/**
 * El GMV de cada tramo y el total, con la comisión al `porcentaje` dado.
 * `devoluciones` son las de los pedidos del rango (varias por pedido valen);
 * `atribuido` es lo que la analítica de TikTok le atribuye a cada live (por
 * `liveId`); `roomIdDesde` es desde qué día los renglones traen `room_id`.
 */
export function calcularComision(
  ordenes: OrdenDeLive[],
  renglones: RenglonParaVentas[],
  tramos: Tramo[],
  devoluciones: DevolucionDePedido[],
  porcentaje: number,
  atribuido: Map<string, AtribuidoTikTok> = new Map(),
  roomIdDesde = ROOM_ID_DESDE,
): ResultadoComision {
  const pct = Number.isFinite(porcentaje) && porcentaje > 0 ? porcentaje : 0;
  const porOrden = new Map<string, RenglonParaVentas[]>();
  // De qué lives salió cada pedido (todos sus renglones, cancelados también:
  // la atribución no cambia porque un par se cancele) y si falta leerlo.
  const livesDe = new Map<string, Set<string>>();
  const sinLeer = new Set<string>();
  for (const r of renglones) {
    if (r.roomId == null) sinLeer.add(r.orderId);
    else if (r.roomId) {
      const s = livesDe.get(r.orderId) ?? new Set<string>();
      s.add(r.roomId);
      livesDe.set(r.orderId, s);
    }
    if (NO_CUENTAN.has(String(r.estado ?? "").toUpperCase())) continue;
    const lista = porOrden.get(r.orderId) ?? [];
    lista.push(r);
    porOrden.set(r.orderId, lista);
  }
  const devolucionDe = new Map<string, { reembolsada: boolean; enProceso: boolean }>();
  for (const d of devoluciones) {
    const estado = String(d.estado ?? "").toUpperCase();
    const previa = devolucionDe.get(d.orderId) ?? { reembolsada: false, enProceso: false };
    if (REEMBOLSADA.has(estado)) previa.reembolsada = true;
    else if (!SIN_EFECTO.has(estado)) previa.enProceso = true;
    devolucionDe.set(d.orderId, previa);
  }

  const total = totalesVacios();
  const yaContado = new Set<string>();
  const salida: TramoCalculado[] = [];
  for (const tramo of tramos) {
    const ventana = ventanaDeTramo(tramo);
    const porLive = tramoVaPorLive(tramo, roomIdDesde);
    const fuente: FuenteDeTramo = porLive ? "live" : "horario";
    if (!ventana) {
      salida.push({ tramo, fuente, desdeUtc: "", hastaUtc: "", totales: totalesVacios(), pedidos: [], tiktok: null, error: "Fecha u hora mal escrita: este tramo no se contó." });
      continue;
    }
    const t = totalesVacios();
    const tiktok = tramo.liveId ? (atribuido.get(tramo.liveId) ?? null) : null;
    if (tiktok?.gmv != null) {
      t.gmvTikTok = redondear(tiktok.gmv);
      t.pedidosTikTok = tiktok.pedidos;
      t.comisionTikTok = redondear((tiktok.gmv * pct) / 100);
    } else t.tramosSinTikTok = 1;
    const pedidos: PedidoDeTramo[] = [];
    for (const o of ordenes) {
      if (!o.creadoEn || o.esMuestra || NO_CUENTAN.has(String(o.estado ?? "").toUpperCase())) continue;
      const ms = Date.parse(o.creadoEn);
      if (!Number.isFinite(ms)) continue;
      const enVentana = ms >= ventana.desdeMs && ms < ventana.hastaMs;
      if (porLive) {
        // Por el `room_id` de TikTok: es del live si algún renglón lo trae,
        // a la hora que sea. Lo que cayó en el horario sin serlo (o sin el
        // dato) solo se cuenta aparte, para explicar la diferencia.
        const delLive = livesDe.get(o.orderId)?.has(tramo.liveId!) ?? false;
        if (!delLive) {
          if (enVentana && !yaContado.has(o.orderId)) {
            if (sinLeer.has(o.orderId)) t.sinLeerLive++;
            else if (!o.creador) t.enHorarioSinLive++;
          }
          continue;
        }
        if (yaContado.has(o.orderId)) continue;
        yaContado.add(o.orderId);
      } else {
        if (!enVentana) continue;
        if (yaContado.has(o.orderId)) continue;
        yaContado.add(o.orderId);
        if (o.creador) {
          t.deCreadores++;
          continue;
        }
        if (!o.afiliadoLeido) {
          t.sinRevisar++;
          continue;
        }
      }
      const vivos = porOrden.get(o.orderId) ?? [];
      const pares = vivos.reduce((a, r) => a + r.cantidad, 0);
      if (!pares) continue;
      const pagoCliente = vivos.reduce((a, r) => a + (r.precio ?? 0) * r.cantidad, 0);
      const gmv = ventaDeOrden(o, pagoCliente);
      const dev = devolucionDe.get(o.orderId);
      if (dev?.reembolsada) {
        t.reembolsados++;
        t.gmvReembolsado += gmv;
        continue;
      }
      if (dev?.enProceso) t.conDevolucionEnProceso++;
      const porSku = new Map<string, number>();
      for (const r of vivos) porSku.set(r.skuInterno ?? "(sin SKU)", (porSku.get(r.skuInterno ?? "(sin SKU)") ?? 0) + r.cantidad);
      pedidos.push({
        orderId: o.orderId,
        creadoEn: new Date(ms).toISOString(),
        hora: horaMx(ms),
        pares,
        gmv: redondear(gmv),
        pagoCliente: redondear(pagoCliente),
        skus: [...porSku.entries()].map(([sku, cantidad]) => ({ sku, cantidad })),
      });
      t.pedidos++;
      t.pares += pares;
      t.gmv += gmv;
      t.pagoCliente += pagoCliente;
    }
    pedidos.sort((a, b) => a.creadoEn.localeCompare(b.creadoEn));
    t.gmv = redondear(t.gmv);
    t.pagoCliente = redondear(t.pagoCliente);
    t.gmvReembolsado = redondear(t.gmvReembolsado);
    t.comision = redondear((t.gmv * pct) / 100);
    sumar(total, t);
    salida.push({
      tramo,
      fuente,
      desdeUtc: new Date(ventana.desdeMs).toISOString(),
      hastaUtc: new Date(ventana.hastaMs).toISOString(),
      totales: t,
      pedidos,
      tiktok,
    });
  }
  total.gmv = redondear(total.gmv);
  total.pagoCliente = redondear(total.pagoCliente);
  total.gmvReembolsado = redondear(total.gmvReembolsado);
  total.comision = redondear((total.gmv * pct) / 100);
  if (total.gmvTikTok != null) {
    total.gmvTikTok = redondear(total.gmvTikTok);
    total.comisionTikTok = redondear((total.gmvTikTok * pct) / 100);
  }
  return { tramos: salida, total, porcentaje: pct };
}

/** El rango de días de México que cubren los tramos (para pedir los pedidos). */
export function rangoDeTramos(tramos: Tramo[]): { desde: string; hasta: string } | null {
  let desde: number | null = null;
  let hasta: number | null = null;
  for (const t of tramos) {
    const v = ventanaDeTramo(t);
    if (!v) continue;
    desde = desde == null ? v.desdeMs : Math.min(desde, v.desdeMs);
    hasta = hasta == null ? v.hastaMs : Math.max(hasta, v.hastaMs);
  }
  if (desde == null || hasta == null) return null;
  return { desde: fechaMxDe(desde), hasta: fechaMxDe(hasta) };
}
