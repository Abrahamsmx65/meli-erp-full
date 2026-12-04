/**
 * PANEL DE RENDIMIENTO: todo lo de un modelo en un solo lugar, y lo mismo
 * sumado por categoría (dueño, 4-dic-2026: «un panel de rendimiento general
 * para revisar un modelo: cuánto tenemos invertido, cuánto se ganó en los
 * últimos 30 días, cuánto en cada marketplace, qué color se vende más, qué
 * tallas se venden bien y cuáles siempre faltan, cómo va de publicidad…
 * verlo por categoría, por ejemplo todo pantuflas, y luego el detalle de
 * cada uno»).
 *
 * Motor PURO: no lee nada. Junta lo que el ERP ya calcula con sus reglas:
 *  - la ganancia por modelo y canal del Estado de resultados (neto real −
 *    costo − publicidad del modelo − su parte de gastos de la plataforma),
 *    recortado a los últimos 30 días;
 *  - la inversión a costo de Existencias (bodega, barco, Full, FBA, TikTok);
 *  - lo vendido por SKU en cada canal (color y talla);
 *  - el plan de Full (días sin stock de cada talla).
 * Nada se estima aquí: lo que una fuente no trae queda en null y se dice.
 */
import { desglosarSku } from "../importar/desglose-sku";
import { NOMBRE_CANAL, type Canal, type Consolidado } from "./consolidado";
import { colorDeSku, familiaDeSku, type FilaVentaSku, type SkuExistencias } from "./familias-existencias";
import type { InversionEnBodega } from "./inventario";

export const CANALES_RENDIMIENTO: Canal[] = ["meli_calzado", "amazon", "tiktok", "meli_fundas"];

/** TACOS ideal del dueño (14-oct-2026): la publicidad no pasa del 10 % de la venta. */
export const TACOS_TOPE_RENDIMIENTO = 0.1;
/** Una talla «siempre falta» si estuvo sin stock en Full esta parte de los días del plan. */
export const FRACCION_FALTA_SEGUIDO = 0.35;
/** Con menos días de cobertura, el modelo se está acabando. */
export const DIAS_SE_ACABA = 30;
/** Con más días de cobertura, hay dinero parado. */
export const DIAS_DINERO_PARADO = 180;

export interface CifrasCanal {
  unidades: number;
  importe: number;
  /** lo que pagó la plataforma (ya sin comisión, envío ni retenciones) */
  neto: number;
  /** costo de los pares; null = el modelo no tiene costo capturado */
  costo: number | null;
  /** publicidad del modelo en ese canal */
  ads: number;
  /** su parte de los gastos generales de la plataforma */
  cargoGeneral: number;
  /** neto − costo − publicidad − gastos; null sin costo */
  ganancia: number | null;
}

export interface Lugares {
  enBodega: number;
  enCamino: number;
  enFull: number;
  enFba: number;
  enTikTok: number;
  total: number;
}

export interface VentaPorCanal {
  meli: number;
  amazon: number;
  tiktok: number;
  total: number;
}

export interface ColorRendimiento {
  color: string;
  ventas: VentaPorCanal;
  /** parte de las unidades del modelo (0-1) */
  parte: number;
  /** pares que hay hoy de ese color en todos lados (sin fábrica) */
  stock: number;
  /** días que alcanza ese stock al ritmo de 30 días; null sin venta */
  alcanza: number | null;
}

export type EstadoTalla = "falta_seguido" | "agotada" | "ok" | "sin_venta";

export interface TallaRendimiento {
  talla: string;
  ventas: VentaPorCanal;
  parte: number;
  /** pares listos para vender: Full + FBA + TikTok */
  enVenta: number;
  /** pares en bodega + barco (se pueden mandar) */
  enReserva: number;
  /** parte de los días del plan que la talla estuvo sin stock en Full (0-1); null sin dato del plan */
  sinStock: number | null;
  estado: EstadoTalla;
}

/** Un color + talla que falta: lo que hay que resolver. */
export interface FaltanteRendimiento {
  sku: string;
  color: string | null;
  talla: string | null;
  diasSinStock: number;
  enFull: number;
  /** hay en bodega o barco para reponer */
  enReserva: number;
  /** venta diaria que el plan le calcula */
  demandaDiaria: number;
}

export interface Senal {
  tono: "bien" | "alerta" | "critico" | "info";
  texto: string;
}

export interface ModeloRendimiento {
  modelo: string;
  categoria: string;
  canales: Partial<Record<Canal, CifrasCanal>>;
  total: CifrasCanal;
  /** algún canal con venta no tiene costo: la ganancia total no lo incluye */
  parcial: boolean;
  /** ganancia ÷ unidades con ganancia calculable */
  gananciaPorUnidad: number | null;
  /** ganancia ÷ venta */
  margen: number | null;
  /** publicidad ÷ venta */
  tacos: number | null;
  /** pares por lugar (sin lo que sigue en la fábrica) */
  pares: Lugares;
  /** pares pedidos que siguen en la fábrica: ni pagados ni contados */
  enFabrica: number;
  /** lo mismo a costo; null = sin costo capturado */
  inversion: Lugares | null;
  costoUnitario: number | null;
  /** unidades vendidas por día en el periodo */
  ventaDiaria: number;
  /** días que alcanzan los pares de hoy a ese ritmo; null sin venta o sin pares */
  alcanza: number | null;
  /** ganancia del periodo ÷ dinero invertido hoy */
  retorno: number | null;
  colores: ColorRendimiento[];
  tallas: TallaRendimiento[];
  faltantes: FaltanteRendimiento[];
  senales: Senal[];
}

export interface CategoriaRendimiento {
  categoria: string;
  modelos: number;
  unidades: number;
  importe: number;
  neto: number;
  ads: number;
  ganancia: number | null;
  parcial: boolean;
  porCanal: Partial<Record<Canal, { unidades: number; importe: number; ads: number; ganancia: number | null }>>;
  pares: number;
  inversion: number;
  margen: number | null;
  tacos: number | null;
  retorno: number | null;
  alcanza: number | null;
  /** tallas (color + talla) que faltan seguido, sumadas de sus modelos */
  faltantes: number;
}

export interface Rendimiento {
  version: 1;
  desde: string;
  hasta: string;
  dias: number;
  generadoEn: string;
  /** días que cubre el plan de Full (para los días sin stock) */
  diasPlan: number | null;
  canales: { canal: Canal; nombre: string; unidades: number; importe: number; ads: number; ganancia: number | null; calculable: boolean }[];
  total: {
    unidades: number;
    importe: number;
    ads: number;
    ganancia: number;
    inversion: number;
    pares: number;
    tacos: number | null;
    margen: number | null;
    retorno: number | null;
  };
  categorias: CategoriaRendimiento[];
  modelos: ModeloRendimiento[];
  avisos: string[];
}

export interface LineaPlanRendimiento {
  sku: string;
  modelo?: string | null;
  color?: string | null;
  talla?: string | null;
  diasSinStock?: number;
  disponible?: number;
  enTransferencia?: number;
  demandaDiaria?: number;
}

const SIN_CATEGORIA = "Sin categoría";
const r2 = (x: number) => Math.round(x * 100) / 100;
const lugaresVacios = (): Lugares => ({ enBodega: 0, enCamino: 0, enFull: 0, enFba: 0, enTikTok: 0, total: 0 });
const ventaVacia = (): VentaPorCanal => ({ meli: 0, amazon: 0, tiktok: 0, total: 0 });
const cifrasVacias = (): CifrasCanal => ({ unidades: 0, importe: 0, neto: 0, costo: 0, ads: 0, cargoGeneral: 0, ganancia: 0 });
const clave = (modelo: string) => String(modelo ?? "").trim().toUpperCase();
const ES_TALLA = /^\d{1,2}(\.\d)?$/;

/**
 * La talla de un SKU. Amazon a veces la pone antes del color
 * (GT128-23-BLK-MX): si no está al final, se busca al frente del color.
 */
export function tallaDeSku(sku: string, talla?: string | null): string | null {
  const dada = String(talla ?? "").trim();
  if (dada && ES_TALLA.test(dada)) return dada;
  const d = desglosarSku(sku);
  if (d.talla) return d.talla;
  const partes = (d.color ?? "").split("-").map((p) => p.trim()).filter(Boolean);
  if (partes.length > 1 && ES_TALLA.test(partes[0])) return partes[0];
  return null;
}

function canalDeVenta(c: string): keyof Omit<VentaPorCanal, "total"> | null {
  if (c === "meli_calzado") return "meli";
  if (c === "amazon") return "amazon";
  if (c === "tiktok") return "tiktok";
  return null;
}

function sumarCifras(a: CifrasCanal, f: { unidades: number; importe: number; neto: number; costo: number | null; ads: number; cargoGeneral: number; ganancia: number | null }) {
  a.unidades += f.unidades;
  a.importe = r2(a.importe + f.importe);
  a.neto = r2(a.neto + f.neto);
  a.ads = r2(a.ads + f.ads);
  a.cargoGeneral = r2(a.cargoGeneral + f.cargoGeneral);
  // Sin costo en un tramo, la ganancia del canal ya no es calculable: null, nunca cero.
  a.costo = a.costo == null || f.costo == null ? null : r2(a.costo + f.costo);
  a.ganancia = a.ganancia == null || f.ganancia == null ? null : r2(a.ganancia + f.ganancia);
}

const compararTallas = (a: string, b: string) => Number(a) - Number(b) || a.localeCompare(b);

interface Borrador {
  modelo: string;
  categoria: string | null;
  canales: Map<Canal, CifrasCanal>;
  pares: Lugares;
  enFabrica: number;
  inversion: Lugares | null;
  costoUnitario: number | null;
  colores: Map<string, { ventas: VentaPorCanal; stock: number }>;
  tallas: Map<string, { ventas: VentaPorCanal; enVenta: number; enReserva: number; diasSin: number; lineas: number }>;
  /** stock por SKU exacto, para saber si un faltante se puede reponer */
  reservaPorSku: Map<string, number>;
  faltantes: FaltanteRendimiento[];
  tieneSkus: boolean;
}

export function armarRendimiento(entrada: {
  desde: string;
  hasta: string;
  consolidados: Consolidado[];
  inversionCalzado?: InversionEnBodega | null;
  inversionFundas?: InversionEnBodega | null;
  skus?: SkuExistencias[];
  ventas?: FilaVentaSku[];
  lineasPlan?: LineaPlanRendimiento[];
  diasPlan?: number | null;
  avisos?: string[];
  generadoEn?: string;
}): Rendimiento {
  const dias = Math.max(1, Math.round((Date.parse(entrada.hasta) - Date.parse(entrada.desde)) / 86_400_000) + 1);
  const diasPlan = entrada.diasPlan && entrada.diasPlan > 0 ? entrada.diasPlan : null;
  const avisos = [...(entrada.avisos ?? [])];
  const borradores = new Map<string, Borrador>();
  const de = (modelo: string): Borrador => {
    const k = clave(modelo);
    let b = borradores.get(k);
    if (!b) {
      b = {
        modelo: k,
        categoria: null,
        canales: new Map(),
        pares: lugaresVacios(),
        enFabrica: 0,
        inversion: null,
        costoUnitario: null,
        colores: new Map(),
        tallas: new Map(),
        reservaPorSku: new Map(),
        faltantes: [],
        tieneSkus: false,
      };
      borradores.set(k, b);
    }
    return b;
  };

  // 1. Ganancia por modelo y canal, sumando los tramos del periodo.
  const porCanal = new Map<Canal, { unidades: number; importe: number; ads: number; ganancia: number | null; calculable: boolean }>();
  for (const cns of entrada.consolidados) {
    for (const canal of cns.canales) {
      const acc = porCanal.get(canal.canal) ?? { unidades: 0, importe: 0, ads: 0, ganancia: 0, calculable: true };
      acc.unidades += canal.unidades;
      acc.importe = r2(acc.importe + canal.ventaBruta);
      acc.ads = r2(acc.ads + canal.publicidad);
      if (!canal.calculable && canal.unidades > 0) {
        acc.calculable = false;
        acc.ganancia = null;
      } else if (acc.ganancia != null) {
        acc.ganancia = r2(acc.ganancia + canal.utilidadNeta);
      }
      porCanal.set(canal.canal, acc);
      if (!canal.calculable) continue;
      for (const f of canal.porModelo) {
        if (!clave(f.modelo)) continue;
        const b = de(f.modelo);
        if (f.categoria && f.categoria !== SIN_CATEGORIA) b.categoria = f.categoria;
        let c = b.canales.get(canal.canal);
        if (!c) {
          c = cifrasVacias();
          b.canales.set(canal.canal, c);
        }
        sumarCifras(c, f);
      }
    }
  }
  for (const [canal, acc] of porCanal) {
    if (!acc.calculable) avisos.push(`${NOMBRE_CANAL[canal]}: su dinero no se pudo leer en parte del periodo; su ganancia no entra.`);
  }

  // 2. Inversión a costo (Existencias).
  for (const inv of [entrada.inversionCalzado, entrada.inversionFundas]) {
    if (!inv) continue;
    for (const cat of inv.categorias) {
      for (const m of cat.porModelo ?? []) {
        const b = de(m.modelo);
        if (!b.categoria && cat.categoria !== SIN_CATEGORIA) b.categoria = cat.categoria;
        b.costoUnitario = m.costo;
        const v = b.inversion ?? lugaresVacios();
        for (const k of ["enBodega", "enCamino", "enFull", "enFba", "enTikTok", "total"] as const) v[k] = r2(v[k] + m.valor[k]);
        b.inversion = v;
        // Los pares salen de aquí solo si no hay detalle por SKU (fundas).
        if (inv === entrada.inversionFundas) {
          for (const k of ["enBodega", "enCamino", "enFull", "enFba", "enTikTok"] as const) b.pares[k] += m.pares[k];
        }
      }
    }
  }

  // 3. Pares por SKU y lugar: color, talla y qué se puede reponer.
  for (const s of entrada.skus ?? []) {
    const m = familiaDeSku(s.sku, s.modelo);
    if (!m) continue;
    const b = de(m);
    b.tieneSkus = true;
    const bodega = s.enBodega ?? 0;
    const barco = s.enBarco ?? 0;
    const full = s.enFull ?? 0;
    const fba = s.enFba ?? 0;
    const tiktok = s.enTikTok ?? 0;
    b.pares.enBodega += bodega;
    b.pares.enCamino += barco;
    b.pares.enFull += full;
    b.pares.enFba += fba;
    b.pares.enTikTok += tiktok;
    b.enFabrica += s.enFabrica ?? 0;
    const todo = bodega + barco + full + fba + tiktok;
    const color = colorDeSku(s.sku, s.color);
    if (color) {
      const c = b.colores.get(color) ?? { ventas: ventaVacia(), stock: 0 };
      c.stock += todo;
      b.colores.set(color, c);
    }
    const talla = tallaDeSku(s.sku);
    if (talla) {
      const t = b.tallas.get(talla) ?? { ventas: ventaVacia(), enVenta: 0, enReserva: 0, diasSin: 0, lineas: 0 };
      t.enVenta += full + fba + tiktok;
      t.enReserva += bodega + barco;
      b.tallas.set(talla, t);
    }
    if (bodega + barco > 0) b.reservaPorSku.set(s.sku, (b.reservaPorSku.get(s.sku) ?? 0) + bodega + barco);
  }

  // 4. Lo vendido por SKU en cada canal: color y talla.
  for (const [canal, sku, unidades] of entrada.ventas ?? []) {
    const k = canalDeVenta(canal);
    const u = Number(unidades) || 0;
    if (!k || u <= 0) continue;
    const m = familiaDeSku(sku);
    if (!m) continue;
    const b = borradores.get(m);
    if (!b) continue; // vendió algo que el estado de resultados no trae (omitido o externo)
    const color = colorDeSku(sku);
    if (color) {
      const c = b.colores.get(color) ?? { ventas: ventaVacia(), stock: 0 };
      c.ventas[k] += u;
      c.ventas.total += u;
      b.colores.set(color, c);
    }
    const talla = tallaDeSku(sku);
    if (talla) {
      const t = b.tallas.get(talla) ?? { ventas: ventaVacia(), enVenta: 0, enReserva: 0, diasSin: 0, lineas: 0 };
      t.ventas[k] += u;
      t.ventas.total += u;
      b.tallas.set(talla, t);
    }
  }

  // 5. El plan de Full: cuántos días estuvo cada talla sin stock.
  for (const l of entrada.lineasPlan ?? []) {
    const m = familiaDeSku(l.sku, l.modelo);
    if (!m) continue;
    const b = borradores.get(m);
    if (!b) continue;
    const talla = tallaDeSku(l.sku, l.talla);
    const sin = Math.max(0, Number(l.diasSinStock) || 0);
    if (talla) {
      const t = b.tallas.get(talla) ?? { ventas: ventaVacia(), enVenta: 0, enReserva: 0, diasSin: 0, lineas: 0 };
      t.diasSin += sin;
      t.lineas += 1;
      b.tallas.set(talla, t);
    }
    const enFull = (Number(l.disponible) || 0) + (Number(l.enTransferencia) || 0);
    const demanda = Number(l.demandaDiaria) || 0;
    const faltaSeguido = diasPlan != null && sin / diasPlan >= FRACCION_FALTA_SEGUIDO;
    if (demanda > 0 && (faltaSeguido || enFull <= 0)) {
      b.faltantes.push({
        sku: l.sku,
        color: colorDeSku(l.sku, l.color),
        talla,
        diasSinStock: sin,
        enFull,
        enReserva: Math.round(b.reservaPorSku.get(l.sku) ?? 0),
        demandaDiaria: r2(demanda),
      });
    }
  }

  // 6. Cada modelo, cerrado.
  const modelos: ModeloRendimiento[] = [];
  for (const b of borradores.values()) {
    const total = cifrasVacias();
    let parcial = false;
    let unidadesConGanancia = 0;
    let importeConGanancia = 0;
    let ganancia = 0;
    let algunaGanancia = false;
    const canales: Partial<Record<Canal, CifrasCanal>> = {};
    for (const canal of CANALES_RENDIMIENTO) {
      const c = b.canales.get(canal);
      if (!c || (c.unidades === 0 && c.importe === 0 && c.ads === 0)) continue;
      canales[canal] = c;
      total.unidades += c.unidades;
      total.importe = r2(total.importe + c.importe);
      total.neto = r2(total.neto + c.neto);
      total.ads = r2(total.ads + c.ads);
      total.cargoGeneral = r2(total.cargoGeneral + c.cargoGeneral);
      total.costo = total.costo == null || c.costo == null ? null : r2(total.costo + c.costo);
      if (c.ganancia == null) {
        if (c.unidades > 0) parcial = true;
      } else {
        algunaGanancia = true;
        ganancia = r2(ganancia + c.ganancia);
        unidadesConGanancia += c.unidades;
        importeConGanancia = r2(importeConGanancia + c.importe);
      }
    }
    total.ganancia = algunaGanancia ? ganancia : null;

    const pares = b.pares;
    for (const k of ["enBodega", "enCamino", "enFull", "enFba", "enTikTok"] as const) pares[k] = Math.round(pares[k]);
    pares.total = pares.enBodega + pares.enCamino + pares.enFull + pares.enFba + pares.enTikTok;
    if (total.unidades === 0 && pares.total === 0 && total.ads === 0 && !b.inversion?.total) continue;

    const ventaDiaria = total.unidades / dias;
    const alcanza = ventaDiaria > 0 && pares.total > 0 ? Math.round(pares.total / ventaDiaria) : null;
    const inversionTotal = b.inversion?.total ?? 0;
    const tacos = total.importe > 0 ? total.ads / total.importe : null;

    const coloresConVenta = [...b.colores.entries()].filter(([, c]) => c.ventas.total > 0 || c.stock > 0);
    const vendidoConColor = coloresConVenta.reduce((a, [, c]) => a + c.ventas.total, 0);
    const colores: ColorRendimiento[] = coloresConVenta
      .map(([color, c]) => ({
        color,
        ventas: c.ventas,
        parte: vendidoConColor > 0 ? c.ventas.total / vendidoConColor : 0,
        stock: Math.round(c.stock),
        alcanza: c.ventas.total > 0 ? Math.round(c.stock / (c.ventas.total / dias)) : null,
      }))
      .sort((a, z) => z.ventas.total - a.ventas.total || z.stock - a.stock || a.color.localeCompare(z.color));

    const vendidoConTalla = [...b.tallas.values()].reduce((a, t) => a + t.ventas.total, 0);
    const tallas: TallaRendimiento[] = [...b.tallas.entries()]
      .filter(([, t]) => t.ventas.total > 0 || t.enVenta > 0 || t.enReserva > 0)
      .map(([talla, t]) => {
        const sinStock = diasPlan != null && t.lineas > 0 ? Math.min(1, t.diasSin / (t.lineas * diasPlan)) : null;
        const enVenta = Math.round(t.enVenta);
        const estado: EstadoTalla =
          t.ventas.total === 0
            ? "sin_venta"
            : sinStock != null && sinStock >= FRACCION_FALTA_SEGUIDO
              ? "falta_seguido"
              : enVenta <= 0
                ? "agotada"
                : "ok";
        return {
          talla,
          ventas: t.ventas,
          parte: vendidoConTalla > 0 ? t.ventas.total / vendidoConTalla : 0,
          enVenta,
          enReserva: Math.round(t.enReserva),
          sinStock,
          estado,
        };
      })
      .sort((a, z) => compararTallas(a.talla, z.talla));

    const faltantes = b.faltantes.sort((a, z) => z.demandaDiaria * (z.diasSinStock + 1) - a.demandaDiaria * (a.diasSinStock + 1));

    const m: ModeloRendimiento = {
      modelo: b.modelo,
      categoria: b.categoria ?? SIN_CATEGORIA,
      canales,
      total,
      parcial,
      gananciaPorUnidad: total.ganancia != null && unidadesConGanancia > 0 ? r2(total.ganancia / unidadesConGanancia) : null,
      margen: total.ganancia != null && importeConGanancia > 0 ? total.ganancia / importeConGanancia : null,
      tacos,
      pares,
      enFabrica: Math.round(b.enFabrica),
      inversion: b.inversion,
      costoUnitario: b.costoUnitario,
      ventaDiaria: r2(ventaDiaria),
      alcanza,
      retorno: total.ganancia != null && inversionTotal > 0 ? total.ganancia / inversionTotal : null,
      colores,
      tallas,
      faltantes,
      senales: [],
    };
    m.senales = senalesDeModelo(m);
    modelos.push(m);
  }
  modelos.sort((a, z) => (z.total.ganancia ?? -Infinity) - (a.total.ganancia ?? -Infinity) || z.total.unidades - a.total.unidades || a.modelo.localeCompare(z.modelo));

  // 7. Por categoría.
  const cats = new Map<string, CategoriaRendimiento & { unidadesConGanancia: number; importeConGanancia: number }>();
  for (const m of modelos) {
    let c = cats.get(m.categoria);
    if (!c) {
      c = {
        categoria: m.categoria,
        modelos: 0,
        unidades: 0,
        importe: 0,
        neto: 0,
        ads: 0,
        ganancia: null,
        parcial: false,
        porCanal: {},
        pares: 0,
        inversion: 0,
        margen: null,
        tacos: null,
        retorno: null,
        alcanza: null,
        faltantes: 0,
        unidadesConGanancia: 0,
        importeConGanancia: 0,
      };
      cats.set(m.categoria, c);
    }
    c.modelos += 1;
    c.unidades += m.total.unidades;
    c.importe = r2(c.importe + m.total.importe);
    c.neto = r2(c.neto + m.total.neto);
    c.ads = r2(c.ads + m.total.ads);
    c.pares += m.pares.total;
    c.inversion = r2(c.inversion + (m.inversion?.total ?? 0));
    c.faltantes += m.faltantes.length;
    if (m.parcial) c.parcial = true;
    if (m.total.ganancia != null) c.ganancia = r2((c.ganancia ?? 0) + m.total.ganancia);
    for (const canal of CANALES_RENDIMIENTO) {
      const x = m.canales[canal];
      if (!x) continue;
      const pc = c.porCanal[canal] ?? { unidades: 0, importe: 0, ads: 0, ganancia: null };
      pc.unidades += x.unidades;
      pc.importe = r2(pc.importe + x.importe);
      pc.ads = r2(pc.ads + x.ads);
      if (x.ganancia != null) {
        pc.ganancia = r2((pc.ganancia ?? 0) + x.ganancia);
        c.unidadesConGanancia += x.unidades;
        c.importeConGanancia = r2(c.importeConGanancia + x.importe);
      }
      c.porCanal[canal] = pc;
    }
  }
  const categorias: CategoriaRendimiento[] = [...cats.values()]
    .map(({ unidadesConGanancia: _u, importeConGanancia, ...c }) => ({
      ...c,
      margen: c.ganancia != null && importeConGanancia > 0 ? c.ganancia / importeConGanancia : null,
      tacos: c.importe > 0 ? c.ads / c.importe : null,
      retorno: c.ganancia != null && c.inversion > 0 ? c.ganancia / c.inversion : null,
      alcanza: c.unidades > 0 && c.pares > 0 ? Math.round(c.pares / (c.unidades / dias)) : null,
    }))
    .sort((a, z) => (z.ganancia ?? -Infinity) - (a.ganancia ?? -Infinity) || z.unidades - a.unidades);

  const t = modelos.reduce(
    (a, m) => {
      a.unidades += m.total.unidades;
      a.importe = r2(a.importe + m.total.importe);
      a.ads = r2(a.ads + m.total.ads);
      a.ganancia = r2(a.ganancia + (m.total.ganancia ?? 0));
      a.inversion = r2(a.inversion + (m.inversion?.total ?? 0));
      a.pares += m.pares.total;
      if (m.total.ganancia != null) a.importeConGanancia = r2(a.importeConGanancia + m.total.importe);
      return a;
    },
    { unidades: 0, importe: 0, ads: 0, ganancia: 0, inversion: 0, pares: 0, importeConGanancia: 0 },
  );

  return {
    version: 1,
    desde: entrada.desde,
    hasta: entrada.hasta,
    dias,
    generadoEn: entrada.generadoEn ?? new Date().toISOString(),
    diasPlan,
    canales: CANALES_RENDIMIENTO.filter((c) => porCanal.has(c)).map((c) => ({ canal: c, nombre: NOMBRE_CANAL[c], ...porCanal.get(c)! })),
    total: {
      unidades: t.unidades,
      importe: t.importe,
      ads: t.ads,
      ganancia: t.ganancia,
      inversion: t.inversion,
      pares: t.pares,
      tacos: t.importe > 0 ? t.ads / t.importe : null,
      margen: t.importeConGanancia > 0 ? t.ganancia / t.importeConGanancia : null,
      retorno: t.inversion > 0 ? t.ganancia / t.inversion : null,
    },
    categorias,
    modelos,
    avisos,
  };
}

const NOMBRE_CORTO: Record<Canal, string> = {
  meli_calzado: "Mercado Libre",
  meli_fundas: "Mercado Libre (fundas)",
  amazon: "Amazon",
  tiktok: "TikTok",
};

/** Lo que salta a la vista de un modelo, en frases cortas. */
export function senalesDeModelo(m: Omit<ModeloRendimiento, "senales">): Senal[] {
  const s: Senal[] = [];
  const pesos = (x: number) => (x < 0 ? "-$" : "$") + Math.round(Math.abs(x)).toLocaleString("es-MX");

  if (m.total.unidades > 0 && m.total.ganancia != null && m.total.ganancia < 0) {
    s.push({ tono: "critico", texto: `Perdió ${pesos(-m.total.ganancia)} en el periodo.` });
  }
  const conGanancia = (Object.entries(m.canales) as [Canal, CifrasCanal][]).filter(([, c]) => c.ganancia != null && c.unidades > 0);
  for (const [canal, c] of conGanancia) {
    if ((c.ganancia as number) < 0 && (m.total.ganancia ?? 0) >= 0) {
      s.push({ tono: "alerta", texto: `En ${NOMBRE_CORTO[canal]} pierde ${pesos(-(c.ganancia as number))} (${c.unidades} vendidos).` });
    }
  }
  if (conGanancia.length > 1) {
    const porPar = conGanancia.map(([canal, c]) => ({ canal, g: (c.ganancia as number) / c.unidades })).sort((a, z) => z.g - a.g);
    const mejor = porPar[0];
    const peor = porPar[porPar.length - 1];
    if (mejor.g > 0 && mejor.g - peor.g >= 5) {
      s.push({ tono: "info", texto: `Deja más por unidad en ${NOMBRE_CORTO[mejor.canal]} (${pesos(mejor.g)}) que en ${NOMBRE_CORTO[peor.canal]} (${pesos(peor.g)}).` });
    }
  }
  if (m.parcial) s.push({ tono: "alerta", texto: "Sin costo capturado: parte de la ganancia no se puede calcular." });
  if (m.tacos != null && m.tacos > TACOS_TOPE_RENDIMIENTO) {
    s.push({ tono: "alerta", texto: `Publicidad en ${(m.tacos * 100).toFixed(1)} % de la venta (el tope es 10 %).` });
  }
  if (m.total.ads > 0 && m.total.unidades === 0) s.push({ tono: "critico", texto: `Gastó ${pesos(m.total.ads)} en publicidad sin vender.` });
  if (m.alcanza != null && m.alcanza < DIAS_SE_ACABA) {
    s.push({ tono: "alerta", texto: `Se acaba: lo que hay alcanza ${m.alcanza} días${m.enFabrica > 0 ? ` (${m.enFabrica.toLocaleString("es-MX")} más en la fábrica)` : ""}.` });
  }
  if (m.alcanza != null && m.alcanza > DIAS_DINERO_PARADO && (m.inversion?.total ?? 0) > 0) {
    s.push({ tono: "info", texto: `Dinero parado: ${pesos(m.inversion!.total)} invertidos que alcanzan ${m.alcanza} días.` });
  }
  if (m.total.unidades === 0 && m.pares.total > 0) {
    s.push({ tono: "alerta", texto: `${m.pares.total.toLocaleString("es-MX")} pares sin una venta en el periodo.` });
  }
  const reponibles = m.faltantes.filter((f) => f.enReserva > 0).length;
  const sinNada = m.faltantes.length - reponibles;
  if (reponibles > 0) s.push({ tono: "alerta", texto: `${reponibles} tallas faltan en Full y SÍ hay en bodega o barco: toca mandar.` });
  if (sinNada > 0) s.push({ tono: "critico", texto: `${sinNada} tallas faltan en Full y no hay con qué reponer.` });
  const top = m.colores[0];
  if (top && m.colores.filter((c) => c.ventas.total > 0).length > 1 && top.parte >= 0.5) {
    s.push({ tono: "info", texto: `${top.color} es el ${(top.parte * 100).toFixed(0)} % de la venta.` });
  }
  if (!s.length && m.total.ganancia != null && m.total.ganancia > 0) s.push({ tono: "bien", texto: "Sin focos rojos en el periodo." });
  return s;
}
