"use client";

import { useDeferredValue, useMemo, useState } from "react";
import type { Negocio, ProductoConfig } from "@/lib/servicios/productos";
import { FotoProducto } from "./ui/foto-producto";
import { FotoModelo } from "./ui/foto-modelo";

/** Renglones que se pintan de entrada (cada uno lleva dos campos de captura). */
const TOPE_INICIAL = 300;
const SIN_CATEGORIA = "Sin categoría";

/**
 * Captura de categoría y costo por producto.
 *
 * Se guarda renglón por renglón al salir del campo: capturar cien costos no
 * debe requerir cien clics en "guardar". El estado de cada renglón se ve al
 * lado (guardando… / ✓ / error).
 */
export function TablaProductos({
  productos,
  categorias,
}: {
  productos: ProductoConfig[];
  categorias: string[];
}) {
  const [filas, setFilas] = useState(productos);
  const [estado, setEstado] = useState<Record<string, "guardando" | "ok" | "error">>({});
  const [busqueda, setBusqueda] = useState("");
  const [soloSinCosto, setSoloSinCosto] = useState(false);
  const [negocio, setNegocio] = useState<Negocio | "">("");
  // Filtro por categoría. Se filtra con la categoría con que llegó cada
  // renglón, no con la que se está tecleando: así se puede filtrar «Sin
  // categoría» e ir asignándolas sin que el renglón desaparezca a la primera
  // letra. Lo recategorizado se acomoda al recargar.
  const [categoria, setCategoria] = useState<string>("");
  const categoriaDe = useMemo(
    () => new Map(productos.map((p) => [p.modelo, p.categoria?.trim() || SIN_CATEGORIA])),
    [productos],
  );
  const [tope, setTope] = useState(TOPE_INICIAL);

  // Cada renglón trae dos campos de captura: con cientos de modelos, pintar
  // todos y refiltrar en cada tecla se sentía. El filtro corre con el valor
  // diferido y se pintan los primeros `tope` (con «Mostrar más»).
  const busquedaDiferida = useDeferredValue(busqueda);
  const filtradas = useMemo(() => {
    const q = busquedaDiferida.trim().toUpperCase();
    return filas.filter((p) => {
      if (negocio && p.negocio !== negocio) return false;
      if (soloSinCosto && p.costoMxn != null) return false;
      if (categoria && (categoriaDe.get(p.modelo) ?? SIN_CATEGORIA) !== categoria) return false;
      if (!q) return true;
      return (
        p.modelo.toUpperCase().includes(q) ||
        (p.categoria ?? "").toUpperCase().includes(q) ||
        (p.titulo ?? "").toUpperCase().includes(q)
      );
    });
  }, [filas, busquedaDiferida, soloSinCosto, negocio, categoria, categoriaDe]);

  // Las categorías que hay, con cuántos renglones tiene cada una dentro del
  // negocio elegido (Todo / Calzado / Fundas).
  const opcionesCategoria = useMemo(() => {
    const cuenta = new Map<string, number>();
    for (const p of filas) {
      if (negocio && p.negocio !== negocio) continue;
      const c = categoriaDe.get(p.modelo) ?? SIN_CATEGORIA;
      cuenta.set(c, (cuenta.get(c) ?? 0) + 1);
    }
    return [...cuenta.entries()].sort((a, b) =>
      a[0] === SIN_CATEGORIA ? 1 : b[0] === SIN_CATEGORIA ? -1 : a[0].localeCompare(b[0], "es"),
    );
  }, [filas, negocio, categoriaDe]);
  const visibles = filtradas.slice(0, tope);

  const clave = (p: ProductoConfig) => p.modelo;

  const guardar = async (p: ProductoConfig) => {
    const k = clave(p);
    setEstado((e) => ({ ...e, [k]: "guardando" }));
    try {
      const r = await fetch("/api/productos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          modelo: p.modelo,
          categoria: p.categoria ?? "",
          costoMxn: p.costoMxn ?? 0,
        }),
      });
      if (!r.ok) throw new Error((await r.json())?.error ?? "error");
      setEstado((e) => ({ ...e, [k]: "ok" }));
    } catch {
      setEstado((e) => ({ ...e, [k]: "error" }));
    }
  };

  const actualizar = (k: string, cambios: Partial<ProductoConfig>) => {
    setFilas((l) => l.map((p) => (clave(p) === k ? { ...p, ...cambios } : p)));
  };

  const conteos = useMemo(
    () => ({
      sinCosto: filas.filter((p) => p.costoMxn == null).length,
      calzado: filas.filter((p) => p.negocio === "calzado").length,
      fundas: filas.filter((p) => p.negocio === "fundas").length,
    }),
    [filas],
  );
  const sinCosto = conteos.sinCosto;

  return (
    <section className="tarjeta overflow-hidden">
      <header className="flex flex-wrap items-center gap-3 border-b p-4 hairline">
        <input
          type="search"
          value={busqueda}
          onChange={(e) => {
            setBusqueda(e.target.value);
            setTope(TOPE_INICIAL);
          }}
          placeholder="Buscar modelo, color o categoría…"
          className="min-w-[16rem] flex-1 rounded-lg border px-2 py-1.5 text-sm"
          style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
        />
        <div className="flex items-center gap-1 text-xs">
          {([
            ["", "Todo"],
            ["calzado", "Calzado"],
            ["fundas", "Fundas"],
          ] as [Negocio | "", string][]).map(([valor, texto]) => (
            <button
              key={valor}
              type="button"
              onClick={() => setNegocio(valor)}
              className="rounded-full border px-3 py-1 font-medium"
              style={
                negocio === valor
                  ? { background: "var(--acento)", color: "#fff", borderColor: "var(--acento)" }
                  : { borderColor: "var(--borde)" }
              }
            >
              {texto} ({valor ? conteos[valor] : filas.length})
            </button>
          ))}
        </div>
        <select
          value={categoria}
          onChange={(e) => {
            setCategoria(e.target.value);
            setTope(TOPE_INICIAL);
          }}
          aria-label="Filtrar por categoría"
          className="rounded-lg border px-2 py-1.5 text-sm"
          style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
        >
          <option value="">Todas las categorías</option>
          {opcionesCategoria.map(([c, cuantos]) => (
            <option key={c} value={c}>
              {c} ({cuantos})
            </option>
          ))}
          {categoria && !opcionesCategoria.some(([c]) => c === categoria) ? (
            <option value={categoria}>{categoria} (0)</option>
          ) : null}
        </select>
        <label className="flex items-center gap-2 text-sm texto-2">
          <input
            type="checkbox"
            checked={soloSinCosto}
            onChange={(e) => setSoloSinCosto(e.target.checked)}
          />
          Solo sin costo ({sinCosto})
        </label>
      </header>

      <div className="max-h-[40rem] overflow-auto">
        <table className="datos">
          <thead>
            <tr>
              <th className="w-12">Foto</th>
              <th>Modelo</th>
              <th>Negocio</th>
              <th>Producto</th>
              <th className="num">Colores</th>
              <th className="num">SKUs</th>
              <th>Categoría</th>
              <th className="num">Costo (MXN/pieza)</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {visibles.map((p) => {
              const k = clave(p);
              const st = estado[k];
              return (
                <tr key={k}>
                  <td>{p.foto ? <FotoProducto url={p.foto} alt={p.modelo} /> : <FotoModelo modelo={p.modelo} />}</td>
                  <td className="font-medium">{p.modelo}</td>
                  <td className="text-xs texto-tenue">
                    {p.negocio === "fundas" ? "Fundas" : "Calzado"}
                  </td>
                  <td
                    className="max-w-72 truncate text-xs texto-2"
                    title={p.titulo ?? ""}
                  >
                    {p.titulo ?? "—"}
                  </td>
                  <td className="num cifra">{p.colores}</td>
                  <td className="num cifra">{p.tallas}</td>
                  <td>
                    <input
                      list="categorias-conocidas"
                      value={p.categoria ?? ""}
                      onChange={(e) => actualizar(k, { categoria: e.target.value })}
                      onBlur={() => guardar({ ...p })}
                      placeholder={p.negocio === "fundas" ? "Fundas, micas…" : "corcho, EVA, pantufla…"}
                      className="w-36 rounded-lg border px-2 py-1 text-sm"
                      style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
                    />
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      min={0}
                      step="0.5"
                      value={p.costoMxn ?? ""}
                      onChange={(e) =>
                        actualizar(k, {
                          costoMxn: e.target.value === "" ? null : Number(e.target.value),
                        })
                      }
                      onBlur={() => guardar({ ...p })}
                      placeholder="—"
                      className="cifra w-28 rounded-lg border px-2 py-1 text-right text-sm"
                      style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
                    />
                  </td>
                  <td className="text-sm">
                    {st === "guardando" ? (
                      <span className="texto-tenue">…</span>
                    ) : st === "ok" ? (
                      <span style={{ color: "var(--exito-texto)" }}>✓</span>
                    ) : st === "error" ? (
                      <span style={{ color: "var(--critico-texto)" }}>✗</span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filtradas.length > visibles.length ? (
          <div className="flex items-center gap-3 border-t p-3 text-xs hairline texto-tenue">
            Se muestran {visibles.length} de {filtradas.length}; busca un modelo para encontrarlo más rápido.
            <button
              type="button"
              onClick={() => setTope((t) => t + TOPE_INICIAL)}
              className="rounded-lg border px-3 py-1 font-medium"
              style={{ borderColor: "var(--borde)", color: "var(--ink-1)" }}
            >
              Mostrar más
            </button>
          </div>
        ) : null}
      </div>

      <datalist id="categorias-conocidas">
        {categorias.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
    </section>
  );
}
