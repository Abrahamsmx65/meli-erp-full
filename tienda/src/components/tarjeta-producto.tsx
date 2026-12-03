import Link from "next/link";
import { tituloCorto } from "@/lib/catalogo-vista";
import { fotosDeTarjeta, nombreCategoria } from "@/lib/familias";
import { fotoAmazon, srcSetAmazon } from "@/lib/catalogo-vista";
import { pesos, type ProductoVista } from "@/lib/tienda";
import { Estrellas } from "./estrellas";

/** Una tarjeta de producto: foto (la segunda al pasar el mouse), nombre, colores y precio. Sin números de modelo. */
export function TarjetaProducto({
  p,
  prioridad = false,
  calificacion,
  talla,
}: {
  p: ProductoVista;
  prioridad?: boolean;
  calificacion?: { promedio: number | null; total: number } | null;
  talla?: string | null;
}) {
  const { principal, segunda } = fotosDeTarjeta(p);
  const agotado = p.disponible <= 0;
  const vivos = p.colores.filter((c) => c.disponible > 0);
  const muestra = (vivos.length ? vivos : p.colores).slice(0, 5);
  const descuento = p.precioListaDesde && p.precioDesde ? Math.round((1 - p.precioDesde / p.precioListaDesde) * 100) : 0;
  return (
    <Link href={`/p/${p.product_id}${talla ? `?talla=${encodeURIComponent(talla)}` : ""}`} className={`producto ${agotado ? "producto-agotado" : ""}`}>
      <div className="producto-foto">
        {principal && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={fotoAmazon(principal, 700)}
            srcSet={srcSetAmazon(principal)}
            sizes="(min-width: 1100px) 25vw, (min-width: 700px) 33vw, 50vw"
            alt={tituloCorto(p.titulo)}
            loading={prioridad ? "eager" : "lazy"}
            fetchPriority={prioridad ? "high" : undefined}
          />
        )}
        {segunda && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="producto-foto-2" src={fotoAmazon(segunda, 700)} alt="" loading="lazy" aria-hidden="true" />
        )}
        {agotado ? <span className="sello">Agotado</span> : descuento >= 5 ? <span className="sello sello-rebaja">−{descuento}%</span> : null}
      </div>
      <div className="producto-cuerpo">
        <span className="producto-tipo">{nombreCategoria(p.categoria) ?? "Calzado"}</span>
        <span className="producto-nombre">{tituloCorto(p.titulo)}</span>
        {calificacion?.promedio && calificacion.total > 0 ? <Estrellas valor={calificacion.promedio} total={calificacion.total} chico /> : null}
        <span className="producto-precio">
          {p.precioDesde != null ? pesos(p.precioDesde) : ""}
          {p.precioListaDesde ? <s>{pesos(p.precioListaDesde)}</s> : null}
        </span>
        <span className="producto-colores" aria-label={`${p.colores.length} ${p.colores.length === 1 ? "color" : "colores"}`}>
          {muestra.map((c) =>
            c.imagen ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={c.color} src={fotoAmazon(c.imagen, 100)} alt="" title={c.color} loading="lazy" />
            ) : (
              <span key={c.color} className="punto" title={c.color} />
            ),
          )}
          {p.colores.length > muestra.length && <span className="mas">+{p.colores.length - muestra.length}</span>}
        </span>
      </div>
    </Link>
  );
}
