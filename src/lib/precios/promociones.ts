/**
 * Precios de MELI y Amazon desde Números (dueño, 13-oct-2026: «cambié el
 * precio en Números de GT251 GT253 GT254 GT255 GT257 GT258; ajusta según eso
 * las relámpago primero, los precios en la oferta de Buen Fin luego en la
 * oferta de todos los días, estos 3 en Mercado Libre; después ajusta en
 * Amazon el precio a PVP deal»; «Buen Fin es el normal», «oferta de todos
 * los días lleva el precio normal, redondea a .99»). Motor puro.
 *
 *   Relámpago (LIGHTNING)            = precio relámpago de Números
 *   Buen Fin (por nombre)            = PV normal redondeado a .99
 *   Oferta de todos los días (nombre)= PV normal redondeado a .99
 *   Amazon                           = PVP deal (redondeado a .99)
 *
 * Una promoción que no es ninguna de las tres NO se toca: se enseña para
 * que el dueño vea qué más tiene la publicación.
 */

export type ClasePromo = "relampago" | "buen_fin" | "todos_los_dias";

export const ORDEN_CLASES: ClasePromo[] = ["relampago", "buen_fin", "todos_los_dias"];

export const NOMBRE_CLASE: Record<ClasePromo, string> = {
  relampago: "Relámpago",
  buen_fin: "Buen Fin",
  todos_los_dias: "Oferta de todos los días",
};

/** Una promoción tal como la contesta /seller-promotions/items/{id}. */
export interface PromoMeli {
  id?: string | null;
  type?: string | null;
  status?: string | null;
  name?: string | null;
  price?: number | null;
  original_price?: number | null;
  min_discounted_price?: number | null;
  max_discounted_price?: number | null;
  suggested_discounted_price?: number | null;
  start_date?: string | null;
  finish_date?: string | null;
  /** relámpago: cuántos pares se pueden reservar */
  stock?: { min?: number | null; max?: number | null } | null;
  /** parte del descuento que pone MELI (% del precio original) */
  meli_percentage?: number | null;
  seller_percentage?: number | null;
  /** folio de la propuesta (una relámpago trae uno por fecha; todas comparten `id`) */
  offer_id?: string | null;
  /**
   * Así llega ese folio en `/seller-promotions/items/{id}` («CANDIDATE-MLM…-…»,
   * visto el 20-oct-2026): el POST lo pide como `offer_id`.
   */
  ref_id?: string | null;
}

/** Desde este precio el vendedor paga el envío en MELI México. */
export const UMBRAL_ENVIO_VENDEDOR = 299;

/**
 * Lo que MELI pone de su bolsa en una promoción con aporte: con él, la venta
 * se le cobra al vendedor como si fuera a precio + aporte.
 */
export function aporteMeli(p: PromoMeli): number {
  const pct = Number(p.meli_percentage ?? 0);
  const base = Number(p.original_price ?? 0);
  return pct > 0 && base > 0 ? (base * pct) / 100 : 0;
}

/**
 * Con el aporte de MELI una venta abajo de $299 se cobra como si fuera de
 * $299 o más, y entonces el vendedor paga el envío (~$20). Dueño,
 * 14-oct-2026, GT266 en Buen Fin 26: «arriba de 298.99 yo pago envío».
 * Solo se deja sin tocar cuando MELI MANDA su aporte (`meli_percentage`) y
 * con él la venta cruza los $299. Sin el dato NO se supone nada (dueño,
 * 18-oct-2026: «298.99 es el precio que quiero poner porque no es con
 * aporte» en GT272 Buen Fin 26, y GT151 a $249.99): primero se suponía que
 * todo Buen Fin traía aporte y luego un 3 %, y las dos veces se quedaron
 * sin inscribir precios que el dueño sí quería.
 */
export function cruzaEnvioPorAporte(p: PromoMeli, nuevo: number | null): boolean {
  if (nuevo == null || nuevo >= UMBRAL_ENVIO_VENDEDOR) return false;
  const aporte = aporteMeli(p);
  return aporte > 0 && nuevo + aporte >= UMBRAL_ENVIO_VENDEDOR;
}

export interface Objetivos {
  modelo: string;
  relampago: number | null;
  normal: number | null;
  pvpDeal: number | null;
}

/** Sube al .99 del mismo peso: 532.49 → 532.99; 585.99 se queda. */
export function redondear99(x: number | null | undefined): number | null {
  if (x == null || !Number.isFinite(x) || x <= 0) return null;
  const centavos = Math.round(x * 100);
  const pesos = Math.floor(centavos / 100);
  return centavos % 100 === 99 ? centavos / 100 : pesos + 0.99;
}

const sinAcentos = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Promociones cuyo PRECIO LO FIJA MELI (con su aporte): el vendedor solo
 * acepta o no. Nunca son «Buen Fin» ni «todos los días» de Números aunque se
 * llamen así: mandarles `deal_price` no sirve, MELI las inscribe a SU precio.
 * El 15-nov-2026 el cron de Buen Fin metió 450 publicaciones a la SMART
 * «Descuento Buen Fin» (GT134 a $126 contra $138.99; GT114 a $189 contra
 * $219.99) solo por el nombre. Estas se deciden en Ofertas MELI con la regla
 * precio + aporte ≥ PV normal.
 */
export const TIPOS_PRECIO_DE_MELI = new Set(["SMART", "PRICE_MATCHING", "UNHEALTHY_STOCK", "PRE_NEGOTIATED", "SMART_LIGHTNING"]);

export function clasificarPromo(p: PromoMeli): ClasePromo | null {
  const tipo = (p.type ?? "").toUpperCase();
  if (tipo === "LIGHTNING") return "relampago";
  if (TIPOS_PRECIO_DE_MELI.has(tipo)) return null;
  const nombre = sinAcentos(p.name ?? "");
  if (/buen\s*fin/.test(nombre)) return "buen_fin";
  // «Activa Tus Descuentos» es la oferta de todos los días del dueño
  // (14-oct-2026: «puedes hacer que lo tome»).
  // «Descuentos Navideños» es la misma oferta normal en diciembre (dueño,
  // 1-dic-2026: «la promoción normal, la de todos los días, no ha cambiado»).
  if (/todos\s*los\s*dias|activa\s*tus\s*descuentos|descuentos\s*naviden/.test(nombre)) return "todos_los_dias";
  return null;
}

export function precioDeClase(clase: ClasePromo, o: Objetivos): number | null {
  return clase === "relampago" ? o.relampago : o.normal;
}

/** Ya inscrita en la promoción (se MODIFICA) o solo candidata (se INSCRIBE). */
export function estaInscrita(p: PromoMeli): boolean {
  return ["started", "pending", "active", "programmed"].includes((p.status ?? "").toLowerCase());
}

export type AccionPromo = "cambiar" | "inscribir" | "igual" | "no_se_toca" | "sin_precio" | "pagarias_envio";

export interface RenglonPromo {
  itemId: string;
  promoId: string | null;
  tipo: string;
  nombre: string;
  /** tipo + nombre de la promoción: con eso el dueño la asigna a mano */
  clave: string;
  estado: string;
  clase: ClasePromo | null;
  actual: number | null;
  nuevo: number | null;
  minimo: number | null;
  maximo: number | null;
  /** el precio que MELI sugiere para la promoción */
  sugerido: number | null;
  /**
   * El precio nuevo queda fuera del min–max que MELI mandó. Solo AVISA: el
   * 14-oct-2026 el dueño vio «fuera del rango» en Buen Fin 26 con un precio
   * que MELI sí le acepta en su pantalla; quien decide es MELI al recibirlo.
   */
  fueraDeRango: boolean;
  /** lo que pone MELI en la promoción (null = la paga toda el vendedor) */
  aporte: number | null;
  inicio: string | null;
  fin: string | null;
  /** relámpago candidata: pares que MELI deja reservar */
  stockMin: number | null;
  stockMax: number | null;
  /** folio de la propuesta: con él se inscribe ESA fecha y no otra */
  offerId: string | null;
  /** precio que MELI propone en una candidata (el que sí acepta como creíble) */
  propuesto: number | null;
  accion: AccionPromo;
}

/** Cuánto abajo del precio de Números se acepta el precio que propone MELI en una relámpago. */
export const TOLERANCIA_PRECIO_PROPUESTO = 0.02;

/**
 * Precio al que se reintenta una relámpago que MELI rechazó por «precio no
 * creíble»: el que MELI propone, solo si queda a lo más 2 % abajo del de
 * Números. 16-nov-2026: en Buen Fin MELI rechazó $199.99 en 27 publicaciones
 * (GT162, GT125, GT110…) y su propuesta era $197.87; la pantalla enseñaba
 * «Stock must be between 5 and N», que era el error del último intento de
 * pares, no el motivo. Más abajo que eso no se baja solo: se declara.
 */
export function precioPropuestoAceptable(r: Pick<RenglonPromo, "nuevo" | "propuesto">): number | null {
  if (r.nuevo == null || r.propuesto == null || r.propuesto <= 0) return null;
  // Más alto que el de Números siempre se acepta (dueño, 17-nov-2026: «si es
  // más alto sí lo tiene que aceptar»: GT110 a $141 y MELI proponía $143.20).
  if (r.propuesto >= r.nuevo) return r.propuesto;
  return r.propuesto >= r.nuevo * (1 - TOLERANCIA_PRECIO_PROPUESTO) ? r.propuesto : null;
}

export const esPrecioNoCreible = (mensaje: string) => /CREDIBILITY|not credible/i.test(mensaje);
export const esErrorDePares = (mensaje: string) => /stock must be/i.test(mensaje);
/** El MÁXIMO de pares que MELI dice aceptar («Stock must be between 5 and 53»). */
export function maximoDePares(mensaje: string): number | null {
  const m = /stock must be between\s+(\d+)\s+and\s+(\d+)/i.exec(mensaje);
  const n = m ? Number(m[2]) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}
export const esSinCandidatas = (mensaje: string) => /no candidates found/i.test(mensaje);

const igualPrecio = (a: number | null, b: number | null) =>
  a != null && b != null && Math.round(a * 100) === Math.round(b * 100);

/** Llave de una promoción para asignarla a mano: la misma en todas las publicaciones. */
export function clavePromo(p: PromoMeli): string {
  return `${(p.type ?? "").toUpperCase()}|${(p.name ?? "").trim()}`;
}

/**
 * Lo que el dueño eligió para cada promoción (`clavePromo` → clase o
 * "no_tocar"). Manda sobre lo que se reconoce por nombre: MELI llama a las
 * campañas como quiere («Activa Tus Descuentos») y solo el dueño sabe cuál
 * es su oferta de todos los días.
 */
export type Asignaciones = Record<string, ClasePromo | "no_tocar">;

export function planDePromo(itemId: string, p: PromoMeli, o: Objetivos, asignadas: Asignaciones = {}): RenglonPromo {
  const elegida = asignadas[clavePromo(p)];
  // Una promoción cuyo precio lo fija MELI nunca se trata como Buen Fin ni
  // todos los días, ni asignada a mano: se decide en Ofertas MELI.
  const precioDeMeli = TIPOS_PRECIO_DE_MELI.has((p.type ?? "").toUpperCase());
  const clase = elegida === "no_tocar" || precioDeMeli ? null : elegida ?? clasificarPromo(p);
  const nuevo = clase ? precioDeClase(clase, o) : null;
  const inscrita = estaInscrita(p);
  const actual = inscrita ? p.price ?? null : null;
  const minimo = p.min_discounted_price ?? null;
  const maximo = p.max_discounted_price ?? null;
  let accion: AccionPromo;
  if (!clase) accion = "no_se_toca";
  else if (nuevo == null) accion = "sin_precio";
  else if (inscrita && igualPrecio(actual, nuevo)) accion = "igual";
  else if (cruzaEnvioPorAporte(p, nuevo)) accion = "pagarias_envio";
  else accion = inscrita ? "cambiar" : "inscribir";
  return {
    itemId,
    promoId: p.id ?? null,
    tipo: p.type ?? "",
    nombre: p.name ?? p.type ?? "",
    clave: clavePromo(p),
    estado: p.status ?? "",
    clase,
    actual,
    nuevo,
    minimo,
    maximo,
    sugerido: p.suggested_discounted_price ?? null,
    aporte: aporteMeli(p) || null,
    fueraDeRango:
      nuevo != null && ((minimo != null && minimo > 0 && nuevo < minimo) || (maximo != null && maximo > 0 && nuevo > maximo)),
    inicio: p.start_date ?? null,
    fin: p.finish_date ?? null,
    stockMin: p.stock?.min ?? null,
    stockMax: p.stock?.max ?? null,
    offerId: p.offer_id ?? p.ref_id ?? null,
    propuesto: !inscrita && p.price != null && p.price > 0 ? p.price : null,
    accion,
  };
}

/** Relámpago primero, luego Buen Fin, luego todos los días; lo demás al final. */
/** Llave de un renglón (publicación + promoción) para los pares a reservar. */
export function claveRenglon(r: { itemId: string; promoId: string | null; tipo: string }): string {
  return `${r.itemId}|${r.promoId ?? r.tipo}`;
}

/** Pares que se reservan si MELI rechaza «todo el stock» y no dice mínimo (con 1 de respaldo). */
export const PARES_RELAMPAGO_POR_OMISION = 5;

/**
 * Pares a reservar al inscribir un relámpago, en el orden en que se prueban.
 * `null` = SIN mandar `stock`. Dueño, 13-nov-2026: «que se inscriba sin
 * límite de unidades sino todo el stock». Probado en vivo ese día:
 *   · la propuesta CON FECHA del asesor llega con `stock: {}` y se inscribe
 *     sin `stock`: entra con todo el inventario;
 *   · la propuesta genérica (sin fecha, `stock: {min, max}`) exige pares:
 *     se manda su MÁXIMO (lo que MELI deja = el stock), y si lo rechaza, el
 *     mínimo;
 *   · mandar `stock` a una publicación que tiene las dos hace que MELI
 *     inscriba la genérica (5 pares, la fecha que MELI quiera) y deje fuera
 *     las del asesor: 60 publicaciones estaban así ese día.
 * Lo que el dueño escribe fuera del rango de MELI sí es error: es su número.
 */
export function stockParaRelampago(r: RenglonPromo, pedido: number | undefined): { intentos: (number | null)[] } | { error: string } {
  if (pedido != null) {
    if (!Number.isInteger(pedido) || pedido <= 0) return { error: "los pares a reservar deben ser un número entero" };
    if (r.stockMin != null && pedido < r.stockMin) return { error: `MELI pide reservar al menos ${r.stockMin} pares` };
    if (r.stockMax != null && r.stockMax > 0 && pedido > r.stockMax) return { error: `MELI deja reservar a lo más ${r.stockMax} pares` };
    return { intentos: [pedido] };
  }
  const max = r.stockMax != null && r.stockMax > 0 ? r.stockMax : null;
  const min = r.stockMin != null && r.stockMin > 0 ? r.stockMin : null;
  if (max != null) return { intentos: [...new Set([max, min ?? Math.min(PARES_RELAMPAGO_POR_OMISION, max), 1])] };
  if (min != null) return { intentos: [min] };
  return { intentos: [null, PARES_RELAMPAGO_POR_OMISION, 1] };
}

export function leerStocks(x: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (x && typeof x === "object")
    for (const [k, v] of Object.entries(x)) {
      const n = Number(v);
      if (Number.isInteger(n) && n > 0) out[k] = n;
    }
  return out;
}

export function esAsignacion(x: unknown): x is ClasePromo | "no_tocar" {
  return x === "no_tocar" || ORDEN_CLASES.includes(x as ClasePromo);
}

export function leerAsignaciones(x: unknown): Asignaciones {
  const out: Asignaciones = {};
  if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) if (esAsignacion(v)) out[k] = v;
  return out;
}

export function ordenarPlan(r: RenglonPromo[]): RenglonPromo[] {
  const peso = (x: RenglonPromo) => (x.clase ? ORDEN_CLASES.indexOf(x.clase) : ORDEN_CLASES.length);
  return [...r].sort((a, b) => peso(a) - peso(b) || a.itemId.localeCompare(b.itemId));
}

/** Modelo de un SKU de Amazon o MELI: lo que va antes del primer guion. */
export function modeloDeSku(sku: string): string {
  return sku.trim().toUpperCase().split(/[-_ ]/)[0] ?? "";
}

// ---------------------------------------------------------------------------
// Amazon: el precio y el PRECIO MÍNIMO van juntos
// ---------------------------------------------------------------------------

/** El mínimo queda más de 15 % abajo del precio (dueño, 14-oct-2026). */
export const DESCUENTO_MINIMO_AMAZON = 0.15;

/**
 * Precio mínimo del vendedor para un precio de lista: abajo del 85 % del
 * precio, en .99 (616.99 → 523.99). Dueño, 14-oct-2026: «cuando actualizo
 * el precio hay que actualizar también el precio mínimo para que sea más de
 * 15 % menor que el precio de lista».
 */
export function precioMinimoAmazon(precio: number): number {
  return Math.max(0.99, Math.floor(precio * (1 - DESCUENTO_MINIMO_AMAZON)) - 0.01);
}

type Oferta = Record<string, unknown>;
const conValor = (v: number) => [{ schedule: [{ value_with_tax: v }] }];
const valorDe = (x: unknown): number | null => {
  const v = (x as { schedule?: { value_with_tax?: unknown }[] }[] | undefined)?.[0]?.schedule?.[0]?.value_with_tax;
  const n = Number(v);
  return v == null || !Number.isFinite(n) ? null : n;
};

/**
 * La oferta de Amazon (`purchasable_offer`) con el precio y el mínimo
 * nuevos. El parche REEMPLAZA el atributo completo, así que lo demás que la
 * publicación ya traía (máximo, oferta, otros mercados) se copia tal cual;
 * un máximo que quedaría abajo del precio nuevo se quita (Amazon rechazaría
 * la oferta).
 */
export function ofertaAmazon(actual: Oferta[] | undefined, marketplaceId: string, precio: number): Oferta[] {
  const lista = Array.isArray(actual) ? actual : [];
  const delMercado = lista.find((o) => o?.marketplace_id === marketplaceId);
  const otras = lista.filter((o) => o !== delMercado);
  const nueva: Oferta = { ...(delMercado ?? {}), marketplace_id: marketplaceId, currency: (delMercado?.currency as string) ?? "MXN" };
  nueva.our_price = conValor(precio);
  nueva.minimum_seller_allowed_price = conValor(precioMinimoAmazon(precio));
  const maximo = valorDe(nueva.maximum_seller_allowed_price);
  if (maximo != null && maximo < precio) delete nueva.maximum_seller_allowed_price;
  return [...otras, nueva];
}

/**
 * El precio que MELI SÍ acepta en una promoción que rechazó el nuestro por
 * «no creíble» (ERROR_CREDIBILITY_DISCOUNTED_PRICE; dueño, 22-oct-2026:
 * «ponme el precio que pide MELI y poder aceptarlas»). En una DEAL (Buen Fin)
 * MELI da un RANGO: `min_discounted_price` es el piso y `max_discounted_price`
 * el precio MÁS ALTO que acepta (GT130: de $99.80 a $242.49 contra los $249.99
 * de Números); arriba de eso el descuento «no es creíble». Se toma el .99 más
 * alto que no pase del máximo (241.99), sin bajar del piso. Null = el nuestro
 * no pasa del máximo o MELI no lo mandó: el rechazo es por otra cosa.
 */
export function minimoCreible(
  p: { min_discounted_price?: number | null; max_discounted_price?: number | null },
  queriamos: number,
): number | null {
  const max = p.max_discounted_price;
  if (typeof max !== "number" || !Number.isFinite(max) || max <= 0 || queriamos <= max) return null;
  let r = Math.floor(max) + 0.99;
  if (r > max + 1e-9) r -= 1;
  r = Math.round(r * 100) / 100;
  const min = p.min_discounted_price;
  if (typeof min === "number" && Number.isFinite(min) && r < min) return Math.round(max * 100) / 100;
  return r;
}

/**
 * GUARDIA DE OFERTAS (dueño, 16-nov-2026: «que revise el sistema a las 11 pm
 * todos los días y si alguna oferta programada no cumple los precios la
 * desactive automáticamente»). Ese día había ofertas del día a $195 (GT114,
 * relámpago $206), $144 (GT134, $155.99) y $106.41 (GT142, $124.99) que nadie
 * del ERP inscribió, y ofertas con aporte que la lista por campaña de MELI no
 * devolvía (GT148 a $154.20): solo se ven publicación por publicación.
 *
 * Qué se quita (activa o programada, con folio `OFFER-…`):
 *  · relámpago y oferta del día: precio más de 2 % abajo del relámpago de
 *    Números (el 2 % es lo que MELI obliga a bajar por «precio no creíble»);
 *  · con aporte de MELI (SMART, PRICE_MATCHING…): precio + aporte abajo del
 *    PV normal (o del relámpago si el modelo no tiene PV normal).
 * Buen Fin y la oferta de todos los días (DEAL) NO se tocan: el dueño acepta
 * ahí el máximo que MELI deja. Sin precio en Números no se toca nada.
 */
export const TOLERANCIA_GUARDIA = 0.02;
export const TIPOS_CON_APORTE = new Set([...TIPOS_PRECIO_DE_MELI, "MARKETPLACE_CAMPAIGN"]);
const TIPOS_DE_RELAMPAGO = new Set(["LIGHTNING", "DOD"]);

export interface Incumplimiento {
  /** precio mínimo que debía cumplir */
  piso: number;
  /** lo que cuenta contra el piso (precio, o precio + aporte) */
  vale: number;
  motivo: string;
}

export function folioDeOferta(p: PromoMeli): string | null {
  const f = p.offer_id ?? p.ref_id ?? null;
  return f && f.startsWith("OFFER-") ? f : null;
}

export function incumplePrecio(p: PromoMeli, o: Pick<Objetivos, "relampago" | "normal">): Incumplimiento | null {
  const estado = (p.status ?? "").toLowerCase();
  if (estado !== "started" && estado !== "pending") return null;
  if (!folioDeOferta(p) || !p.id) return null;
  const precio = Number(p.price ?? 0);
  if (!(precio > 0)) return null;
  const tipo = (p.type ?? "").toUpperCase();
  const pesos = (x: number) => `$${x.toFixed(2)}`;
  if (TIPOS_DE_RELAMPAGO.has(tipo)) {
    if (o.relampago == null || !(o.relampago > 0)) return null;
    const piso = o.relampago * (1 - TOLERANCIA_GUARDIA);
    if (precio >= piso - 0.005) return null;
    return { piso: o.relampago, vale: precio, motivo: `${pesos(precio)} contra relámpago de ${pesos(o.relampago)}` };
  }
  if (TIPOS_CON_APORTE.has(tipo)) {
    const piso = o.normal ?? o.relampago;
    if (piso == null || !(piso > 0)) return null;
    const vale = precio + aporteMeli(p);
    if (vale >= piso - 0.005) return null;
    return { piso, vale, motivo: `${pesos(precio)} + aporte ${pesos(aporteMeli(p))} contra ${pesos(piso)}` };
  }
  return null;
}
