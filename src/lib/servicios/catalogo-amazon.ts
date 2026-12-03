/**
 * El catálogo COMPLETO para creadores (todo el calzado de Amazon, activo o
 * inactivo, con fotos y por categoría), masticado por atrás para la tienda
 * (`tienda/` → `/catalogo`). Pedido del dueño, 5-oct-2026.
 *
 *  · De `amazon_listings` salen modelos, colores y tallas; por color se le
 *    preguntan al catálogo de Amazon TODOS sus ASINs, los activos primero
 *    (`fichasDeCatalogo`: fotos, clasificación y título en una sola llamada
 *    por cada 20), Y la ficha CAPTURADA de cada SKU (`fotosPropiasPorSku`,
 *    Listings Items, 20 por llamada, necesita el Seller ID): las fotos que
 *    el vendedor subió a esa variante, que son las que mandan por color. El
 *    catálogo público le presta a todas las tallas las fotos del color
 *    representativo (3-dic-2026: GT135 Negro con el beige en TODAS sus
 *    tallas), así que de él solo queda el respaldo (`elegirFotosPorColor`).
 *    Una ficha guardada sin `p` (de antes de ese día) se le vuelve a pedir
 *    solo la parte de Listings Items, sin repetir el catálogo.
 *  · Lo que Amazon contesta se guarda por ASIN en `app_cache` clave
 *    `catalogo-amazon:asins` y se relee cada `DIAS_RELEER`: la primera vez
 *    son miles de ASINs y se avanza por lotes con el tiempo que haya; lo ya
 *    leído no se vuelve a pedir.
 *  · El resultado (`armarCatalogoAmazon`) va a `app_cache` clave
 *    `catalogo-amazon` y la tienda solo lee ese renglón. Lleva TODO, también
 *    lo oculto desde el back (`tienda_catalogo_ajustes`), con los pares en
 *    bodega y en el mar de `inventario_cache` y el precio que tendría en
 *    TikTok según Precios para TikTok (`preciosTikTokPorModelo`, 30 días de
 *    MELI como esa pantalla); la página filtra lo oculto.
 *  · `soloArmar` rearma con lo ya leído sin preguntarle nada a Amazon: lo
 *    usa el back al ocultar un modelo o cambiarle la categoría.
 *  · `desde` relee TODO lo leído ANTES de ese instante aunque esté fresco,
 *    los más viejos primero: es la pasada NOCTURNA de las 2:00 de México
 *    (`/api/cron/catalogo-amazon`, 08:00Z; pedido del dueño, 6-oct-2026:
 *    «que el catálogo de Amazon se lea cada noche a las 2am»), para que una
 *    foto que se cargue en Amazon durante el día salga al día siguiente y
 *    no hasta la semana. `desde` es la hora en que ARRANCÓ la pasada: lo
 *    que no alcance en los 5 minutos de una función lo toma el siguiente
 *    eslabón de la misma pasada (la ruta se vuelve a llamar sola con el
 *    mismo `desde`, dueño: «debe volver a pedir la lectura si no alcanzó»),
 *    y lo ya leído esta noche (`en` ≥ `desde`) no se repite.
 */
import { traerTodo } from "../datos/repos";
import { Cliente as ClienteAmazon, cuentasAmazon } from "../amazon/spapi";
import { fichasDeCatalogo } from "../amazon/catalogo";
import { fotosPropiasPorSku } from "../amazon/fotos-publicacion";
import { agruparAmazon, armarCatalogoAmazon, preciosTikTokPorModelo, stockPorModelo, type FichaGuardada } from "../tienda/catalogo-amazon";
import { fechaMx } from "./ventas-monitor";
import { configPorProducto } from "./productos";
import { guardarCacheApp, leerCacheAppGuardado } from "./cache-app";
import { refrescarFotosProducto } from "./fotos-producto";

export const CLAVE_CATALOGO_AMAZON = "catalogo-amazon";
export const CLAVE_FICHAS = "catalogo-amazon:asins";
export const DIAS_RELEER = 7;
/** ASINs por tanda antes de guardar lo avanzado (si la función muere, no se pierde). */
const TANDA = 200;

interface FichasGuardadas {
  /** asin → ficha + cuándo se leyó (ms) */
  asins: Record<string, FichaGuardada & { en: number }>;
}

export interface ResultadoCatalogoAmazon {
  modelos: number;
  productos: number;
  asinsLeidos: number;
  asinsPendientes: number;
  avisos: string[];
}

export async function refrescarCatalogoAmazon(
  admin: any,
  accountId: string,
  presupuestoMs: number,
  opciones: { soloArmar?: boolean; desde?: number } = {},
): Promise<ResultadoCatalogoAmazon> {
  const inicio = Date.now();
  const avisos: string[] = [];
  const [listings, padres, config, guardado, ajustes, inventario, relampago, objetivos, kardex] = await Promise.all([
    traerTodo<any>(admin, "amazon_listings", "seller_sku, asin, estado, titulo", (q) => q.order("seller_sku", { ascending: true })),
    traerTodo<any>(admin, "amazon_padres", "asin, titulo, parent_asin", (q) => q.order("asin", { ascending: true })).catch(() => [] as any[]),
    configPorProducto(admin, accountId).catch(() => new Map()),
    leerCacheAppGuardado<FichasGuardadas>(admin, accountId, CLAVE_FICHAS).catch(() => null),
    traerTodo<any>(admin, "tienda_catalogo_ajustes", "modelo, oculto", (q) => q.eq("account_id", accountId).order("modelo", { ascending: true })).catch(
      () => [] as any[],
    ),
    admin
      .from("inventario_cache")
      .select("renglones:datos->datos->renglones")
      .eq("account_id", accountId)
      .maybeSingle()
      .then((r: any) => (Array.isArray(r?.data?.renglones) ? r.data.renglones : null)),
    // Lo mismo que lee Precios para TikTok (30 días de MELI por omisión).
    admin
      .rpc("meli_neto_relampago_por_modelo", { p_account: accountId, p_desde: fechaMx(29) })
      .then((r: any) => (r?.error ? null : ((r?.data ?? []) as any[]))),
    traerTodo<any>(admin, "tiktok_precios_objetivo", "modelo, precio, quitar_retencion", (q) => q.eq("account_id", accountId).order("modelo", { ascending: true })).catch(
      () => [] as any[],
    ),
    traerTodo<any>(admin, "tiktok_inventario", "sku, saldo", (q) => q.eq("account_id", accountId).order("sku", { ascending: true })).catch(() => null),
  ]);
  if (!kardex) avisos.push("Sin el kardex de TikTok: su bodega sale en cero.");
  if (!relampago) avisos.push("Sin el relámpago de MELI: solo salen los precios capturados en «Mi precio».");
  const precios = preciosTikTokPorModelo(relampago ?? [], objetivos ?? []);
  if (!inventario) avisos.push("Sin la vista de inventario: bodega y mar salen en cero.");
  const ocultos = new Set<string>((ajustes ?? []).filter((a: any) => a.oculto).map((a: any) => String(a.modelo).toUpperCase()));
  const stock = stockPorModelo(inventario ?? [], kardex ?? []);
  const previas = guardado && guardado.estado === "encontrado" ? guardado.valor.datos?.asins : null;
  const fichas: FichasGuardadas = { asins: { ...(previas ?? {}) } };

  const modelos = agruparAmazon(listings ?? []);
  const limite = opciones.desde ?? Date.now() - DIAS_RELEER * 86_400_000;
  const cuenta = opciones.soloArmar ? null : ((await cuentasAmazon(admin))[0] ?? null);
  const sellerId = cuenta?.sellingPartnerId?.trim() || null;
  const skuDeAsin = new Map<string, string>();
  for (const m of modelos) for (const c of m.colores) c.asins.forEach((a, i) => skuDeAsin.has(a) || skuDeAsin.set(a, c.skus[i]));
  const todos = [...skuDeAsin.keys()];
  const necesitaCatalogo = (a: string) => !fichas.asins[a] || fichas.asins[a].en < limite;
  // La ficha capturada se pide con el catálogo y, a lo guardado sin ella, aparte.
  const necesitaPropias = (a: string) => Boolean(sellerId) && (necesitaCatalogo(a) || fichas.asins[a].p === undefined);
  const porLeer = todos.filter((a) => necesitaCatalogo(a) || necesitaPropias(a));
  // Lo nunca leído primero.
  porLeer.sort((a, b) => (fichas.asins[a]?.en ?? 0) - (fichas.asins[b]?.en ?? 0));

  let leidos = 0;
  if (opciones.soloArmar) {
    /* el back: solo rearmar con lo ya leído */
  } else if (!cuenta) avisos.push("Amazon no está conectado: el catálogo se arma con lo ya leído.");
  else if (porLeer.length) {
    if (!sellerId) avisos.push("Sin el Seller ID de Amazon: las fotos por color salen solo del catálogo público.");
    const cliente = new ClienteAmazon(cuenta, inicio + presupuestoMs - 20_000);
    let avisoPropias = false;
    for (let i = 0; i < porLeer.length; i += TANDA) {
      if (Date.now() - inicio > presupuestoMs - 40_000) break;
      const tanda = porLeer.slice(i, i + TANDA);
      const tandaCatalogo = tanda.filter(necesitaCatalogo);
      const tandaPropias = tanda.filter(necesitaPropias);
      const contestados = new Set<string>();
      try {
        if (tandaCatalogo.length) {
          const r = await fichasDeCatalogo(cliente, tandaCatalogo);
          const ahora = Date.now();
          // Solo se anota lo que Amazon contestó: un lote cortado por tiempo se vuelve a pedir.
          for (const [a, f] of r) {
            fichas.asins[a] = { ...(fichas.asins[a]?.p ? { p: fichas.asins[a].p } : {}), f: f.imagenes, c: f.clasificacion, t: f.titulo, en: ahora };
            contestados.add(a);
          }
        }
      } catch (err) {
        avisos.push(`Catálogo de Amazon: ${(err as Error).message}`);
        break;
      }
      if (sellerId && tandaPropias.length) {
        try {
          const propias = await fotosPropiasPorSku(cliente, sellerId, tandaPropias.map((a) => skuDeAsin.get(a)!));
          for (const a of tandaPropias) {
            const fotos = propias.get(String(skuDeAsin.get(a)).toUpperCase());
            if (!fotos || !fichas.asins[a]) continue;
            fichas.asins[a].p = fotos;
            contestados.add(a);
          }
        } catch (err) {
          // La ficha capturada es lo que se puede: sin ella quedan las fotos del catálogo y se reintenta en la siguiente.
          if (!avisoPropias) avisos.push(`Fichas capturadas de Amazon: ${(err as Error).message}`);
          avisoPropias = true;
        }
      }
      leidos += contestados.size;
      await guardarCacheApp(admin, accountId, CLAVE_FICHAS, fichas, Date.now() - inicio);
    }
  }

  const categoriaDe = new Map<string, string | null>();
  for (const [modelo, cfg] of config as Map<string, { categoria?: string | null }>) {
    categoriaDe.set(String(modelo).toUpperCase(), cfg?.categoria ?? null);
  }
  const tituloPadre = new Map<string, string | null>();
  const tituloDeParent = new Map<string, string | null>();
  for (const p of padres ?? []) if (p.parent_asin && p.titulo && !tituloDeParent.has(p.parent_asin)) tituloDeParent.set(p.parent_asin, p.titulo);
  for (const p of padres ?? []) tituloPadre.set(p.asin, p.titulo ?? (p.parent_asin ? (tituloDeParent.get(p.parent_asin) ?? null) : null));

  const mapa = new Map<string, FichaGuardada>(Object.entries(fichas.asins));
  const productos = armarCatalogoAmazon(modelos, mapa, categoriaDe, tituloPadre, { ocultos, stock, precios });
  const pendientes = Math.max(0, porLeer.length - leidos);
  await guardarCacheApp(
    admin,
    accountId,
    CLAVE_CATALOGO_AMAZON,
    { generado: new Date().toISOString(), modelos: modelos.length, asinsPendientes: pendientes, productos },
    Date.now() - inicio,
  );
  const resultado = { modelos: modelos.length, productos: productos.length, asinsLeidos: leidos, asinsPendientes: pendientes, avisos };
  if (opciones.soloArmar) return resultado;
  // Las fotos que enseñan Contenedores y Catálogo y costos salen de estas mismas fichas.
  await refrescarFotosProducto(admin, accountId).catch((err) => avisos.push(`Fotos de producto: ${(err as Error).message}`));
  await admin.from("tiktok_sync_log").insert({
    account_id: accountId,
    tarea: "catalogo-amazon",
    inicio: new Date(inicio).toISOString(),
    fin: new Date().toISOString(),
    estado: avisos.length ? "con avisos" : "ok",
    detalle: { ...resultado, origen: opciones.desde ? "nocturno" : "hora", asinsPorLeer: porLeer.length },
  });
  return resultado;
}
