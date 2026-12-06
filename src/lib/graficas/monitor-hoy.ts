/**
 * Monitor de venta de HOY contra AYER y contra el MISMO DÍA de la semana
 * pasada (dueño, 9-oct-2026: «en inicio me puedes poner un monitor de ventas
 * hoy comparado con ayer y con el mismo día la semana pasada»).
 *
 * Hoy va a medias, así que compararlo contra el día completo de ayer siempre
 * sale abajo. La comparación justa es «A ESTA HORA»: lo que ayer (o hace una
 * semana) llevaba vendido hasta la misma hora de México. La hora sale de las
 * series de `ventas_por_hora`; como no toda orden trae su hora, lo vendido a
 * esta hora es el día completo × la parte del día que ya había pasado según
 * sus horas (las dos medidas cuadran con el total del día). La hora en curso
 * cuenta en proporción a los minutos que lleva.
 *
 * Un canal que ese día vendió sin hora registrada (Amazon antes del
 * 9-oct-2026) no se puede partir: su «a esta hora» es null y el total lo deja
 * fuera de la comparación y lo nombra.
 *
 * Aquí viven las piezas de «a esta hora»; la comparación completa (hoy o
 * cualquier rango de fechas) la arma `comparar-periodos.ts`.
 */
import type { Medida, VentasTiempo } from "./ventas-tiempo";

export interface Cifra {
  u: number;
  i: number;
}

export const CERO: Cifra = { u: 0, i: 0 };

export function restarDias(f: string, dias: number): string {
  return new Date(Date.parse(`${f}T12:00:00Z`) - dias * 86_400_000).toISOString().slice(0, 10);
}

/** Minutos del día en México (UTC−6 fijo, como `diaMx`). */
export function minutoMx(ahora = Date.now()): number {
  const d = new Date(ahora - 6 * 3_600_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function sumar(a: Cifra, b: Cifra, k = 1): Cifra {
  return { u: a.u + b.u * k, i: a.i + b.i * k };
}

/** Las 24 horas acumuladas de un día, escaladas al total del día. */
export function acumuladoPorHora(serie: VentasTiempo, fecha: string, completo: Cifra): Cifra[] | null {
  const horas = serie.horas.filter((h) => h.f === fecha);
  const total = horas.reduce((a, h) => sumar(a, { u: h.u, i: h.i }), CERO);
  if (total.u <= 0 && total.i <= 0) return completo.u > 0 || completo.i > 0 ? null : Array(24).fill(CERO);
  const porHora: Cifra[] = Array.from({ length: 24 }, () => CERO);
  for (const h of horas) if (h.h >= 0 && h.h < 24) porHora[h.h] = sumar(porHora[h.h], { u: h.u, i: h.i });
  const ku = total.u > 0 ? completo.u / total.u : 0;
  const ki = total.i > 0 ? completo.i / total.i : 0;
  const res: Cifra[] = [];
  let acc = CERO;
  for (let h = 0; h < 24; h++) {
    acc = sumar(acc, porHora[h]);
    res.push({ u: acc.u * ku, i: acc.i * ki });
  }
  return res;
}

/** Lo acumulado hasta el minuto dado: horas completas + la hora en curso en proporción. */
export function hastaMinuto(acum: Cifra[], minuto: number): Cifra {
  const h = Math.min(23, Math.floor(minuto / 60));
  const frac = (minuto % 60) / 60;
  const antes = h > 0 ? acum[h - 1] : CERO;
  const enHora = { u: acum[h].u - antes.u, i: acum[h].i - antes.i };
  return sumar(antes, enHora, frac);
}

/** Cambio relativo; null si no hay base contra qué comparar. */
export function cambio(actual: number, base: number | null | undefined): number | null {
  if (base == null || base <= 0) return null;
  return actual / base - 1;
}

export const valorDe = (c: Cifra | null | undefined, m: Medida) => (c ? (m === "importe" ? c.i : c.u) : 0);
