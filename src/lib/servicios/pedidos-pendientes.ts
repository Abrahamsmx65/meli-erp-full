/**
 * PEDIDOS PENDIENTES POR ENVIAR (dueño, 11-oct-2026: «quiero una sección que
 * se llame pedidos pendientes por enviar con el dinero que serían y los CBMs
 * aprox, y ya se salen de ahí cuando ya están en un contenedor»).
 *
 * Por cada pedido vivo, las cajas que TODAVÍA no están en ningún contenedor
 * (un packing list de la fábrica ya las metió, aunque el contenedor siga en
 * borrador). Un pedido que llegó a medias se queda solo con lo que falta.
 *
 *   Dinero = lo que vale lo pendiente en la moneda de la fábrica (USD y RMB
 *   nunca se suman). Cada renglón vale precio × pares (con su precio por
 *   talla si lo tiene) y se escala al IMPORTE de la proforma cuando existe:
 *   JINJIANG y MINGTAI cobran más las tallas grandes y su importe es el bueno.
 *   CBM = cajas pendientes × m³ de su caja (`pedidos-china/medidas-cajas.ts`):
 *   el de la proforma o la caja del mismo modelo con los mismos pares en un
 *   packing list (del sistema o de TODA la carpeta de Drive); si el modelo
 *   viajó con otros pares por caja, m³ por par × pares («por pares»); y si
 *   nunca ha viajado, el m³ por par de su categoría, su fábrica o todo el
 *   calzado («parecidas»). Lo estimado se cuenta aparte y se dice.
 *   PERO si el sheet de pedidos pendientes trae el CBM del pedido (columna
 *   «CBM», lo declara la fábrica), ESE manda: m³ del sheet ÷ sus pares × los
 *   pares pendientes (dueño, 10-dic-2026: «los que dice cuántos CBM son en
 *   el pending orders sheet, ¿lo tomas de ahí?»).
 *
 * Motor puro (`resumirPendientes`) + lectura de la base (`cargarPendientes`).
 */
import type { Moneda } from "../importar/proforma";
import { porTandas, traerRpcTodo, traerTodo, type DB } from "../datos/repos";
import { perfilDeProveedor } from "../pedidos-china/fabricas";
import {
  armarEstimador,
  claveMedida,
  estimadorDeCajas,
  estimarCaja,
  type Estimador,
  type MedidaVista,
} from "../pedidos-china/medidas-cajas";
import { CLAVE_MEDIDAS_DRIVE, type MedidasDeDrive } from "./medidas-drive";
import { numeroDeEmbarque } from "./drive-packing";
import { canonizar } from "../importar/sku";
import { descargarSheetPedidos, leerCsv, pedidosDeFilas, type FaltantesSheet, type PedidoDelSheet } from "./pedidos-sheet";

export { claveMedida };

/** Un contenedor de 40' HQ carga ~68 m³ de cajas. */
export const CBM_CONTENEDOR = 68;

export interface PedidoBase {
  id: string;
  pedido: string;
  proveedor: string | null;
  moneda: Moneda | null;
  importe: number | null;
  estado: string;
  origen: string;
  fecha: string | null;
}

export interface LineaBase {
  id: string;
  pedidoId: string;
  modelo: string;
  color: string;
  talla: string;
  tallas: Record<string, number>;
  paresPorCaja: number;
  cajas: number;
  pares: number;
  precio: number | null;
  preciosTalla: Record<string, number> | null;
  cbmCaja: number | null;
}

export interface PendienteRenglon {
  modelo: string;
  color: string;
  talla: string;
  cajasPendientes: number;
  paresPendientes: number;
}

export interface PedidoPendiente {
  id: string;
  pedido: string;
  fabrica: string;
  moneda: Moneda | null;
  fecha: string | null;
  dias: number | null;
  origen: string;
  modelos: string[];
  cajas: number;
  cajasPendientes: number;
  paresPendientes: number;
  /** dinero de lo pendiente, en `moneda`; null si algún renglón no tiene precio */
  dineroPendiente: number | null;
  cbmPendiente: number;
  /** el CBM sale del sheet de pedidos pendientes (lo declaró la fábrica) */
  cbmDelSheet: boolean;
  cbmEstimado: number;
  /** cajas medidas por los pares (mismo modelo, otra caja) */
  cajasPorPares: number;
  /** cajas de modelos que nunca han viajado: medidas con cajas parecidas */
  cajasParecidas: number;
  cajasSinMedida: number;
  renglones: PendienteRenglon[];
}

export interface TotalesPendientes {
  pedidos: number;
  cajas: number;
  pares: number;
  usd: number;
  rmb: number;
  /** dinero de pedidos sin moneda conocida o sin precio */
  sinMoneda: number;
  pedidosSinPrecio: number;
  cbm: number;
  /** pedidos cuyo CBM declaró la fábrica en el sheet, y sus m³ */
  pedidosDelSheet: number;
  cbmDelSheet: number;
  /** la parte del CBM que sale de una estimación (por pares o parecidas) */
  cbmEstimado: number;
  cajasPorPares: number;
  cajasParecidas: number;
  cajasSinMedida: number;
  contenedores: number;
}

export interface ResumenPendientes {
  pedidos: PedidoPendiente[];
  porFabrica: { fabrica: string; moneda: Moneda | null; pedidos: number; cajas: number; pares: number; dinero: number | null; cbm: number; cajasEstimadas: number; cajasSinMedida: number }[];
  totales: TotalesPendientes;
}

function valorDeLinea(l: LineaBase): number | null {
  if (!l.talla && l.preciosTalla) {
    let v = 0;
    for (const [t, n] of Object.entries(l.tallas)) {
      const p = l.preciosTalla[t] ?? l.precio;
      if (p == null) return null;
      v += p * n * l.cajas;
    }
    return v;
  }
  return l.precio == null ? null : l.precio * l.pares;
}

/** m³ de una caja de ese modelo con esos pares, de las medidas de packing lists. */
export type MedidasPorCaja = Map<string, number>;

/** CBM que la fábrica declaró por pedido en el sheet de pendientes (clave canónica). */
export type CbmDeclarado = Map<string, { cbm: number; pares: number | null }>;

export function cbmDeclaradoDe(sheet: PedidoDelSheet[]): CbmDeclarado {
  const m: CbmDeclarado = new Map();
  for (const p of sheet) if (p.cbm && p.cbm > 0) m.set(canonizar(p.pedido), { cbm: p.cbm, pares: p.pares });
  return m;
}

export function resumirPendientes(
  pedidos: PedidoBase[],
  lineas: LineaBase[],
  asignadas: Map<string, number>,
  medidas: MedidasPorCaja | Estimador,
  ahora = Date.now(),
  declarado: CbmDeclarado = new Map(),
): ResumenPendientes {
  const estimador = medidas instanceof Map ? estimadorDeCajas(medidas) : medidas;
  const porPedido = new Map<string, LineaBase[]>();
  for (const l of lineas) {
    const g = porPedido.get(l.pedidoId);
    if (g) g.push(l);
    else porPedido.set(l.pedidoId, [l]);
  }

  const salida: PedidoPendiente[] = [];
  for (const p of pedidos) {
    if (p.estado === "recibido" || p.estado === "cancelado") continue;
    const ls = porPedido.get(p.id) ?? [];
    let cajas = 0;
    let cajasPend = 0;
    let paresPend = 0;
    let valorTotal = 0;
    let valorPend = 0;
    let sinPrecio = false;
    let cbm = 0;
    let cbmEstimado = 0;
    let porPares = 0;
    let parecidas = 0;
    let sinMedida = 0;
    let paresPedido = 0;
    const fabrica = perfilDeProveedor(p.proveedor)?.nombre ?? p.proveedor ?? "Sin fábrica";
    const renglones: PendienteRenglon[] = [];
    for (const l of ls) {
      cajas += l.cajas;
      paresPedido += l.pares;
      const pend = Math.max(0, l.cajas - (asignadas.get(l.id) ?? 0));
      const v = valorDeLinea(l);
      if (v == null) sinPrecio = true;
      else valorTotal += v;
      if (!pend) continue;
      const fr = l.cajas > 0 ? pend / l.cajas : 0;
      cajasPend += pend;
      const pares = Math.round(l.pares * fr);
      paresPend += pares;
      if (v != null) valorPend += v * fr;
      const { m3, nivel } = estimarCaja(estimador, { modelo: l.modelo, paresPorCaja: l.paresPorCaja, cbmCaja: l.cbmCaja, fabrica: p.proveedor });
      if (m3) cbm += m3 * pend;
      if (nivel === "por_pares") porPares += pend;
      else if (nivel === "parecidas") parecidas += pend;
      else if (nivel === "sin_medida") sinMedida += pend;
      if (m3 && nivel !== "exacta") cbmEstimado += m3 * pend;
      renglones.push({ modelo: l.modelo, color: l.color, talla: l.talla, cajasPendientes: pend, paresPendientes: pares });
    }
    if (!cajasPend) continue;
    // El CBM que la fábrica declaró en el sheet manda sobre toda estimación:
    // m³ por par del pedido × los pares que faltan (nunca más que el pedido).
    const d = declarado.get(canonizar(p.pedido));
    const baseSheet = d ? d.pares || paresPedido : 0;
    const delSheet = !!d && baseSheet > 0;
    if (d && delSheet) {
      cbm = d.cbm * Math.min(1, paresPend / baseSheet);
      cbmEstimado = 0;
      porPares = 0;
      parecidas = 0;
      sinMedida = 0;
    }
    // Escalar al importe de la proforma cuando todo tiene precio.
    const factor = !sinPrecio && p.importe && valorTotal > 0 ? p.importe / valorTotal : 1;
    const fecha = p.fecha;
    salida.push({
      id: p.id,
      pedido: p.pedido,
      fabrica,
      moneda: p.moneda,
      fecha,
      dias: fecha ? Math.max(0, Math.floor((ahora - Date.parse(fecha)) / 86_400_000)) : null,
      origen: p.origen,
      modelos: [...new Set(ls.map((l) => l.modelo))].sort(),
      cajas,
      cajasPendientes: cajasPend,
      paresPendientes: paresPend,
      dineroPendiente: sinPrecio ? null : Math.round(valorPend * factor * 100) / 100,
      cbmPendiente: Math.round(cbm * 1000) / 1000,
      cbmDelSheet: delSheet,
      cbmEstimado: Math.round(cbmEstimado * 1000) / 1000,
      cajasPorPares: porPares,
      cajasParecidas: parecidas,
      cajasSinMedida: sinMedida,
      renglones,
    });
  }
  salida.sort((a, b) => a.fabrica.localeCompare(b.fabrica) || b.pedido.localeCompare(a.pedido, "en", { numeric: true }));

  const fabricas = new Map<string, ResumenPendientes["porFabrica"][number]>();
  const t: TotalesPendientes = { pedidos: 0, cajas: 0, pares: 0, usd: 0, rmb: 0, sinMoneda: 0, pedidosSinPrecio: 0, cbm: 0, pedidosDelSheet: 0, cbmDelSheet: 0, cbmEstimado: 0, cajasPorPares: 0, cajasParecidas: 0, cajasSinMedida: 0, contenedores: 0 };
  for (const p of salida) {
    t.pedidos++;
    t.cajas += p.cajasPendientes;
    t.pares += p.paresPendientes;
    t.cbm += p.cbmPendiente;
    if (p.cbmDelSheet) {
      t.pedidosDelSheet++;
      t.cbmDelSheet += p.cbmPendiente;
    }
    t.cbmEstimado += p.cbmEstimado;
    t.cajasPorPares += p.cajasPorPares;
    t.cajasParecidas += p.cajasParecidas;
    t.cajasSinMedida += p.cajasSinMedida;
    if (p.dineroPendiente == null) t.pedidosSinPrecio++;
    else if (p.moneda === "USD") t.usd += p.dineroPendiente;
    else if (p.moneda === "RMB") t.rmb += p.dineroPendiente;
    else t.sinMoneda += p.dineroPendiente;

    const k = `${p.fabrica}|${p.moneda ?? ""}`;
    const f = fabricas.get(k) ?? { fabrica: p.fabrica, moneda: p.moneda, pedidos: 0, cajas: 0, pares: 0, dinero: 0, cbm: 0, cajasEstimadas: 0, cajasSinMedida: 0 };
    f.pedidos++;
    f.cajas += p.cajasPendientes;
    f.pares += p.paresPendientes;
    f.dinero = f.dinero == null || p.dineroPendiente == null ? null : f.dinero + p.dineroPendiente;
    f.cbm += p.cbmPendiente;
    f.cajasEstimadas += p.cajasPorPares + p.cajasParecidas;
    f.cajasSinMedida += p.cajasSinMedida;
    fabricas.set(k, f);
  }
  t.usd = Math.round(t.usd * 100) / 100;
  t.rmb = Math.round(t.rmb * 100) / 100;
  t.cbm = Math.round(t.cbm * 100) / 100;
  t.cbmEstimado = Math.round(t.cbmEstimado * 100) / 100;
  t.cbmDelSheet = Math.round(t.cbmDelSheet * 100) / 100;
  t.contenedores = Math.round((t.cbm / CBM_CONTENEDOR) * 10) / 10;

  return {
    pedidos: salida,
    porFabrica: [...fabricas.values()].sort((a, b) => b.cbm - a.cbm),
    totales: t,
  };
}

export async function cargarPendientes(db: DB, accountId: string): Promise<ResumenPendientes> {
  const pedidosRaw = await traerTodo<{
    id: string;
    pedido: string;
    proveedor: string | null;
    moneda: Moneda | null;
    importe: number | null;
    estado: string;
    origen: string | null;
    fecha_pi: string | null;
    creado_en: string;
  }>(db, "pedidos", "id, pedido, proveedor, moneda, importe, estado, origen, fecha_pi, creado_en", (q) =>
    q.eq("account_id", accountId).not("estado", "in", "(recibido,cancelado)"),
  );
  const pedidos: PedidoBase[] = pedidosRaw.map((p) => ({
    id: p.id,
    pedido: p.pedido,
    proveedor: p.proveedor,
    moneda: p.moneda,
    importe: p.importe == null ? null : Number(p.importe),
    estado: p.estado,
    origen: p.origen ?? "proforma",
    fecha: p.fecha_pi ?? p.creado_en,
  }));

  const lineasRaw = await porTandas(
    pedidos.map((p) => p.id),
    200,
    (ids) =>
      traerTodo<{
        id: string;
        pedido_id: string;
        modelo: string;
        color: string;
        talla: string | null;
        tallas: Record<string, number>;
        pares_por_caja: number;
        cajas: number;
        pares: number;
        precio_unitario: number | null;
        precios_talla: Record<string, number> | null;
        cbm_caja: number | null;
      }>(
        db,
        "pedido_lineas",
        "id, pedido_id, modelo, color, talla, tallas, pares_por_caja, cajas, pares, precio_unitario, precios_talla, cbm_caja",
        (q) => q.in("pedido_id", ids),
      ),
  );
  const lineas: LineaBase[] = lineasRaw.map((l) => ({
    id: l.id,
    pedidoId: l.pedido_id,
    modelo: l.modelo,
    color: l.color,
    talla: l.talla ?? "",
    tallas: l.tallas ?? {},
    paresPorCaja: Number(l.pares_por_caja) || 0,
    cajas: Number(l.cajas) || 0,
    pares: Number(l.pares) || 0,
    precio: l.precio_unitario == null ? null : Number(l.precio_unitario),
    preciosTalla: l.precios_talla,
    cbmCaja: l.cbm_caja == null ? null : Number(l.cbm_caja),
  }));

  const asignadasRaw = await porTandas(
    lineas.map((l) => l.id),
    200,
    (ids) =>
      traerTodo<{ id: string; pedido_linea_id: string; cajas: number }>(db, "contenedor_lineas", "id, pedido_linea_id, cajas", (q) =>
        q.in("pedido_linea_id", ids),
      ),
  );
  const asignadas = new Map<string, number>();
  for (const a of asignadasRaw) asignadas.set(a.pedido_linea_id, (asignadas.get(a.pedido_linea_id) ?? 0) + (Number(a.cajas) || 0));

  const [estimador, declarado] = await Promise.all([cargarEstimador(db, accountId), cargarCbmDelSheet(db, accountId)]);
  return resumirPendientes(pedidos, lineas, asignadas, estimador, Date.now(), declarado);
}

/**
 * El CBM por pedido del sheet de pendientes: se baja en el momento (es un CSV
 * chico) y, si Google no contesta rápido, se usa la última lectura guardada
 * (`app_cache` `pedidos-sheet`). Sin ninguna de las dos, se estima todo.
 */
async function cargarCbmDelSheet(db: DB, accountId: string): Promise<CbmDeclarado> {
  try {
    return cbmDeclaradoDe(pedidosDeFilas(leerCsv(await descargarSheetPedidos(6_000))).pedidos);
  } catch {
    const { data } = await db.from("app_cache").select("datos").eq("account_id", accountId).eq("clave", "pedidos-sheet").maybeSingle();
    const g = (data?.datos ?? null) as FaltantesSheet | null;
    return cbmDeclaradoDe([...(g?.cargados ?? []), ...(g?.faltan ?? [])]);
  }
}

/**
 * Todo lo que se sabe de cuánto mide una caja: packing lists del sistema,
 * proformas con CBM de CUALQUIER pedido (también los ya recibidos), la
 * historia completa de la carpeta de Drive (la deja masticada el cron
 * diario, `medidas-drive.ts`) y el Excel de costeo de la fábrica.
 */
export async function cargarEstimador(db: DB, accountId: string): Promise<Estimador> {
  const [conMedida, contenedores, todasLasLineas, todosLosPedidos, drive, costeo, categorias, meli] = await Promise.all([
    traerTodo<{ id: string; contenedor_id: string; pedido_linea_id: string; largo_cm: number; ancho_cm: number; alto_cm: number }>(
      db,
      "contenedor_lineas",
      "id, contenedor_id, pedido_linea_id, largo_cm, ancho_cm, alto_cm",
      (q) => q.not("largo_cm", "is", null).not("ancho_cm", "is", null).not("alto_cm", "is", null),
    ),
    traerTodo<{ id: string; numero: string | null }>(db, "contenedores", "id, numero", (q) => q.eq("account_id", accountId)),
    traerTodo<{ id: string; pedido_id: string; modelo: string; pares_por_caja: number; cbm_caja: number | null }>(
      db,
      "pedido_lineas",
      "id, pedido_id, modelo, pares_por_caja, cbm_caja",
      (q) => q,
    ),
    traerTodo<{ id: string; proveedor: string | null }>(db, "pedidos", "id, proveedor", (q) => q.eq("account_id", accountId)),
    db.from("app_cache").select("datos").eq("account_id", accountId).eq("clave", CLAVE_MEDIDAS_DRIVE).maybeSingle(),
    db.from("app_cache").select("datos").eq("account_id", accountId).eq("clave", "finanzas:costeo-excel").maybeSingle(),
    traerTodo<{ modelo: string; categoria: string | null }>(db, "productos_config", "modelo, categoria", (q) =>
      q.eq("account_id", accountId).not("categoria", "is", null),
    ),
    // La categoría de MELI de cada modelo (migración 0172); si falla, se
    // estima sin ella.
    traerRpcTodo<{ modelo: string; categoria: string | null }>(db, "categoria_meli_por_modelo", { p_account: accountId })
      .then((r) => r.filas)
      .catch(() => [] as { modelo: string; categoria: string | null }[]),
  ]);

  const vistas: MedidaVista[] = [];
  const lineaDe = new Map(todasLasLineas.map((l) => [l.id, l]));
  const embarqueDe = new Map(contenedores.map((c) => [c.id, numeroDeEmbarque(c.numero) ?? 0]));
  for (const m of conMedida) {
    const l = lineaDe.get(m.pedido_linea_id);
    if (!l) continue;
    vistas.push({
      modelo: l.modelo,
      paresPorCaja: Number(l.pares_por_caja),
      m3: (Number(m.largo_cm) * Number(m.ancho_cm) * Number(m.alto_cm)) / 1e6,
      orden: embarqueDe.get(m.contenedor_id) ?? 0,
    });
  }
  const proveedorDe = new Map(todosLosPedidos.map((p) => [p.id, p.proveedor]));
  const fabricas: [string, string | null][] = [];
  for (const l of todasLasLineas) {
    if (!proveedorDe.has(l.pedido_id)) continue;
    fabricas.push([l.modelo, proveedorDe.get(l.pedido_id) ?? null]);
    if (l.cbm_caja && Number(l.cbm_caja) > 0) {
      vistas.push({ modelo: l.modelo, paresPorCaja: Number(l.pares_por_caja), m3: Number(l.cbm_caja), orden: 0 });
    }
  }
  const deDrive = (drive.data?.datos ?? null) as MedidasDeDrive | null;
  for (const a of Object.values(deDrive?.archivos ?? {})) vistas.push(...(a.vistas ?? []));
  const excel = (costeo.data?.datos ?? null) as { contenedores?: { id?: string; lineas?: { modelo?: string; pares?: number; cbm?: number | null }[] }[] } | null;
  for (const c of excel?.contenedores ?? []) {
    for (const l of c.lineas ?? []) {
      if (l.modelo && l.pares && l.cbm) vistas.push({ modelo: l.modelo, paresPorCaja: l.pares, m3: l.cbm, orden: numeroDeEmbarque(c.id) ?? 0, soloPorPar: true });
    }
  }
  return armarEstimador(vistas, {
    categorias: categorias.map((c) => [c.modelo, c.categoria]),
    categoriasMeli: meli.map((c) => [c.modelo, c.categoria]),
    fabricas,
  });
}
