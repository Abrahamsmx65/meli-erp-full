"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/** El menú del celular: las familias en una hoja que baja desde arriba. */
export function MenuMovil({ familias }: { familias: { slug: string; nombre: string }[] }) {
  const [abierto, setAbierto] = useState(false);
  const ruta = usePathname();
  const boton = useRef<HTMLButtonElement>(null);

  useEffect(() => setAbierto(false), [ruta]);
  useEffect(() => {
    if (!abierto) return;
    const cerrar = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAbierto(false);
        boton.current?.focus();
      }
    };
    document.addEventListener("keydown", cerrar);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", cerrar);
      document.body.style.overflow = "";
    };
  }, [abierto]);

  return (
    <>
      <button ref={boton} className="menu-boton" aria-expanded={abierto} aria-controls="menu-movil" onClick={() => setAbierto(!abierto)}>
        <span className="menu-icono" aria-hidden="true" />
        <span className="sr">{abierto ? "Cerrar menú" : "Abrir menú"}</span>
      </button>
      <div id="menu-movil" className="menu-hoja" data-abierto={abierto} hidden={!abierto}>
        <nav aria-label="Menú">
          {familias.map((f) => (
            <Link key={f.slug} href={`/tienda?familia=${f.slug}`}>
              {f.nombre}
            </Link>
          ))}
          <Link href="/tienda">Todo el calzado</Link>
          <Link href="/cuenta" className="menu-chico">
            Mi cuenta
          </Link>
          <Link href="/carrito" className="menu-chico">
            Carrito
          </Link>
        </nav>
      </div>
    </>
  );
}
