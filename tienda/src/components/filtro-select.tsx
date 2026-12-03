"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";

/** Un filtro de lista desplegable que cambia un parámetro de la URL (talla, orden). */
export function FiltroSelect({
  etiqueta,
  valor,
  opciones,
  parametro,
}: {
  etiqueta: string;
  valor: string;
  opciones: { valor: string; texto: string }[];
  parametro: string;
}) {
  const router = useRouter();
  const ruta = usePathname();
  const params = useSearchParams();
  const [cargando, iniciar] = useTransition();
  return (
    <label style={{ display: "inline-flex", alignItems: "center", gap: 8, opacity: cargando ? 0.6 : 1 }}>
      <span className="sr">{etiqueta}</span>
      <select
        value={valor}
        onChange={(e) => {
          const q = new URLSearchParams(params.toString());
          if (e.target.value) q.set(parametro, e.target.value);
          else q.delete(parametro);
          const s = q.toString();
          iniciar(() => router.push(s ? `${ruta}?${s}` : ruta, { scroll: false }));
        }}
      >
        {opciones.map((o) => (
          <option key={o.valor} value={o.valor}>
            {o.texto}
          </option>
        ))}
      </select>
    </label>
  );
}
