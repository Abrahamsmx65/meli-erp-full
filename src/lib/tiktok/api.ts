/**
 * Las rutas del API de TikTok Shop que este ERP usa, ya envueltas.
 *
 * Se separan del cliente para que quien lea el servicio vea el negocio
 * ("trae los pedidos que se movieron desde ayer") y no el ruido de la
 * paginación por token, que TikTok hace distinto en cada familia de rutas.
 */
import { ErrorTikTok, type Cliente } from "./client";
import {
  interpretarTransacciones,
  listaDeTransacciones,
  type TransaccionesPedido,
} from "./liquidacion";
import { plazosDePedido, type PlazosTikTok } from "./plazos";

// ---------------------------------------------------------------------------
// Autorización
// ---------------------------------------------------------------------------

export interface TiendaAutorizada {
  id: string;
  cipher: string;
  nombre: string | null;
  region: string | null;
}

/** Las tiendas que autorizaron esta app. Es la única ruta sin shop_cipher. */
export async function tiendasAutorizadas(
  c: Cliente,
): Promise<TiendaAutorizada[]> {
  const d = await c.llamar<any>("GET", "/authorization/202309/shops", {
    conCipher: false,
  });
  return (d?.shops ?? []).map((s: any) => ({
    id: String(s.id),
    cipher: String(s.cipher ?? ""),
    nombre: s.name ?? null,
    region: s.region ?? null,
  }));
}

export interface BodegaTikTok {
  id: string;
  nombre: string | null;
  tipo: string | null;
  predeterminada: boolean;
}

/**
 * Las bodegas de la tienda. Hace falta una para poder ESCRIBIR inventario:
 * el API de existencias no acepta un número a secas, siempre va contra una
 * bodega concreta.
 */
export async function bodegas(c: Cliente): Promise<BodegaTikTok[]> {
  const d = await c.llamar<any>("GET", "/logistics/202309/warehouses");
  return (d?.warehouses ?? []).map((w: any) => ({
    id: String(w.id),
    nombre: w.name ?? null,
    tipo: w.type ?? null,
    predeterminada: Boolean(w.is_default),
  }));
}

// ---------------------------------------------------------------------------
// Productos: leer uno, subir imágenes y crear (sección Productos nuevos)
// ---------------------------------------------------------------------------

/** Un producto completo tal cual lo contesta TikTok: la PLANTILLA para publicar otros. */
export async function producto(
  c: Cliente,
  productId: string,
): Promise<any | null> {
  return c.llamar<any>(
    "GET",
    `/product/202309/products/${encodeURIComponent(productId)}`,
    {
      params: { return_under_review_version: "false" },
    },
  );
}

export type UsoDeImagen =
  | "MAIN_IMAGE"
  | "ATTRIBUTE_IMAGE"
  | "DESCRIPTION_IMAGE"
  | "SIZE_CHART_IMAGE";

/**
 * Sube una imagen a TikTok y devuelve su `uri`, que es lo que el producto
 * referencia. La imagen tiene que ser JPG o PNG; TikTok la guarda y la
 * devuelve también como `url` pública.
 */
export async function subirImagen(
  c: Cliente,
  bytes: Uint8Array,
  tipo: string,
  uso: UsoDeImagen = "MAIN_IMAGE",
): Promise<{
  uri: string;
  url: string | null;
  ancho: number | null;
  alto: number | null;
} | null> {
  const ext = /png/i.test(tipo) ? "png" : "jpg";
  const d = await c.llamarMultipart<any>(
    "/product/202309/images/upload",
    { use_case: uso },
    { campo: "data", bytes, nombre: `imagen.${ext}`, tipo },
    // La subida de imágenes NO es una ruta de tienda: con shop_cipher
    // contesta 36009004 (30-sep-2026, primera publicación real).
    { conCipher: false },
  );
  if (!d) return null;
  if (!d.uri)
    throw new ErrorTikTok(
      0,
      "/product/202309/images/upload",
      `sin uri en la respuesta: ${JSON.stringify(d).slice(0, 200)}`,
    );
  return {
    uri: String(d.uri),
    url: d.url ? String(d.url) : null,
    ancho: d.width != null ? Number(d.width) : null,
    alto: d.height != null ? Number(d.height) : null,
  };
}

/** Crea el producto. El cuerpo lo arma `tiktok/publicar.ts`; aquí solo viaja. */
export async function crearProducto(
  c: Cliente,
  cuerpo: Record<string, unknown>,
): Promise<any | null> {
  return c.llamar<any>("POST", "/product/202309/products", { cuerpo });
}

/**
 * Edición PARCIAL de un producto ya publicado: solo lo que viaja cambia
 * (la guía de tallas, el nombre de una variante…). La edición completa
 * (`PUT /products/{id}`) exige mandar TODO y un campo de menos lo borra.
 */
export async function editarProductoParcial(
  c: Cliente,
  productId: string,
  cuerpo: Record<string, unknown>,
): Promise<any | null> {
  return c.llamar<any>(
    "POST",
    `/product/202309/products/${encodeURIComponent(productId)}/partial_edit`,
    { cuerpo },
  );
}

/** Los atributos (de producto y de venta) de una categoría hoja. */
export async function atributosDeCategoria(
  c: Cliente,
  categoryId: string,
): Promise<any[]> {
  const d = await c.llamar<any>(
    "GET",
    `/product/202309/categories/${encodeURIComponent(categoryId)}/attributes`,
    {
      params: { locale: "es-MX" },
    },
  );
  return d?.attributes ?? [];
}

// ---------------------------------------------------------------------------
// Catálogo
// ---------------------------------------------------------------------------

export interface SkuTikTok {
  skuId: string;
  productId: string;
  sellerSku: string | null;
  titulo: string | null;
  talla: string | null;
  precio: number | null;
  estado: string | null;
  /** Lo que TikTok dice tener publicado ahora mismo, sumando bodegas. */
  disponibleEnTikTok: number | null;
}

/**
 * Todo el catálogo de la tienda, página por página.
 *
 * El `seller_sku` es el amarre con el ERP y casi siempre viene; la talla se
 * saca de las ventanas de venta (`sales_attributes`) solo para poder mostrar
 * algo legible cuando el seller_sku viene vacío. NUNCA se deduce el SKU de
 * ahí: un SKU inventado descuenta del par equivocado.
 */
/**
 * El precio de una variante. TikTok no lo manda siempre en el mismo campo:
 * `sale_price` (con promoción), `amount` (el de lista, como se publica) o
 * `tax_exclusive_price`. Hasta el 1-oct-2026 solo se leía `sale_price` y los
 * 752 SKUs activos quedaron con precio vacío (la tienda en línea no pudo
 * ofrecer nada).
 */
export function precioDeSku(price: any): number | null {
  for (const v of [price?.sale_price, price?.amount, price?.tax_exclusive_price, price?.original_price]) {
    if (v == null || v === "") continue;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export async function catalogo(c: Cliente, tope = 20): Promise<SkuTikTok[]> {
  return (await catalogoConEstado(c, tope)).skus;
}

/**
 * El catálogo completo con la constancia de si se leyó ENTERO (`completo`):
 * solo con la lectura entera se puede dar por desaparecida una variante que
 * ya no viene (una página que TikTok no contestó o un catálogo más largo que
 * `tope` páginas dejan `completo` en false y nadie se da de baja).
 */
export async function catalogoConEstado(c: Cliente, tope = 20): Promise<{ skus: SkuTikTok[]; completo: boolean }> {
  const salida: SkuTikTok[] = [];
  let token: string | undefined;
  let completo = false;

  for (let pagina = 0; pagina < tope; pagina++) {
    const d = await c.llamar<any>("POST", "/product/202309/products/search", {
      params: { page_size: 100, page_token: token },
      cuerpo: { status: "ALL" },
    });
    if (!d) break;

    for (const p of d.products ?? []) {
      for (const s of p.skus ?? []) {
        const tallas = (s.sales_attributes ?? [])
          .map((a: any) => a?.value_name)
          .filter(Boolean)
          .join(" / ");
        const inventario = (s.inventory ?? []).reduce(
          (a: number, i: any) => a + (Number(i?.quantity) || 0),
          0,
        );
        salida.push({
          skuId: String(s.id),
          productId: String(p.id),
          sellerSku: s.seller_sku ? String(s.seller_sku) : null,
          titulo: p.title ?? null,
          talla: tallas || null,
          precio: precioDeSku(s.price),
          estado: p.status ?? null,
          disponibleEnTikTok: (s.inventory ?? []).length ? inventario : null,
        });
      }
    }

    token = d.next_page_token || undefined;
    if (!token) {
      completo = true;
      break;
    }
  }

  return { skus: salida, completo };
}

// ---------------------------------------------------------------------------
// Pedidos
// ---------------------------------------------------------------------------

export interface RenglonTikTok {
  lineItemId: string;
  skuId: string | null;
  sellerSku: string | null;
  titulo: string | null;
  cantidad: number;
  precio: number | null;
  estado: string | null;
  /**
   * El LIVE del que salió el renglón (`line_items[].room_id`, desde el
   * 22-oct-2026 en LATAM): id de la sesión, "" si no salió de un live. La
   * documentación dice «cadena vacía», pero TikTok MX OMITE el campo en los
   * renglones que no salieron de un live (4-dic-2026: 244 pedidos leídos,
   * 103 con el campo, ninguno con ""), así que sin campo también es "".
   * Siempre viene como cadena: null solo si no hay renglón.
   */
  roomId: string;
}

export interface PaqueteTikTok {
  id: string;
  estado: string | null;
}

export interface PedidoTikTok {
  orderId: string;
  estado: string;
  creadoEn: string | null;
  actualizadoEn: string | null;
  enviadoEn: string | null;
  total: number | null;
  moneda: string | null;
  /** solicitud de muestra gratis de un creador: se despacha, no es venta */
  esMuestra: boolean;
  paqueteria: string | null;
  guia: string | null;
  /** TIKTOK = guía de TikTok; SELLER = paquetería propia con guía nuestra */
  shippingType: string | null;
  /** TikTok envía por PAQUETE, no por pedido; aquí van los del pedido */
  paquetes: PaqueteTikTok[];
  destinatario: string | null;
  renglones: RenglonTikTok[];
  /** hasta cuándo hay que CONFIRMAR el envío (`rts_sla_time`), ISO; null si TikTok no lo manda */
  venceConfirmarEn: string | null;
  /** los demás plazos del pedido (recolección, entrega…), ver `tiktok/plazos.ts` */
  plazos: PlazosTikTok;
}

function iso(segundos: unknown): string | null {
  const n = Number(segundos);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
}

/** Un pedido tal como lo manda TikTok, a nuestra forma. */
export function normalizarPedido(o: any): PedidoTikTok {
  const renglones: RenglonTikTok[] = (o.line_items ?? []).map((li: any) => ({
    lineItemId: String(li.id),
    skuId: li.sku_id ? String(li.sku_id) : null,
    sellerSku: li.seller_sku ? String(li.seller_sku) : null,
    titulo: li.product_name ?? null,
    // TikTok manda un renglón POR PAR: cada line_item es una pieza.
    cantidad: 1,
    precio: li.sale_price != null ? Number(li.sale_price) : null,
    // El estado del renglón manda sobre el del pedido: en un envío
    // parcial son distintos, y descontar por el del pedido sacaría del
    // almacén pares que siguen ahí.
    estado: li.display_status ?? o.status ?? null,
    roomId: li.room_id != null ? String(li.room_id) : "",
  }));

  const paquetes: PaqueteTikTok[] = (o.packages ?? []).map((p: any) => ({
    id: String(p.id),
    estado: p.status ?? null,
  }));

  // Los PLAZOS de TikTok (dueño, 2-dic-2026): hasta cuándo confirmar el
  // envío y los demás, para tenerlos a la mano y cortar por vencimiento.
  const plazos = plazosDePedido(o);

  const dest = o.recipient_address;
  const destinatario = dest
    ? [
        dest.name,
        dest.district_info
          ?.map?.((d: any) => d.address_name)
          .slice(-2)
          .join(", "),
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  return {
    orderId: String(o.id),
    estado: String(o.status ?? ""),
    creadoEn: iso(o.create_time),
    actualizadoEn: iso(o.update_time),
    enviadoEn: iso(o.rts_time ?? o.collection_time),
    total:
      o.payment?.total_amount != null ? Number(o.payment.total_amount) : null,
    moneda: o.payment?.currency ?? null,
    // TikTok marca las muestras con is_sample_order; por si un día no lo
    // manda, un pedido de $0 también es muestra: nadie regala un par sin
    // que sea eso.
    esMuestra:
      o.is_sample_order === true ||
      (o.payment?.total_amount != null && Number(o.payment.total_amount) === 0),
    paqueteria: o.shipping_provider ?? null,
    guia: o.tracking_number ?? null,
    shippingType: o.shipping_type ?? null,
    paquetes,
    destinatario: destinatario || null,
    renglones,
    venceConfirmarEn: plazos.confirmar,
    plazos,
  };
}

/**
 * Pedidos concretos, por id. Es lo que usa el webhook (TikTok avisa de UN
 * pedido) y la confirmación de envío desde el ERP.
 */
export async function pedidosPorId(
  c: Cliente,
  ids: string[],
): Promise<PedidoTikTok[]> {
  const salida: PedidoTikTok[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const d = await c.llamar<any>("GET", "/order/202309/orders", {
      params: { ids: ids.slice(i, i + 50).join(",") },
    });
    if (!d) break;
    for (const o of d.orders ?? []) salida.push(normalizarPedido(o));
  }
  return salida;
}

/**
 * Los pedidos que se MOVIERON desde `desde` (epoch en segundos).
 *
 * Se busca por fecha de actualización, no de creación, justamente porque lo
 * que importa aquí es el cambio de estado: un pedido de hace una semana que
 * hoy se envió tiene que aparecer hoy, o su salida nunca se registraría.
 */
export interface DiagnosticoPedidos {
  /** Lo que TikTok dice que hay en la ventana, aunque no lo traiga todo. */
  totalCount: number | null;
  paginas: number;
  /** Llaves de la primera respuesta: para ver de un vistazo si cambió la forma. */
  llaves: string[];
}

export async function pedidosActualizados(
  c: Cliente,
  desde: number,
  hasta: number,
  tope = 40,
  diag?: DiagnosticoPedidos,
): Promise<PedidoTikTok[]> {
  const salida: PedidoTikTok[] = [];
  let token: string | undefined;

  for (let pagina = 0; pagina < tope; pagina++) {
    const d = await c.llamar<any>("POST", "/order/202309/orders/search", {
      params: {
        page_size: 50,
        page_token: token,
        sort_field: "update_time",
        sort_order: "ASC",
      },
      cuerpo: { update_time_ge: desde, update_time_lt: hasta },
    });
    if (!d) break;

    if (diag) {
      diag.paginas++;
      if (pagina === 0) {
        diag.llaves = Object.keys(d);
        diag.totalCount = d.total_count != null ? Number(d.total_count) : null;
      }
    }

    for (const o of d.orders ?? []) salida.push(normalizarPedido(o));

    token = d.next_page_token || undefined;
    if (!token) break;
  }

  return salida;
}

// ---------------------------------------------------------------------------
// Escribir la disponibilidad. Es el punto del sistema.
// ---------------------------------------------------------------------------

export interface StockAEscribir {
  productId: string;
  skuId: string;
  cantidad: number;
}

export interface ResultadoPublicacion {
  publicados: number;
  fallidos: { skuId: string; error: string }[];
}

/**
 * Escribe el disponible en TikTok.
 *
 * El API es POR PRODUCTO y acepta varios SKUs del mismo producto en una
 * llamada, así que se agrupan: un modelo con doce tallas se publica de una
 * vez en lugar de doce. Un producto que falle no detiene a los demás — se
 * anota y la siguiente corrida lo vuelve a intentar, porque el disponible se
 * calcula del kardex cada vez y no se pierde nada.
 */
export async function publicarStock(
  c: Cliente,
  warehouseId: string,
  cambios: StockAEscribir[],
): Promise<ResultadoPublicacion> {
  const porProducto = new Map<string, StockAEscribir[]>();
  for (const s of cambios) {
    const lista = porProducto.get(s.productId);
    if (lista) lista.push(s);
    else porProducto.set(s.productId, [s]);
  }

  let publicados = 0;
  const fallidos: { skuId: string; error: string }[] = [];

  for (const [productId, skus] of porProducto) {
    if (c.msRestantes() < 10_000) break;
    try {
      await c.llamar(
        "POST",
        `/product/202309/products/${productId}/inventory/update`,
        {
          cuerpo: {
            skus: skus.map((s) => ({
              id: s.skuId,
              inventory: [{ warehouse_id: warehouseId, quantity: s.cantidad }],
            })),
          },
        },
      );
      publicados += skus.length;
    } catch (err) {
      const mensaje = (err as Error).message;
      for (const s of skus) fallidos.push({ skuId: s.skuId, error: mensaje });
    }
  }

  return { publicados, fallidos };
}

// ---------------------------------------------------------------------------
// Envío desde el ERP. TikTok envía por PAQUETE.
// ---------------------------------------------------------------------------

export interface OpcionesEnvio {
  /** PICKUP: pasa el repartidor. DROP_OFF: se lleva a la paquetería. */
  handover: "PICKUP" | "DROP_OFF";
  /** Con PICKUP: el horario elegido; sin él TikTok lo trata como drop-off. */
  horario?: HorarioRecoleccion | null;
  /** Solo cuando la paquetería es propia (shipping_type SELLER). */
  guia?: string | null;
  proveedorId?: string | null;
}

/**
 * Los paquetes de un pedido. Con guía de TikTok el paquete ya existe; con
 * paquetería propia a veces hay que crearlo primero.
 */
export async function paquetesDePedido(
  c: Cliente,
  orderId: string,
): Promise<PaqueteTikTok[]> {
  const [p] = await pedidosPorId(c, [orderId]);
  if (p?.paquetes.length) return p.paquetes;

  const d = await c.llamar<any>("POST", "/fulfillment/202309/packages", {
    cuerpo: { order_id: orderId },
  });
  const id = d?.package_id ?? d?.id;
  return id ? [{ id: String(id), estado: null }] : [];
}

/**
 * Confirma el envío de un paquete. Con guía de TikTok basta decir cómo se
 * entrega; con paquetería propia hay que darle guía y proveedor.
 */
export async function enviarPaquete(
  c: Cliente,
  packageId: string,
  opciones: OpcionesEnvio,
): Promise<void> {
  const cuerpo: Record<string, unknown> = {
    handover_method: opciones.handover,
  };
  if (opciones.handover === "PICKUP" && opciones.horario) {
    cuerpo.pickup_slot = {
      start_time: opciones.horario.inicio,
      end_time: opciones.horario.fin,
    };
  }
  if (opciones.guia && opciones.proveedorId) {
    cuerpo.self_shipment = {
      tracking_number: opciones.guia,
      shipping_provider_id: opciones.proveedorId,
    };
  }
  await c.llamar("POST", `/fulfillment/202309/packages/${packageId}/ship`, {
    cuerpo,
  });
}

/** La guía en PDF del paquete (la que se pega en la caja). */
export async function etiquetaDePaquete(
  c: Cliente,
  packageId: string,
): Promise<string | null> {
  const d = await c.llamar<any>(
    "GET",
    `/fulfillment/202309/packages/${packageId}/shipping_documents`,
    { params: { document_type: "SHIPPING_LABEL", document_size: "A6" } },
  );
  // Que el motivo se vea: null = TikTok no contestó (límite de llamadas o
  // sin tiempo); sin doc_url = contestó otra cosa (guía aún no generada).
  if (!d)
    throw new Error(
      "TikTok no contestó la guía (límite de llamadas); se reintenta al volver a pedir el PDF",
    );
  if (!d.doc_url)
    throw new Error(
      `TikTok contestó sin guía (${Object.keys(d).join(", ") || "vacío"}); puede que aún no la genere`,
    );
  return String(d.doc_url);
}

export interface ProveedorEnvio {
  id: string;
  nombre: string;
}

/** Las paqueterías que TikTok acepta para envío propio (Estafeta, DHL…). */
export async function proveedoresDeEnvio(
  c: Cliente,
): Promise<ProveedorEnvio[]> {
  const d = await c.llamar<any>("GET", "/logistics/202309/shipping_providers", {
    params: { delivery_option_id: undefined },
  });
  return (d?.shipping_providers ?? []).map((p: any) => ({
    id: String(p.id),
    nombre: String(p.name ?? p.id),
  }));
}

/** Qué renglones del pedido van en un paquete (para pedidos de varios paquetes). */
export async function renglonesDelPaquete(
  c: Cliente,
  packageId: string,
): Promise<string[]> {
  const d = await c.llamar<any>(
    "GET",
    `/fulfillment/202309/packages/${packageId}`,
  );
  const ids = d?.order_line_item_ids ?? d?.line_item_ids ?? [];
  return (ids as unknown[]).map(String);
}

export interface HorarioRecoleccion {
  inicio: number;
  fin: number;
}

export interface OpcionesDeEntrega {
  /** null = TikTok no lo dijo */
  puedeRecoleccion: boolean | null;
  puedeDropOff: boolean | null;
  horarios: HorarioRecoleccion[];
  /** las llaves de la respuesta, para saber qué contestó cuando algo no cuadre */
  llaves: string[];
}

/**
 * Cómo se puede entregar un paquete y en qué horarios pasa la paquetería.
 * TikTok exige el horario para RECOLECCIÓN: mandar PICKUP sin horario lo
 * acepta pero lo trata como entrega en paquetería, y la guía sale como
 * drop-off. Y si `puedeRecoleccion` es false, la tienda o la paquetería no
 * tienen recolección habilitada y no hay horario que valga.
 */
export async function opcionesDeEntrega(
  c: Cliente,
  packageId: string,
): Promise<OpcionesDeEntrega> {
  const d = await c.llamar<any>(
    "GET",
    `/fulfillment/202309/packages/${packageId}/handover_time_slots`,
  );
  const listas: any[] = [
    ...(d?.pickup_time_slots ?? []),
    ...(d?.time_slots ?? []),
    ...(d?.slots ?? []),
  ];
  const horarios = listas
    .filter((s) => s && (s.avaliable ?? s.available ?? true) !== false)
    .map((s) => ({ inicio: Number(s.start_time), fin: Number(s.end_time) }))
    .filter((s) => Number.isFinite(s.inicio) && Number.isFinite(s.fin));
  // Cuando la recolección no está disponible, TikTok NO manda can_pickup en
  // false: simplemente contesta { can_drop_off: true } y nada más. Se leyó
  // así en producción (paquete J&T MX, Naucalpan). Así que "no viene" con
  // drop-off presente = no hay recolección.
  const canPickup = typeof d?.can_pickup === "boolean" ? d.can_pickup : null;
  const canDropOff =
    typeof d?.can_drop_off === "boolean" ? d.can_drop_off : null;
  return {
    puedeRecoleccion:
      canPickup ?? (canDropOff === true && !horarios.length ? false : null),
    puedeDropOff: canDropOff,
    horarios,
    llaves: d ? Object.keys(d) : [],
  };
}

/** Solo los horarios (compatibilidad). */
export async function horariosDeRecoleccion(
  c: Cliente,
  packageId: string,
): Promise<HorarioRecoleccion[]> {
  return (await opcionesDeEntrega(c, packageId)).horarios;
}

// ---------------------------------------------------------------------------
// Cancelar renglones de un pedido (defensa del corte)
// ---------------------------------------------------------------------------

/**
 * Los motivos con los que el VENDEDOR cancela un pedido sin enviar. TikTok
 * NO tiene un endpoint que los liste para el vendedor (el `reject_reasons`
 * de 202309 es para RECHAZAR una solicitud del comprador): son claves fijas
 * de su documentación «Cancel reasons». Hasta el 18-sep-2026 el corte le
 * pedía la lista a `/order/202309/orders/cancellation_reasons`, que no
 * existe, y el error se tragaba: la defensa nunca canceló nada y 16 pedidos
 * se quedaron fuera de cuatro cortes seguidos. La PRIMERA clave es la que
 * TikTok MÉXICO acepta de verdad: `seller_cancel_reason_out_of_stock`
 * («Sin existencias»), leída el 21-sep-2026 de las cancelaciones que el
 * dueño hizo a mano en el Seller Center (rol SELLER, 4 veces); las de la
 * documentación quedan de respaldo porque la calculadora contestó
 * «reverse reason is unknown» a las dos. Se prueban en orden y el corte
 * se queda con la que TikTok acepte.
 */
export const MOTIVOS_SIN_STOCK = [
  "seller_cancel_reason_out_of_stock",
  "ecom_order_to_ship_canceled_reason_out_of_stock",
  "seller_out_of_stock",
];

/**
 * Los motivos con los que TikTok deja cancelar ESTE pedido al vendedor. El
 * 18-sep-2026 TikTok contestó a la clave de su documentación: «cancel_reason
 * must exactly match an available_reason_names value returned by Get
 * Aftersale Eligibility for this order». Así que se le pregunta por pedido
 * (`GET /return_refund/202309/orders/{id}/aftersale_eligibility`, como
 * vendedor) y se junta todo `available_reason_names` que traiga, a la
 * profundidad que sea: la forma exacta de la respuesta no está en ningún
 * SDK público, por eso el crudo se guarda en la bitácora la primera vez.
 */
export interface MotivosDeCancelacion {
  motivos: string[];
  crudo: unknown;
}

/**
 * Versiones del API que se prueban, en orden. La 202309 contestó el
 * 18-sep-2026 la elegibilidad SIN `available_reason_names` (solo
 * eligible/request_type por renglón), aunque el error de la cancelación
 * diga que ahí vienen: las versiones nuevas del mismo endpoint sí lo
 * traen. Se prueban hasta que alguna dé motivos; el crudo de cada intento
 * se guarda en la bitácora.
 */
export const VERSIONES_ELEGIBILIDAD = [
  "202309",
  "202310",
  "202312",
  "202402",
  "202403",
  "202404",
  "202405",
  "202406",
  "202407",
  "202409",
  "202410",
  "202502",
  "202503",
  "202505",
  "202506",
  "202507",
  "202510",
];

/**
 * Cada intento de preguntar los motivos: la 202309 se prueba con la
 * consulta de siempre y luego pidiendo explícitamente el tipo CANCEL (el
 * 21-sep-2026 seguía contestando sin `available_reason_names`), y después
 * cada versión de la lista. Una versión que no existe contesta 36009004 en
 * el acto, así que probar de más no cuesta.
 */
export function intentosDeElegibilidad(): {
  version: string;
  params: Record<string, string>;
}[] {
  const base = { initiate_aftersale_user: "SELLER" };
  return [
    { version: "202309", params: base },
    { version: "202309", params: { ...base, request_type: "CANCEL" } },
    ...VERSIONES_ELEGIBILIDAD.filter((v) => v !== "202309").map((version) => ({
      version,
      params: base,
    })),
  ];
}

export async function motivosDeCancelacion(
  c: Cliente,
  orderId: string,
): Promise<MotivosDeCancelacion> {
  const intentos: {
    version: string;
    params?: Record<string, string>;
    crudo: unknown;
  }[] = [];
  for (const intento of intentosDeElegibilidad()) {
    let d: unknown;
    try {
      d = await c.llamar<any>(
        "GET",
        `/return_refund/${intento.version}/orders/${orderId}/aftersale_eligibility`,
        {
          params: intento.params,
        },
      );
    } catch (err) {
      d = { error: (err as Error).message };
    }
    intentos.push({
      version: intento.version,
      params: intento.params,
      crudo: d,
    });
    const motivos = nombresDeMotivo(d);
    if (motivos.length) return { motivos, crudo: intentos };
  }
  return { motivos: [], crudo: intentos };
}

/** Todos los nombres de motivo de la respuesta, sin repetir y en su orden. */
export function nombresDeMotivo(json: unknown): string[] {
  const vistos = new Set<string>();
  const salida: string[] = [];
  const agregar = (v: unknown) => {
    const t = String(v ?? "").trim();
    if (t && !vistos.has(t)) {
      vistos.add(t);
      salida.push(t);
    }
  };
  const recorrer = (nodo: unknown, profundidad: number) => {
    if (profundidad > 8 || nodo == null || typeof nodo !== "object") return;
    if (Array.isArray(nodo)) {
      for (const x of nodo) recorrer(x, profundidad + 1);
      return;
    }
    for (const [k, v] of Object.entries(nodo as Record<string, unknown>)) {
      if (/^available_reason_names?$/.test(k) && Array.isArray(v)) {
        for (const x of v) {
          if (typeof x === "string") agregar(x);
          else if (x && typeof x === "object")
            agregar(
              (x as any).name ?? (x as any).reason_name ?? (x as any).key,
            );
        }
      } else if (/^available_reasons$/.test(k) && Array.isArray(v)) {
        for (const x of v)
          agregar(
            typeof x === "string"
              ? x
              : ((x as any)?.name ??
                  (x as any)?.reason_name ??
                  (x as any)?.key),
          );
      } else {
        recorrer(v, profundidad + 1);
      }
    }
  };
  recorrer(json, 0);
  return salida;
}

/** El motivo de «sin stock» entre los que TikTok ofrece; si no lo nombra así, el primero. */
/** Un motivo de cancelación que TikTok ya usó en esta tienda, con quién lo usó. */
export interface MotivoUsado {
  motivo: string;
  texto: string | null;
  /** SELLER, BUYER, SYSTEM… tal como lo dice TikTok */
  rol: string | null;
  veces: number;
}

/**
 * Los motivos de cancelación que TikTok YA ACEPTÓ en esta tienda, sacados
 * de las cancelaciones existentes (`/cancellations/search`, que trae
 * `cancel_reason` y `role` por cancelación). Es la única lista fiable para
 * el mercado: el 21-sep-2026 la elegibilidad no traía nombres, ninguna
 * versión nueva del endpoint existía y la calculadora contestó «reverse
 * reason is unknown» a las claves de la documentación. Lo que el dueño
 * canceló a mano en el Seller Center como vendedor viene aquí con el
 * nombre exacto que TikTok usa en México.
 */
export async function motivosUsadosEnCancelaciones(
  c: Cliente,
  opciones: { dias?: number; paginas?: number } = {},
): Promise<MotivoUsado[]> {
  const dias = opciones.dias ?? 90;
  const tope = opciones.paginas ?? 6;
  const ahora = Math.floor(Date.now() / 1000);
  const vistos = new Map<string, MotivoUsado>();
  let token: string | undefined;
  for (let pagina = 0; pagina < tope; pagina++) {
    const d = await c.llamar<any>(
      "POST",
      "/return_refund/202309/cancellations/search",
      {
        params: {
          page_size: 50,
          page_token: token,
          sort_field: "create_time",
          sort_order: "DESC",
        },
        cuerpo: {
          cancel_types: ["CANCEL"],
          create_time_ge: ahora - dias * 86_400,
          create_time_lt: ahora,
          locale: "es-MX",
        },
      },
    );
    for (const x of d?.cancellations ?? []) {
      const motivo = String(x?.cancel_reason ?? "").trim();
      if (!motivo) continue;
      const rol = x?.role ? String(x.role).trim().toUpperCase() : null;
      const clave = `${rol ?? ""}|${motivo}`;
      const previo = vistos.get(clave);
      if (previo) previo.veces++;
      else
        vistos.set(clave, {
          motivo,
          texto: x?.cancel_reason_text ? String(x.cancel_reason_text) : null,
          rol,
          veces: 1,
        });
    }
    token = d?.next_page_token || undefined;
    if (!token) break;
  }
  return [...vistos.values()].sort(
    (a, b) => b.veces - a.veces || a.motivo.localeCompare(b.motivo),
  );
}

/** Los motivos que el VENDEDOR ya usó, los que hablan de stock primero. */
export function motivosDeVendedor(usados: MotivoUsado[]): string[] {
  const propios = usados.filter((u) => u.rol === "SELLER").map((u) => u.motivo);
  const stock = propios.filter((m) => /stock|inventor|agot/i.test(m));
  return [...new Set([...stock, ...propios])];
}

export function motivoSinStock(motivos: string[]): string | null {
  return (
    motivos.find((m) => /stock|inventor|agot/i.test(m)) ?? motivos[0] ?? null
  );
}

/**
 * ¿TikTok rechazó la cancelación PARCIAL? El 18-sep-2026 TikTok MX contestó
 * 11050001 «Cannot partially cancel this order… otherwise request a
 * full-order cancellation»: un pedido grande con un renglón sin stock no se
 * arregla solo; hay que avisarle a quien despacha.
 */
export function esErrorDeParcial(err: unknown): boolean {
  const codigo = (err as { codigo?: unknown })?.codigo;
  const m = (err as Error)?.message ?? String(err ?? "");
  return codigo === 11050001 || /11050001|partial(ly)? cancel/i.test(m);
}

/** ¿TikTok rechazó la cancelación por el MOTIVO (clave inválida o que no cuadra con el estado)? */
export function esErrorDeMotivo(err: unknown): boolean {
  const codigo = (err as { codigo?: unknown })?.codigo;
  const m = (err as Error)?.message ?? "";
  return codigo === 25001021 || /reason/i.test(m);
}

export interface Cancelacion {
  cancelId: string | null;
  /** el `cancel_status` de TikTok; null si no lo dijo */
  estado: string | null;
  /** la clave de motivo que TikTok aceptó */
  motivo: string;
  /** true si la cancelación ya surtió efecto; false si quedó PENDIENTE (del comprador) */
  aceptada: boolean;
}

/** Una cancelación sin estado se da por hecha; una PENDING no: el par sigue vendido. */
export function cancelacionAceptada(estado: string | null): boolean {
  if (!estado) return true;
  return !/PENDING/i.test(estado);
}

/**
 * Cancela renglones de un pedido (`POST /return_refund/202309/cancellations`,
 * la ruta del vendedor en 202309): con `skus` es cancelación PARCIAL (solo
 * esos SKUs, esas cantidades) y lo demás sigue vivo para confirmarse; sin
 * `skus`, se cancela el pedido completo. Los `motivos` se prueban en orden
 * y solo se pasa al siguiente si TikTok rechaza EL MOTIVO; cualquier otro
 * error (ya enviado, plazo vencido…) se lanza tal cual: quien llama
 * decide, y en el corte la decisión es NO confirmar ese pedido.
 */
export async function cancelarRenglones(
  c: Cliente,
  orderId: string,
  motivos: string[],
  skus?: { skuId: string; cantidad: number }[],
): Promise<Cancelacion> {
  // Lo que TikTok contestó a CADA motivo: si ninguno entra, el error los
  // trae todos. El 18-sep-2026 solo se veía el último y se perdió qué dijo
  // TikTok de la clave de su documentación.
  const intentos: string[] = [];
  for (const motivo of motivos) {
    const cuerpo: Record<string, unknown> = {
      order_id: orderId,
      cancel_reason: motivo,
    };
    if (skus?.length)
      cuerpo.skus = skus.map((s) => ({
        sku_id: s.skuId,
        quantity: s.cantidad,
      }));
    try {
      const d = await c.llamar<any>(
        "POST",
        "/return_refund/202309/cancellations",
        { cuerpo },
      );
      if (!d)
        throw new Error("TikTok no contestó la cancelación (sin tiempo).");
      const estado = d?.cancel_status != null ? String(d.cancel_status) : null;
      return {
        cancelId: d?.cancel_id != null ? String(d.cancel_id) : null,
        estado,
        motivo,
        aceptada: cancelacionAceptada(estado),
      };
    } catch (err) {
      if (!esErrorDeMotivo(err)) throw err;
      intentos.push(`«${motivo}» → ${resumenDeError((err as Error).message)}`);
    }
  }
  throw new Error(
    intentos.length
      ? `TikTok no aceptó ningún motivo: ${intentos.join(" | ")}`
      : "Sin motivo de cancelación.",
  );
}

/** El mensaje de TikTok sin el prefijo de ruta, recortado: cabe en la constancia. */
function resumenDeError(m: string): string {
  // Sin recortar la pista de TikTok: el 21-sep-2026 el mensaje que decía
  // qué consultar quedó cortado en «Query Get A».
  return m.replace(/^TikTok Shop (\d+) en \S+: /, "$1 ").slice(0, 600);
}

// ---------------------------------------------------------------------------
// Finanzas: lo que TikTok liquida por un pedido
// ---------------------------------------------------------------------------

export interface LiquidacionTikTok {
  /** lo que entra a la cuenta por el pedido: ingreso − comisiones − envío */
  neto: number;
  ingreso: number | null;
  comisiones: number | null;
  envio: number | null;
  moneda: string | null;
  statementId: string | null;
  crudo: unknown;
}

function numero(x: unknown): number | null {
  if (x == null || x === "") return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

/**
 * Saca el neto de la respuesta de finanzas sin casarse con una forma exacta:
 * si el nivel de arriba trae `settlement_amount` se usa; si no, se suman las
 * transacciones. Se guarda el crudo para poder afinarlo después.
 */
export function interpretarLiquidacion(d: any): LiquidacionTikTok | null {
  if (!d || typeof d !== "object") return null;
  const arriba = numero(d.settlement_amount);
  const lista: any[] = Array.isArray(d.transactions)
    ? d.transactions
    : Array.isArray(d.statement_transactions)
      ? d.statement_transactions
      : [];
  const suma = (campo: string): number | null => {
    let hay = false;
    let total = 0;
    for (const t of lista) {
      const n = numero(t?.[campo]);
      if (n == null) continue;
      hay = true;
      total += n;
    }
    return hay ? total : null;
  };
  const neto = arriba ?? suma("settlement_amount");
  if (neto == null) return null;
  return {
    neto,
    ingreso: numero(d.revenue_amount) ?? suma("revenue_amount"),
    comisiones: numero(d.fee_amount) ?? suma("fee_amount"),
    envio: numero(d.shipping_cost_amount) ?? suma("shipping_cost_amount"),
    moneda: d.currency ?? lista[0]?.currency ?? null,
    statementId: d.statement_id ?? lista[0]?.statement_id ?? null,
    crudo: d,
  };
}

/**
 * La liquidación de un pedido (forma vieja, solo lo YA liquidado). null =
 * TikTok todavía no lo liquida (no está en ningún estado de cuenta) o no
 * contestó nada usable.
 */
export async function liquidacionDePedido(
  c: Cliente,
  orderId: string,
): Promise<{ liquidacion: LiquidacionTikTok | null; crudo: unknown }> {
  const d = await c.llamar<any>(
    "GET",
    `/finance/202309/orders/${encodeURIComponent(orderId)}/statement_transactions`,
  );
  return { liquidacion: interpretarLiquidacion(d), crudo: d ?? null };
}

/** Versión del endpoint de transacciones por pedido que trae también las NO liquidadas. */
export const VERSION_TRANSACCIONES = "202501";
/** La versión vieja, que solo trae lo ya liquidado; respaldo si la nueva no existe para la tienda. */
export const VERSION_TRANSACCIONES_VIEJA = "202309";

/**
 * Las transacciones de finanzas de un pedido, liquidadas o no: lo que
 * TikTok dice que va a pagar por él (`interpretarTransacciones`). Va por
 * la 202501; si TikTok contesta que esa versión no existe (36009004) o
 * 404, cae a la 202309 y lo declara en `version`. El crudo viaja siempre.
 */
export async function transaccionesDePedido(
  c: Cliente,
  orderId: string,
): Promise<{
  transacciones: TransaccionesPedido | null;
  crudo: unknown;
  version: string;
}> {
  const ruta = (v: string) =>
    `/finance/${v}/orders/${encodeURIComponent(orderId)}/statement_transactions`;
  try {
    const d = await c.llamar<any>("GET", ruta(VERSION_TRANSACCIONES));
    return {
      transacciones: interpretarTransacciones(d),
      crudo: d ?? null,
      version: VERSION_TRANSACCIONES,
    };
  } catch (err) {
    const e = err as ErrorTikTok;
    if (
      !(e instanceof ErrorTikTok) ||
      !(e.codigo === 36009004 || e.codigo === 404)
    )
      throw err;
    const d = await c.llamar<any>("GET", ruta(VERSION_TRANSACCIONES_VIEJA));
    return {
      transacciones: interpretarTransacciones(d),
      crudo: d ?? null,
      version: VERSION_TRANSACCIONES_VIEJA,
    };
  }
}

/**
 * La ruta del endpoint «Get Unsettled Transactions» de finanzas, sacada
 * del SDK generado de TikTok (la documentación no se alcanza desde el
 * entorno de Claude; el 28-sep-2026 las cinco rutas adivinadas contestaron
 * 36009009 «Invalid path»): `GET /finance/202507/orders/unsettled`, con
 * `sort_field` obligatorio (solo `order_create_time`), `page_size` 1–100,
 * `page_token` y la ventana opcional `search_time_ge`/`search_time_lt`
 * (Unix). Contesta `transactions[]` con `order_id` (o `adjustment_order_id`
 * en un ajuste), `type`, `status`, `unsettled_reason` y los montos con
 * prefijo `est_` (lo que TikTok estima hasta que liquida; solo lo creado
 * desde el 1-ene-2025; lo ya liquidado desaparece de aquí). Se deja una
 * versión más nueva de respaldo por si TikTok retira la 202507; la que
 * exista se recuerda; 36009004/36009009/404 son «esta no es».
 */
export const RUTAS_SIN_LIQUIDAR = [
  "/finance/202507/orders/unsettled",
  "/finance/202509/orders/unsettled",
];
let rutaSinLiquidarQueExiste: string | null = null;

export interface PaginaSinLiquidar {
  /** renglones de transacciones (cada uno con su order_id y settlement_amount) */
  renglones: any[];
  siguiente: string | undefined;
  crudo: unknown;
  ruta: string | null;
  /** qué contestó cada ruta que NO sirvió (para la bitácora) */
  intentos: {
    ruta: string;
    params: string;
    codigo: number | null;
    error: string;
  }[];
}

/**
 * Una página de las transacciones NO liquidadas de toda la tienda: lo que
 * TikTok dice que va a pagar por los pedidos pagados (desde antes de que
 * salgan: `unsettled_reason` WAITING_FOR_PACKAGE_DELIVERY) que todavía no
 * entran a un estado de cuenta (25-sep-2026: por pedido,
 * `…/orders/{id}/statement_transactions` contesta vacío hasta que liquida,
 * así que la única forma de ver el «por liquidar» es esta lista). Primero
 * con ventana de tiempo; si la ruta existe pero rechaza esos parámetros,
 * se vuelve a pedir sin la ventana.
 */
export async function transaccionesSinLiquidar(
  c: Cliente,
  opciones: {
    pageToken?: string;
    pageSize?: number;
    desde?: number;
    hasta?: number;
  } = {},
): Promise<PaginaSinLiquidar> {
  const intentos: PaginaSinLiquidar["intentos"] = [];
  const pageSize = opciones.pageSize ?? 100;
  const juegos: Record<string, string | number | undefined>[] = [
    {
      page_size: pageSize,
      page_token: opciones.pageToken,
      search_time_ge: opciones.desde,
      search_time_lt: opciones.hasta,
      sort_field: "order_create_time",
      sort_order: "DESC",
    },
    // `sort_field` es obligatorio; la ventana de tiempo no.
    {
      page_size: pageSize,
      page_token: opciones.pageToken,
      sort_field: "order_create_time",
      sort_order: "DESC",
    },
  ];
  const rutas = rutaSinLiquidarQueExiste
    ? [rutaSinLiquidarQueExiste]
    : RUTAS_SIN_LIQUIDAR;
  for (const ruta of rutas) {
    for (const params of juegos) {
      try {
        const d = await c.llamar<any>("GET", ruta, { params });
        rutaSinLiquidarQueExiste = ruta;
        return {
          renglones: listaDeTransacciones(d),
          siguiente: d?.next_page_token || undefined,
          crudo: d ?? null,
          ruta,
          intentos,
        };
      } catch (err) {
        const e = err as ErrorTikTok;
        const codigo = e instanceof ErrorTikTok ? e.codigo : null;
        intentos.push({
          ruta,
          params: Object.keys(params)
            .filter((k) => params[k] !== undefined)
            .join(","),
          codigo,
          error: (err as Error).message.slice(0, 300),
        });
        // La ruta no existe: no tiene caso probarle otros parámetros.
        if (codigo === 36009004 || codigo === 36009009 || codigo === 404) break;
      }
    }
  }
  return {
    renglones: [],
    siguiente: undefined,
    crudo: null,
    ruta: null,
    intentos,
  };
}

// ---------------------------------------------------------------------------
// Afiliados: qué creador trajo cada pedido
// ---------------------------------------------------------------------------

export interface PaginaAfiliados {
  /** lo que contestó TikTok, tal cual (la forma la interpreta `tiktok/afiliados.ts`) */
  crudo: any;
  siguiente?: string;
}

/**
 * Pedidos de afiliados creados en la ventana [desde, hasta) (segundos
 * epoch), 100 por página. `POST /affiliate_seller/202410/orders/search`
 * (la ruta y la forma salieron del SDK generado de TikTok en npm; el SDK
 * marca `program_id` en el cuerpo pero no tenemos programa: se manda solo
 * la ventana y, si TikTok lo exige, el error queda en la bitácora). null
 * si se acabó el tiempo de la función.
 */
export async function pedidosDeAfiliados(
  c: Cliente,
  opciones: { desde: number; hasta: number; pageToken?: string; pageSize?: number },
): Promise<PaginaAfiliados | null> {
  const d = await c.llamar<any>("POST", "/affiliate_seller/202410/orders/search", {
    params: { page_size: opciones.pageSize ?? 100, page_token: opciones.pageToken },
    cuerpo: { create_time_ge: opciones.desde, create_time_lt: opciones.hasta },
  });
  if (!d) return null;
  return { crudo: d, siguiente: d?.next_page_token || undefined };
}

// ---------------------------------------------------------------------------
// Estados de cuenta: lo que TikTok cobra o abona fuera de los pedidos
// ---------------------------------------------------------------------------

/**
 * Una página de los estados de cuenta de la tienda con fecha en
 * [desde, hasta) (segundos epoch). `GET /finance/202309/statements`, ruta y
 * forma del SDK público de TikTok en npm: `sort_field` obligatorio
 * (`statement_time`), `page_size` hasta 100, `page_token`; contesta
 * `statements[]` con `id`, `statement_time`, `settlement_amount`,
 * `revenue_amount`, `fee_amount`, `shipping_cost_amount`,
 * `adjustment_amount` y `payment_status` (ver `tiktok/estados-cuenta.ts`).
 * null si se acabó el tiempo de la función.
 */
export async function estadosDeCuenta(
  c: Cliente,
  opciones: { desde: number; hasta: number; pageToken?: string },
): Promise<{ crudo: any; siguiente?: string } | null> {
  const d = await c.llamar<any>("GET", "/finance/202309/statements", {
    params: {
      statement_time_ge: opciones.desde,
      statement_time_lt: opciones.hasta,
      page_size: 100,
      page_token: opciones.pageToken,
      sort_field: "statement_time",
      sort_order: "ASC",
    },
  });
  if (d == null) return null;
  return { crudo: d, siguiente: d?.next_page_token || undefined };
}

/**
 * La primera página de transacciones de UN estado de cuenta
 * (`GET /finance/202501/statements/{id}/statement_transactions`). Solo se
 * pide para dejar el crudo en la bitácora y saber qué TIPOS de ajuste trae
 * (la forma no está documentada en el SDK); el dinero sale del total del
 * estado.
 */
export async function transaccionesDeEstado(c: Cliente, estadoId: string): Promise<any> {
  return c.llamar<any>("GET", `/finance/202501/statements/${encodeURIComponent(estadoId)}/statement_transactions`, {
    params: { page_size: 100, sort_field: "order_create_time", sort_order: "DESC" },
  });
}

// ---------------------------------------------------------------------------
// Devoluciones (`/return_refund/202309/returns`)
// ---------------------------------------------------------------------------

/**
 * Las devoluciones de la tienda creadas en una ventana, crudas (snake_case,
 * `return_orders[]` de `/returns/search`), página por página hasta `paginas`.
 * `completo` dice si se llegó al final de la lista o se cortó por páginas o
 * por tiempo. La ruta y la forma salen del SDK de TikTok en npm, como las
 * demás de `return_refund`.
 */
export async function buscarDevoluciones(
  c: Cliente,
  opciones: { desdeMs: number; hastaMs?: number; estados?: string[]; paginas?: number },
): Promise<{ devoluciones: any[]; completo: boolean; paginas: number }> {
  const tope = opciones.paginas ?? 40;
  const devoluciones: any[] = [];
  let token: string | undefined;
  let paginas = 0;
  for (; paginas < tope; paginas++) {
    const cuerpo: Record<string, unknown> = {
      create_time_ge: Math.floor(opciones.desdeMs / 1000),
      create_time_lt: Math.floor((opciones.hastaMs ?? Date.now()) / 1000),
      locale: "es-MX",
    };
    if (opciones.estados?.length) cuerpo.return_status = opciones.estados;
    const d = await c.llamar<any>("POST", "/return_refund/202309/returns/search", {
      params: { page_size: 50, page_token: token, sort_field: "create_time", sort_order: "DESC" },
      cuerpo,
    });
    if (!d) return { devoluciones, completo: false, paginas };
    for (const x of d?.return_orders ?? []) devoluciones.push(x);
    token = d?.next_page_token || undefined;
    if (!token) return { devoluciones, completo: true, paginas: paginas + 1 };
  }
  return { devoluciones, completo: false, paginas };
}

/**
 * Le dice a TikTok que el paquete devuelto ya llegó
 * (`decision: APPROVE_RECEIVED_PACKAGE`): con eso TikTok le reembolsa al
 * cliente. Contesta el crudo para guardarlo como constancia.
 */
export async function confirmarPaqueteDevuelto(c: Cliente, returnId: string): Promise<any> {
  const d = await c.llamar<any>("POST", `/return_refund/202309/returns/${encodeURIComponent(returnId)}/approve`, {
    cuerpo: { decision: "APPROVE_RECEIVED_PACKAGE" },
  });
  if (d === null) throw new Error("TikTok no contestó la confirmación (sin tiempo).");
  return d ?? {};
}

// ---------------------------------------------------------------------------
// Promociones: ofertas relámpago desde el panel (dueño, 15-oct-2026)
// ---------------------------------------------------------------------------

/** Crea una actividad de promoción; el cuerpo lo arma `tiktok/promociones.ts`. Contesta `activity_id` y estado. */
export async function crearActividad(c: Cliente, cuerpo: Record<string, unknown>): Promise<any> {
  const d = await c.llamar<any>("POST", "/promotion/202309/activities", { cuerpo });
  if (d === null) throw new Error("TikTok no contestó la creación de la oferta (sin tiempo).");
  if (!d?.activity_id) throw new ErrorTikTok(0, "/promotion/202309/activities", `sin activity_id en la respuesta: ${JSON.stringify(d).slice(0, 200)}`);
  return d;
}

/**
 * Cambia título, inicio o fin de una actividad que ya existe (UpdateActivity:
 * «Change the title and the beginning and end time of the existing product
 * discount or flash sale promotion activity»). Solo viaja lo que se manda.
 */
export async function actualizarActividad(c: Cliente, activityId: string, cambios: { title?: string; beginTime?: number; endTime?: number }): Promise<any> {
  const cuerpo: Record<string, unknown> = { activity_id: activityId };
  if (cambios.title) cuerpo.title = cambios.title;
  if (cambios.beginTime) cuerpo.begin_time = cambios.beginTime;
  if (cambios.endTime) cuerpo.end_time = cambios.endTime;
  const d = await c.llamar<any>("PUT", `/promotion/202309/activities/${encodeURIComponent(activityId)}`, { cuerpo });
  if (d === null) throw new Error("TikTok no contestó el cambio de fechas de la oferta (sin tiempo).");
  return d ?? {};
}

/** Mete (o edita) productos y variantes en una actividad: hasta 300 variantes por llamada. */
export async function actualizarProductosDeActividad(c: Cliente, activityId: string, productos: Record<string, unknown>[]): Promise<any> {
  const d = await c.llamar<any>("PUT", `/promotion/202309/activities/${encodeURIComponent(activityId)}/products`, {
    cuerpo: { activity_id: activityId, products: productos },
  });
  if (d === null) throw new Error("TikTok no contestó al meter los productos a la oferta (sin tiempo).");
  return d ?? {};
}

/** Quita productos o variantes de una actividad. */
export async function quitarProductosDeActividad(c: Cliente, activityId: string, ids: { productIds?: string[]; skuIds?: string[] }): Promise<any> {
  const cuerpo: Record<string, unknown> = { activity_id: activityId };
  if (ids.productIds?.length) cuerpo.product_ids = ids.productIds;
  if (ids.skuIds?.length) cuerpo.sku_ids = ids.skuIds;
  // TikTok quita con DELETE sobre la misma ruta de productos, con cuerpo.
  const d = await c.llamar<any>("DELETE", `/promotion/202309/activities/${encodeURIComponent(activityId)}/products`, { cuerpo });
  if (d === null) throw new Error("TikTok no contestó al quitar productos de la oferta (sin tiempo).");
  return d ?? {};
}

/** Desactiva una actividad (ya no se enseña a los compradores). */
export async function desactivarActividad(c: Cliente, activityId: string): Promise<any> {
  const d = await c.llamar<any>("POST", `/promotion/202309/activities/${encodeURIComponent(activityId)}/deactivate`, { cuerpo: {} });
  if (d === null) throw new Error("TikTok no contestó la desactivación (sin tiempo).");
  return d ?? {};
}

/** Una actividad completa, con sus productos y variantes. */
export async function actividad(c: Cliente, activityId: string): Promise<any | null> {
  return c.llamar<any>("GET", `/promotion/202309/activities/${encodeURIComponent(activityId)}`);
}

/**
 * Las actividades de la tienda por estado (una búsqueda por estado: el API
 * filtra por UN estado a la vez). Hasta `paginas` páginas de 100 por estado.
 */
export async function buscarActividades(
  c: Cliente,
  opciones: { estados: string[]; tipo?: string; paginas?: number },
): Promise<{ actividades: any[]; completo: boolean }> {
  const tope = opciones.paginas ?? 3;
  const salida: any[] = [];
  let completo = true;
  for (const estado of opciones.estados) {
    let token: string | undefined;
    for (let pagina = 0; pagina < tope; pagina++) {
      // `page_size` y `page_token` van en el CUERPO, no en la URL (forma del
      // SDK de npm): en la URL TikTok contesta 36009004 «param page_size type
      // invalid. actual type:string, expected type:int32» (15-oct-2026).
      const cuerpo: Record<string, unknown> = { status: estado, page_size: 100 };
      if (token) cuerpo.page_token = token;
      if (opciones.tipo) cuerpo.activity_type = opciones.tipo;
      const d = await c.llamar<any>("POST", "/promotion/202309/activities/search", { cuerpo });
      if (!d) return { actividades: salida, completo: false };
      for (const a of d?.activities ?? []) salida.push(a);
      token = d?.next_page_token || undefined;
      if (!token) break;
      if (pagina === tope - 1) completo = false;
    }
  }
  return { actividades: salida, completo };
}

// ---------------------------------------------------------------------------
// Analítica: por dónde se vendió (LIVE, video, tarjeta de producto…)
// ---------------------------------------------------------------------------

/**
 * Versiones del «Get Shop Performance» de la analítica, de la más nueva a la
 * más vieja (del esquema OpenAPI generado de la documentación de TikTok,
 * nov-2026): la 202609 trae el GMV por fuente —`live_gmv`, `video_gmv`,
 * `product_card_attributed_gmv`, buscador y pestaña Tienda— y cada una
 * partida en vendedor / creadores. Si TikTok contesta que una versión no
 * existe (36009004 / 36009009 / 404) se prueba la siguiente.
 */
export const VERSIONES_RENDIMIENTO = ["202609", "202405"] as const;

/**
 * El rendimiento de la tienda por DÍA entre `desde` (inclusive) y `hasta`
 * (exclusivo), fechas YYYY-MM-DD en la zona de la tienda. Exige el permiso de
 * analítica de la app; sin él TikTok contesta un error de permisos que se
 * guarda en la bitácora tal cual. null si se acabó el tiempo de la función.
 */
export async function rendimientoDeTienda(
  c: Cliente,
  opciones: { desde: string; hasta: string },
): Promise<{ crudo: any; version: string } | null> {
  let ultimo: unknown = null;
  for (const version of VERSIONES_RENDIMIENTO) {
    try {
      const d = await c.llamar<any>("GET", `/analytics/${version}/shop/performance`, {
        params: { start_date_ge: opciones.desde, end_date_lt: opciones.hasta, granularity: "1D", currency: "LOCAL" },
      });
      if (d == null) return null;
      return { crudo: d, version };
    } catch (err) {
      ultimo = err;
      const codigo = err instanceof ErrorTikTok ? err.codigo : null;
      if (codigo === 36009004 || codigo === 36009009 || codigo === 404) continue;
      throw err;
    }
  }
  throw ultimo instanceof Error ? ultimo : new Error("TikTok no reconoció ninguna versión de la analítica de la tienda.");
}

// ---------------------------------------------------------------------------
// Analítica: los LIVE de la tienda (sesiones y lo vendido en cada una)
// ---------------------------------------------------------------------------

/**
 * Una página de las sesiones de LIVE entre `desde` (inclusive) y `hasta`
 * (exclusivo), fechas YYYY-MM-DD en la zona de la tienda, de UN tipo de
 * cuenta (`OFFICIAL_ACCOUNTS`, `MARKETING_ACCOUNTS` o `AFFILIATE_ACCOUNTS`;
 * el parámetro es obligatorio). `GET /analytics/202609/shop_lives/performance`,
 * del esquema OpenAPI generado de la documentación de TikTok (nov-2026).
 * null si se acabó el tiempo de la función.
 */
export async function livesDeTienda(
  c: Cliente,
  opciones: { desde: string; hasta: string; cuentaTipo: string; pageToken?: string },
): Promise<{ crudo: any; siguiente?: string } | null> {
  const d = await c.llamar<any>("GET", "/analytics/202609/shop_lives/performance", {
    params: {
      start_date_ge: opciones.desde,
      end_date_lt: opciones.hasta,
      account_type: opciones.cuentaTipo,
      page_size: 100,
      page_token: opciones.pageToken,
      sort_field: "live_attributed_gmv",
      sort_order: "DESC",
      currency: "LOCAL",
    },
  });
  if (d == null) return null;
  return { crudo: d, siguiente: d?.data?.next_page_token || d?.next_page_token || undefined };
}

/**
 * Lo vendido producto por producto en UN live (`GET /analytics/202512/shop/
 * {live_id}/products_performance`). null si se acabó el tiempo.
 */
export async function productosDeLive(c: Cliente, liveId: string): Promise<any | null> {
  return c.llamar<any>("GET", `/analytics/202512/shop/${encodeURIComponent(liveId)}/products_performance`, {
    params: { sort_field: "gmv", sort_order: "DESC", currency: "LOCAL" },
  });
}
