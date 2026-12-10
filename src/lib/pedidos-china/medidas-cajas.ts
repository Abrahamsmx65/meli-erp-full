/**
 * CUÁNTO MIDE UNA CAJA que todavía no se embarca (dueño, 10-dic-2026:
 * «¿por qué no sabes calcular las 6,584 cajas sin medida? Revisa packing
 * lists históricos y todo lo que hay en el Drive, no solo en el sistema; si
 * las cajas cambian de cantidad de pares, multiplícalo para el aprox»).
 *
 * Cada MEDIDA VISTA es una caja real de un modelo con sus pares: de un
 * packing list (del sistema o de TODA la carpeta de Drive, S227 en adelante),
 * de una proforma con CBM o del Excel de costeo de la fábrica (ese solo da
 * m³ por par). Con ellas se contesta, por niveles y declarando cuál se usó:
 *
 *   1. exacta     la proforma del renglón trae CBM, o hay una caja del mismo
 *                 modelo con los MISMOS pares (la del embarque más nuevo).
 *   2. por_pares  mismo modelo con otros pares por caja: m³ por par del
 *                 modelo × pares de esta caja (GT129 de 24 → de 48 = el doble).
 *   3. parecidas  modelo que nunca ha viajado: m³ por par de su categoría
 *                 (Productos y costos); si no, de los modelos de su fábrica
 *                 con su misma categoría de MELI; si no, de esa categoría de
 *                 MELI; si no, de su fábrica; si no, de todo el calzado.
 *
 * Puro, con pruebas.
 */
import { canonizar } from "../importar/sku";

export interface MedidaVista {
  modelo: string;
  paresPorCaja: number;
  /** m³ de la caja (o de todo el lote si `soloPorPar`) */
  m3: number;
  /** número de embarque (S259 → 259); 0 = proforma o sin embarque */
  orden: number;
  /** el dato no es de UNA caja (costeo de la fábrica): solo sirve por par */
  soloPorPar?: boolean;
}

export type NivelMedida = "exacta" | "por_pares" | "parecidas" | "sin_medida";

export interface Estimador {
  porCaja: Map<string, number>;
  porPar: Map<string, number>;
  porCategoria: Map<string, number>;
  porFabrica: Map<string, number>;
  porCategoriaMeli: Map<string, number>;
  /** fábrica + categoría de MELI */
  porFabricaYMeli: Map<string, number>;
  categoriaDe: Map<string, string>;
  categoriaMeliDe: Map<string, string>;
  general: number | null;
}

export function claveMedida(modelo: string, paresPorCaja: number): string {
  return `${canonizar(modelo)}|${paresPorCaja}`;
}

/** Ninguna caja de calzado mide menos de 5 litros ni más de 1.5 m³. */
const M3_CAJA_MIN = 0.005;
const M3_CAJA_MAX = 1.5;
/** Un par ocupa de medio litro (chancla) a 30 litros (bota alta). */
const M3_PAR_MIN = 0.0005;
const M3_PAR_MAX = 0.03;
/** Con menos modelos que estos, el grupo no dice nada. */
const MODELOS_MINIMOS_GRUPO = 2;

/**
 * Una caja «normal» trae pares en múltiplos de 4 o de 6 (12, 16, 18, 24, 36,
 * 48). Los packing lists traen también cajas de resto (GT114 con 22, 29,
 * 113 pares en la misma caja de 0.166 m³) que no dicen cuánto ocupa un par:
 * solo se usan si el modelo no tiene ninguna caja normal.
 */
function cajaNormal(paresPorCaja: number): boolean {
  return paresPorCaja % 4 === 0 || paresPorCaja % 6 === 0;
}

export function vistaValida(v: MedidaVista): boolean {
  if (!v.modelo || !(v.paresPorCaja > 0) || !(v.m3 > 0)) return false;
  const porPar = v.m3 / v.paresPorCaja;
  if (porPar < M3_PAR_MIN || porPar > M3_PAR_MAX) return false;
  if (v.soloPorPar) return true;
  return Number.isInteger(v.paresPorCaja) && v.paresPorCaja <= 200 && v.m3 >= M3_CAJA_MIN && v.m3 <= M3_CAJA_MAX;
}

function mediana(xs: number[]): number | null {
  if (!xs.length) return null;
  const o = [...xs].sort((a, b) => a - b);
  const m = o.length >> 1;
  return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
}

const grupo = (s: string | null | undefined) => (s ?? "").trim().toUpperCase().replace(/\s+/g, " ");

/**
 * Arma el estimador. `categorias` y `fabricas` van por modelo (como estén
 * escritos); un grupo solo cuenta con dos o más modelos medidos.
 */
export function armarEstimador(
  vistas: MedidaVista[],
  grupos: {
    categorias?: Iterable<[string, string | null]>;
    categoriasMeli?: Iterable<[string, string | null]>;
    fabricas?: Iterable<[string, string | null]>;
  } = {},
): Estimador {
  const cajas = new Map<string, { orden: number; m3: number[] }>();
  // m³ por par de cada modelo: [de cajas normales, de cajas raras].
  const pares = new Map<string, [number[], number[]]>();
  for (const v of vistas) {
    if (!vistaValida(v)) continue;
    const modelo = canonizar(v.modelo);
    const pp = pares.get(modelo) ?? [[], []];
    pp[v.soloPorPar || cajaNormal(v.paresPorCaja) ? 0 : 1].push(v.m3 / v.paresPorCaja);
    pares.set(modelo, pp);
    if (v.soloPorPar) continue;
    const k = claveMedida(v.modelo, v.paresPorCaja);
    const c = cajas.get(k);
    // Manda el embarque más nuevo: la fábrica cambia de caja con el tiempo.
    if (!c || v.orden > c.orden) cajas.set(k, { orden: v.orden, m3: [v.m3] });
    else if (v.orden === c.orden) c.m3.push(v.m3);
  }
  const porCaja = new Map<string, number>();
  for (const [k, c] of cajas) porCaja.set(k, mediana(c.m3)!);
  const porPar = new Map<string, number>();
  for (const [m, [normales, raras]] of pares) porPar.set(m, mediana(normales.length ? normales : raras)!);

  const agrupar = (de: Iterable<[string, string | null]> | undefined) => {
    const lista = new Map<string, number[]>();
    for (const [modelo, g] of de ?? []) {
      const nombre = grupo(g);
      const x = porPar.get(canonizar(modelo));
      if (!nombre || x == null) continue;
      const l = lista.get(nombre);
      if (l) l.push(x);
      else lista.set(nombre, [x]);
    }
    const salida = new Map<string, number>();
    for (const [g, xs] of lista) if (xs.length >= MODELOS_MINIMOS_GRUPO) salida.set(g, mediana(xs)!);
    return salida;
  };
  // Un modelo puede venir dos veces en `fabricas` (dos pedidos): una vez basta.
  const unico = (de: Iterable<[string, string | null]> | undefined) => {
    const visto = new Map<string, [string, string | null]>();
    for (const [m, g] of de ?? []) if (g) visto.set(`${canonizar(m)}|${grupo(g)}`, [m, g]);
    return visto.values();
  };

  const categoriaDe = new Map<string, string>();
  for (const [m, c] of grupos.categorias ?? []) if (grupo(c)) categoriaDe.set(canonizar(m), grupo(c));

  const categoriaMeliDe = new Map<string, string>();
  for (const [m, c] of grupos.categoriasMeli ?? []) if (grupo(c)) categoriaMeliDe.set(canonizar(m), grupo(c));
  const fabricaYMeli: [string, string | null][] = [];
  for (const [m, f] of unico(grupos.fabricas)) {
    const c = categoriaMeliDe.get(canonizar(m));
    if (c) fabricaYMeli.push([m, `${grupo(f)}|${c}`]);
  }

  return {
    porCaja,
    porPar,
    porCategoria: agrupar(unico(grupos.categorias)),
    porFabrica: agrupar(unico(grupos.fabricas)),
    porCategoriaMeli: agrupar(unico(grupos.categoriasMeli)),
    porFabricaYMeli: agrupar(fabricaYMeli),
    categoriaDe,
    categoriaMeliDe,
    general: mediana([...porPar.values()]),
  };
}

/** Solo cajas exactas (modelo|pares → m³): lo que había antes del estimador. */
export function estimadorDeCajas(porCaja: Map<string, number>): Estimador {
  return {
    porCaja,
    porPar: new Map(),
    porCategoria: new Map(),
    porFabrica: new Map(),
    porCategoriaMeli: new Map(),
    porFabricaYMeli: new Map(),
    categoriaDe: new Map(),
    categoriaMeliDe: new Map(),
    general: null,
  };
}

export function estimarCaja(
  e: Estimador,
  l: { modelo: string; paresPorCaja: number; cbmCaja?: number | null; fabrica?: string | null },
): { m3: number | null; nivel: NivelMedida } {
  if (l.cbmCaja && l.cbmCaja > 0) return { m3: l.cbmCaja, nivel: "exacta" };
  const exacta = e.porCaja.get(claveMedida(l.modelo, l.paresPorCaja));
  if (exacta) return { m3: exacta, nivel: "exacta" };
  if (!(l.paresPorCaja > 0)) return { m3: null, nivel: "sin_medida" };
  const modelo = canonizar(l.modelo);
  const delModelo = e.porPar.get(modelo);
  if (delModelo) return { m3: delModelo * l.paresPorCaja, nivel: "por_pares" };
  const categoria = e.categoriaDe.get(modelo);
  const meli = e.categoriaMeliDe.get(modelo);
  const fabrica = grupo(l.fabrica);
  const parecido =
    (categoria ? e.porCategoria.get(categoria) : undefined) ??
    (meli ? e.porFabricaYMeli.get(`${fabrica}|${meli}`) : undefined) ??
    (meli ? e.porCategoriaMeli.get(meli) : undefined) ??
    e.porFabrica.get(fabrica) ??
    e.general;
  if (parecido) return { m3: parecido * l.paresPorCaja, nivel: "parecidas" };
  return { m3: null, nivel: "sin_medida" };
}

/**
 * Las vistas repetidas no aportan: una por modelo + pares + embarque + m³
 * (a 4 decimales). Para guardar poco.
 */
export function vistasUnicas(vistas: MedidaVista[]): MedidaVista[] {
  const visto = new Map<string, MedidaVista>();
  for (const v of vistas) {
    if (!vistaValida(v)) continue;
    const m3 = Math.round(v.m3 * 1e4) / 1e4;
    visto.set(`${claveMedida(v.modelo, v.paresPorCaja)}|${v.orden}|${m3}|${v.soloPorPar ? 1 : 0}`, { ...v, modelo: v.modelo.toUpperCase().trim(), m3 });
  }
  return [...visto.values()];
}
