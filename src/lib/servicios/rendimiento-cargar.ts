/**
 * Panel de rendimiento: el cálculo corre POR ATRÁS (cron cada 3 horas y el
 * botón «Recalcular») y se guarda masticado en `app_cache`; las pantallas
 * leen ese renglón. Armar los 30 días del Estado de resultados recortado
 * toma minutos: nunca en el clic.
 */
import { adquirirCandado, liberarCandado, type Cuenta, type DB } from "../datos/repos";
import { vistaBodega } from "./bodega";
import { guardarCacheApp, leerCacheAppGuardado } from "./cache-app";
import { leerPlanParcial } from "./cache";
import type { Consolidado } from "./consolidado";
import { cargarConsolidado } from "./consolidado-cargar";
import { cuentaAmazon } from "./amazon";
import { CLAVE_FUNDAS, calcularExistenciasFundas, type ExistenciasFundas } from "./existencias-fundas";
import type { FilaVentaSku } from "./familias-existencias";
import { armarRendimiento, type LineaPlanRendimiento, type Rendimiento } from "./rendimiento";
import { tramosPorMes } from "./resumen-diario";
import { fechaMx } from "./ventas-monitor";

export const CLAVE_RENDIMIENTO = "rendimiento:v1";
export const DIAS_RENDIMIENTO = 30;
/** El fondo no recalcula si lo guardado es más nuevo que esto. */
export const EDAD_RENDIMIENTO_MS = 2.5 * 3_600_000;
const CANDADO = "rendimiento";

/** Los últimos 30 días COMPLETOS: hoy va a medias y casi nada de hoy tiene depósito. */
export function rangoRendimiento(): { desde: string; hasta: string } {
  return { desde: fechaMx(DIAS_RENDIMIENTO), hasta: fechaMx(1) };
}

export async function calcularRendimiento(db: DB, cuenta: Cuenta): Promise<Rendimiento> {
  const { desde, hasta } = rangoRendimiento();
  const avisos: string[] = [];
  const caidos = new Set<string>();

  // El Estado de resultados por tramo de mes, uno tras otro: cada uno ya
  // lanza sus cuatro canales a la vez y juntos se pasaban del tiempo de la base.
  const consolidados: Consolidado[] = [];
  for (const t of tramosPorMes(desde, hasta)) {
    consolidados.push(
      await cargarConsolidado(db, cuenta, t.periodo, {
        desde: t.desde,
        hasta: t.hasta,
        alFallarCanal: (canal, motivo) => {
          caidos.add(canal);
          avisos.push(`${canal} no se pudo leer del ${t.desde} al ${t.hasta}: ${motivo}`);
        },
      }),
    );
  }
  if (caidos.size) {
    // Un canal caído no es un canal sin ventas: si hay un renglón bueno de
    // hoy, se queda ese en vez de pisarlo con uno incompleto.
    const guardado = await leerCacheAppGuardado<Rendimiento>(db, cuenta.id, CLAVE_RENDIMIENTO);
    if (guardado.estado === "encontrado" && Date.now() - Date.parse(guardado.valor.generadoEn) < 24 * 3_600_000) {
      throw new Error(`No se recalculó: ${[...caidos].join(", ")} no se pudo leer. Se conserva lo guardado.`);
    }
  }

  const [bodega, fundas, ventas, plan] = await Promise.all([
    vistaBodega(db, cuenta.id).catch((err) => {
      avisos.push(`No se pudo leer Existencias (inversión y pares): ${(err as Error).message}`);
      return null;
    }),
    (async (): Promise<ExistenciasFundas | null> => {
      const g = await leerCacheAppGuardado<ExistenciasFundas>(db, cuenta.id, CLAVE_FUNDAS);
      if (g.estado === "encontrado") return g.valor.datos;
      return calcularExistenciasFundas(db);
    })().catch((err) => {
      avisos.push(`No se pudo leer la inversión en fundas: ${(err as Error).message}`);
      return null;
    }),
    (async (): Promise<FilaVentaSku[]> => {
      const amz = await cuentaAmazon(db).catch(() => null);
      const r = await db.rpc("inicio_ventas_skus", { p_meli: cuenta.id, p_amazon: amz?.id ?? null, p_yz: null, p_desde: desde, p_hasta: hasta });
      if (r.error) throw new Error(r.error.message);
      return (r.data ?? []) as FilaVentaSku[];
    })().catch((err) => {
      avisos.push(`No se pudo leer lo vendido por color y talla: ${(err as Error).message}`);
      return [] as FilaVentaSku[];
    }),
    leerPlanParcial(db, cuenta.id, ["lineas", "parametros"]).catch(() => null),
  ]);
  if (bodega) avisos.push(...bodega.avisos);
  if (!plan?.lineas) avisos.push("Sin plan de Full guardado: no se sabe qué tallas faltan.");

  return armarRendimiento({
    desde,
    hasta,
    consolidados,
    inversionCalzado: bodega?.inversion ?? null,
    inversionFundas: fundas?.hayCuenta ? fundas.inversion : null,
    skus: bodega?.skusExistencias ?? [],
    ventas,
    lineasPlan: (plan?.lineas ?? []) as LineaPlanRendimiento[],
    diasPlan: Number(plan?.parametros?.diasHistoria) || null,
    avisos,
  });
}

export type ResultadoRefresco = { estado: "calculado"; ms: number; modelos: number } | { estado: "vigente" | "ocupado" };

/** Recalcula y guarda, con candado: una sola corrida a la vez. */
export async function refrescarRendimiento(db: DB, cuenta: Cuenta, opts?: { forzar?: boolean }): Promise<ResultadoRefresco> {
  if (!opts?.forzar) {
    const g = await leerCacheAppGuardado<Rendimiento>(db, cuenta.id, CLAVE_RENDIMIENTO);
    const fresco =
      g.estado === "encontrado" &&
      g.valor.vigente &&
      g.valor.datos?.hasta === rangoRendimiento().hasta &&
      Date.now() - Date.parse(g.valor.generadoEn) < EDAD_RENDIMIENTO_MS;
    if (fresco) return { estado: "vigente" };
  }
  const token = await adquirirCandado(db, cuenta.id, CANDADO, 800);
  if (!token) return { estado: "ocupado" };
  try {
    const t0 = Date.now();
    const datos = await calcularRendimiento(db, cuenta);
    await guardarCacheApp(db, cuenta.id, CLAVE_RENDIMIENTO, datos, Date.now() - t0);
    return { estado: "calculado", ms: Date.now() - t0, modelos: datos.modelos.length };
  } finally {
    await liberarCandado(db, cuenta.id, CANDADO, token).catch(() => {});
  }
}

/** Lo guardado tal cual; null si todavía no se ha calculado nunca. */
export async function leerRendimiento(db: DB, accountId: string): Promise<{ datos: Rendimiento; generadoEn: string } | null> {
  const g = await leerCacheAppGuardado<Rendimiento>(db, accountId, CLAVE_RENDIMIENTO);
  if (g.estado === "fallo") throw g.error;
  if (g.estado !== "encontrado" || g.valor.datos?.version !== 1) return null;
  return { datos: g.valor.datos, generadoEn: g.valor.generadoEn };
}
