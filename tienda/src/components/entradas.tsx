"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Las entradas al hacer scroll: todo lo marcado `.entra` sube y aparece una
 * vez, escalonado por `--i`. Sin JavaScript nada se esconde (la clase `js`
 * del <html> la pone este mismo script).
 */
export function Entradas() {
  const ruta = usePathname();
  useEffect(() => {
    document.documentElement.classList.add("js");
    const io = new IntersectionObserver(
      (entradas) => {
        for (const e of entradas) {
          if (e.isIntersecting) {
            e.target.classList.add("visto");
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    document.querySelectorAll(".entra:not(.visto)").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [ruta]);
  return null;
}
