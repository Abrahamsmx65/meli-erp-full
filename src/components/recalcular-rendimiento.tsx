"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Botón «Recalcular» del panel de rendimiento: arranca el cálculo por atrás
 * y pregunta cada 20 s hasta que lo guardado cambia; entonces vuelve a pedir
 * la pantalla. `auto` lo arranca solo (la primera vez, cuando no hay nada).
 */
export function RecalcularRendimiento({ generadoEn, auto }: { generadoEn: string | null; auto?: boolean }) {
  const router = useRouter();
  const [estado, setEstado] = useState<"quieto" | "calculando" | "error">("quieto");
  const reloj = useRef<ReturnType<typeof setInterval> | null>(null);
  const arrancado = useRef(false);

  const parar = () => {
    if (reloj.current) clearInterval(reloj.current);
    reloj.current = null;
  };
  useEffect(() => parar, []);

  const recalcular = async () => {
    if (estado === "calculando") return;
    setEstado("calculando");
    try {
      const r = await fetch("/api/rendimiento", { method: "POST" });
      if (!r.ok) throw new Error();
    } catch {
      setEstado("error");
      return;
    }
    const inicio = Date.now();
    parar();
    reloj.current = setInterval(async () => {
      try {
        const r = await fetch("/api/rendimiento", { cache: "no-store" });
        const j = (await r.json()) as { generadoEn: string | null };
        if (j.generadoEn && j.generadoEn !== generadoEn) {
          parar();
          setEstado("quieto");
          router.refresh();
          return;
        }
      } catch {
        // sin señal un momento: se vuelve a preguntar
      }
      if (Date.now() - inicio > 15 * 60_000) {
        parar();
        setEstado("error");
      }
    }, 20_000);
  };

  useEffect(() => {
    if (auto && !arrancado.current) {
      arrancado.current = true;
      void recalcular();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto]);

  return (
    <span className="inline-flex items-center gap-2">
      {estado === "error" ? <span className="text-xs" style={{ color: "var(--critico-texto)" }}>No terminó; intenta de nuevo.</span> : null}
      <button type="button" className="boton boton-borde boton-chico" onClick={recalcular} disabled={estado === "calculando"}>
        {estado === "calculando" ? "Calculando… (unos minutos)" : "Recalcular"}
      </button>
    </span>
  );
}
