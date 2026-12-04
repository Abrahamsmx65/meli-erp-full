"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { fotoAmazon, nombreProducto, srcSetAmazon } from "@/lib/catalogo-vista";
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
  /** puntos clave de la ficha y la descripción sin repetirlos */
  puntos: string[];
  descripcion: string[];
}

/** El número de la talla («23 MX» → «23»): la talla mexicana es el largo del pie en cm. */
const numeroTalla = (talla: string) => /^\s*(\d+(?:[.,]\d+)?)\s*(mx)?\s*$/i.exec(talla)?.[1] ?? null;
const cm = (talla: string) => {
  const n = numeroTalla(talla);
  return n ? `${n} cm` : null;
};
/** «Forro cálido: Los botines…» → la parte antes de los dos puntos va en negritas. */
function Punto({ texto }: { texto: string }) {
  const m = /^([^:]{3,60}):\s*(.+)$/s.exec(texto);
  return m ? (
    <>
      <strong>{m[1]}.</strong> {m[2]}
    </>
  ) : (
    <>{texto}</>
  );
}

/**
 * La ficha: a la izquierda TODAS las fotos del color en rejilla (en el
 * celular, deslizables), a la derecha lo que se decide —color, talla en la
 * regla, agregar— fijo mientras se baja, y los detalles en acordeones.
 */
export function Ficha({ producto, tipo, familia, video, calificacion, garantia, envioGratis, tallaInicial, puntos, descripcion }: Props) {
  const { agregar } = useCarrito();
  const nombre = nombreProducto(producto.titulo);
  // El primer color que tenga la talla de la liga (?talla=25), si no el primero con existencia.
  const colorInicial = Math.max(
    0,
    tallaInicial
      ? producto.colores.findIndex((c) => c.tallas.some((t) => t.talla === tallaInicial && t.disponible > 0))
      : producto.colores.findIndex((c) => c.disponible > 0),
  );
  const [colorIdx, setColorIdx] = useState(colorInicial);
  const color = producto.colores[colorIdx];
  const [skuId, setSkuId] = useState<string | null>(() => color?.tallas.find((t) => t.talla === tallaInicial && t.disponible > 0)?.skuId ?? null);
  const [agregado, setAgregado] = useState(false);
  const [faltaTalla, setFaltaTalla] = useState(false);

  const fotos = useMemo(() => (color?.fotos.length ? color.fotos : producto.imagenes).slice(0, 8), [producto.imagenes, color]);
  const talla = color?.tallas.find((t) => t.skuId === skuId) ?? null;
  const precios = color?.tallas.filter((t) => t.disponible > 0).map((t) => t.precio) ?? [];
  const precio = talla?.precio ?? (precios.length ? Math.min(...precios) : (producto.precioDesde ?? 0));
  const lista = talla?.precioLista ?? producto.precioListaDesde ?? null;
  const descuento = lista && lista > precio ? Math.round((1 - precio / lista) * 100) : 0;
  const sinExistencia = (color?.disponible ?? 0) <= 0;

  // Celular: qué foto se ve en la galería deslizable (los puntitos de abajo).
  const galeria = useRef<HTMLDivElement>(null);
  const [vista, setVista] = useState(0);
  useEffect(() => {
    const el = galeria.current;
    if (!el) return;
    const alMover = () => setVista(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)));
    el.addEventListener("scroll", alMover, { passive: true });
    return () => el.removeEventListener("scroll", alMover);
  }, []);
  const piezas = fotos.length + (video ? 1 : 0);

  function elegirColor(i: number) {
    const nuevo = producto.colores[i];
    setColorIdx(i);
    // Se queda la misma talla si el color nuevo la tiene.
    const misma = talla ? nuevo.tallas.find((t) => t.talla === talla.talla && t.disponible > 0) : null;
    setSkuId(misma?.skuId ?? null);
    setAgregado(false);
    galeria.current?.scrollTo({ left: 0 });
  }

  return (
    <div className="ficha">
      <div>
        <div className="galeria" ref={galeria} aria-label={`Fotos de ${nombre}`}>
          {fotos.map((f, i) => (
            <div key={f} className="galeria-item">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={fotoAmazon(f, i === 0 ? 1200 : 800)}
                srcSet={srcSetAmazon(f, [600, 900, 1300])}
                sizes={i === 0 ? "(min-width: 900px) 58vw, 100vw" : "(min-width: 900px) 29vw, 100vw"}
                alt={`${nombre}${color ? `, color ${color.color}` : ""}${i ? `, foto ${i + 1}` : ""}`}
                loading={i < 2 ? "eager" : "lazy"}
                fetchPriority={i === 0 ? "high" : undefined}
              />
            </div>
          ))}
          {video && (
            <div className="galeria-item">
              <video src={video.url} poster={video.poster ?? undefined} muted loop playsInline autoPlay preload="metadata" aria-label={`Video de ${nombre}`} />
            </div>
          )}
        </div>
        {piezas > 1 && (
          <div className="galeria-puntos" aria-hidden="true">
            {Array.from({ length: piezas }, (_, i) => (
              <span key={i} data-activo={i === vista ? "si" : undefined} />
            ))}
          </div>
        )}
      </div>

      <div className="ficha-info">
        <div className="ficha-cabeza">
          <span className="ceja">{familia ? <Link href={`/tienda?familia=${familia.slug}`}>{tipo ?? familia.nombre}</Link> : tipo}</span>
          <h1 className="ficha-titulo">{nombre}</h1>
          {calificacion && (
            <a href="#resenas" className="ficha-resenas">
              <Estrellas valor={calificacion.promedio} total={calificacion.total} />
            </a>
          )}
          <div className="ficha-precio">
            {pesos(precio)}
            {descuento >= 5 && lista && (
              <>
                <s>{pesos(lista)}</s>
                <span className="sello sello-rebaja">−{descuento}%</span>
              </>
            )}
          </div>
        </div>

        {producto.colores.length > 0 && (
          <div>
            <div className="grupo-titulo">
              Color{" "}
              <span>
                {color?.color}
                {sinExistencia ? " · agotado" : ""}
              </span>
            </div>
            <div className="colores" role="group" aria-label="Color">
              {producto.colores.map((c, i) => (
                <button
                  key={c.color}
                  className={`color ${c.disponible <= 0 ? "color-agotado" : ""}`}
                  aria-pressed={i === colorIdx}
                  aria-label={`${c.color}${c.disponible <= 0 ? ", agotado" : ""}`}
                  title={c.color}
                  onClick={() => elegirColor(i)}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {c.imagen || c.fotos[0] ? <img src={fotoAmazon(c.imagen ?? c.fotos[0], 150)} alt="" /> : c.color}
                </button>
              ))}
            </div>
          </div>
        )}

        <div>
          <div className="grupo-titulo">
            Talla <span>{talla ? (cm(talla.talla) ?? talla.talla) : "Tu talla es el largo de tu pie en cm"}</span>
          </div>
          <div className="regla regla-tallas" role="group" aria-label="Talla">
            {color?.tallas.map((t) => {
              const sin = t.disponible <= 0;
              const pocas = !sin && t.disponible <= POCAS_PIEZAS;
              return (
                <button
                  key={t.skuId}
                  disabled={sin}
                  aria-pressed={t.skuId === skuId}
                  aria-label={`Talla ${t.talla}${sin ? ", agotada" : pocas ? `, quedan ${t.disponible}` : ""}`}
                  onClick={() => {
                    setSkuId(t.skuId);
                    setAgregado(false);
                    setFaltaTalla(false);
                  }}
                >
                  <strong>{numeroTalla(t.talla) ?? t.talla}</strong>
                  <small className={pocas ? "pocas" : undefined}>{sin ? "agotada" : pocas ? `quedan ${t.disponible}` : (cm(t.talla) ?? "")}</small>
                </button>
              );
            })}
          </div>
          {faltaTalla && (
            <p className="nota nota-error" role="alert" style={{ marginTop: 12 }}>
              Elige tu talla para agregarlo al carrito.
            </p>
          )}
        </div>

        <div className="comprar">
          <button
            className="boton boton-comprar"
            disabled={sinExistencia}
            onClick={() => {
              if (!talla) return setFaltaTalla(true);
              agregar(talla.skuId, 1);
              setAgregado(true);
            }}
          >
            {sinExistencia ? "Agotado en este color" : talla ? `Agregar al carrito · ${pesos(talla.precio)}` : "Agregar al carrito"}
          </button>
          {agregado ? (
            <p className="nota nota-bien" role="status">
              Listo, está en tu carrito. <Link href="/carrito">Ir a pagar</Link>
            </p>
          ) : (
            <p className="comprar-nota">
              <span>{envioGratis ? "Envío gratis a todo México" : "Envío a todo México"}</span>
              <span aria-hidden="true">·</span>
              <span>Meses sin intereses</span>
            </p>
          )}
        </div>

        <div className="acordeon">
          {puntos.length > 0 && (
            <details open>
              <summary>Lo que tiene</summary>
              <div className="acordeon-cuerpo">
                <ul>
                  {puntos.map((b, i) => (
                    <li key={i}>
                      <Punto texto={b} />
                    </li>
                  ))}
                </ul>
              </div>
            </details>
          )}
          {descripcion.length > 0 && (
            <details>
              <summary>Descripción</summary>
              <div className="acordeon-cuerpo">
                {descripcion.map((l, i) => (
                  <p key={i}>{l}</p>
                ))}
              </div>
            </details>
          )}
          <details>
            <summary>Envío y pagos</summary>
            <div className="acordeon-cuerpo">
              <p>{envioGratis ? "El envío es gratis a todo México, sin mínimo de compra." : "Enviamos a todo México."} Sale de nuestra bodega y sigues tu guía desde «Mi cuenta».</p>
              <p>Pagas con tarjeta de crédito o débito, meses sin intereses, OXXO o transferencia SPEI con Mercado Pago.</p>
            </div>
          </details>
          <details>
            <summary>Cómo elegir tu talla</summary>
            <div className="acordeon-cuerpo">
              <p>La talla mexicana es el largo de tu pie en centímetros. Párate sobre una hoja, marca el talón y la punta del dedo más largo y mide: si te da 25 cm, eres talla 25.</p>
              <p>Si quedas entre dos tallas, elige la más grande.</p>
            </div>
          </details>
          {garantia && (
            <details>
              <summary>Garantía</summary>
              <div className="acordeon-cuerpo">
                <p>Garantía de {garantia}. Si algo sale mal con tu par, escríbenos desde tu pedido y te ayudamos.</p>
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
