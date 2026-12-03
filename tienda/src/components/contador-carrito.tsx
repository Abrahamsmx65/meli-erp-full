"use client";

import Link from "next/link";
import { useCarrito } from "./carrito";

export function ContadorCarrito() {
  const { piezas } = useCarrito();
  return (
    <Link href="/carrito" className="accion-carrito" aria-label={piezas ? `Carrito, ${piezas} ${piezas === 1 ? "par" : "pares"}` : "Carrito vacío"}>
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
        <path d="M5 8h14l-1.2 11.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8L5 8Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
        <path d="M9 8V6.5a3 3 0 0 1 6 0V8" fill="none" stroke="currentColor" strokeWidth="1.7" />
      </svg>
      <span className="accion-texto">Carrito</span>
      {piezas > 0 && <span className="contador">{piezas}</span>}
    </Link>
  );
}
