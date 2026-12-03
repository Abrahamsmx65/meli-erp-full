import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listarProductos, resenasPorModelo, unProducto, videosPorModelo, type ResenasModelo, type VideoProducto } from "@/lib/catalogo";
import { fotoAmazon, tituloCorto } from "@/lib/catalogo-vista";
import { config } from "@/lib/config";
import { descripcionSinRepetir, familiaDe, filtrarProductos, garantiaDe, nombreCategoria } from "@/lib/familias";
import { ContenidoAplus } from "@/components/aplus";
import { Estrellas } from "@/components/estrellas";
import { Ficha } from "@/components/ficha";
import { TarjetaProducto } from "@/components/tarjeta-producto";
import { VideoProducto as Video } from "@/components/video-producto";

// La existencia se lee en cada visita: es la misma que TikTok y cambia al minuto.
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const p = await unProducto(id).catch(() => null);
  if (!p) return { title: "Producto" };
  const titulo = tituloCorto(p.titulo);
  const foto = p.colores[0]?.fotos[0] ?? p.imagenes[0];
  const descripcion = `${titulo}. ${(p.bullets?.[0] ?? p.descripcion ?? "").slice(0, 120)} Envío gratis a todo México.`.replace(/\s+/g, " ");
  return {
    title: titulo,
    description: descripcion.slice(0, 160),
    alternates: { canonical: `/p/${id}` },
    openGraph: { title: titulo, description: descripcion.slice(0, 200), images: foto ? [fotoAmazon(foto, 1200)] : [], type: "website" },
  };
}

export default async function Producto({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ talla?: string }> }) {
  const [{ id }, { talla }] = await Promise.all([params, searchParams]);
  const p = await unProducto(id);
  if (!p) notFound();
  const [videos, resenas, todos] = await Promise.all([
    videosPorModelo().catch(() => ({}) as Record<string, VideoProducto[]>),
    resenasPorModelo().catch(() => ({}) as Record<string, ResenasModelo>),
    listarProductos().catch(() => []),
  ]);
  const video = (p.modelo && videos[p.modelo]?.[0]) || null;
  const r = p.modelo ? resenas[p.modelo] : undefined;
  const calificacion = r?.promedio && r.total > 0 ? { promedio: r.promedio, total: r.total } : null;
  const familia = familiaDe(p.categoria);
  const tipo = nombreCategoria(p.categoria);
  const titulo = tituloCorto(p.titulo);
  const texto = descripcionSinRepetir(p.descripcion, p.bullets);
  const parecidos = filtrarProductos(
    todos.filter((x) => x.product_id !== p.product_id && x.disponible > 0),
    { familia: familia?.slug },
  ).slice(0, 4);
  const envioGratis = config.envio().costo === 0;

  // Datos estructurados para Google (Product + Offer). Sin calificación: Google
  // no acepta en el marcado reseñas que se escribieron en otro sitio.
  const precios = p.colores.flatMap((c) => c.tallas.filter((t) => t.disponible > 0).map((t) => t.precio));
  const urlTienda = (() => {
    try {
      return config.urlTienda();
    } catch {
      return "";
    }
  })();
  const ld = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: titulo,
    brand: { "@type": "Brand", name: "GETAC" },
    image: (p.colores[0]?.fotos ?? p.imagenes).slice(0, 5),
    description: (p.bullets ?? []).join(" ") || p.descripcion || titulo,
    category: tipo ?? undefined,
    offers: {
      "@type": "AggregateOffer",
      priceCurrency: "MXN",
      lowPrice: precios.length ? Math.min(...precios) : p.precioDesde,
      highPrice: precios.length ? Math.max(...precios) : p.precioDesde,
      offerCount: precios.length || 1,
      availability: p.disponible > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      url: `${urlTienda}/p/${p.product_id}`,
      ...(envioGratis
        ? {
            shippingDetails: {
              "@type": "OfferShippingDetails",
              shippingRate: { "@type": "MonetaryAmount", value: 0, currency: "MXN" },
              shippingDestination: { "@type": "DefinedRegion", addressCountry: "MX" },
            },
          }
        : {}),
    },
  };
  const migas = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Inicio", item: `${urlTienda}/` },
      ...(familia ? [{ "@type": "ListItem", position: 2, name: familia.nombre, item: `${urlTienda}/tienda?familia=${familia.slug}` }] : []),
      { "@type": "ListItem", position: familia ? 3 : 2, name: titulo },
    ],
  };

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify([ld, migas]).replace(/</g, "\\u003c") }} />
      <div className="marco">
        <nav className="miga" aria-label="Estás en">
          <Link href="/">Inicio</Link>
          <span aria-hidden="true">/</span>
          {familia && (
            <>
              <Link href={`/tienda?familia=${familia.slug}`}>{familia.nombre}</Link>
              <span aria-hidden="true">/</span>
            </>
          )}
          <span aria-current="page">{titulo}</span>
        </nav>
        <Ficha
          producto={p}
          tipo={tipo}
          familia={familia ? { slug: familia.slug, nombre: familia.nombre } : null}
          video={video}
          calificacion={calificacion}
          garantia={garantiaDe(p.descripcion)}
          envioGratis={envioGratis}
          tallaInicial={talla ?? null}
        />
      </div>

      {(video || (p.bullets && p.bullets.length > 0) || texto.length > 0) && (
        <section className="seccion seccion-piedra" aria-labelledby="t-detalles">
          <div className="marco en-accion" style={video ? undefined : { gridTemplateColumns: "1fr" }}>
            {video && <Video src={video.url} poster={video.poster ?? p.colores[0]?.fotos[0] ?? null} titulo={titulo} />}
            <div className="entra">
              <h2 id="t-detalles">{video ? "Míralo puesto" : "Lo que tiene"}</h2>
              {p.bullets && p.bullets.length > 0 && (
                <ul className="puntos">
                  {p.bullets.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              )}
              {texto.length > 0 && (
                <details className="detalles" style={{ marginTop: 20 }}>
                  <summary>Descripción completa</summary>
                  <div className="descripcion">
                    {texto.map((l, i) => (
                      <p key={i}>{l}</p>
                    ))}
                  </div>
                </details>
              )}
            </div>
          </div>
        </section>
      )}

      {p.aplus && p.aplus.length > 0 && <ContenidoAplus imagenes={p.aplus} />}

      {r && r.total > 0 && r.promedio && (
        <section id="resenas" className="seccion seccion-piedra" aria-labelledby="t-resenas">
          <div className="marco resenas">
            <div className="resenas-resumen">
              <h2 id="t-resenas">Lo que dicen quienes ya los tienen</h2>
              <div className="resenas-promedio">{r.promedio.toFixed(1)}</div>
              <Estrellas valor={r.promedio} total={r.total} />
              <div className="resenas-niveles" aria-label="Opiniones por estrellas">
                {(["5", "4", "3", "2", "1"] as const).map((n) => (
                  <div key={n}>
                    <span>{n}★</span>
                    <i>
                      <b style={{ width: `${r.total ? Math.round((r.niveles[n] / r.total) * 100) : 0}%` }} />
                    </i>
                    <span>{r.niveles[n].toLocaleString("es-MX")}</span>
                  </div>
                ))}
              </div>
              <p className="resenas-fuente">Opiniones de compradores de este modelo en {r.fuente}.</p>
            </div>
            {r.resenas.length > 0 && (
              <div className="resenas-lista">
                {r.resenas.map((x, i) => (
                  <article key={x.id} className="resena entra" style={{ ["--i" as string]: i % 3 }}>
                    <Estrellas valor={x.estrellas} chico />
                    {x.titulo && <strong>{x.titulo}</strong>}
                    <p>{x.texto}</p>
                    {x.fecha && <small>{new Date(x.fecha).toLocaleDateString("es-MX", { month: "long", year: "numeric" })} · {r.fuente}</small>}
                  </article>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {parecidos.length > 0 && (
        <section className="marco seccion" aria-labelledby="t-parecidos">
          <div className="seccion-cabeza">
            <h2 id="t-parecidos">También te puede gustar</h2>
            {familia && (
              <Link href={`/tienda?familia=${familia.slug}`} className="ver-todo">
                Ver {familia.nombre.toLowerCase()} <span aria-hidden="true">→</span>
              </Link>
            )}
          </div>
          <div className="productos">
            {parecidos.map((x) => (
              <TarjetaProducto
                key={x.product_id}
                p={x}
                calificacion={x.modelo && resenas[x.modelo] ? { promedio: resenas[x.modelo].promedio, total: resenas[x.modelo].total } : null}
              />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
