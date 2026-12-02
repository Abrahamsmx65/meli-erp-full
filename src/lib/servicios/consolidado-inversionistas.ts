/**
 * Los números del INFORME PARA INVERSIONISTAS del Estado de resultados
 * (dueño, 2-dic-2026: «mucha información no me interesa; quiero saber
 * cuánto gané en cada lugar, luego en cada categoría de calzado y de fundas,
 * cuáles son los modelos que más gané, con sus fotos; sin notas de cosas por
 * revisar, todo muy claro, como si es un informe para inversionistas»).
 *
 * Motor puro: sale del consolidado guardado y no recalcula nada. Calzado y
 * fundas se separan por la categoría de Productos y costos («Fundas» es la
 * de los diseños de funda) y, sin categoría, por el canal: lo que solo se
 * vendió en Fundas MELI es funda.
 */
import type { Canal, Consolidado, FilaModeloConsolidado } from "./consolidado";
import { CANAL_CORTO } from "./consolidado-informe";

export interface LugarDelInforme {
  canal: Canal;
  nombre: string;
  ganancia: number;
  venta: number;
  unidades: number;
  margen: number | null;
}

export interface BarraDelInforme {
  nombre: string;
  ganancia: number;
  unidades: number;
}

export interface ModeloDelInforme {
  modelo: string;
  categoria: string;
  ganancia: number;
  unidades: number;
  porUnidad: number | null;
}

export interface InformeInversionistas {
  utilidad: number;
  utilidadAntesGastos: number;
  gastosEmpresa: number;
  venta: number;
  unidades: number;
  margen: number | null;
  lugares: LugarDelInforme[];
  calzado: { ganancia: number; unidades: number; categorias: BarraDelInforme[]; top: ModeloDelInforme[] };
  fundas: { ganancia: number; unidades: number; top: ModeloDelInforme[] };
}

export function esFunda(m: Pick<FilaModeloConsolidado, "categoria" | "canales">): boolean {
  const cat = String(m.categoria ?? "").trim().toUpperCase();
  if (cat === "FUNDAS" || cat.startsWith("FUNDA") || cat.startsWith("MICA")) return true;
  if (!cat || cat === "SIN CATEGORÍA" || cat === "SIN CATEGORIA") return m.canales.length > 0 && m.canales.every((c) => c === "meli_fundas");
  return false;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

function aModelo(m: FilaModeloConsolidado): ModeloDelInforme {
  const g = m.ganancia ?? 0;
  return { modelo: m.modelo, categoria: m.categoria, ganancia: g, unidades: m.unidades, porUnidad: m.unidades > 0 ? r2(g / m.unidades) : null };
}

export function informeInversionistas(cns: Consolidado, cuantos = 10): InformeInversionistas {
  const canales = cns.canales.filter((k) => k.calculable !== false);
  const lugares: LugarDelInforme[] = canales
    .map((k) => ({ canal: k.canal, nombre: CANAL_CORTO[k.canal] ?? k.nombre, ganancia: k.utilidadNeta, venta: k.ventaBruta, unidades: k.unidades, margen: k.margen }))
    .sort((a, b) => b.ganancia - a.ganancia);

  const conGanancia = cns.porModelo.filter((m) => m.ganancia != null);
  const calzadoModelos = conGanancia.filter((m) => !esFunda(m));
  const fundasModelos = conGanancia.filter((m) => esFunda(m));

  const categorias = new Map<string, BarraDelInforme>();
  for (const m of calzadoModelos) {
    const nombre = !m.categoria || /^sin categor/i.test(m.categoria) ? "Otros" : m.categoria;
    const b = categorias.get(nombre) ?? { nombre, ganancia: 0, unidades: 0 };
    b.ganancia = r2(b.ganancia + (m.ganancia ?? 0));
    b.unidades += m.unidades;
    categorias.set(nombre, b);
  }
  const suma = (xs: FilaModeloConsolidado[]) => r2(xs.reduce((a, m) => a + (m.ganancia ?? 0), 0));
  const unidades = (xs: FilaModeloConsolidado[]) => xs.reduce((a, m) => a + m.unidades, 0);
  const top = (xs: FilaModeloConsolidado[]) =>
    xs
      .filter((m) => (m.ganancia ?? 0) > 0)
      .sort((a, b) => (b.ganancia ?? 0) - (a.ganancia ?? 0))
      .slice(0, cuantos)
      .map(aModelo);

  const t = cns.total;
  return {
    utilidad: t.utilidadNeta,
    utilidadAntesGastos: t.utilidadAntesGastosEmpresariales,
    gastosEmpresa: t.gastosEmpresariales,
    venta: t.ventaBruta,
    unidades: t.unidades,
    margen: t.margenSobreVenta,
    lugares,
    calzado: {
      ganancia: suma(calzadoModelos),
      unidades: unidades(calzadoModelos),
      categorias: [...categorias.values()].sort((a, b) => b.ganancia - a.ganancia),
      top: top(calzadoModelos),
    },
    fundas: { ganancia: suma(fundasModelos), unidades: unidades(fundasModelos), top: top(fundasModelos) },
  };
}
