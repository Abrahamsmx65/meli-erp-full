/**
 * Copia a la base el catálogo de TikTok Shop para la tienda en línea de
 * GETAC (`tienda_productos`, `tienda_variantes`, migración 0101).
 *
 * Regla de arquitectura: la tienda NUNCA le pregunta a TikTok en el clic
 * del comprador; lee lo que este trabajo dejó masticado. Corre en el cron
 * de TikTok con presupuesto de tiempo y desde el botón de la pantalla.
 *
 *  · Producto por producto (`GET /product/202309/products/{id}`, ~1/s):
 *    fotos, descripción, colores y tallas. Lo nunca leído primero, luego
 *    lo más viejo; cada producto se relee a las `HORAS_RELEER`.
 *  · El PRECIO y el amarre se copian en CADA corrida desde `tiktok_skus`
 *    (que el sync de 15 min ya trae): un cambio de precio en TikTok llega a
 *    la página sin esperar la relectura del producto.
 *  · Un producto que TikTok ya no tiene activo sale de la tienda.
 *  · Los INACTIVOS y borradores (no los borrados) también se leen, con
 *    `activo = false`: la tienda no los vende, pero el catálogo para
 *    influencers (`tienda/` → `/influencers`) los enseña con sus fotos para
 *    que elijan (pedido del dueño, 2-oct-2026). Van después de los activos.
 */
import { traerTodo, type DB } from "../datos/repos";
import { producto as productoTikTok } from "../tiktok/api";
import { ESTADO_ACTIVO, elegirFotosPorColor, emparejarAmazon, interpretarProducto, seVende } from "../tienda/catalogo";
import { Cliente as ClienteAmazon, cuentasAmazon } from "../amazon/spapi";
import { fichasCapturadasPorSku } from "../amazon/fotos-publicacion";
import { imagenesDeAsins } from "../amazon/catalogo";
import { esPaginaDeCaptcha, imagenesDeDocumentoAplus, imagenesDeTiendaAmazon } from "../tienda/amazon-store";
import { configPorProducto } from "./productos";
import { leerTiendaAmazon } from "./tienda-banners";
import { clienteDeCuenta } from "./tiktok";
import { PARAMETROS_POR_OMISION, renglonesDePrecio } from "../tiktok/precios";
import { precioTienda } from "../tienda/precio-tienda";
import { fechaMx } from "./ventas-monitor";
import { productosExternos } from "./tiktok-externos";

export const HORAS_RELEER = 12;

/** Estados de TikTok que ni la tienda ni el catálogo de influencers enseñan. */
export const ESTADOS_FUERA_DE_CATALOGO = new Set(["DELETED", ""]);

export interface ResultadoCatalogoTienda {
  conectado: boolean;
  leidos: number;
  fallidos: number;
  pendientes: number;
  activos: number;
  preciosActualizados: number;
  /** productos a los que esta corrida les puso fotos de Amazon */
  fotosAmazon?: number;
  avisos: string[];
}

async function guardar(db: DB, tabla: string, filas: any[], onConflict: string) {
  for (let i = 0; i < filas.length; i += 500) {
    const { error } = await db.from(tabla).upsert(filas.slice(i, i + 500), { onConflict });
    if (error) throw new Error(`${tabla}: ${error.message}`);
  }
}

export async function refrescarCatalogoTienda(
  admin: any,
  accountId: string,
  presupuestoMs = 60_000,
  opciones: { todo?: boolean; sinAmazon?: boolean } = {},
): Promise<ResultadoCatalogoTienda> {
  const inicio = Date.now();
  const avisos: string[] = [];
  const eq = (q: any) => q.eq("account_id", accountId);

  const [skusCrudos, productos, variantes, externos, preciosTienda] = await Promise.all([
    traerTodo<any>(admin, "tiktok_skus", "sku_id, product_id, seller_sku, sku_interno, precio, estado", (q) =>
      eq(q).eq("activo", true),
    ),
    traerTodo<any>(admin, "tienda_productos", "product_id, modelo, leido_en, activo, estado_tiktok", eq),
    traerTodo<any>(admin, "tienda_variantes", "sku_id, product_id, sku_interno, precio, activo", eq),
    // Las publicaciones de vendedores externos (David) no se venden en la
    // tienda de GETAC ni salen en el catálogo de creadores: para la tienda
    // es como si TikTok no las tuviera.
    productosExternos(admin, accountId).catch(() => new Map<string, string>()),
    preciosTiendaPorModelo(admin, accountId).catch((e: Error) => {
      avisos.push(`Sin el relámpago de MELI (${e.message}): la tienda se queda con los precios de TikTok.`);
      return new Map<string, number>();
    }),
  ]);
  const modeloDe = new Map<string, string>((productos ?? []).filter((p: any) => p.modelo).map((p: any) => [String(p.product_id), String(p.modelo).toUpperCase()]));
  /** El precio de la tienda: el del relámpago de MELI + envío + Mercado Pago + publicidad; sin él, el de TikTok. */
  const precioDeVenta = (productId: string, precioTikTok: number | null, modelo?: string | null) =>
    preciosTienda.get(String(modelo ?? modeloDe.get(productId) ?? "").toUpperCase()) ?? precioTikTok;
  const skus = (skusCrudos ?? []).filter((s: any) => !externos.has(String(s.product_id ?? "")));

  // Lo que TikTok tiene ACTIVO (según el catálogo del sync de 15 min).
  const activosTikTok = new Set<string>();
  /** Inactivos y borradores: se copian para el catálogo de influencers, nunca se venden. */
  const otrosTikTok = new Set<string>();
  const estadoTikTok = new Map<string, string>();
  const porSkuId = new Map<string, string>();
  const porSellerSku = new Map<string, string>();
  const precioPorSku = new Map<string, number | null>();
  for (const s of skus ?? []) {
    if (s.product_id && String(s.estado ?? "") === ESTADO_ACTIVO) activosTikTok.add(String(s.product_id));
    else if (s.product_id && !ESTADOS_FUERA_DE_CATALOGO.has(String(s.estado ?? ""))) otrosTikTok.add(String(s.product_id));
    if (s.product_id && s.estado) estadoTikTok.set(String(s.product_id), String(s.estado));
    if (s.sku_interno) {
      porSkuId.set(String(s.sku_id), String(s.sku_interno));
      if (s.seller_sku) porSellerSku.set(String(s.seller_sku).trim(), String(s.sku_interno));
    }
    precioPorSku.set(String(s.sku_id), s.precio != null ? Number(s.precio) : null);
  }

  // 1. Precio y amarre de lo ya copiado, sin preguntarle a TikTok.
  const cambiosVariante = (variantes ?? [])
    .map((v: any) => {
      const id = String(v.sku_id);
      // Un precio vacío en tiktok_skus NO borra el que se leyó del producto.
      const precio = precioDeVenta(String(v.product_id), precioPorSku.get(id) ?? (v.precio != null ? Number(v.precio) : null));
      const interno = porSkuId.get(id) ?? v.sku_interno ?? null;
      const activo = precioPorSku.has(id);
      if (Number(v.precio ?? NaN) === Number(precio ?? NaN) && (v.sku_interno ?? null) === interno && Boolean(v.activo) === activo) {
        return null;
      }
      return { account_id: accountId, sku_id: id, product_id: v.product_id, precio, sku_interno: interno, activo };
    })
    .filter(Boolean) as any[];
  if (cambiosVariante.length) await guardar(admin, "tienda_variantes", cambiosVariante, "account_id,sku_id");

  // 2. Lo que TikTok ya no tiene activo sale de la tienda, con su estado de
  //    hoy (el catálogo de influencers lo enseña como inactivo sin esperar la
  //    relectura del producto).
  const apagar = (productos ?? [])
    .filter((p: any) => !activosTikTok.has(String(p.product_id)) && (p.activo || p.estado_tiktok === ESTADO_ACTIVO))
    .map((p: any) => String(p.product_id));
  for (const id of apagar) {
    await admin
      .from("tienda_productos")
      .update({ activo: false, estado_tiktok: estadoTikTok.get(id) ?? "DELETED", actualizado_en: new Date().toISOString() })
      .eq("account_id", accountId)
      .eq("product_id", id);
  }

  // 3. Qué productos leer completos.
  const leidoEn = new Map<string, number>((productos ?? []).map((p: any) => [String(p.product_id), Date.parse(p.leido_en)]));
  const limite = Date.now() - HORAS_RELEER * 3_600_000;
  const toca = (id: string) => opciones.todo || !leidoEn.has(id) || (leidoEn.get(id) ?? 0) < limite;
  const masViejo = (a: string, b: string) => (leidoEn.get(a) ?? 0) - (leidoEn.get(b) ?? 0);
  // Los activos primero: son los que se venden.
  const porLeer = [
    ...[...activosTikTok].filter(toca).sort(masViejo),
    ...[...otrosTikTok].filter((id) => !activosTikTok.has(id)).filter(toca).sort(masViejo),
  ];

  const cliente = porLeer.length ? await clienteDeCuenta(admin, accountId, presupuestoMs) : null;
  if (porLeer.length && !cliente) {
    return {
      conectado: false,
      leidos: 0,
      fallidos: 0,
      pendientes: porLeer.length,
      activos: activosTikTok.size,
      preciosActualizados: cambiosVariante.length,
      avisos: ["TikTok Shop no está conectado."],
    };
  }

  let leidos = 0;
  let fallidos = 0;
  for (const id of porLeer) {
    if (Date.now() - inicio > presupuestoMs - 5_000) break;
    try {
      const crudo = await productoTikTok(cliente!, id);
      const p = interpretarProducto(crudo, { porSkuId, porSellerSku });
      const ahora = new Date().toISOString();
      if (!p) {
        await admin
          .from("tienda_productos")
          .upsert(
            { account_id: accountId, product_id: id, titulo: id, activo: false, leido_en: ahora, actualizado_en: ahora },
            { onConflict: "account_id,product_id" },
          );
        fallidos++;
        continue;
      }
      await guardar(
        admin,
        "tienda_productos",
        [
          {
            account_id: accountId,
            product_id: p.productId,
            modelo: p.modelo,
            titulo: p.titulo,
            descripcion: p.descripcion,
            imagenes: p.imagenes,
            estado_tiktok: p.estadoTikTok,
            activo: seVende(p),
            leido_en: ahora,
            actualizado_en: ahora,
          },
        ],
        "account_id,product_id",
      );
      const vivas = new Set(p.variantes.map((v) => v.skuId));
      await guardar(
        admin,
        "tienda_variantes",
        p.variantes.map((v) => ({
          account_id: accountId,
          sku_id: v.skuId,
          product_id: p.productId,
          sku_interno: v.skuInterno,
          seller_sku: v.sellerSku,
          color: v.color,
          talla: v.talla,
          precio: precioDeVenta(p.productId, v.precio, p.modelo),
          precio_lista: v.precioLista,
          imagen: v.imagen,
          // Viva en TikTok; sin amarre la tienda no la vende igual (armarProducto pide sku_interno).
          activo: true,
        })),
        "account_id,sku_id",
      );
      const muertas = (variantes ?? [])
        .filter((v: any) => String(v.product_id) === p.productId && !vivas.has(String(v.sku_id)))
        .map((v: any) => String(v.sku_id));
      if (muertas.length) {
        await admin.from("tienda_variantes").update({ activo: false }).eq("account_id", accountId).in("sku_id", muertas);
      }
      leidos++;
    } catch (err) {
      fallidos++;
      if (avisos.length < 5) avisos.push(`Producto ${id}: ${(err as Error).message}`);
    }
  }

  // Fotos de Amazon y categoría con el tiempo que quede.
  let amazon: ResultadoAmazonTienda | null = null;
  const restante = presupuestoMs - (Date.now() - inicio);
  if (!opciones.sinAmazon && restante > 15_000) {
    try {
      amazon = await enriquecerConAmazon(admin, accountId, restante - 5_000, opciones);
      avisos.push(...amazon.avisos);
    } catch (err) {
      avisos.push(`Fotos de Amazon: ${(err as Error).message}`);
    }
  }

  // Banners de la tienda de marca de Amazon (una vez al día; el botón fuerza).
  if (!opciones.sinAmazon && presupuestoMs - (Date.now() - inicio) > 30_000) {
    try {
      const b = await leerTiendaAmazon(admin, accountId, { forzar: opciones.todo });
      if (!b.omitido && !b.imagenes) avisos.push(...b.avisos.slice(0, 2));
    } catch (err) {
      avisos.push(`Banners de Amazon: ${(err as Error).message}`);
    }
  }

  const resultado: ResultadoCatalogoTienda = {
    conectado: true,
    leidos,
    fallidos,
    pendientes: Math.max(0, porLeer.length - leidos - fallidos),
    activos: activosTikTok.size,
    preciosActualizados: cambiosVariante.length,
    fotosAmazon: amazon?.productos ?? 0,
    avisos,
  };
  if (leidos || fallidos || cambiosVariante.length || apagar.length || amazon?.productos) {
    await admin.from("tiktok_sync_log").insert({
      account_id: accountId,
      tarea: "tienda-catalogo",
      inicio: new Date(inicio).toISOString(),
      fin: new Date().toISOString(),
      estado: avisos.length ? "con avisos" : "ok",
      detalle: { ...resultado, apagados: apagar.length },
    });
  }
  return resultado;
}

// ---------------------------------------------------------------------------
// Las MISMAS fotos de Amazon, por color, y la categoría del modelo
// (decisión del dueño, 1-oct-2026). Las fotos salen de la ficha capturada
// en Amazon (Listings Items: principal y other_1…8, en su orden), igual que
// en «Productos nuevos» de TikTok; si la ficha no trae fotos, la imagen
// principal del reporte (`amazon_listings.imagen_url`). Se relee cada
// `HORAS_RELEER_AMAZON`.
// ---------------------------------------------------------------------------

export const HORAS_RELEER_AMAZON = 24;

export interface ResultadoAmazonTienda {
  productos: number;
  pendientes: number;
  avisos: string[];
}

export async function enriquecerConAmazon(
  admin: any,
  accountId: string,
  presupuestoMs: number,
  opciones: { todo?: boolean } = {},
): Promise<ResultadoAmazonTienda> {
  const inicio = Date.now();
  const avisos: string[] = [];
  const eq = (q: any) => q.eq("account_id", accountId);
  const [productos, variantes, listings, config] = await Promise.all([
    // Activos e inactivos (el catálogo de influencers también enseña fotos de los inactivos).
    traerTodo<any>(admin, "tienda_productos", "product_id, modelo, titulo, estado_tiktok, categoria, amazon_leido_en, aplus", eq).then((ps) =>
      ps.filter((p: any) => p.modelo && p.titulo !== p.product_id && !ESTADOS_FUERA_DE_CATALOGO.has(String(p.estado_tiktok ?? ""))),
    ),
    traerTodo<any>(admin, "tienda_variantes", "sku_id, product_id, sku_interno, color", (q) => eq(q).eq("activo", true)),
    traerTodo<any>(admin, "amazon_listings", "seller_sku, asin, imagen_url, estado", (q) => q).catch(() => [] as any[]),
    configPorProducto(admin, accountId).catch(() => new Map()),
  ]);

  // La categoría de Productos y costos, por modelo (barato: siempre).
  const categoriaDe = new Map<string, string | null>();
  for (const [modelo, cfg] of config as Map<string, { categoria?: string | null }>) {
    categoriaDe.set(String(modelo).toUpperCase(), cfg?.categoria ?? null);
  }
  const categorias = (productos ?? [])
    .map((p: any) => {
      const cat = p.modelo ? (categoriaDe.get(String(p.modelo).toUpperCase()) ?? null) : null;
      return cat && cat !== p.categoria ? { account_id: accountId, product_id: p.product_id, categoria: cat } : null;
    })
    .filter(Boolean) as any[];
  // UPDATE renglón por renglón (son decenas): un upsert sin `titulo` choca con
  // el NOT NULL de la parte de inserción y tumbaba todo lo de Amazon (1-oct-2026).
  for (const c of categorias) {
    await admin.from("tienda_productos").update({ categoria: c.categoria }).eq("account_id", accountId).eq("product_id", c.product_id);
  }

  const limite = Date.now() - HORAS_RELEER_AMAZON * 3_600_000;
  const porLeer = (productos ?? [])
    .filter(
      (p: any) =>
        opciones.todo ||
        !p.amazon_leido_en ||
        Date.parse(p.amazon_leido_en) < limite ||
        // Sin A+ todavía: se reintenta cada hora (la API de A+ entró el 1-oct-2026).
        ((!Array.isArray(p.aplus) || !p.aplus.length) && Date.parse(p.amazon_leido_en) < Date.now() - 3_600_000),
    )
    .map((p: any) => String(p.product_id));
  if (!porLeer.length) return { productos: 0, pendientes: 0, avisos };

  const asinDe = new Map<string, string>();
  const imagenDe = new Map<string, string>();
  const activosAmazon = new Set<string>();
  for (const l of listings ?? []) {
    const sku = String(l.seller_sku ?? "").toUpperCase();
    if (l.asin) asinDe.set(sku, String(l.asin));
    if (l.imagen_url) imagenDe.set(sku, String(l.imagen_url));
    if (String(l.estado ?? "").toLowerCase() === "active") activosAmazon.add(sku);
  }
  const pareo = emparejarAmazon(
    (variantes ?? [])
      .filter((v: any) => porLeer.includes(String(v.product_id)))
      .map((v: any) => ({ productId: String(v.product_id), color: v.color, skuInterno: v.sku_interno })),
    (listings ?? []).map((l: any) => String(l.seller_sku)),
    activosAmazon,
  );

  const cuenta = (await cuentasAmazon(admin))[0] ?? null;
  const cliente = cuenta ? new ClienteAmazon(cuenta, Date.now() + presupuestoMs) : null;
  if (!cliente) avisos.push("Amazon no está conectado: la tienda se queda con las fotos de TikTok.");

  let hechos = 0;
  for (const productId of porLeer) {
    if (Date.now() - inicio > presupuestoMs - 15_000) break;
    const colores = pareo.get(productId) ?? new Map<string, string[]>();

    // 1. Fotos por COLOR del catálogo de Amazon por ASIN (las mismas de
    //    «Contenido de Amazon»): MAIN y luego PT01, PT02… de ESE color.
    const asinsPorColor = new Map<string, string[]>();
    for (const [color, skus] of colores) {
      asinsPorColor.set(color, skus.map((s) => asinDe.get(s.toUpperCase())).filter(Boolean) as string[]);
    }
    const todosAsins = [...new Set([...asinsPorColor.values()].flat())];
    let porAsin = new Map<string, { link: string }[]>();
    if (cliente && todosAsins.length) {
      try {
        porAsin = await imagenesDeAsins(cliente, todosAsins);
      } catch (err) {
        if (avisos.length < 5) avisos.push(`Catálogo de Amazon (${productId}): ${(err as Error).message}`);
      }
    }
    // 2. La ficha capturada de cada candidato (necesita el Seller ID): sus
    //    puntos clave y sus fotos, que son las que el vendedor subió a ESE SKU.
    let bullets: string[] = [];
    let fichas = new Map<string, { fotos: string[]; bullets: string[] }>();
    const skusFicha = [...new Set([...colores.values()].flat())];
    if (cliente && cuenta?.sellingPartnerId && skusFicha.length) {
      try {
        fichas = await fichasCapturadasPorSku(cliente, cuenta.sellingPartnerId, skusFicha.slice(0, 40));
        for (const f of fichas.values()) if (!bullets.length && f.bullets.length) bullets = f.bullets.slice(0, 6);
      } catch {
        /* la ficha es opcional: quedan las fotos del catálogo */
      }
    }
    // Opciones por color: catálogo por ASIN y ficha de cada candidato, en ese
    // orden; `elegirFotosPorColor` descarta la foto que Amazon repite en
    // otro color (GT135: tres colores con las fotos del beige).
    const opciones = new Map<string, string[][]>();
    for (const [color, skus] of colores) {
      const lista: string[][] = [];
      for (const sku of skus) {
        const asin = asinDe.get(sku.toUpperCase());
        if (asin) lista.push((porAsin.get(asin) ?? []).map((i) => i.link));
      }
      for (const sku of skus) lista.push(fichas.get(sku)?.fotos ?? fichas.get(sku.toUpperCase())?.fotos ?? []);
      const img = skus.map((s) => imagenDe.get(s.toUpperCase())).find(Boolean);
      if (img) lista.push([img]);
      opciones.set(color, lista);
    }
    const fotos = elegirFotosPorColor(opciones);
    // 3. Contenido A+ por la API OFICIAL (la página pide captcha a los servidores).
    const asinAplus = todosAsins[0] ?? null;
    let aplus: string[] | null = null;
    if (cliente && todosAsins.length) {
      const r = await aplusPorApi(admin, accountId, cliente, todosAsins);
      if (r.imagenes.length) aplus = r.imagenes;
      else if (avisos.length < 5 && r.motivo) avisos.push(`A+ (${productId}): ${r.motivo}`);
    }

    const cambios: Record<string, unknown> = { fotos_amazon: fotos, bullets, asin: asinAplus, amazon_leido_en: new Date().toISOString() };
    if (aplus) cambios.aplus = aplus;
    await admin.from("tienda_productos").update(cambios).eq("account_id", accountId).eq("product_id", productId);
    hechos++;
  }
  return { productos: hechos, pendientes: porLeer.length - hechos, avisos };
}

/**
 * Las imágenes A+ de un producto, leídas de su página en Amazon desde el
 * servidor del ERP (la API de A+ no da URLs públicas de sus imágenes).
 * Captcha o error: null y el motivo; se conserva lo anterior.
 */
export async function aplusDeAsin(asin: string): Promise<{ imagenes: string[] | null; motivo?: string }> {
  try {
    const r = await fetch(`https://www.amazon.com.mx/dp/${encodeURIComponent(asin)}`, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
        "Accept-Language": "es-MX,es;q=0.9",
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    const html = await r.text();
    if (!r.ok) return { imagenes: null, motivo: `HTTP ${r.status}` };
    if (esPaginaDeCaptcha(html)) return { imagenes: null, motivo: "Amazon pidió captcha" };
    // Solo el bloque A+ (aplus-media); nada de las fotos del producto ni de anuncios.
    const imagenes = imagenesDeTiendaAmazon(html)
      .map((i) => i.url)
      .filter((u) => /\/images\/S\/aplus-media/.test(u));
    return { imagenes };
  } catch (err) {
    return { imagenes: null, motivo: (err as Error).message };
  }
}

let diagnosticoAplusGuardado = false;

/**
 * Las imágenes A+ publicadas para alguno de estos ASINs (los colores de un
 * mismo producto suelen compartir el contenido A+), por la API oficial:
 * searchContentPublishRecords → getContentDocument (CONTENTS). La primera
 * respuesta cruda de cada corrida va a `tiktok_sync_log` tarea
 * `tienda-aplus` para verificar la forma desde la base.
 */
export async function aplusPorApi(
  admin: any,
  accountId: string,
  cliente: ClienteAmazon,
  asins: string[],
): Promise<{ imagenes: string[]; motivo?: string }> {
  const marketplaceId = cliente.cuenta.marketplaceId;
  let motivo: string | undefined;
  for (const asin of asins.slice(0, 3)) {
    try {
      const pub = await cliente.llamar<any>("GET", "/aplus/2020-11-01/contentPublishRecords", "searchContentPublishRecords", {
        params: { marketplaceId, asin },
      });
      const registros: any[] = pub?.publishRecordList ?? [];
      if (!diagnosticoAplusGuardado) {
        diagnosticoAplusGuardado = true;
        await admin.from("tiktok_sync_log").insert({
          account_id: accountId,
          tarea: "tienda-aplus",
          inicio: new Date().toISOString(),
          fin: new Date().toISOString(),
          estado: registros.length ? "ok" : "sin registros",
          detalle: { asin, publicacion: pub },
        });
      }
      const urls: string[] = [];
      for (const reg of registros) {
        const clave = reg?.contentReferenceKey;
        if (!clave) continue;
        const doc = await cliente.llamar<any>(
          "GET",
          `/aplus/2020-11-01/contentDocuments/${encodeURIComponent(clave)}`,
          "getContentDocument",
          { params: { marketplaceId, includedDataSet: "CONTENTS" } },
        );
        for (const img of imagenesDeDocumentoAplus(doc?.contentRecord ?? doc)) if (!urls.includes(img.url)) urls.push(img.url);
      }
      if (urls.length) return { imagenes: urls };
      motivo = registros.length ? "el contenido A+ no trae imágenes" : "Amazon no tiene A+ publicado para este ASIN";
    } catch (err) {
      motivo = (err as Error).message.slice(0, 300);
      if (!diagnosticoAplusGuardado) {
        diagnosticoAplusGuardado = true;
        await admin.from("tiktok_sync_log").insert({
          account_id: accountId,
          tarea: "tienda-aplus",
          inicio: new Date().toISOString(),
          fin: new Date().toISOString(),
          estado: "error",
          detalle: { asin, error: motivo },
        });
      }
      // Un 403 (la app sin el rol de A+) no se arregla probando otro ASIN.
      if (/\b403\b|Unauthorized|denied/i.test(motivo)) break;
    }
  }
  return { imagenes: [], motivo };
}

/**
 * El precio de la tienda en línea por MODELO (`tienda/precio-tienda.ts`): el
 * neto por par del relámpago de MELI de los últimos 30 días —la misma cuenta
 * de Precios para TikTok, con su casilla «quitar 10.5 %»— más la guía, la
 * publicidad y la comisión de Mercado Pago. «Mi precio» de TikTok NO cuenta
 * aquí: es un precio de TikTok, no un neto de MELI.
 */
export async function preciosTiendaPorModelo(admin: any, accountId: string): Promise<Map<string, number>> {
  const [{ data: relampago, error }, objetivos] = await Promise.all([
    admin.rpc("meli_neto_relampago_por_modelo", { p_account: accountId, p_desde: fechaMx(29) }),
    traerTodo<any>(admin, "tiktok_precios_objetivo", "modelo, quitar_retencion", (q: any) => q.eq("account_id", accountId)).catch(() => [] as any[]),
  ]);
  if (error) throw new Error(error.message);
  const quitar = new Set((objetivos ?? []).filter((o: any) => o.quitar_retencion).map((o: any) => String(o.modelo).toUpperCase()));
  const entradas = ((relampago ?? []) as any[])
    .filter((r) => r.modelo)
    .map((r) => ({
      modelo: String(r.modelo).toUpperCase(),
      categoria: null,
      paresMeli: 0,
      netoMeli: 0,
      costo: null,
      precioTikTok: null,
      precioRelampagoMeli: r.precio_relampago != null ? Number(r.precio_relampago) : null,
      paresRelampago: Number(r.pares_relampago ?? 0) || 0,
      netoRelampago: r.neto_relampago != null ? Number(r.neto_relampago) : null,
      quitarRetencion: quitar.has(String(r.modelo).toUpperCase()),
    }));
  const salida = new Map<string, number>();
  for (const r of renglonesDePrecio(entradas, PARAMETROS_POR_OMISION)) {
    const precio = precioTienda(r.netoPorPar);
    if (precio != null) salida.set(r.modelo, precio);
  }
  return salida;
}
