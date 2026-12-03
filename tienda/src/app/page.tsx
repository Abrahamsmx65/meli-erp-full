import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { listarProductos, resenasPorModelo, type ResenasModelo } from "@/lib/catalogo";
import { FAMILIAS, familiaDe, filtrarProductos, tallasDisponibles } from "@/lib/familias";
import { FotoMarca } from "@/components/foto-marca";
import { TarjetaProducto } from "@/components/tarjeta-producto";

// El catálogo va en caché de un minuto (lib/catalogo.ts); la existencia se lee en cada visita.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: "GETAC · Pantuflas, botas y sandalias con envío gratis" },
  description:
    "Tienda oficial de calzado GETAC: pantuflas de borrego, botas y botines, sandalias de corcho y EVA. Envío gratis a todo México y pago con tarjeta, meses, OXXO o SPEI.",
  alternates: { canonical: "/" },
};

/** La foto de producto de cada familia (sobre blanco, se funde con el panel). */
const FOTO_FAMILIA: Record<string, string> = {
  pantuflas: "/marca/r-pantufla",
  botas: "/marca/r-bota",
  sandalias: "/marca/r-sandalia",
};

export default async function Inicio({ searchParams }: { searchParams: Promise<{ modelo?: string; categoria?: string }> }) {
  // Las ligas viejas de la portada con filtros van al catálogo.
  const viejos = await searchParams;
  if (viejos.modelo || viejos.categoria) redirect("/tienda");

  const [productos, resenas] = await Promise.all([listarProductos(), resenasPorModelo().catch(() => ({}) as Record<string, ResenasModelo>)]);
  const conStock = productos.filter((p) => p.disponible > 0);
  const masVendidos = filtrarProductos(conStock, { orden: "destacados" }).slice(0, 8);
  const vistos = new Set(masVendidos.map((p) => p.product_id));
  const deFamilia = (slug: string) =>
    filtrarProductos(
      conStock.filter((p) => !vistos.has(p.product_id)),
      { familia: slug },
    ).slice(0, 4);
  const botas = deFamilia("botas");
  const sandalias = deFamilia("sandalias");
  const tallas = tallasDisponibles(conStock).filter((t) => /^\d+(\.\d+)?$/.test(t));
  const calif = (m: string | null) => (m && resenas[m] ? { promedio: resenas[m].promedio, total: resenas[m].total } : null);
  const cuantos = (slug: string) => conStock.filter((p) => familiaDe(p.categoria)?.slug === slug).length;

  return (
    <>
      <section className="hero" aria-labelledby="t-hero">
        <div className="hero-texto">
          <span className="ceja">Temporada de frío</span>
          <h1 id="t-hero">Para quedarte en casa.</h1>
          <p>Pantuflas con forro de borrego y botas calientitas. Envío gratis a todo México.</p>
          <div className="hero-acciones">
            <Link href="/tienda?familia=pantuflas" className="boton">
              Ver pantuflas
            </Link>
            <Link href="/tienda?familia=botas" className="boton boton-claro">
              Ver botas
            </Link>
          </div>
        </div>
        <div className="hero-foto">
          <FotoMarca base="/marca/r-hogar" alt="Una pareja en la sala con pantuflas GETAC" prioridad />
        </div>
      </section>

      <section className="marco seccion" aria-labelledby="t-familias">
        <div className="seccion-cabeza">
          <h2 id="t-familias">Compra por categoría</h2>
        </div>
        <div className="familias">
          {FAMILIAS.map((f) => (
            <Link key={f.slug} href={`/tienda?familia=${f.slug}`} className="familia">
              <div className="familia-foto">
                <FotoMarca base={FOTO_FAMILIA[f.slug] ?? f.tarjeta} alt="" />
              </div>
              <div className="familia-pie">
                <strong>{f.nombre}</strong>
                <span>{cuantos(f.slug)} modelos</span>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {masVendidos.length > 0 && (
        <section className="marco" aria-labelledby="t-vendidos" style={{ paddingBottom: "clamp(56px, 7vw, 112px)" }}>
          <div className="seccion-cabeza">
            <h2 id="t-vendidos">Lo más vendido</h2>
            <Link href="/tienda" className="liga-flecha">
              Ver todo <span aria-hidden="true">→</span>
            </Link>
          </div>
          <div className="productos">
            {masVendidos.map((p, i) => (
              <TarjetaProducto key={p.product_id} p={p} prioridad={i < 4} calificacion={calif(p.modelo)} />
            ))}
          </div>
        </section>
      )}

      {botas.length > 0 && (
        <section className="marco" aria-labelledby="t-botas" style={{ paddingBottom: "clamp(56px, 7vw, 112px)" }}>
          <div className="editorial">
            <Link href="/tienda?familia=botas" className="editorial-foto">
              <FotoMarca base="/marca/r-nieve" alt="Botas de borrego GETAC en la nieve" />
              <div className="editorial-texto">
                <h2 id="t-botas">Botas para el frío</h2>
                <p>Forro de borrego, suela gruesa y un tobillo que no deja pasar el aire.</p>
                <span className="boton boton-blanco">Ver botas</span>
              </div>
            </Link>
            <div className="productos">
              {botas.map((p) => (
                <TarjetaProducto key={p.product_id} p={p} calificacion={calif(p.modelo)} />
              ))}
            </div>
          </div>
        </section>
      )}

      {tallas.length > 0 && (
        <section className="seccion regla-seccion" aria-labelledby="t-talla">
          <div className="marco">
            <div className="regla-cabeza">
              <h2 id="t-talla">Tu talla es lo que mide tu pie</h2>
              <p>Mide tu pie del talón a la punta: esos centímetros son tu talla. Elígela y te enseñamos solo lo que hay en ella hoy.</p>
            </div>
            <nav className="regla" aria-label="Comprar por talla">
              {tallas.map((t) => (
                <Link key={t} href={`/tienda?talla=${encodeURIComponent(t)}`} aria-label={`Ver lo que hay en talla ${t}`}>
                  <strong>{t}</strong>
                  <small>{t} cm</small>
                </Link>
              ))}
            </nav>
          </div>
        </section>
      )}

      {sandalias.length > 0 && (
        <section className="marco seccion" aria-labelledby="t-sandalias">
          <div className="editorial editorial-volteado">
            <Link href="/tienda?familia=sandalias" className="editorial-foto" style={{ ["--foco" as string]: "62% 100%" }}>
              <FotoMarca base="/marca/escena-cafe" alt="Sandalias GETAC en una terraza" />
              <div className="editorial-texto">
                <h2 id="t-sandalias">Sandalias para todo el año</h2>
                <p>Corcho que toma la forma de tu pie y EVA que se moja y se seca sola.</p>
                <span className="boton boton-blanco">Ver sandalias</span>
              </div>
            </Link>
            <div className="productos">
              {sandalias.map((p) => (
                <TarjetaProducto key={p.product_id} p={p} calificacion={calif(p.modelo)} />
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="marco" aria-labelledby="t-promesas" style={{ paddingBottom: "clamp(56px, 7vw, 112px)" }}>
        <h2 id="t-promesas" className="sr">
          Cómo compras en GETAC
        </h2>
        <div className="promesas">
          <div>
            <h3>Envío gratis</h3>
            <p>A todo México, sin mínimo de compra. Sigues tu guía desde «Mi cuenta».</p>
          </div>
          <div>
            <h3>Paga como quieras</h3>
            <p>Tarjeta, meses sin intereses, OXXO o transferencia SPEI con Mercado Pago.</p>
          </div>
          <div>
            <h3>Lo que ves, lo hay</h3>
            <p>La existencia de cada talla es la de nuestra bodega en este momento.</p>
          </div>
        </div>
      </section>
    </>
  );
}
