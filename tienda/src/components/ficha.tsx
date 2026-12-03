"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { fotoAmazon, srcSetAmazon, tituloCorto } from "@/lib/catalogo-vista";
import { POCAS_PIEZAS, pesos, type ProductoVista } from "@/lib/tienda";
import { useCarrito } from "./carrito";
import { Estrellas } from "./estrellas";

interface Props {
  producto: ProductoVista;
  tipo: string | null;
  familia: { slug: string; nombre: string } | null;
  video: { url: string; poster?: string | null } | null;
  calificacion: { promedio: number; total: number } | null;
  garantia: string | null;
  envioGratis: boolean;
  tallaInicial: string | null;
}

/** «23» → «23 cm»: la talla mexicana es el largo del pie. */
const cm = (talla: string) => (/^\d+(\.\d+)?$/.test(talla) ? `${talla} cm` : null);

export function Ficha({ producto, tipo, familia, video, calificacion, garantia, envioGratis, tallaInicial }: Props) {
  const { agregar } = useCarrito();
  const titulo = tituloCorto(producto.titulo);
  // El primer color que tenga la talla que trae la liga (?talla=25), si no el primero con existencia.
  const colorInicial = Math.max(
    0,
    tallaInicial ? producto.colores.findIndex((c) => c.tallas.some((t) => t.talla === tallaInicial && t.disponible > 0)) : 0,
  );
  const [colorIdx, setColorIdx] = useState(colorInicial);
  const color = producto.colores[colorIdx];
  const [skuId, setSkuId] = useState<string | null>(
    () => color?.tallas.find((t) => t.talla === tallaInicial && t.disponible > 0)?.skuId ?? null,
  );
  const [cantidad, setCantidad] = useState(1);
  const [agregado, setAgregado] = useState(false);
  const [faltaTalla, setFaltaTalla] = useState(false);

  const fotos = useMemo(() => (color?.fotos.length ? color.fotos : producto.imagenes), [producto.imagenes, color]);
  // La galería: las fotos del color y, al final, el video (si hay).
  const medios = useMemo(() => [...fotos.map((f) => ({ tipo: "foto" as const, src: f })), ...(video ? [{ tipo: "video" as const, src: video.url }] : [])], [fotos, video]);
  const [medioIdx, setMedioIdx] = useState(0);
  const medio = medios[Math.min(medioIdx, medios.length - 1)];

  const talla = color?.tallas.find((t) => t.skuId === skuId) ?? null;
  const precios = color?.tallas.filter((t) => t.disponible > 0).map((t) => t.precio) ?? [];
  const precio = talla?.precio ?? (precios.length ? Math.min(...precios) : (producto.precioDesde ?? 0));
  const lista = talla?.precioLista ?? producto.precioListaDesde ?? null;
  const tope = Math.min(10, talla?.disponible ?? 0);
  const sinExistencia = (color?.disponible ?? 0) <= 0;

  function elegirColor(i: number) {
    const nuevo = producto.colores[i];
    setColorIdx(i);
    // Se queda la misma talla si el color nuevo la tiene.
    const misma = talla ? nuevo.tallas.find((t) => t.talla === talla.talla && t.disponible > 0) : null;
    setSkuId(misma?.skuId ?? null);
    setMedioIdx(0);
    setAgregado(false);
  }

  return (
    <div className="ficha">
      <div className="galeria">
        <div className="galeria-principal">
          {medio?.tipo === "video" ? (
            <video src={medio.src} poster={video?.poster ?? undefined} controls autoPlay muted loop playsInline aria-label={`Video de ${titulo}`} />
          ) : medio ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={medio.src}
              src={fotoAmazon(medio.src, 1000)}
              srcSet={srcSetAmazon(medio.src, [600, 1000, 1500])}
              sizes="(min-width: 900px) 55vw, 100vw"
              alt={`${titulo}${color ? `, color ${color.color}` : ""}`}
              fetchPriority="high"
            />
          ) : null}
        </div>
        {medios.length > 1 && (
          <div className="miniaturas" role="group" aria-label="Fotos y video">
            {medios.map((m, i) => (
              <button
                key={m.src}
                aria-pressed={i === medioIdx}
                onClick={() => setMedioIdx(i)}
                aria-label={m.tipo === "video" ? "Ver el video" : `Foto ${i + 1}`}
                className={m.tipo === "video" ? "miniatura-video" : undefined}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={m.tipo === "video" ? fotoAmazon(video?.poster ?? fotos[0] ?? "", 150) : fotoAmazon(m.src, 150)} alt="" loading="lazy" />
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="ficha-info">
        <div>
          <span className="ficha-tipo">
            {familia ? <Link href={`/tienda?familia=${familia.slug}`}>{tipo ?? familia.nombre}</Link> : tipo}
          </span>
          <h1 className="ficha-titulo" data-largo={titulo.length > 60 ? "si" : undefined}>
            {titulo}
          </h1>
          {calificacion && (
            <a href="#resenas" className="ficha-resenas">
              <Estrellas valor={calificacion.promedio} total={calificacion.total} />
            </a>
          )}
        </div>

        <div className="ficha-precio">
          {pesos(precio)}
          {lista && lista > precio && <s>{pesos(lista)}</s>}
          {envioGratis && <small>Envío gratis</small>}
        </div>

        {producto.colores.length > 0 && (
          <div>
            <div className="grupo-titulo">
              Color <span>{color?.color}{sinExistencia ? " · agotado" : ""}</span>
            </div>
            <div className="colores" role="group" aria-label="Color">
              {producto.colores.map((c, i) => (
                <button
                  key={c.color}
                  className={`color ${c.disponible <= 0 ? "color-agotado" : ""} ${c.imagen ? "" : "color-sin-foto"}`}
                  aria-pressed={i === colorIdx}
                  aria-label={`${c.color}${c.disponible <= 0 ? ", agotado" : ""}`}
                  title={c.color}
                  onClick={() => elegirColor(i)}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {c.imagen ? <img src={fotoAmazon(c.imagen, 150)} alt="" /> : c.color}
                </button>
              ))}
            </div>
          </div>
        )}

        <div>
          <div className="grupo-titulo">
            Talla (MX) <span>{talla ? `${talla.talla}${cm(talla.talla) ? ` · ${cm(talla.talla)}` : ""}` : "La talla es el largo de tu pie"}</span>
          </div>
          <div className="tallas" role="group" aria-label="Talla">
            {color?.tallas.map((t) => {
              const sin = t.disponible <= 0;
              const pocas = !sin && t.disponible <= POCAS_PIEZAS;
              return (
                <button
                  key={t.skuId}
                  className="talla"
                  disabled={sin}
                  aria-pressed={t.skuId === skuId}
                  aria-label={`Talla ${t.talla}${sin ? ", agotada" : pocas ? `, quedan ${t.disponible}` : ""}`}
                  onClick={() => {
                    setSkuId(t.skuId);
                    setCantidad(1);
                    setAgregado(false);
                    setFaltaTalla(false);
                  }}
                >
                  <span>
                    <strong>{t.talla}</strong>
                    <br />
                    <small className={pocas ? "pocas" : undefined}>{sin ? "agotada" : pocas ? `quedan ${t.disponible}` : (cm(t.talla) ?? "")}</small>
                  </span>
                </button>
              );
            })}
          </div>
          {faltaTalla && (
            <p className="nota nota-error" role="alert" style={{ marginTop: 10 }}>
              Elige tu talla para agregarlo al carrito.
            </p>
          )}
        </div>

        <div className="comprar">
          <div className="cantidad" aria-label="Cantidad">
            <button onClick={() => setCantidad(Math.max(1, cantidad - 1))} aria-label="Uno menos" disabled={!talla || cantidad <= 1}>
              −
            </button>
            <span aria-live="polite">{cantidad}</span>
            <button onClick={() => setCantidad(Math.min(tope, cantidad + 1))} aria-label="Uno más" disabled={!talla || cantidad >= tope}>
              +
            </button>
          </div>
          <button
            className="boton boton-comprar"
            disabled={sinExistencia}
            onClick={() => {
              if (!talla) return setFaltaTalla(true);
              agregar(talla.skuId, cantidad);
              setAgregado(true);
            }}
          >
            {sinExistencia ? "Agotado en este color" : "Agregar al carrito"}
          </button>
        </div>

        {agregado && (
          <p className="nota nota-bien" role="status">
            Listo, está en tu carrito. <Link href="/carrito">Ir a pagar</Link>
          </p>
        )}

        <div className="garantias">
          <div>
            <Icono d="M3 7h11v8H3zM14 10h4l3 3v2h-7zM6.5 18.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM17.5 18.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z" />
            <span>
              <strong>{envioGratis ? "Envío gratis a todo México" : "Envío a todo México"}</strong>
              Sale de nuestra bodega; sigues tu guía desde «Mi cuenta».
            </span>
          </div>
          <div>
            <Icono d="M3 6h18v12H3zM3 10h18M7 15h4" />
            <span>
              <strong>Paga como quieras</strong>
              Tarjeta, meses sin intereses, OXXO o SPEI con Mercado Pago.
            </span>
          </div>
          {garantia && (
            <div>
              <Icono d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3Z" />
              <span>
                <strong>Garantía de {garantia}</strong>
                Si algo sale mal con tu par, te ayudamos.
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Icono({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}
