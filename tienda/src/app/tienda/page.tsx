import type { Metadata } from "next";
import Link from "next/link";
import { listarProductos, resenasPorModelo, type ResenasModelo } from "@/lib/catalogo";
import { FAMILIAS, familiaDe, familiaPorSlug, filtrarProductos, tallasDisponibles, tiposDe, type Orden } from "@/lib/familias";
import { FotoMarca } from "@/components/foto-marca";
import { TarjetaProducto } from "@/components/tarjeta-producto";
import { FiltroSelect } from "@/components/filtro-select";

export const dynamic = "force-dynamic";

/** La foto de cada familia en su encabezado (sin texto encima). */
const ESCENA: Record<string, string> = { pantuflas: "/marca/r-hogar", botas: "/marca/r-calle", sandalias: "/marca/escena-alberca" };

type Busqueda = { familia?: string; tipo?: string; talla?: string; orden?: string };

export async function generateMetadata({ searchParams }: { searchParams: Promise<Busqueda> }): Promise<Metadata> {
  const { familia, tipo, talla, orden } = await searchParams;
  const f = familiaPorSlug(familia);
  const titulo = f ? `${tipo && tipo !== f.nombre ? `${f.nombre}: ${tipo}` : f.nombre} GETAC` : "Todo el calzado GETAC";
  return {
    title: titulo,
    description: f ? `${f.nombre} GETAC con envío gratis a todo México. ${f.frase}` : "Sandalias, botas y pantuflas GETAC con envío gratis a todo México.",
    // Solo la familia es una página propia para buscadores; la talla y el orden son vistas.
    alternates: { canonical: f ? `/tienda?familia=${f.slug}` : "/tienda" },
    robots: talla || orden || tipo ? { index: false, follow: true } : undefined,
  };
}

function liga(base: Busqueda, cambio: Partial<Busqueda>): string {
  const q = new URLSearchParams();
  const todo = { ...base, ...cambio };
  for (const k of ["familia", "tipo", "talla", "orden"] as const) if (todo[k]) q.set(k, todo[k]!);
  const s = q.toString();
  return s ? `/tienda?${s}` : "/tienda";
}

export default async function Tienda({ searchParams }: { searchParams: Promise<Busqueda> }) {
  const busqueda = await searchParams;
  const [productos, resenas] = await Promise.all([listarProductos(), resenasPorModelo().catch(() => ({}) as Record<string, ResenasModelo>)]);
  const familia = familiaPorSlug(busqueda.familia);
  const orden = (["destacados", "precio-menor", "precio-mayor"].includes(busqueda.orden ?? "") ? busqueda.orden : "destacados") as Orden;
  const deFamilia = familia ? productos.filter((p) => familiaDe(p.categoria)?.slug === familia.slug) : productos;
  const tipos = tiposDe(deFamilia);
  const tallas = tallasDisponibles(deFamilia).filter((t) => /^\d+(\.\d+)?$/.test(t));
  const lista = filtrarProductos(productos, { familia: familia?.slug, tipo: busqueda.tipo, talla: busqueda.talla, orden });
  const calif = (m: string | null) => (m && resenas[m] ? { promedio: resenas[m].promedio, total: resenas[m].total } : null);

  return (
    <>
      {familia ? (
        <section className="catalogo-cabeza">
          <div className="catalogo-cabeza-texto">
            <h1>{familia.nombre}</h1>
            <p>{familia.frase}</p>
          </div>
          <FotoMarca base={ESCENA[familia.slug] ?? familia.escena} alt="" prioridad />
        </section>
      ) : (
        <section className="marco catalogo-titulo">
          <h1>{busqueda.talla ? `Talla ${busqueda.talla}` : "Todo el calzado"}</h1>
        </section>
      )}

      <div className="marco barra-filtros">
        <nav className="barra-filtros-fila tipos" aria-label="Categorías">
          <Link href={liga({ talla: busqueda.talla, orden: busqueda.orden }, {})} className="filtro" aria-current={!familia}>
            Todo
          </Link>
          {FAMILIAS.map((f) => (
            <Link key={f.slug} href={liga({ talla: busqueda.talla, orden: busqueda.orden }, { familia: f.slug })} className="filtro" aria-current={familia?.slug === f.slug}>
              {f.nombre}
            </Link>
          ))}
        </nav>
        {familia && tipos.length > 1 && (
          <nav className="barra-filtros-fila tipos" aria-label={`Tipos de ${familia.nombre.toLowerCase()}`}>
            <Link href={liga(busqueda, { tipo: undefined })} className="filtro" aria-current={!busqueda.tipo}>
              Todas
            </Link>
            {tipos.map((t) => (
              <Link key={t} href={liga(busqueda, { tipo: t })} className="filtro" aria-current={busqueda.tipo === t}>
                {t}
              </Link>
            ))}
          </nav>
        )}
        <div className="barra-filtros-fila">
          <FiltroSelect
            etiqueta="Talla"
            valor={busqueda.talla ?? ""}
            opciones={[{ valor: "", texto: "Todas las tallas" }, ...tallas.map((t) => ({ valor: t, texto: `Talla ${t} · ${t} cm` }))]}
            parametro="talla"
          />
          <FiltroSelect
            etiqueta="Ordenar"
            valor={orden === "destacados" ? "" : orden}
            opciones={[
              { valor: "", texto: "Destacados" },
              { valor: "precio-menor", texto: "Precio: menor a mayor" },
              { valor: "precio-mayor", texto: "Precio: mayor a menor" },
            ]}
            parametro="orden"
          />
          <span className="cuenta" aria-live="polite">
            {lista.length} {lista.length === 1 ? "producto" : "productos"}
          </span>
        </div>
      </div>

      <section className="marco" style={{ paddingBottom: "clamp(56px, 8vw, 120px)" }} aria-label="Productos">
        {lista.length ? (
          <div className="productos">
            {lista.map((p, i) => (
              <TarjetaProducto key={p.product_id} p={p} prioridad={i < 4} calificacion={calif(p.modelo)} talla={busqueda.talla} />
            ))}
          </div>
        ) : (
          <div className="vacio">
            <h2>No hay nada con esos filtros hoy</h2>
            <p className="suave">Prueba otra talla o mira todo el calzado: la existencia cambia todos los días.</p>
            <Link href="/tienda" className="boton">
              Ver todo el calzado
            </Link>
          </div>
        )}
      </section>
    </>
  );
}
