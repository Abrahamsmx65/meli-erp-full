/**
 * Lo que la LISTA del panel de rendimiento manda al navegador: el modelo sin
 * su detalle de colores, tallas y faltantes (eso lo enseña su propia página).
 * Puro: lo importa un componente de cliente.
 */
import type { Canal } from "./consolidado";
import type { ModeloRendimiento, Senal } from "./rendimiento";

export interface ModeloEnLista {
  modelo: string;
  categoria: string;
  unidades: number;
  importe: number;
  ads: number;
  ganancia: number | null;
  parcial: boolean;
  gananciaPorUnidad: number | null;
  margen: number | null;
  tacos: number | null;
  porCanal: Partial<Record<Canal, { unidades: number; ganancia: number | null }>>;
  pares: number;
  inversion: number | null;
  alcanza: number | null;
  retorno: number | null;
  faltantes: number;
  colorTop: string | null;
  /** la señal más grave, para la lista */
  senal: Senal | null;
}

const PESO: Record<Senal["tono"], number> = { critico: 3, alerta: 2, info: 1, bien: 0 };

export function modeloParaLista(m: ModeloRendimiento): ModeloEnLista {
  const porCanal: ModeloEnLista["porCanal"] = {};
  for (const [canal, c] of Object.entries(m.canales) as [Canal, { unidades: number; ganancia: number | null }][]) {
    porCanal[canal] = { unidades: c.unidades, ganancia: c.ganancia };
  }
  const grave = [...m.senales].sort((a, z) => PESO[z.tono] - PESO[a.tono])[0] ?? null;
  return {
    modelo: m.modelo,
    categoria: m.categoria,
    unidades: m.total.unidades,
    importe: m.total.importe,
    ads: m.total.ads,
    ganancia: m.total.ganancia,
    parcial: m.parcial,
    gananciaPorUnidad: m.gananciaPorUnidad,
    margen: m.margen,
    tacos: m.tacos,
    porCanal,
    pares: m.pares.total,
    inversion: m.inversion?.total ?? null,
    alcanza: m.alcanza,
    retorno: m.retorno,
    faltantes: m.faltantes.length,
    colorTop: m.colores.find((c) => c.ventas.total > 0)?.color ?? null,
    senal: grave && grave.tono !== "bien" && grave.tono !== "info" ? grave : null,
  };
}

export type OrdenRendimiento = "ganancia" | "unidades" | "inversion" | "retorno" | "tacos" | "alcanza" | "perdida" | "modelo";

export const ORDENES_RENDIMIENTO: { valor: OrdenRendimiento; texto: string }[] = [
  { valor: "ganancia", texto: "Más ganancia" },
  { valor: "perdida", texto: "Menos ganancia (pérdidas)" },
  { valor: "unidades", texto: "Más vendido" },
  { valor: "inversion", texto: "Más dinero invertido" },
  { valor: "retorno", texto: "Mejor retorno" },
  { valor: "tacos", texto: "Más publicidad (TACOS)" },
  { valor: "alcanza", texto: "Se acaba primero" },
  { valor: "modelo", texto: "Modelo A → Z" },
];

export function compararRendimiento(orden: OrdenRendimiento) {
  const num = (x: number | null, vacio: number) => (x == null ? vacio : x);
  const natural = (a: string, z: string) => a.localeCompare(z, "es", { numeric: true });
  return (a: ModeloEnLista, z: ModeloEnLista): number => {
    switch (orden) {
      case "ganancia":
        return num(z.ganancia, -Infinity) - num(a.ganancia, -Infinity) || z.unidades - a.unidades;
      case "perdida":
        return num(a.ganancia, Infinity) - num(z.ganancia, Infinity);
      case "unidades":
        return z.unidades - a.unidades;
      case "inversion":
        return num(z.inversion, -1) - num(a.inversion, -1);
      case "retorno":
        return num(z.retorno, -Infinity) - num(a.retorno, -Infinity);
      case "tacos":
        return num(z.tacos, -1) - num(a.tacos, -1);
      case "alcanza":
        return num(a.alcanza, Infinity) - num(z.alcanza, Infinity);
      default:
        return natural(a.modelo, z.modelo);
    }
  };
}

/** Busca por pedazos en modelo y categoría, sin acentos ni mayúsculas. */
export function filtrarRendimiento(modelos: ModeloEnLista[], busqueda: string): ModeloEnLista[] {
  const plano = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const pedazos = plano(busqueda).split(/\s+/).filter(Boolean);
  if (!pedazos.length) return modelos;
  return modelos.filter((m) => {
    const texto = plano(`${m.modelo} ${m.categoria}`);
    return pedazos.every((p) => texto.includes(p));
  });
}
