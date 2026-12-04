/**
 * Ventas por SKU y día de TikTok, a partir de los pedidos guardados.
 *
 * Se RECONSTRUYE completo cada vez, no se acumula por ventana: una corrida
 * que solo ve los pedidos de sus últimos 15 minutos no puede saber cuánto
 * se vendió en el resto del día, y si escribe el renglón del día con lo
 * que vio, lo deja corto. Con unos cientos de pedidos al mes, rehacer todo
 * cuesta menos que un solo renglón mal.
 *
 * El día es el de MÉXICO (UTC−6 fijo, igual que `fechaMx` en el monitor de
 * MELI): un pedido de las 20:19 del día 1 es del día 1, no del 2 en UTC.
 */

/** ISO → "YYYY-MM-DD" en hora de México (UTC−6, sin horario de verano). */
export function diaMx(iso: string): string {
  return new Date(Date.parse(iso) - 6 * 3_600_000).toISOString().slice(0, 10);
}

/** Lo que nunca cuenta como venta: sin pagar o cancelado. */
const NO_CUENTAN = new Set(["UNPAID", "CANCELLED", "CANCEL"]);

/**
 * La venta de un pedido (decisión del dueño, 11-oct-2026, la misma regla que
 * la reventa de MELI al precio público): lo que TikTok cuenta como ingreso
 * del pedido, que incluye el descuento que TikTok pone de su bolsa y luego
 * le paga al vendedor. El cliente pagó menos ($1,276,208 contra $1,357,487
 * en septiembre de 2026) y contado así el descuento de TikTok se comía la
 * barra de «plataforma» (27 % en vez del ~30 % que TikTok cobra). Sin
 * número de TikTok todavía, es lo que pagó el cliente (precio × cantidad).
 */
/**
 * El ingreso y los anuncios del pedido desde `pago_desglose`, solo si TikTok
 * ya tiene número de cuánto paga por él (liquidado o por liquidar).
 */
export function deDesglose(
  desglose: { ingreso?: unknown; anuncios?: unknown } | null | undefined,
  conNumero: boolean,
): { ingresoTikTok: number | null; anuncios: number | null } {
  if (!conNumero || !desglose) return { ingresoTikTok: null, anuncios: null };
  const ingreso = desglose.ingreso == null || desglose.ingreso === "" ? NaN : Number(desglose.ingreso);
  const anuncios = Number(desglose.anuncios);
  return { ingresoTikTok: Number.isFinite(ingreso) ? ingreso : null, anuncios: Number.isFinite(anuncios) ? anuncios : null };
}

export function ventaDeOrden(o: Pick<OrdenParaVentas, "ingresoTikTok">, cobradoOrden: number): number {
  return o.ingresoTikTok != null && Number.isFinite(o.ingresoTikTok) ? o.ingresoTikTok : cobradoOrden;
}

export interface OrdenParaVentas {
  orderId: string;
  estado: string | null;
  creadoEn: string | null;
  actualizadoEn?: string | null;
  /** muestra gratis: se despacha pero no es venta */
  esMuestra?: boolean;
  /** lo que TikTok liquidó por el pedido; null = todavía no */
  netoRecibido?: number | null;
  /**
   * Lo que TikTok DICE que va a pagar por el pedido (sus transacciones,
   * liquidadas o no; `tiktok/liquidacion.ts`); null = TikTok aún no tiene
   * transacciones del pedido (sin dato). Nunca es una estimación del ERP.
   */
  pagoEsperado?: number | null;
  /** comisión a afiliados/creadores que TikTok descuenta en ese pedido */
  afiliado?: number | null;
  /**
   * La VENTA del pedido según TikTok (`revenue_amount` de sus transacciones:
   * precio menos el descuento del vendedor; el descuento que pone TikTok de
   * su bolsa SÍ cuenta). Solo cuando TikTok ya tiene número del pedido;
   * null = se usa precio × cantidad de los renglones.
   */
  ingresoTikTok?: number | null;
  /** anuncios GMV Max que TikTok cobró dentro del pedido (publicidad) */
  anuncios?: number | null;
  /** el creador (afiliado) que trajo la venta, según el endpoint de afiliados; null = ninguno */
  creador?: string | null;
  /** true si el pedido ya se revisó contra el endpoint de afiliados (sin creador = venta de la tienda) */
  afiliadoLeido?: boolean;
  /**
   * Con qué contenido lo vendió el creador, según el endpoint de afiliados:
   * LIVE, VIDEO, SHOP (su vitrina) o LINKSHARE (un enlace). null = sin
   * creador o TikTok no lo dijo.
   */
  contenido?: string | null;
  /** nombre del destinatario, para la lista de muestras */
  destinatario?: string | null;
}

export interface RenglonParaVentas {
  orderId: string;
  skuInterno: string | null;
  cantidad: number;
  precio: number | null;
  estado: string | null;
  /** el LIVE del que salió el renglón (`room_id` de TikTok): "" = de ningún live, null = sin leer */
  roomId?: string | null;
}

export interface VentaDiariaTikTok {
  sku: string;
  fecha: string;
  unidades: number;
  ordenes: number;
  importe: number;
}

export function agregarVentasDiarias(
  ordenes: OrdenParaVentas[],
  renglones: RenglonParaVentas[],
): VentaDiariaTikTok[] {
  const diaDeOrden = new Map<string, string>();
  const ordenPorId = new Map(ordenes.map((o) => [o.orderId, o]));
  // El precio de los renglones vivos de cada pedido, para repartir su venta.
  const cobradoDe = new Map<string, number>();
  for (const r of renglones) {
    if (!r.skuInterno || NO_CUENTAN.has(String(r.estado ?? "").toUpperCase())) continue;
    cobradoDe.set(r.orderId, (cobradoDe.get(r.orderId) ?? 0) + (r.precio ?? 0) * r.cantidad);
  }
  for (const o of ordenes) {
    if (NO_CUENTAN.has(String(o.estado ?? "").toUpperCase())) continue;
    if (o.esMuestra) continue;
    const base = o.creadoEn ?? o.actualizadoEn;
    if (!base) continue;
    diaDeOrden.set(o.orderId, diaMx(base));
  }

  const acumulado = new Map<string, { unidades: number; ordenes: Set<string>; importe: number }>();
  for (const r of renglones) {
    const fecha = diaDeOrden.get(r.orderId);
    if (!fecha || !r.skuInterno) continue;
    if (NO_CUENTAN.has(String(r.estado ?? "").toUpperCase())) continue;
    const clave = `${r.skuInterno}|${fecha}`;
    const acc = acumulado.get(clave) ?? { unidades: 0, ordenes: new Set<string>(), importe: 0 };
    acc.unidades += r.cantidad;
    acc.ordenes.add(r.orderId);
    const cobradoOrden = cobradoDe.get(r.orderId) ?? 0;
    const o = ordenPorId.get(r.orderId);
    const cobrado = (r.precio ?? 0) * r.cantidad;
    acc.importe += o?.ingresoTikTok != null && cobradoOrden > 0 ? ventaDeOrden(o, cobradoOrden) * (cobrado / cobradoOrden) : cobrado;
    acumulado.set(clave, acc);
  }

  return [...acumulado]
    .map(([clave, acc]) => {
      const i = clave.lastIndexOf("|");
      return { sku: clave.slice(0, i), fecha: clave.slice(i + 1), unidades: acc.unidades, ordenes: acc.ordenes.size, importe: Math.round(acc.importe * 100) / 100 };
    })
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.sku.localeCompare(b.sku));
}

// ---------------------------------------------------------------------------
// Resumen por MODELO, con lo cobrado y lo recibido
// ---------------------------------------------------------------------------

/** "GT134-BLK-24-MX" → "GT134". El modelo es la primera pieza del SKU. */
export function modeloDeSku(sku: string): string {
  return String(sku ?? "").trim().split("-")[0].toUpperCase();
}

export interface ResumenModelo {
  modelo: string;
  unidades: number;
  pedidos: number;
  /** la VENTA: lo que TikTok cuenta como ingreso (`ventaDeOrden`), repartido por precio */
  cobrado: number;
  /** lo que pagó el cliente (precio × cantidad); la diferencia con la venta es el descuento que pone TikTok */
  pagadoCliente: number;
  /** anuncios GMV Max cobrados en esos pedidos, repartidos igual (solo pedidos con dato) */
  anuncios: number;
  /**
   * Lo que TikTok va a pagar por estos pares según SUS transacciones
   * (liquidadas o por liquidar), repartido entre los renglones del pedido
   * por precio. Solo de los pedidos con dato.
   */
  aRecibir: number;
  /** la parte de `aRecibir` que TikTok ya liquidó */
  aRecibirLiquidado: number;
  /** la parte de `aRecibir` que TikTok tiene por liquidar */
  aRecibirPorLiquidar: number;
  /** comisión a afiliados descontada por TikTok en esos pedidos, repartida igual */
  afiliado: number;
  /** pares de los pedidos CON dato de TikTok: contra estos se resta el costo */
  unidadesConDato: number;
  /** pedidos del modelo de los que TikTok aún no tiene transacciones */
  pedidosSinDato: number;
  /** cobrado de esos pedidos sin dato */
  cobradoSinDato: number;
  /** pares de esos pedidos sin dato */
  unidadesSinDato: number;
  /** pedidos del modelo que TikTok ya liquidó */
  pedidosLiquidados: number;
  tallas: { sku: string; unidades: number; cobrado: number; aRecibir: number }[];
}

/**
 * Ventas del rango por modelo. Lo que TikTok va a pagar por un pedido
 * (liquidado o por liquidar, siempre SU número) se reparte entre sus
 * renglones en proporción al precio (un pedido con dos modelos le da a cada
 * uno su parte). Las muestras y lo cancelado o sin pagar no entran: solo
 * lo que está EN PIE (decisión del dueño, 25-sep-2026: «lo cancelado ni me
 * lo enseñes»).
 */
export function resumenPorModelo(
  ordenes: OrdenParaVentas[],
  renglones: RenglonParaVentas[],
  rango: { desde: string; hasta: string },
): ResumenModelo[] {
  const ordenesValidas = new Map<string, OrdenParaVentas>();
  for (const o of ordenes) {
    if (NO_CUENTAN.has(String(o.estado ?? "").toUpperCase()) || o.esMuestra) continue;
    const base = o.creadoEn ?? o.actualizadoEn;
    if (!base) continue;
    const dia = diaMx(base);
    if (dia < rango.desde || dia > rango.hasta) continue;
    ordenesValidas.set(o.orderId, o);
  }

  const porOrden = new Map<string, RenglonParaVentas[]>();
  for (const r of renglones) {
    if (!ordenesValidas.has(r.orderId) || !r.skuInterno) continue;
    if (NO_CUENTAN.has(String(r.estado ?? "").toUpperCase())) continue;
    const lista = porOrden.get(r.orderId);
    if (lista) lista.push(r);
    else porOrden.set(r.orderId, [r]);
  }

  type Acum = ResumenModelo & { pedidosSet: Set<string>; sinDatoSet: Set<string>; liquidadosSet: Set<string>; tallasMap: Map<string, ResumenModelo["tallas"][number]> };
  const modelos = new Map<string, Acum>();
  const de = (modelo: string) => {
    let m = modelos.get(modelo);
    if (!m) {
      m = {
        modelo, unidades: 0, pedidos: 0, cobrado: 0, pagadoCliente: 0, anuncios: 0, aRecibir: 0, aRecibirLiquidado: 0, aRecibirPorLiquidar: 0, afiliado: 0,
        unidadesConDato: 0, pedidosSinDato: 0, cobradoSinDato: 0, unidadesSinDato: 0, pedidosLiquidados: 0, tallas: [],
        pedidosSet: new Set(), sinDatoSet: new Set(), liquidadosSet: new Set(), tallasMap: new Map(),
      };
      modelos.set(modelo, m);
    }
    return m;
  };

  for (const [orderId, lista] of porOrden) {
    const o = ordenesValidas.get(orderId) as OrdenParaVentas;
    const cobradoOrden = lista.reduce((a, r) => a + (r.precio ?? 0) * r.cantidad, 0);
    const unidadesOrden = lista.reduce((a, r) => a + r.cantidad, 0);
    // Lo que TikTok va a pagar por el pedido: lo liquidado si ya liquidó; si
    // no, lo que sus transacciones dicen que pagará; si no tiene
    // transacciones todavía, NO hay número (sin dato). Nada se estima.
    const liquidado = o.netoRecibido != null;
    const pagoPedido = liquidado ? (o.netoRecibido as number) : o.pagoEsperado ?? null;
    const afiliadoPedido = o.afiliado ?? 0;
    const conIngreso = pagoPedido != null && o.ingresoTikTok != null;
    for (const r of lista) {
      const pagado = (r.precio ?? 0) * r.cantidad;
      // La parte del pago que le toca al renglón: por precio; si el pedido
      // no tiene precios, por unidades.
      const parte = cobradoOrden > 0 ? pagado / cobradoOrden : unidadesOrden > 0 ? r.cantidad / unidadesOrden : 0;
      const cobrado = conIngreso ? ventaDeOrden(o, cobradoOrden) * parte : pagado;
      const m = de(modeloDeSku(r.skuInterno as string));
      m.unidades += r.cantidad;
      m.cobrado += cobrado;
      m.pagadoCliente += pagado;
      m.pedidosSet.add(orderId);
      const t = m.tallasMap.get(r.skuInterno as string) ?? { sku: r.skuInterno as string, unidades: 0, cobrado: 0, aRecibir: 0 };
      t.unidades += r.cantidad;
      t.cobrado += cobrado;
      if (pagoPedido == null) {
        m.sinDatoSet.add(orderId);
        m.cobradoSinDato += cobrado;
        m.unidadesSinDato += r.cantidad;
      } else {
        const aRecibir = pagoPedido * parte;
        m.aRecibir += aRecibir;
        if (liquidado) {
          m.aRecibirLiquidado += aRecibir;
          m.liquidadosSet.add(orderId);
        } else {
          m.aRecibirPorLiquidar += aRecibir;
        }
        m.afiliado += afiliadoPedido * parte;
        m.anuncios += (o.anuncios ?? 0) * parte;
        m.unidadesConDato += r.cantidad;
        t.aRecibir += aRecibir;
      }
      m.tallasMap.set(t.sku, t);
    }
  }

  return [...modelos.values()]
    .map(({ pedidosSet, sinDatoSet, liquidadosSet, tallasMap, ...m }) => ({
      ...m,
      pedidos: pedidosSet.size,
      pedidosSinDato: sinDatoSet.size,
      pedidosLiquidados: liquidadosSet.size,
      tallas: [...tallasMap.values()].sort((a, b) => a.sku.localeCompare(b.sku, "es", { numeric: true })),
    }))
    .sort((a, b) => b.unidades - a.unidades || a.modelo.localeCompare(b.modelo));
}

/** Los pedidos que SÍ son venta dentro del rango: pagados, no cancelados, no muestra. */
export function pedidosDeVenta<T extends OrdenParaVentas>(ordenes: T[], rango: { desde: string; hasta: string }): T[] {
  return ordenes.filter((o) => {
    if (NO_CUENTAN.has(String(o.estado ?? "").toUpperCase()) || o.esMuestra) return false;
    const base = o.creadoEn ?? o.actualizadoEn;
    if (!base) return false;
    const dia = diaMx(base);
    return dia >= rango.desde && dia <= rango.hasta;
  });
}

/** Las solicitudes de muestra del rango, para verlas aparte de las ventas. */
export function muestrasEnRango<T extends OrdenParaVentas>(ordenes: T[], rango: { desde: string; hasta: string }): T[] {
  return ordenes
    .filter((o) => {
      if (!o.esMuestra) return false;
      const base = o.creadoEn ?? o.actualizadoEn;
      if (!base) return false;
      const dia = diaMx(base);
      return dia >= rango.desde && dia <= rango.hasta;
    })
    .sort((a, b) => String(b.creadoEn ?? "").localeCompare(String(a.creadoEn ?? "")));
}

// ---------------------------------------------------------------------------
// Origen de la venta: creadores (afiliados) vs la tienda
// ---------------------------------------------------------------------------

export interface BloqueOrigen {
  pedidos: number;
  unidades: number;
  cobrado: number;
  /** % del cobrado del rango (0–100) */
  porcentaje: number;
}

/** Tipos de contenido con que vende un creador, como los escribe TikTok. */
export type ContenidoCreador = "LIVE" | "VIDEO" | "SHOP" | "LINKSHARE" | "OTRO";

export const NOMBRE_CONTENIDO: Record<ContenidoCreador, string> = {
  LIVE: "LIVE",
  VIDEO: "Video",
  SHOP: "Vitrina",
  LINKSHARE: "Enlace",
  OTRO: "Sin dato",
};

export const ORDEN_CONTENIDO: ContenidoCreador[] = ["LIVE", "VIDEO", "SHOP", "LINKSHARE", "OTRO"];

export interface CreadorTop extends BloqueOrigen {
  creador: string;
  /** cobrado por tipo de contenido (LIVE, VIDEO, SHOP, LINKSHARE, OTRO) */
  porContenido: Record<ContenidoCreador, number>;
  /** % de lo cobrado del creador que vendió en LIVE (0–100) */
  porcentajeLive: number;
}

export interface OrigenVentas {
  total: BloqueOrigen;
  /** pedidos que trajo un creador (afiliado) */
  creadores: BloqueOrigen;
  /** lo de los creadores partido por tipo de contenido; % sobre el cobrado de creadores */
  porContenido: Record<ContenidoCreador, BloqueOrigen>;
  /** pedidos sin creador, ya revisados: venta de la tienda (nuestra) */
  tienda: BloqueOrigen;
  /** pedidos que aún no se revisan contra el endpoint de afiliados: no se asume nada */
  sinRevisar: BloqueOrigen;
  /** los creadores que más vendieron en el rango, por cobrado */
  top: CreadorTop[];
  /** cuántos creadores distintos vendieron en el rango */
  creadoresDistintos: number;
}

/**
 * De dónde vino la venta del rango: cuánto trajeron los creadores y cuánto
 * la tienda, y el top de creadores con su % de lo cobrado. Mismas reglas
 * que `resumenPorModelo`: solo pedidos EN PIE del rango, sin muestras ni
 * cancelados; el cobrado es el precio al cliente de sus renglones vivos.
 * Un pedido sin revisar contra afiliados se declara aparte (`sinRevisar`):
 * contarlo como tienda inflaría nuestra parte.
 */
/** El tipo de contenido como lo escribe TikTok → una de las cinco cubetas (lo desconocido va a OTRO). */
export function contenidoDeCreador(x: string | null | undefined): ContenidoCreador {
  const t = String(x ?? "").trim().toUpperCase();
  return t === "LIVE" || t === "VIDEO" || t === "SHOP" || t === "LINKSHARE" ? t : "OTRO";
}

export function origenDeVentas(
  ordenes: OrdenParaVentas[],
  renglones: RenglonParaVentas[],
  rango: { desde: string; hasta: string },
  topN = 10,
): OrigenVentas {
  const validas = pedidosDeVenta(ordenes, rango);
  const porOrden = new Map<string, { unidades: number; cobrado: number }>();
  for (const o of validas) porOrden.set(o.orderId, { unidades: 0, cobrado: 0 });
  for (const r of renglones) {
    const acum = porOrden.get(r.orderId);
    if (!acum || NO_CUENTAN.has(String(r.estado ?? "").toUpperCase())) continue;
    acum.unidades += r.cantidad;
    acum.cobrado += (r.precio ?? 0) * r.cantidad;
  }
  // La venta de cada pedido es la de TikTok (`ventaDeOrden`), como en el resumen.
  for (const o of validas) {
    const v = porOrden.get(o.orderId);
    if (v && (o.netoRecibido != null || o.pagoEsperado != null)) v.cobrado = ventaDeOrden(o, v.cobrado);
  }
  const vacio = (): BloqueOrigen => ({ pedidos: 0, unidades: 0, cobrado: 0, porcentaje: 0 });
  const total = vacio();
  const creadores = vacio();
  const tienda = vacio();
  const sinRevisar = vacio();
  const contenidoVacio = (): Record<ContenidoCreador, number> => ({ LIVE: 0, VIDEO: 0, SHOP: 0, LINKSHARE: 0, OTRO: 0 });
  const porContenido: Record<ContenidoCreador, BloqueOrigen> = { LIVE: vacio(), VIDEO: vacio(), SHOP: vacio(), LINKSHARE: vacio(), OTRO: vacio() };
  const porCreador = new Map<string, BloqueOrigen & { porContenido: Record<ContenidoCreador, number> }>();
  const suma = (b: BloqueOrigen, v: { unidades: number; cobrado: number }) => {
    b.pedidos += 1;
    b.unidades += v.unidades;
    b.cobrado += v.cobrado;
  };
  for (const o of validas) {
    const v = porOrden.get(o.orderId) as { unidades: number; cobrado: number };
    suma(total, v);
    if (o.creador) {
      suma(creadores, v);
      const tipo = contenidoDeCreador(o.contenido);
      suma(porContenido[tipo], v);
      const c = porCreador.get(o.creador) ?? { ...vacio(), porContenido: contenidoVacio() };
      suma(c, v);
      c.porContenido[tipo] += v.cobrado;
      porCreador.set(o.creador, c);
    } else if (o.afiliadoLeido) {
      suma(tienda, v);
    } else {
      suma(sinRevisar, v);
    }
  }
  const pct = (b: BloqueOrigen) => {
    b.porcentaje = total.cobrado > 0 ? (b.cobrado / total.cobrado) * 100 : 0;
    return b;
  };
  const top: CreadorTop[] = [...porCreador.entries()]
    .map(([creador, b]) => ({
      creador,
      ...pct(b),
      porContenido: b.porContenido,
      porcentajeLive: b.cobrado > 0 ? (b.porContenido.LIVE / b.cobrado) * 100 : 0,
    }))
    .sort((a, b) => b.cobrado - a.cobrado || b.unidades - a.unidades || a.creador.localeCompare(b.creador))
    .slice(0, topN);
  for (const k of ORDEN_CONTENIDO) {
    const b = porContenido[k];
    b.porcentaje = creadores.cobrado > 0 ? (b.cobrado / creadores.cobrado) * 100 : 0;
  }
  return {
    total: pct(total),
    creadores: pct(creadores),
    porContenido,
    tienda: pct(tienda),
    sinRevisar: pct(sinRevisar),
    top,
    creadoresDistintos: porCreador.size,
  };
}
