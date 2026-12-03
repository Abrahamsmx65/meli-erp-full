import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { listarProductos, resenasPorModelo, videosPorModelo, type ResenasModelo, type VideoProducto } from "@/lib/catalogo";
import { tituloCorto } from "@/lib/catalogo-vista";
import { FAMILIAS, familiaDe, filtrarProductos, tallasDisponibles } from "@/lib/familias";
import { pesos } from "@/lib/tienda";
import { Carrusel } from "@/components/carrusel";
import { FotoMarca } from "@/components/foto-marca";
import { TarjetaProducto } from "@/components/tarjeta-producto";
import { VideoProducto as Video } from "@/components/video-producto";

// El catálogo va en caché de un minuto (lib/catalogo.ts); la existencia se lee en cada visita.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: "GETAC · Sandalias de corcho, botas y pantuflas con envío gratis" },
  description:
    "Tienda oficial de calzado GETAC: sandalias de corcho y EVA, botas y botines, pantuflas de borrego. Envío gratis a todo México y pago con tarjeta, meses, OXXO o SPEI.",
  alternates: { canonical: "/" },
};

/** Los banners de la portada: las fotos de la tienda de marca en Amazon, cada una lleva a su familia. */
const BANNERS = [
  { base: "/marca/invierno-actitud", alt: "Invierno con actitud: el frío también tiene estilo", href: "/tienda?familia=botas", etiqueta: "Botas de invierno" },
  { base: "/marca/coleccion-pantuflas", alt: "Tu momento más cómodo · colección pantuflas", href: "/tienda?familia=pantuflas", etiqueta: "Pantuflas" },
  { base: "/marca/dia-real-botines", alt: "Hechos para tu día real: comodidad, diseño y versatilidad", href: "/tienda?familia=botas", etiqueta: "Botines" },
  { base: "/marca/sandalias-corcho", alt: "Sandalias de corcho", href: "/tienda?familia=sandalias", etiqueta: "Sandalias de corcho" },
];

export default async function Inicio({ searchParams }: { searchParams: Promise<{ modelo?: string; categoria?: string }> }) {
  // Las ligas viejas de la portada con filtros van al catálogo nuevo.
  const viejos = await searchParams;
  if (viejos.modelo || viejos.categoria) redirect("/tienda");

  const [productos, videos, resenas] = await Promise.all([
    listarProductos(),
    videosPorModelo().catch(() => ({}) as Record<string, VideoProducto[]>),
    resenasPorModelo().catch(() => ({}) as Record<string, ResenasModelo>),
  ]);
  const conStock = productos.filter((p) => p.disponible > 0);
  const favoritos = filtrarProductos(conStock, { orden: "destacados" }).slice(0, 8);
  const tallas = tallasDisponibles(conStock).filter((t) => /^\d+(\.\d+)?$/.test(t));
  const conVideo = conStock.filter((p) => p.modelo && videos[p.modelo]?.length).slice(0, 10);
  const sandalias = filtrarProductos(conStock, { familia: "sandalias" }).slice(0, 4);
  const calif = (m: string | null) => (m && resenas[m] ? { promedio: resenas[m].promedio, total: resenas[m].total } : null);
  const cuantos = (slug: string) => conStock.filter((p) => familiaDe(p.categoria)?.slug === slug).length;

  return (
    <>
      <section aria-label="Lo nuevo de la temporada">
        <Carrusel etiquetas={BANNERS.map((b) => b.etiqueta)}>
          {BANNERS.map((b, i) => (
            <Link key={b.base} href={b.href} className="portada-hero">
              <FotoMarca base={b.base} alt={b.alt} prioridad={i === 0} />
            </Link>
          ))}
        </Carrusel>
      </section>

      <section className="marco intro">
        <h1 className="entra">Comodidad que se ve bien</h1>
        <div className="entra" style={{ ["--i" as string]: 1 }}>
          <p>Sandalias de corcho, botas y pantuflas GETAC. Envío gratis a todo México y pago seguro con Mercado Pago.</p>
          <div className="intro-acciones">
            <Link href="/tienda" className="boton">
              Ver todo el calzado
            </Link>
            <Link href="/tienda?familia=pantuflas" className="boton boton-claro" style={{ background: "var(--piedra)" }}>
              Pantuflas
            </Link>
          </div>
        </div>
      </section>

      <section className="marco" aria-labelledby="t-familias">
        <h2 id="t-familias" className="sr">
          Categorías
        </h2>
        <div className="familias">
          {FAMILIAS.map((f, i) => (
            <Link key={f.slug} href={`/tienda?familia=${f.slug}`} className="familia entra" style={{ ["--i" as string]: i }}>
              <div className="familia-foto">
                <FotoMarca base={f.tarjeta} alt={f.nombre} />
              </div>
              <div className="familia-pie">
                <div>
                  <strong>{f.nombre}</strong>
                  <br />
                  <span>{f.frase}</span>
                </div>
                <span>{cuantos(f.slug)} modelos →</span>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {favoritos.length > 0 && (
        <section className="marco seccion" aria-labelledby="t-favoritos">
          <div className="seccion-cabeza">
            <h2 id="t-favoritos" className="entra">
              Los favoritos de la temporada
            </h2>
            <Link href="/tienda" className="ver-todo">
              Ver todo <span aria-hidden="true">→</span>
            </Link>
          </div>
          <div className="productos">
            {favoritos.map((p, i) => (
              <TarjetaProducto key={p.product_id} p={p} prioridad={i < 4} calificacion={calif(p.modelo)} />
            ))}
          </div>
        </section>
      )}

      {tallas.length > 0 && (
        <section className="seccion seccion-piedra" aria-labelledby="t-talla">
          <div className="marco mi-talla">
            <div className="entra">
              <h2 id="t-talla">¿Qué talla eres?</h2>
              <p>Elige tu número y te enseñamos solo lo que hay en tu talla hoy. La talla mexicana es el largo de tu pie en centímetros.</p>
            </div>
            <div className="tallero entra" style={{ ["--i" as string]: 1 }}>
              {tallas.map((t) => (
                <Link key={t} href={`/tienda?talla=${encodeURIComponent(t)}`} aria-label={`Ver lo que hay en talla ${t}`}>
                  <span>
                    <strong>{t}</strong>
                    <br />
                    <small>{t} cm</small>
                  </span>
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}

      {conVideo.length > 0 && (
        <section className="marco seccion" aria-labelledby="t-videos">
          <div className="seccion-cabeza">
            <h2 id="t-videos" className="entra">
              Míralos puestos
            </h2>
            <p>Videos cortos de cada modelo para que veas cómo se ven en el pie antes de pedirlos.</p>
          </div>
          <div className="riel">
            {conVideo.map((p) => {
              const v = videos[p.modelo!][0];
              return (
                <div key={p.product_id} className="video-tarjeta">
                  <Video src={v.url} poster={v.poster ?? p.colores[0]?.fotos[0] ?? null} titulo={tituloCorto(p.titulo)} />
                  <Link href={`/p/${p.product_id}`} style={{ textDecoration: "none", display: "grid", gap: 2 }}>
                    <strong>{tituloCorto(p.titulo)}</strong>
                    {p.precioDesde != null && <span>{pesos(p.precioDesde)}</span>}
                  </Link>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="marco" aria-labelledby="t-escenas">
        <h2 id="t-escenas" className="sr">
          Sandalias para cada día
        </h2>
        <div className="escenas">
          <Link href="/tienda?familia=sandalias&tipo=EVA" className="escena entra">
            <FotoMarca base="/marca/escena-alberca" alt="Sandalias EVA a la orilla de la alberca" />
            <div className="escena-texto">
              <h3>Sandalias EVA</h3>
              <p>Ligeras, se mojan y se secan solas.</p>
            </div>
          </Link>
          <Link href="/tienda?familia=sandalias&tipo=De+corcho" className="escena entra" style={{ ["--i" as string]: 1 }}>
            <FotoMarca base="/marca/escena-cafe" alt="Sandalias de corcho en una terraza" />
            <div className="escena-texto">
              <h3>Sandalias de corcho</h3>
              <p>La plantilla toma la forma de tu pie.</p>
            </div>
          </Link>
        </div>
      </section>

      {sandalias.length > 0 && (
        <section className="marco seccion" aria-labelledby="t-sandalias">
          <div className="seccion-cabeza">
            <h2 id="t-sandalias" className="entra">
              Sandalias para todo el año
            </h2>
            <Link href="/tienda?familia=sandalias" className="ver-todo">
              Ver sandalias <span aria-hidden="true">→</span>
            </Link>
          </div>
          <div className="productos">
            {sandalias.map((p) => (
              <TarjetaProducto key={p.product_id} p={p} calificacion={calif(p.modelo)} />
            ))}
          </div>
        </section>
      )}

      <Link href="/tienda" className="banda-marca" aria-label="GETAC, comodidad en cada paso. Ver todo el calzado">
        <FotoMarca base="/marca/marca-getac" alt="GETAC since 1981 · comodidad en cada paso, diseñados para tu vida real" />
      </Link>

      <section className="marco seccion" aria-labelledby="t-promesas">
        <h2 id="t-promesas" className="sr">
          Cómo compras en GETAC
        </h2>
        <div className="promesas">
          <div className="entra">
            <h3>Envío gratis</h3>
            <p>A todo México, sin mínimo de compra. En «Mi cuenta» ves el estado de tu pedido y su guía.</p>
          </div>
          <div className="entra" style={{ ["--i" as string]: 1 }}>
            <h3>Paga como quieras</h3>
            <p>Tarjeta de crédito o débito, meses sin intereses, OXXO o transferencia SPEI con Mercado Pago.</p>
          </div>
          <div className="entra" style={{ ["--i" as string]: 2 }}>
            <h3>Lo que ves, lo hay</h3>
            <p>La existencia de cada talla es la de nuestra bodega en este momento. Si dice «quedan 2», quedan 2.</p>
          </div>
        </div>
      </section>
    </>
  );
}
