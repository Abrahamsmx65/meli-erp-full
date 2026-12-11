/**
 * PLAZOS de TikTok por pedido: hasta cuándo hay que CONFIRMAR el envío
 * (`rts_sla_time`, «ready to ship»), hasta cuándo tiene que recolectar la
 * paquetería (`tts_sla_time`), y los de salida, recolección y entrega.
 * Vienen en el detalle del pedido en segundos UNIX; aquí se guardan en ISO.
 *
 * Dueño, 2-dic-2026: «para poder tener esa info a la mano; luego te voy a
 * pedir que me hagas cortes acorde a eso».
 *
 * Puro: sin base ni red.
 */
import { diaMx } from "./ventas";

export interface PlazosTikTok {
  /** hasta cuándo hay que confirmar el envío (marcar listo para enviar) */
  confirmar: string | null;
  /** hasta cuándo tiene que recolectarlo la paquetería */
  recoleccion: string | null;
  /** plazo de entrega al comprador */
  entrega: string | null;
  /** hora de corte de la recolección del día, si TikTok la manda */
  corteRecoleccion: string | null;
  /** plazo de despacho rápido, si TikTok la manda */
  despachoRapido: string | null;
}

function iso(segundos: unknown): string | null {
  const n = Number(segundos);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
}

/** Los plazos tal como vienen en el pedido crudo de TikTok. */
export function plazosDePedido(o: any): PlazosTikTok {
  return {
    confirmar: iso(o?.rts_sla_time),
    recoleccion: iso(o?.tts_sla_time ?? o?.collection_due_time),
    entrega: iso(o?.delivery_due_time ?? o?.delivery_sla_time),
    corteRecoleccion: iso(o?.pick_up_cut_off_time),
    despachoRapido: iso(o?.fast_dispatch_sla_time),
  };
}

/** true si el pedido trae al menos un plazo. */
export function tienePlazos(p: PlazosTikTok): boolean {
  return Object.values(p).some((v) => v != null);
}

export interface PendienteConPlazo {
  orderId: string;
  venceConfirmarEn?: string | null;
}

export interface ResumenPlazos {
  /** ya pasó el plazo de confirmación */
  vencidos: number;
  /** el plazo cae HOY (día de México) y todavía no pasa */
  vencenHoy: number;
  /** el plazo cae MAÑANA (día de México) */
  vencenManana: number;
  /** con plazo más adelante */
  despues: number;
  /** pedidos sin plazo leído todavía */
  sinPlazo: number;
  /** el plazo más próximo que todavía no vence (ISO), o null */
  proximo: string | null;
  /** el pedido de ese plazo */
  proximoPedido: string | null;
}

function diaMxMas(ahora: Date, dias: number): string {
  return diaMx(new Date(ahora.getTime() + dias * 86_400_000).toISOString());
}

/** Cuenta los pendientes por cuándo vence su plazo de confirmación. */
export function resumirPlazos(pendientes: PendienteConPlazo[], ahora: Date = new Date()): ResumenPlazos {
  const r: ResumenPlazos = { vencidos: 0, vencenHoy: 0, vencenManana: 0, despues: 0, sinPlazo: 0, proximo: null, proximoPedido: null };
  const hoy = diaMx(ahora.toISOString());
  const manana = diaMxMas(ahora, 1);
  let proximoMs = Infinity;
  for (const p of pendientes) {
    const t = p.venceConfirmarEn ? Date.parse(p.venceConfirmarEn) : NaN;
    if (!Number.isFinite(t)) {
      r.sinPlazo++;
      continue;
    }
    if (t <= ahora.getTime()) {
      r.vencidos++;
      continue;
    }
    const dia = diaMx(new Date(t).toISOString());
    if (dia === hoy) r.vencenHoy++;
    else if (dia === manana) r.vencenManana++;
    else r.despues++;
    if (t < proximoMs) {
      proximoMs = t;
      r.proximo = new Date(t).toISOString();
      r.proximoPedido = p.orderId;
    }
  }
  return r;
}

/**
 * Los pendientes cuyo plazo de confirmación VENCE HOY (día de México) o YA
 * VENCIÓ; sin filtro, todos. Un pedido sin plazo leído NO entra: no se sabe
 * cuándo vence. Para el corte «solo lo que vence hoy» (dueño, 10-dic-2026).
 */
export function pedidosQueVencenHoy<T extends PendienteConPlazo>(pendientes: T[], soloVencenHoy: boolean, ahora: Date = new Date()): T[] {
  if (!soloVencenHoy) return pendientes;
  const hoy = diaMx(ahora.toISOString());
  return pendientes.filter((p) => {
    const t = p.venceConfirmarEn ? Date.parse(p.venceConfirmarEn) : NaN;
    return Number.isFinite(t) && diaMx(new Date(t).toISOString()) <= hoy;
  });
}

/** Cuántos pendientes vencen hoy o ya vencieron (lo que enseña el botón «Corte vence hoy»). */
export function contarVencenHoy(pendientes: PendienteConPlazo[], ahora: Date = new Date()): number {
  return pedidosQueVencenHoy(pendientes, true, ahora).length;
}

/**
 * Los pendientes por VENCIMIENTO: primero el plazo más próximo (lo vencido
 * al frente), los que no tienen plazo al final en su orden de llegada.
 * Para cuando los cortes se hagan por plazo.
 */
export function ordenarPorVencimiento<T extends PendienteConPlazo>(pendientes: T[]): T[] {
  const ms = (p: PendienteConPlazo) => {
    const t = p.venceConfirmarEn ? Date.parse(p.venceConfirmarEn) : NaN;
    return Number.isFinite(t) ? t : Infinity;
  };
  return [...pendientes].sort((a, b) => ms(a) - ms(b));
}

// ---------------------------------------------------------------------------
// FECHA MÁXIMA DE ENVÍO de un corte (dueño, 11-dic-2026: «que diga al lado
// la fecha máxima de envío que se tiene que mandar; si hay diferentes
// fechas, 100 paquetes hasta tal fecha y 100 hasta tal»)
// ---------------------------------------------------------------------------

export interface PlazoEnvioDeCorte {
  /** día de México (YYYY-MM-DD) en que vence la recolección; null = sin plazo leído */
  dia: string | null;
  pedidos: number;
}

export interface ParteDePlazoEnvio {
  texto: string;
  /** el plazo ya pasó */
  vencido: boolean;
  /** vence hoy */
  hoy: boolean;
}

const MESES_CORTOS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** «15-dic» a partir de YYYY-MM-DD; «hoy» o «mañana» si cae ahí. */
export function diaCorto(dia: string, hoy: string): string {
  if (dia === hoy) return "hoy";
  const manana = new Date(Date.parse(`${hoy}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  if (dia === manana) return "mañana";
  const [, m, d] = dia.split("-");
  const mes = MESES_CORTOS[Number(m) - 1] ?? m;
  return `${Number(d)}-${mes}`;
}

/**
 * Las partes del texto «Enviar antes de…» de un corte: una por fecha, en
 * orden, con cuántos pedidos vencen ese día. Con UNA sola fecha no se repite
 * el número (ya está en el renglón); con varias, «289 hasta el 15-dic ·
 * 28 hasta el 16-dic». Lo sin plazo leído va al final.
 */
export function partesDePlazoEnvio(renglones: PlazoEnvioDeCorte[], hoy: string): ParteDePlazoEnvio[] {
  const conDia = renglones.filter((r) => r.dia && r.pedidos > 0).sort((a, b) => (a.dia! < b.dia! ? -1 : a.dia! > b.dia! ? 1 : 0));
  const sinDia = renglones.filter((r) => !r.dia).reduce((s, r) => s + r.pedidos, 0);
  const n = (x: number) => x.toLocaleString("es-MX");
  const hasta = (dia: string) => {
    const c = diaCorto(dia, hoy);
    return c === "hoy" || c === "mañana" ? c : `el ${c}`;
  };
  const partes: ParteDePlazoEnvio[] = conDia.map((r) => {
    const c = diaCorto(r.dia!, hoy);
    const solo = conDia.length === 1 && !sinDia;
    const texto = solo ? (c === "hoy" ? "Enviar hoy" : `Enviar antes de${c === "mañana" ? "" : "l"} ${c}`) : `${n(r.pedidos)} hasta ${hasta(r.dia!)}`;
    return { texto, vencido: r.dia! < hoy, hoy: r.dia === hoy };
  });
  if (sinDia) partes.push({ texto: `${n(sinDia)} sin plazo leído`, vencido: false, hoy: false });
  return partes;
}
