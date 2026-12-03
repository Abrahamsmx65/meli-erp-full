import "server-only";
import { unstable_cache } from "next/cache";
import { config } from "./config";
import { db } from "./db";
import { armarProducto, type Producto, type ProductoVista, type Variante } from "./tienda";
import { armarCatalogoInfluencers, type ProductoInfluencer } from "./influencers";
import type { GuiaIA } from "./guia-contenido";

/**
 * Todas las páginas de una consulta: el API de la base entrega a lo más
 * 1,000 renglones por respuesta pida lo que pida, y la tienda tiene ~2,100
 * variantes (con `.limit(5000)` llegaban 1,000 y a varios productos les
 * faltaban colores y tallas). La consulta lleva su ORDER BY estable.
 */
async function todasLasPaginas<T>(consulta: (desde: number, hasta: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const salida: T[] = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await consulta(desde, desde + 999);
    if (error) throw new Error(error.message);
    salida.push(...(data ?? []));
    if (!data || data.length < 1000) return salida;
  }
}

async function leerCatalogo(): Promise<{ productos: Producto[]; variantes: (Variante & { product_id: string })[] }> {
  const cuenta = config.cuenta();
  const [{ data: productos, error: e1 }, variantes] = await Promise.all([
    db()
      .from("tienda_productos")
      .select("product_id, modelo, titulo, descripcion, imagenes, fotos_amazon, bullets, categoria, aplus")
      .eq("account_id", cuenta)
      .eq("activo", true)
      .order("modelo", { ascending: true })
      .order("product_id", { ascending: true }),
    todasLasPaginas<Variante & { product_id: string }>((desde, hasta) =>
      db()
        .from("tienda_variantes")
        .select("sku_id, product_id, sku_interno, color, talla, precio, precio_lista, imagen")
        .eq("account_id", cuenta)
        .eq("activo", true)
        .order("sku_id", { ascending: true })
        .range(desde, hasta),
    ).catch((e: Error) => {
      throw new Error(`Catálogo: ${e.message}`);
    }),
  ]);
  if (e1) throw new Error(`Catálogo: ${e1.message}`);
  return {
    productos: (productos ?? []).map((p: any) => ({
      ...p,
      imagenes: Array.isArray(p.imagenes) ? p.imagenes : [],
      fotos_amazon: p.fotos_amazon && typeof p.fotos_amazon === "object" ? p.fotos_amazon : {},
      bullets: Array.isArray(p.bullets) ? p.bullets : [],
      aplus: Array.isArray(p.aplus) ? p.aplus : [],
    })),
    variantes,
  };
}

/** Fotos, títulos y precios cambian poco: un minuto de caché. La existencia NO se guarda aquí. */
const catalogoGuardado = unstable_cache(leerCatalogo, ["catalogo-tienda"], { revalidate: 60 });

/** Existencia viva por SKU del kardex (la misma regla con la que se publica a TikTok). */
export async function disponibles(skus: string[]): Promise<Map<string, number>> {
  const salida = new Map<string, number>();
  // Por tandas: el API de la base entrega a lo más 1,000 renglones por
  // respuesta, y la tienda tiene ~2,100 SKUs. Pedirlos todos de un jalón
  // dejaba en cero (= «Agotado») todo lo que caía después del renglón 1,000.
  const lista = [...new Set(skus.filter(Boolean))];
  for (let i = 0; i < lista.length; i += 500) {
    const { data, error } = await db().rpc("tienda_disponibles", { p_account: config.cuenta(), p_skus: lista.slice(i, i + 500) });
    if (error) throw new Error(`Existencia: ${error.message}`);
    for (const r of (data ?? []) as { sku: string; disponible: number }[]) salida.set(r.sku, Number(r.disponible));
  }
  return salida;
}

// ---------------------------------------------------------------------------
// Vista local SIN base (TIENDA_FIXTURE = ruta a un JSON de ProductoVista[]):
// solo para ver el diseño en una máquina sin llaves. En Vercel no existe.
// ---------------------------------------------------------------------------
async function deFixture<T>(variable: string, vacio: T): Promise<T> {
  const ruta = process.env[variable];
  if (!ruta) return vacio;
  const { readFile } = await import("node:fs/promises");
  return JSON.parse(await readFile(ruta, "utf8")) as T;
}
const conFixture = () => Boolean(process.env.TIENDA_FIXTURE);

export async function listarProductos(): Promise<ProductoVista[]> {
  if (conFixture()) return deFixture<ProductoVista[]>("TIENDA_FIXTURE", []);
  const { productos, variantes } = await catalogoGuardado();
  const existencia = await disponibles(variantes.map((v) => v.sku_interno).filter(Boolean) as string[]);
  const porProducto = new Map<string, Variante[]>();
  for (const v of variantes) {
    const l = porProducto.get(v.product_id) ?? [];
    l.push(v);
    porProducto.set(v.product_id, l);
  }
  return productos
    .map((p) => armarProducto(p, porProducto.get(p.product_id) ?? [], existencia))
    .filter((p) => p.colores.length > 0)
    .sort((a, b) => Number(b.disponible > 0) - Number(a.disponible > 0));
}

export async function unProducto(productId: string): Promise<ProductoVista | null> {
  if (conFixture()) return (await listarProductos()).find((p) => p.product_id === productId) ?? null;
  const { productos, variantes } = await catalogoGuardado();
  const p = productos.find((x) => x.product_id === productId);
  if (!p) return null;
  const suyas = variantes.filter((v) => v.product_id === productId);
  const existencia = await disponibles(suyas.map((v) => v.sku_interno).filter(Boolean) as string[]);
  const vista = armarProducto(p, suyas, existencia);
  return vista.colores.length ? vista : null;
}

export interface RenglonVivo {
  skuId: string;
  productId: string;
  titulo: string;
  modelo: string | null;
  color: string | null;
  talla: string | null;
  precio: number;
  imagen: string | null;
  disponible: number;
}

/** Lo que el carrito necesita saber de cada variante, con existencia viva. */
export async function variantesVivas(skuIds: string[]): Promise<Map<string, RenglonVivo>> {
  if (conFixture()) {
    const salida = new Map<string, RenglonVivo>();
    for (const p of await listarProductos())
      for (const c of p.colores)
        for (const t of c.tallas)
          if (skuIds.includes(t.skuId))
            salida.set(t.skuId, { skuId: t.skuId, productId: p.product_id, titulo: p.titulo, modelo: p.modelo, color: c.color, talla: t.talla, precio: t.precio, imagen: c.fotos[0] ?? null, disponible: t.disponible });
    return salida;
  }
  const { productos, variantes } = await catalogoGuardado();
  const suyas = variantes.filter((v) => skuIds.includes(v.sku_id) && v.sku_interno && v.precio);
  const existencia = await disponibles(suyas.map((v) => v.sku_interno!) );
  const porId = new Map(productos.map((p) => [p.product_id, p]));
  const salida = new Map<string, RenglonVivo>();
  for (const v of suyas) {
    const p = porId.get(v.product_id);
    if (!p) continue;
    salida.set(v.sku_id, {
      skuId: v.sku_id,
      productId: v.product_id,
      titulo: p.titulo,
      modelo: p.modelo,
      color: v.color,
      talla: v.talla,
      precio: Number(v.precio),
      imagen: p.fotos_amazon?.[(v.color ?? "").trim() || "Único"]?.[0] ?? v.imagen ?? p.imagenes[0] ?? null,
      disponible: Math.max(0, existencia.get(v.sku_interno!) ?? 0),
    });
  }
  return salida;
}

export interface PaginaAmazon {
  url: string;
  titulo: string | null;
  imagenes: { url: string; ancho: number | null }[];
}

/**
 * La tienda de marca de GETAC en Amazon tal cual la copió el ERP
 * (`servicios/tienda-banners.ts`, app_cache clave `tienda:amazon-store`):
 * la página principal y sus secciones, cada una con sus imágenes en orden.
 */
async function leerTiendaAmazon(): Promise<PaginaAmazon[]> {
  if (conFixture()) return [];
  const { data } = await db()
    .from("app_cache")
    .select("datos")
    .eq("account_id", config.cuenta())
    .eq("clave", "tienda:amazon-store")
    .maybeSingle();
  return (((data as any)?.datos?.paginas ?? []) as PaginaAmazon[]).filter((p) => p.imagenes?.length);
}

export const tiendaAmazon = unstable_cache(leerTiendaAmazon, ["tienda-amazon"], { revalidate: 600 });

/**
 * Catálogo para influencers: lo que está ACTIVO en TikTok Shop, aunque la
 * tienda no lo venda (sin amarre o sin existencia).
 */
async function leerCatalogoInfluencers(): Promise<ProductoInfluencer[]> {
  const cuenta = config.cuenta();
  const { data: productos, error } = await db()
    .from("tienda_productos")
    .select("product_id, modelo, titulo, descripcion, imagenes, fotos_amazon, bullets, categoria, activo, estado_tiktok")
    .eq("account_id", cuenta)
    // Solo lo ACTIVO en TikTok (dueño, 2-oct-2026: «no enseñes los inactivos»).
    .eq("estado_tiktok", "ACTIVATE")
    .order("product_id", { ascending: true });
  if (error) throw new Error(`Catálogo: ${error.message}`);
  const vivos = (productos ?? []).filter((p: any) => p.titulo && p.titulo !== p.product_id);
  const ids = vivos.map((p: any) => String(p.product_id));
  const variantes: any[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const tanda = ids.slice(i, i + 200);
    const data = await todasLasPaginas<any>((desde, hasta) =>
      db()
        .from("tienda_variantes")
        .select("sku_id, product_id, sku_interno, color, talla, precio, precio_lista, imagen")
        .eq("account_id", cuenta)
        .eq("activo", true)
        .in("product_id", tanda)
        .order("sku_id", { ascending: true })
        .range(desde, hasta),
    ).catch((e: Error) => {
      throw new Error(`Catálogo: ${e.message}`);
    });
    variantes.push(...data);
  }
  const existencia = await disponibles(variantes.map((v: any) => v.sku_interno).filter(Boolean));
  return armarCatalogoInfluencers(
    vivos.map((p: any) => ({
      ...p,
      activo: p.estado_tiktok === "ACTIVATE",
      imagenes: Array.isArray(p.imagenes) ? p.imagenes : [],
      fotos_amazon: p.fotos_amazon && typeof p.fotos_amazon === "object" ? p.fotos_amazon : {},
      bullets: Array.isArray(p.bullets) ? p.bullets : [],
    })),
    variantes,
    existencia,
  );
}

export const catalogoInfluencers = unstable_cache(leerCatalogoInfluencers, ["catalogo-influencers"], { revalidate: 300 });

/**
 * El catálogo COMPLETO de Amazon para creadores (activos e inactivos, con
 * fotos, por categoría), tal cual lo dejó masticado el ERP en `app_cache`
 * clave `catalogo-amazon` (`servicios/catalogo-amazon.ts`).
 */
async function leerCatalogoCompleto(): Promise<{ productos: ProductoInfluencer[]; generado: string | null; pendientes: number }> {
  const { data } = await db()
    .from("app_cache")
    .select("datos")
    .eq("account_id", config.cuenta())
    .eq("clave", "catalogo-amazon")
    .maybeSingle();
  const d = (data as any)?.datos ?? {};
  return {
    // Lo escondido desde el back del ERP (/tiktok/catalogo) no se enseña.
    productos: Array.isArray(d.productos) ? (d.productos as ProductoInfluencer[]).filter((p) => !p.oculto) : [],
    generado: typeof d.generado === "string" ? d.generado : null,
    pendientes: Number(d.asinsPendientes ?? 0) || 0,
  };
}

// Dos minutos: un cambio en el back (ocultar, categoría) se ve pronto.
export const catalogoCompleto = unstable_cache(leerCatalogoCompleto, ["catalogo-completo"], { revalidate: 120 });

/**
 * Las ideas para el video que escribió Claude mirando las fotos, por modelo
 * (ERP: `servicios/guias-ia.ts`, `app_cache` clave `guias-video`). La
 * ventana de ideas la pide al abrirse; sin guía usa las reglas.
 */
async function leerGuiasVideo(): Promise<Record<string, GuiaIA>> {
  const { data } = await db()
    .from("app_cache")
    .select("datos")
    .eq("account_id", config.cuenta())
    .eq("clave", "guias-video")
    .maybeSingle();
  const guias = ((data as any)?.datos?.guias ?? {}) as Record<string, GuiaIA & { huella?: string; costoUsd?: number }>;
  const salida: Record<string, GuiaIA> = {};
  for (const [modelo, g] of Object.entries(guias)) {
    if (!g?.puntosFuertes?.length) continue;
    salida[modelo] = {
      resumen: g.resumen ?? "",
      puntosFuertes: g.puntosFuertes,
      ideas: g.ideas ?? [],
      ganchos: g.ganchos ?? [],
      paraQuien: g.paraQuien ?? [],
      evitar: g.evitar ?? [],
    };
  }
  return salida;
}

// Dos minutos, como el catálogo: una guía corregida en el back se ve pronto.
export const guiasVideo = unstable_cache(leerGuiasVideo, ["guias-video"], { revalidate: 120 });

// ---------------------------------------------------------------------------
// Videos y reseñas
// ---------------------------------------------------------------------------

export interface VideoProducto {
  url: string;
  /** foto que se enseña antes de reproducir */
  poster?: string | null;
}

/**
 * Los videos de producto que se hicieron en el ERP (Videos de producto,
 * `videos_producto`, ligados a una publicación de MELI) agrupados por
 * MODELO: publicación → `skus.modelo`. Lo más nuevo primero.
 */
async function leerVideos(): Promise<Record<string, VideoProducto[]>> {
  if (conFixture()) return deFixture("TIENDA_FIXTURE_VIDEOS", {});
  const cuenta = config.cuenta();
  const { data: videos, error } = await db()
    .from("videos_producto")
    .select("item_id, video_guardado, imagen_url, creado_en")
    .eq("account_id", cuenta)
    .eq("estado", "completado")
    .not("video_guardado", "is", null)
    .order("creado_en", { ascending: false })
    .order("id", { ascending: true })
    .limit(1000);
  if (error) throw new Error(`Videos: ${error.message}`);
  const items = [...new Set((videos ?? []).map((v: any) => String(v.item_id)).filter(Boolean))];
  const modeloDe = new Map<string, string>();
  for (let i = 0; i < items.length; i += 200) {
    const { data } = await db()
      .from("skus")
      .select("item_id, modelo")
      .eq("account_id", cuenta)
      .in("item_id", items.slice(i, i + 200))
      .order("item_id", { ascending: true })
      .limit(1000);
    for (const s of (data ?? []) as { item_id: string; modelo: string | null }[]) if (s.modelo) modeloDe.set(s.item_id, s.modelo);
  }
  const salida: Record<string, VideoProducto[]> = {};
  for (const v of (videos ?? []) as any[]) {
    const modelo = modeloDe.get(String(v.item_id));
    if (!modelo) continue;
    const lista = (salida[modelo] ??= []);
    if (!lista.some((x) => x.url === v.video_guardado)) lista.push({ url: v.video_guardado, poster: v.imagen_url ?? null });
  }
  return salida;
}

export const videosPorModelo = unstable_cache(leerVideos, ["videos-producto"], { revalidate: 600 });

export interface ResenaTienda {
  id: string;
  estrellas: number;
  titulo: string | null;
  texto: string;
  fecha: string | null;
}

export interface ResenasModelo {
  fuente: string;
  promedio: number | null;
  total: number;
  niveles: Record<"5" | "4" | "3" | "2" | "1", number>;
  resenas: ResenaTienda[];
  leidoEn: string;
}

/** Las reseñas de Mercado Libre por modelo que deja el ERP (`servicios/tienda-resenas.ts`). */
async function leerResenas(): Promise<Record<string, ResenasModelo>> {
  if (conFixture()) return deFixture("TIENDA_FIXTURE_RESENAS", {});
  const { data } = await db()
    .from("app_cache")
    .select("datos")
    .eq("account_id", config.cuenta())
    .eq("clave", "tienda:resenas")
    .maybeSingle();
  return ((data as any)?.datos?.modelos ?? {}) as Record<string, ResenasModelo>;
}

export const resenasPorModelo = unstable_cache(leerResenas, ["resenas-tienda"], { revalidate: 900 });
