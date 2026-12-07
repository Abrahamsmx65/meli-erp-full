/**
 * Corte por MODELO (pedido del dueño, 5-oct-2026: «quiero poder despachar
 * modelos que tienen muchas ventas por separado; el GT148 va a tener como
 * 2,000 ventas, y los demás modelos por separado»).
 *
 * Un corte puede nacer con un filtro de modelos. Entra al corte un pedido
 * cuyos pares son TODOS de UN solo modelo y ese modelo está en el filtro;
 * un paquete revuelto (GT148 + GT114 en la misma caja) se va con el corte
 * general, decisión del dueño. Motor puro: recibe los renglones de cada
 * pedido ya leídos.
 *
 * Corte por COLOR dentro del modelo (dueño, 7-dic-2026: «quiero hacer un
 * corte de solo el GT148 pero en varios cortes separados, uno de cada color
 * y luego otro de lo que viene revuelto de diferentes SKU; lo que viene de
 * la misma talla dos piezas eso no se llama revuelto»): con UN modelo en el
 * filtro se le puede pedir un COLOR —entran los pedidos de UN solo SKU de
 * ese modelo y color, aunque traigan dos o más pares del mismo— o los
 * «(revueltos)» del modelo: los pedidos de ese modelo con DOS o más SKU
 * distintos (otra talla, otro color o las dos cosas).
 */

import { partirSku } from "./despacho";

export interface RenglonDeModelo {
  sku: string;
  cantidad: number;
}

/** El modelo de un SKU del kardex (GT148-CREAM-24-MX → GT148), en mayúsculas. */
export function modeloDelSku(sku: string): string {
  return partirSku(sku).modelo.trim().toUpperCase();
}

/** El valor de `color` que pide los pedidos del modelo con varios SKU. */
export const COLOR_REVUELTOS = "(revueltos)";

/** El color de un SKU del kardex (GT148-DK BROWN-24-MX → DK BROWN), en mayúsculas. */
export function colorDelSku(sku: string): string {
  return partirSku(sku).color.trim().toUpperCase();
}

/** Limpia el filtro de color: un código de color en mayúsculas, `COLOR_REVUELTOS`, o null = sin filtro. */
export function normalizarColor(color: unknown): string | null {
  const c = String(color ?? "").trim();
  if (!c) return null;
  if (c.toLowerCase() === COLOR_REVUELTOS) return COLOR_REVUELTOS;
  const alto = c.toUpperCase();
  return /^[A-Z0-9][A-Z0-9 \/.+-]{0,40}$/.test(alto) ? alto : null;
}

/** Los SKU distintos de un pedido (sin los renglones sin SKU), en mayúsculas. */
function skusDelPedido(renglones: RenglonDeModelo[]): Set<string> {
  const vistos = new Set<string>();
  for (const r of renglones ?? []) {
    const sku = String(r.sku ?? "").trim();
    if (sku && !sku.startsWith("(")) vistos.add(sku.toUpperCase());
  }
  return vistos;
}

/**
 * Si un pedido de UN solo modelo entra al filtro de color: con un color,
 * solo los de UN SKU de ese color (dos pares del mismo SKU no son
 * revuelto); con `COLOR_REVUELTOS`, los de dos o más SKU distintos.
 */
function pasaColor(renglones: RenglonDeModelo[], color: string | null): boolean {
  if (!color) return true;
  const skus = skusDelPedido(renglones);
  if (color === COLOR_REVUELTOS) return skus.size >= 2;
  return skus.size === 1 && colorDelSku([...skus][0]) === color;
}

/** Limpia y ordena un filtro de modelos; vacío = sin filtro. */
export function normalizarModelos(modelos: unknown): string[] {
  if (!Array.isArray(modelos)) return [];
  const limpios = modelos
    .map((m) => String(m ?? "").trim().toUpperCase())
    .filter((m) => /^[A-Z0-9][A-Z0-9-]{0,30}$/.test(m));
  return [...new Set(limpios)].sort((a, b) => a.localeCompare(b, "es", { numeric: true }));
}

/** Los modelos distintos de un pedido; un renglón sin SKU del ERP ("(sin SKU)") cuenta como modelo vacío. */
export function modelosDelPedido(renglones: RenglonDeModelo[]): string[] {
  const vistos = new Set<string>();
  for (const r of renglones ?? []) {
    const sku = String(r.sku ?? "");
    vistos.add(sku.startsWith("(") ? "" : modeloDelSku(sku));
  }
  return [...vistos];
}

/**
 * Qué pedidos entran a un corte con filtro: los de UN solo modelo que esté
 * en la lista. Sin filtro (lista vacía) entran todos. Con `color` (solo con
 * un modelo en la lista) además se filtra por color o por revueltos del
 * modelo (`pasaColor`).
 */
export function pedidosDeSoloModelos(renglonesPorPedido: Map<string, RenglonDeModelo[]>, modelos: string[], color: string | null = null): Set<string> {
  const filtro = new Set(normalizarModelos(modelos));
  const c = filtro.size === 1 ? normalizarColor(color) : null;
  const salida = new Set<string>();
  for (const [orderId, renglones] of renglonesPorPedido) {
    if (!filtro.size) {
      salida.add(orderId);
      continue;
    }
    const m = modelosDelPedido(renglones);
    if (m.length === 1 && m[0] && filtro.has(m[0]) && pasaColor(renglones, c)) salida.add(orderId);
  }
  return salida;
}

export interface ResumenModeloPendiente {
  modelo: string;
  pedidos: number;
  pares: number;
}

export interface ResumenColorPendiente extends ResumenModeloPendiente {
  color: string;
}

export interface PendientesPorModelo {
  /** pedidos de UN solo modelo, por modelo, de mayor a menor */
  modelos: ResumenModeloPendiente[];
  /** pedidos con más de un modelo: siempre van con el corte general */
  revueltos: { pedidos: number; pares: number };
  /** pedidos sin ningún SKU reconocido */
  sinSku: number;
  /** de los de un solo modelo, los de UN solo SKU: por modelo y color (el selector del corte por color) */
  colores: ResumenColorPendiente[];
  /** de los de un solo modelo, los que traen DOS o más SKU distintos (el corte de revueltos del modelo) */
  revueltosDeModelo: ResumenModeloPendiente[];
}

/** Cuántos pedidos pendientes son de un solo modelo, por modelo: lo que enseña el selector. */
export function pendientesPorModelo(renglonesPorPedido: Map<string, RenglonDeModelo[]>): PendientesPorModelo {
  const porModelo = new Map<string, ResumenModeloPendiente>();
  const porColor = new Map<string, ResumenColorPendiente>();
  const revueltosDe = new Map<string, ResumenModeloPendiente>();
  const revueltos = { pedidos: 0, pares: 0 };
  let sinSku = 0;
  for (const renglones of renglonesPorPedido.values()) {
    const m = modelosDelPedido(renglones);
    const pares = (renglones ?? []).reduce((a, r) => a + (Number(r.cantidad) || 0), 0);
    if (m.length === 1 && m[0]) {
      const f = porModelo.get(m[0]) ?? { modelo: m[0], pedidos: 0, pares: 0 };
      f.pedidos += 1;
      f.pares += pares;
      porModelo.set(m[0], f);
      const skus = skusDelPedido(renglones);
      if (skus.size === 1) {
        const color = colorDelSku([...skus][0]);
        const clave = `${m[0]}\u0000${color}`;
        const g = porColor.get(clave) ?? { modelo: m[0], color, pedidos: 0, pares: 0 };
        g.pedidos += 1;
        g.pares += pares;
        porColor.set(clave, g);
      } else if (skus.size >= 2) {
        const g = revueltosDe.get(m[0]) ?? { modelo: m[0], pedidos: 0, pares: 0 };
        g.pedidos += 1;
        g.pares += pares;
        revueltosDe.set(m[0], g);
      }
    } else if (m.length === 1) {
      sinSku += 1;
    } else {
      revueltos.pedidos += 1;
      revueltos.pares += pares;
    }
  }
  const porPedidos = (a: ResumenModeloPendiente, b: ResumenModeloPendiente) => b.pedidos - a.pedidos || a.modelo.localeCompare(b.modelo, "es", { numeric: true });
  return {
    modelos: [...porModelo.values()].sort(porPedidos),
    revueltos,
    sinSku,
    colores: [...porColor.values()].sort((a, b) => porPedidos(a, b) || a.color.localeCompare(b.color, "es")),
    revueltosDeModelo: [...revueltosDe.values()].sort(porPedidos),
  };
}

/** Cómo se nombra el filtro de un corte: «solo GT148», «solo GT114 y GT148», «solo GT148 · BLK», «solo GT148 · revueltos (varios SKU)». */
export function etiquetaDeModelos(modelos: string[] | null | undefined, color: string | null | undefined = null): string | null {
  const m = normalizarModelos(modelos);
  if (!m.length) return null;
  const base = m.length === 1 ? `solo ${m[0]}` : `solo ${m.slice(0, -1).join(", ")} y ${m[m.length - 1]}`;
  const c = m.length === 1 ? normalizarColor(color) : null;
  if (!c) return base;
  return c === COLOR_REVUELTOS ? `${base} · revueltos (varios SKU)` : `${base} · ${c}`;
}

/**
 * Corte de MUESTRAS (dueño, 22-oct-2026: «si no se ocupa, se revuelven igual
 * con los cortes normales, pero es por si quiero dar prioridad a muestras
 * cuando tengo muchos pedidos»): con el filtro solo entran las muestras
 * gratis; sin él, todo (las muestras revueltas, como siempre).
 */
export function pedidosDeMuestras<T extends { esMuestra?: boolean }>(pendientes: T[], soloMuestras: boolean): T[] {
  return soloMuestras ? pendientes.filter((p) => p.esMuestra === true) : pendientes;
}

/** Cuántos pendientes son muestras gratis (lo que enseña el botón «Corte muestras»). */
export function contarMuestras(pendientes: { esMuestra?: boolean }[]): number {
  return pendientes.reduce((a, p) => a + (p.esMuestra === true ? 1 : 0), 0);
}

/** Dos filtros son el mismo corte: misma lista (o los dos sin filtro) y el mismo color (o los dos sin color). */
export function mismoFiltro(
  a: string[] | null | undefined,
  b: string[] | null | undefined,
  colorA: string | null | undefined = null,
  colorB: string | null | undefined = null,
): boolean {
  const x = normalizarModelos(a);
  const y = normalizarModelos(b);
  return x.length === y.length && x.every((m, i) => m === y[i]) && normalizarColor(colorA) === normalizarColor(colorB);
}

/**
 * Modelos RETENIDOS: una PREVENTA (dueño, 23-nov-2026: «estoy haciendo en
 * TikTok una preventa del GT148; lo voy a empezar a despachar en 2 semanas;
 * mientras, los pedidos se van a ir acumulando: que no me lo metas a los
 * cortes de despacho por ninguna manera»). Un pedido con ALGÚN par de un
 * modelo retenido se queda fuera de TODOS los cortes (general, por modelo,
 * ayer, lunes, muestras) y de su defensa: no se puede mandar la caja sin ese
 * par. Se libera quitando el modelo de la lista.
 */
export function pedidosConModelos(renglonesPorPedido: Map<string, RenglonDeModelo[]>, modelos: string[]): Set<string> {
  const retenidos = new Set(normalizarModelos(modelos));
  const salida = new Set<string>();
  if (!retenidos.size) return salida;
  for (const [orderId, renglones] of renglonesPorPedido) {
    if (modelosDelPedido(renglones).some((m) => m && retenidos.has(m))) salida.add(orderId);
  }
  return salida;
}

export interface ResumenRetenidos {
  modelos: string[];
  pedidos: number;
  pares: number;
  /** por modelo retenido: cuántos pedidos lo traen y cuántos pares de ese modelo */
  porModelo: ResumenModeloPendiente[];
}

/** Lo retenido, resumido para la pantalla: pedidos, pares y por modelo. */
export function resumirRetenidos(renglonesPorPedido: Map<string, RenglonDeModelo[]>, modelos: string[], retenidos: Set<string>): ResumenRetenidos {
  const lista = normalizarModelos(modelos);
  const porModelo = new Map<string, ResumenModeloPendiente>(lista.map((m) => [m, { modelo: m, pedidos: 0, pares: 0 }]));
  let pares = 0;
  for (const orderId of retenidos) {
    const renglones = renglonesPorPedido.get(orderId) ?? [];
    const vistos = new Set<string>();
    for (const r of renglones) {
      const cantidad = Number(r.cantidad) || 0;
      pares += cantidad;
      const sku = String(r.sku ?? "");
      const m = sku.startsWith("(") ? "" : modeloDelSku(sku);
      const f = porModelo.get(m);
      if (!f) continue;
      f.pares += cantidad;
      if (!vistos.has(m)) {
        vistos.add(m);
        f.pedidos += 1;
      }
    }
  }
  return { modelos: lista, pedidos: retenidos.size, pares, porModelo: [...porModelo.values()] };
}
