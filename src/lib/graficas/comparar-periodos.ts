/**
 * Comparación de un PERIODO contra los anteriores, para Inicio (dueño,
 * 6-dic-2026: «me gustaría ver la misma info que veo en hoy también si elijo
 * otras fechas»). Generaliza el monitor de hoy del 9-oct-2026:
 *
 *  - UN día: contra el día anterior y contra el mismo día de la semana
 *    anterior, con la curva acumulada por hora.
 *  - Varios días: contra los N días anteriores y contra los mismos días del
 *    mes pasado (si el rango empieza el día 1) o cuatro semanas antes (mismos
 *    días de la semana; solo hasta 27 días, después se encima con el propio
 *    periodo), con la curva acumulada por día.
 *
 * Si el periodo termina HOY, hoy va a medias: el último día de cada periodo
 * de comparación se corta A ESTA HORA (regla de `monitor-hoy.ts`). Un canal
 * que ese día vendió sin hora registrada no se puede cortar: queda fuera de
 * esa comparación (también lo suyo del periodo actual) y se nombra.
 *
 * Motor puro: lo usan la página de inicio y las pruebas.
 */
import { CANALES_TIEMPO, type CanalTiempo, type VentasTiempo } from "./ventas-tiempo";
import { CERO, acumuladoPorHora, hastaMinuto, restarDias, sumar, type Cifra } from "./monitor-hoy";

export interface Rango {
  desde: string;
  hasta: string;
}

export interface BaseComparacion extends Rango {
  clave: "previo" | "otro";
  /** «Ayer a esta hora», «Los 7 días anteriores»… */
  titulo: string;
  /** para columnas y leyendas: «Ayer», «7 días antes»… */
  corto: string;
}

export interface CifraBase {
  /** el periodo de comparación completo */
  completo: Cifra;
  /** cortado a esta hora si el periodo actual termina hoy; null = sin hora ese día */
  aLaPar: Cifra | null;
}

export interface Comparacion {
  rango: Rango;
  dias: number;
  /** el periodo termina hoy: las bases van cortadas a esta hora */
  incluyeHoy: boolean;
  esHoy: boolean;
  minuto: number;
  titulo: string;
  bases: BaseComparacion[];
  canales: { canal: CanalTiempo; nombre: string; color: string; actual: Cifra; bases: CifraBase[] }[];
  total: {
    actual: Cifra;
    bases: (CifraBase & {
      /** lo del periodo actual de los MISMOS canales que entran a esta comparación */
      actualComparable: Cifra;
      /** canales fuera de esta comparación (sin hora registrada) */
      fuera: string[];
    })[];
  };
  /** acumulado por hora (un día) o por día (varios): periodo actual y cada base */
  paso: "hora" | "dia";
  curvas: { actual: Cifra[]; bases: Cifra[][] };
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function diasDeRango(r: Rango): number {
  return Math.round((Date.parse(`${r.hasta}T12:00:00Z`) - Date.parse(`${r.desde}T12:00:00Z`)) / 86_400_000) + 1;
}

/** «5 dic» */
export function fechaCorta(f: string): string {
  return new Date(`${f}T12:00:00Z`).toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "UTC" });
}

export function rangoCorto(r: Rango): string {
  return r.desde === r.hasta ? fechaCorta(r.desde) : `${fechaCorta(r.desde)} – ${fechaCorta(r.hasta)}`;
}

/** Contra qué se compara un rango (ver la cabecera). */
export function basesDe(rango: Rango, hoy: string): BaseComparacion[] {
  const n = diasDeRango(rango);
  const esHoy = rango.desde === hoy && rango.hasta === hoy;
  const aLaHora = rango.hasta === hoy ? " a esta hora" : "";
  if (n === 1) {
    const dia = DIAS[new Date(`${rango.desde}T12:00:00Z`).getUTCDay()];
    const antes = restarDias(rango.desde, 1);
    const semana = restarDias(rango.desde, 7);
    return [
      {
        clave: "previo",
        desde: antes,
        hasta: antes,
        titulo: esHoy ? "Ayer a esta hora" : "Un día antes",
        corto: esHoy ? "Ayer" : "Un día antes",
      },
      {
        clave: "otro",
        desde: semana,
        hasta: semana,
        titulo: esHoy ? `El ${dia} pasado a esta hora` : `El ${dia} anterior`,
        corto: `${capital(dia)} ${esHoy ? "pasado" : "anterior"}`,
      },
    ];
  }
  const bases: BaseComparacion[] = [
    {
      clave: "previo",
      desde: restarDias(rango.desde, n),
      hasta: restarDias(rango.desde, 1),
      titulo: `Los ${n} días anteriores${aLaHora}`,
      corto: `${n} días antes`,
    },
  ];
  const delMes = rango.desde.endsWith("-01") && rango.desde.slice(0, 7) === rango.hasta.slice(0, 7);
  let otro: BaseComparacion | null = null;
  if (delMes) {
    // Mismos días del mes pasado; un mes más corto se topa en su último día.
    const finMesPasado = restarDias(rango.desde, 1);
    const dia = Math.min(Number(rango.hasta.slice(8, 10)), Number(finMesPasado.slice(8, 10)));
    otro = {
      clave: "otro",
      desde: `${finMesPasado.slice(0, 8)}01`,
      hasta: `${finMesPasado.slice(0, 8)}${String(dia).padStart(2, "0")}`,
      titulo: `Mismos días del mes pasado${aLaHora}`,
      corto: "Mes pasado",
    };
  } else if (n < 28) {
    otro = {
      clave: "otro",
      desde: restarDias(rango.desde, 28),
      hasta: restarDias(rango.hasta, 28),
      titulo: `Cuatro semanas antes${aLaHora}`,
      corto: "4 semanas antes",
    };
  }
  if (otro && (otro.desde !== bases[0].desde || otro.hasta !== bases[0].hasta)) bases.push(otro);
  return bases;
}

/** El primer día que hace falta leer para comparar ese rango. */
export function desdeNecesario(rango: Rango, hoy: string): string {
  return basesDe(rango, hoy).reduce((min, b) => (b.desde < min ? b.desde : min), rango.desde);
}

/**
 * Une la serie del periodo con la historia de antes: del periodo manda la
 * serie del rango (más fresca) y de antes, la historia.
 */
export function unirSeries(actual: VentasTiempo[], historia: VentasTiempo[], desde: string): VentasTiempo[] {
  const canales = new Set([...actual.map((s) => s.canal), ...historia.map((s) => s.canal)]);
  return [...canales].map((canal) => {
    const a = actual.find((s) => s.canal === canal);
    const h = historia.find((s) => s.canal === canal);
    return {
      canal,
      dias: [...(h?.dias ?? []).filter((d) => d.f < desde), ...(a?.dias ?? []).filter((d) => d.f >= desde)],
      horas: [...(h?.horas ?? []).filter((d) => d.f < desde), ...(a?.horas ?? []).filter((d) => d.f >= desde)],
    };
  });
}

function diaCompleto(serie: VentasTiempo, f: string): Cifra {
  const d = serie.dias.find((x) => x.f === f);
  return d ? { u: d.u, i: d.i } : CERO;
}

function sumaDe(serie: VentasTiempo, r: Rango): Cifra {
  let c = CERO;
  for (const d of serie.dias) if (d.f >= r.desde && d.f <= r.hasta) c = sumar(c, { u: d.u, i: d.i });
  return c;
}

/** Acumulado día por día de un rango. */
function acumuladoPorDia(serie: VentasTiempo, r: Rango): Cifra[] {
  const res: Cifra[] = [];
  let acc = CERO;
  const n = diasDeRango(r);
  for (let k = 0; k < n; k++) {
    acc = sumar(acc, diaCompleto(serie, restarDias(r.hasta, n - 1 - k)));
    res.push(acc);
  }
  return res;
}

const sumarCurva = (a: Cifra[], b: Cifra[]) => {
  b.forEach((x, i) => (a[i] = sumar(a[i] ?? CERO, x)));
};

export function armarComparacion(series: VentasTiempo[], rango: Rango, hoy: string, minuto: number): Comparacion {
  const dias = diasDeRango(rango);
  const esHoy = rango.desde === hoy && rango.hasta === hoy;
  const incluyeHoy = rango.hasta === hoy;
  const bases = basesDe(rango, hoy);
  const paso = dias === 1 ? "hora" : "dia";

  const canales: Comparacion["canales"] = [];
  const total = {
    actual: CERO,
    bases: bases.map(() => ({ completo: CERO, aLaPar: CERO as Cifra, actualComparable: CERO, fuera: [] as string[] })),
  };
  const curvas = { actual: [] as Cifra[], bases: bases.map(() => [] as Cifra[]) };

  for (const c of CANALES_TIEMPO) {
    const serie = series.find((s) => s.canal === c.canal);
    if (!serie) continue;
    const actual = sumaDe(serie, rango);
    total.actual = sumar(total.actual, actual);

    const deBases: CifraBase[] = bases.map((b, k) => {
      const completo = sumaDe(serie, b);
      let aLaPar: Cifra | null = completo;
      if (incluyeHoy) {
        // El último día de la base, cortado a la hora de ahora.
        const ultimo = diaCompleto(serie, b.hasta);
        const acum = acumuladoPorHora(serie, b.hasta, ultimo);
        aLaPar = acum ? sumar({ u: completo.u - ultimo.u, i: completo.i - ultimo.i }, hastaMinuto(acum, minuto)) : null;
      }
      const t = total.bases[k];
      t.completo = sumar(t.completo, completo);
      if (aLaPar) {
        t.aLaPar = sumar(t.aLaPar, aLaPar);
        t.actualComparable = sumar(t.actualComparable, actual);
      } else t.fuera.push(c.nombre);
      return { completo, aLaPar };
    });
    canales.push({ ...c, actual, bases: deBases });

    if (paso === "hora") {
      // Cada curva suma los canales que ese día se pueden partir por hora.
      const a = acumuladoPorHora(serie, rango.desde, actual);
      if (a) sumarCurva(curvas.actual, a);
      bases.forEach((b, k) => {
        const x = acumuladoPorHora(serie, b.desde, diaCompleto(serie, b.desde));
        if (x) sumarCurva(curvas.bases[k], x);
      });
    } else {
      sumarCurva(curvas.actual, acumuladoPorDia(serie, rango));
      bases.forEach((b, k) => sumarCurva(curvas.bases[k], acumuladoPorDia(serie, b)));
    }
  }

  const titulo = esHoy ? "Hoy hasta ahora" : rangoCorto(rango);
  return {
    rango,
    dias,
    incluyeHoy,
    esHoy,
    minuto,
    titulo,
    bases,
    canales,
    total: {
      actual: total.actual,
      bases: total.bases.map((t) => ({
        ...t,
        // con TODOS los canales sin hora no hay comparación a esta hora
        aLaPar: canales.length && t.fuera.length === canales.length ? null : t.aLaPar,
      })),
    },
    paso,
    curvas: {
      // hoy solo lleva las horas que ya pasaron
      actual: esHoy ? curvas.actual.slice(0, Math.min(23, Math.floor(minuto / 60)) + 1) : curvas.actual,
      bases: curvas.bases,
    },
  };
}
