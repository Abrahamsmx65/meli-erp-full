"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type {
  CategoriaStore,
  ModeloContenido,
  TotalesContenido,
} from "@/lib/servicios/contenido-amazon";
import { Aviso } from "@/components/ui/pagina";
import { Pestanas } from "@/components/ui/pestanas";
import { confirmar } from "@/components/ui/confirmar";
import { FotoModelo } from "@/components/ui/foto-modelo";

type Estado = "guardando" | "ok" | "error";

/** El palomeo del renglón: guarda al instante, sin botón de por medio. */
function Palomeo({
  valor,
  onCambio,
  deshabilitado,
}: {
  valor: boolean;
  onCambio: (v: boolean) => void;
  deshabilitado?: boolean;
}) {
  return (
    <input
      type="checkbox"
      checked={valor}
      disabled={deshabilitado}
      onChange={(e) => onCambio(e.target.checked)}
      className="h-4 w-4 cursor-pointer"
    />
  );
}

function Marca({ estado }: { estado?: Estado }) {
  if (!estado) return null;
  const texto = estado === "guardando" ? "…" : estado === "ok" ? "✓" : "✗";
  const color =
    estado === "error"
      ? "var(--estado-critico)"
      : estado === "ok"
        ? "var(--exito-texto)"
        : "var(--ink-muted)";
  return (
    <span className="text-xs" style={{ color }}>
      {texto}
    </span>
  );
}

export function ContenidoAmazonPanel({
  modelos,
  categorias,
  totales,
  verEliminados,
  sinRefrescar,
  soloLectura,
  token,
  linkPublico,
}: {
  modelos: ModeloContenido[];
  categorias: CategoriaStore[];
  totales: TotalesContenido;
  verEliminados: boolean;
  sinRefrescar: boolean;
  soloLectura: boolean;
  /** Puesto = se entró con el link sin contraseña, no con sesión. */
  token?: string;
  /** El link para compartir; solo lo ve el dueño. */
  linkPublico?: string | null;
}) {
  const router = useRouter();

  // Las dos puertas a la misma pantalla: la del dueño (con sesión) y la del
  // link sin contraseña. Cambia a dónde se guarda, no qué se guarda.
  const publico = Boolean(token);
  const rutaGuardar = publico ? `/api/contenido-publico/${token}` : "/api/amazon/contenido";
  const rutaCategorias = publico
    ? `/api/contenido-publico/${token}`
    : "/api/amazon/contenido/categorias";
  const rutaImagenes = (modelo: string) =>
    publico
      ? `/api/contenido-publico/${token}/imagenes/${encodeURIComponent(modelo)}`
      : `/api/amazon/contenido/${encodeURIComponent(modelo)}/imagenes`;
  const rutaAsins = (modelo: string) =>
    publico
      ? `/api/contenido-publico/${token}/asins/${encodeURIComponent(modelo)}`
      : `/api/amazon/contenido/${encodeURIComponent(modelo)}/asins`;
  const base = publico ? `/contenido/${token}` : "/amazon/contenido";

  const [filas, setFilas] = useState(modelos);
  const [cats, setCats] = useState(categorias);
  const [estado, setEstado] = useState<Record<string, Estado>>({});
  const [aviso, setAviso] = useState<string | null>(null);
  const [zip, setZip] = useState<string | null>(null);
  const [excel, setExcel] = useState<string | null>(null);
  const [refrescando, setRefrescando] = useState(false);

  // El link se guarda como ruta y se completa con el origen ya montado: el
  // servidor no conoce el dominio y armarlo aquí evita el brinco de hidratación.
  const [rutaLink, setRutaLink] = useState(linkPublico ?? null);
  const [origen, setOrigen] = useState("");
  const [rotando, setRotando] = useState(false);
  const [copiado, setCopiado] = useState(false);
  useEffect(() => setOrigen(window.location.origin), []);
  const link = rutaLink ? `${origen}${rutaLink}` : null;

  const [seleccion, setSeleccion] = useState<Set<string>>(new Set());
  const [categoriaMasiva, setCategoriaMasiva] = useState("");
  const [asignando, setAsignando] = useState(false);

  const [busqueda, setBusqueda] = useState("");
  const [filtro, setFiltro] = useState<
    "todos" | "nuevos" | "activos" | "sinAplus" | "sinCategoria"
  >("todos");
  const [nuevaCategoria, setNuevaCategoria] = useState("");

  const marcar = (clave: string, e: Estado) => setEstado((s) => ({ ...s, [clave]: e }));

  /**
   * Guarda lo anotado a un modelo. Optimista y sin recargar la página: el
   * dueño va a pulsar ▲ cinco veces seguidas y el palomeo no puede titubear.
   * Por eso la lista se filtra y se cuenta aquí, no en el servidor.
   */
  async function guardar(fila: ModeloContenido, cambios: Partial<ModeloContenido>) {
    setFilas((l) => l.map((m) => (m.modelo === fila.modelo ? { ...m, ...cambios } : m)));
    marcar(fila.modelo, "guardando");
    setAviso(null);
    try {
      // La anotación se escribe en TODOS los códigos de la publicación:
      // palomear GT117-GT122 palomea a los seis.
      const r = await fetch(rutaGuardar, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tipo: "modelo", modelos: fila.codigos, ...cambios }),
      });
      if (!r.ok) throw new Error((await r.json())?.error ?? "No se pudo guardar.");
      marcar(fila.modelo, "ok");
    } catch (err) {
      marcar(fila.modelo, "error");
      setAviso((err as Error).message);
    }
  }

  /** La categoría de un jalón para todos los renglones seleccionados. */
  async function asignarMasivo(categoria: string | null) {
    const elegidos = filas.filter((m) => seleccion.has(m.modelo));
    if (!elegidos.length) return;
    setAsignando(true);
    setAviso(null);
    setFilas((l) => l.map((m) => (seleccion.has(m.modelo) ? { ...m, categoria } : m)));
    try {
      const r = await fetch(rutaGuardar, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tipo: "modelo",
          modelos: elegidos.flatMap((m) => m.codigos),
          categoria: categoria ?? "",
        }),
      });
      if (!r.ok) throw new Error((await r.json())?.error ?? "No se pudo asignar.");
      setAviso(
        categoria
          ? `Listo: ${elegidos.length} con categoría ${categoria}.`
          : `Listo: ${elegidos.length} sin categoría.`,
      );
      setSeleccion(new Set());
    } catch (err) {
      setAviso((err as Error).message);
    } finally {
      setAsignando(false);
    }
  }

  async function guardarCategoria(
    nombre: string,
    cambios: Partial<CategoriaStore> & { accion?: string; nuevoNombre?: string },
  ) {
    const clave = `cat:${nombre}`;
    marcar(clave, "guardando");
    setAviso(null);
    try {
      const r = await fetch(rutaCategorias, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tipo: "categoria", nombre, ...cambios }),
      });
      if (!r.ok) throw new Error((await r.json())?.error ?? "No se pudo guardar.");
      marcar(clave, "ok");
      return true;
    } catch (err) {
      marcar(clave, "error");
      setAviso((err as Error).message);
      return false;
    }
  }

  async function agregarCategoria() {
    const nombre = nuevaCategoria.trim();
    if (!nombre) return;
    if (cats.some((c) => c.nombre.toUpperCase() === nombre.toUpperCase())) {
      setAviso("Esa categoría ya está en la lista.");
      return;
    }
    if (await guardarCategoria(nombre, {})) {
      setCats((l) =>
        [
          ...l,
          { nombre, creada: false, imagenes: false, paginaStore: false, notas: "", modelos: 0 },
        ].sort((a, b) => a.nombre.localeCompare(b.nombre, "es")),
      );
      setNuevaCategoria("");
    }
  }

  async function borrarCategoria(nombre: string) {
    if (await guardarCategoria(nombre, { accion: "borrar" })) {
      setCats((l) => l.filter((c) => c.nombre !== nombre));
      // Los modelos que la tenían se quedaron sin categoría.
      setFilas((l) => l.map((m) => (m.categoria === nombre ? { ...m, categoria: null } : m)));
    }
  }

  /** Baja un archivo por fetch para poder avisar si el servidor contesta mal. */
  async function bajarArchivo(ruta: string, nombre: string, siFalla: string) {
    const r = await fetch(ruta);
    if (!r.ok) throw new Error((await r.json())?.error ?? siFalla);
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = nombre;
    a.click();
    URL.revokeObjectURL(url);
  }

  /** Trae el ZIP por fetch para poder avisar mientras Amazon contesta. */
  async function descargar(modelo: string) {
    setZip(modelo);
    setAviso(null);
    try {
      await bajarArchivo(
        rutaImagenes(modelo),
        `${modelo} imagenes.zip`,
        "No se pudieron traer las imágenes.",
      );
    } catch (err) {
      setAviso((err as Error).message);
    } finally {
      setZip(null);
    }
  }

  /**
   * El Excel con todos los ASINs de la publicación: se le pega al contenido
   * A+ cuando se crea en Seller Central.
   */
  async function descargarAsins(modelo: string) {
    setExcel(modelo);
    setAviso(null);
    try {
      await bajarArchivo(
        rutaAsins(modelo),
        `${modelo} ASINs.xlsx`,
        "No se pudo armar el Excel de ASINs.",
      );
    } catch (err) {
      setAviso((err as Error).message);
    } finally {
      setExcel(null);
    }
  }

  /** Genera un link nuevo y deja muerto el anterior. */
  async function regenerarLink() {
    if (!(await confirmar({ titulo: "¿Generar un link nuevo?", mensaje: "El link de ahora dejará de funcionar y habrá que mandar el nuevo.", confirmar: "Generar link nuevo", peligro: true }))) {
      return;
    }
    setRotando(true);
    setAviso(null);
    try {
      const r = await fetch("/api/amazon/contenido/acceso", { method: "POST" });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? "No se pudo generar.");
      setRutaLink(`/contenido/${j.token}`);
      setCopiado(false);
    } catch (err) {
      setAviso((err as Error).message);
    } finally {
      setRotando(false);
    }
  }

  async function actualizarCatalogo() {
    setRefrescando(true);
    setAviso(null);
    try {
      const r = await fetch("/api/amazon/catalogo", { method: "POST" });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? "No se pudo actualizar.");
      setAviso(j.mensaje ?? "Listo.");
      if (j.estado === "cargado") router.refresh();
    } catch (err) {
      setAviso((err as Error).message);
    } finally {
      setRefrescando(false);
    }
  }

  /** Cuántos modelos usa cada categoría, contado sobre lo que se ve ahora. */
  const usoCategoria = useMemo(() => {
    const uso = new Map<string, number>();
    for (const m of filas) {
      if (m.eliminado || !m.categoria) continue;
      uso.set(m.categoria, (uso.get(m.categoria) ?? 0) + 1);
    }
    return uso;
  }, [filas]);

  // Los que se quitaron en esta sesión ya no están en la lista del servidor.
  const eliminados = verEliminados
    ? filas.filter((m) => m.eliminado).length
    : totales.eliminados + filas.filter((m) => m.eliminado).length;

  const visibles = useMemo(() => {
    const q = busqueda.trim().toUpperCase();
    return filas.filter((m) => {
      if (m.eliminado && !verEliminados) return false;
      if (filtro === "nuevos" && !m.nuevo) return false;
      if (filtro === "activos" && !m.activo) return false;
      if (filtro === "sinAplus" && m.aplus) return false;
      if (filtro === "sinCategoria" && m.categoria) return false;
      if (!q) return true;
      return (
        m.modelo.includes(q) ||
        (m.titulo ?? "").toUpperCase().includes(q) ||
        (m.categoria ?? "").toUpperCase().includes(q)
      );
    });
  }, [filas, busqueda, filtro, verEliminados]);

  return (
    <div className="flex flex-col gap-6">
      {aviso ? (
        <Aviso>{aviso}</Aviso>
      ) : null}

      {sinRefrescar ? (
        <Aviso tono="alerta">
          Esta lista sale del histórico de ventas. Dale a <strong>Actualizar desde Amazon</strong>{" "}
          para traer el catálogo completo, con las publicaciones que todavía no venden.
        </Aviso>
      ) : null}

      <Pestanas
        pestanas={[
          {
            id: "modelos",
            titulo: "Modelos",
            cuenta: visibles.length,
            contenido: (
              <section className="tarjeta overflow-hidden">
                <header className="flex flex-wrap items-center gap-3 border-b p-4 hairline">
                  <input
                    type="search"
                    value={busqueda}
                    onChange={(e) => setBusqueda(e.target.value)}
                    placeholder="Buscar modelo, título o categoría…"
                    className="min-w-[14rem] flex-1 rounded-lg border px-2 py-1.5 text-sm"
                    style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
                  />
                  <select
                    value={filtro}
                    onChange={(e) => setFiltro(e.target.value as typeof filtro)}
                    className="rounded-lg border px-2 py-1.5 text-sm"
                    style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
                  >
                    <option value="todos">Todos</option>
                    <option value="nuevos">Nuevos</option>
                    <option value="activos">Solo activos</option>
                    <option value="sinAplus">Sin contenido A+</option>
                    <option value="sinCategoria">Sin categoría</option>
                  </select>
                  {publico ? null : (
                    <button
                      type="button"
                      onClick={() => void actualizarCatalogo()}
                      disabled={refrescando}
                      className="boton boton-borde boton-chico disabled:opacity-50"
                    >
                      {refrescando ? "Preguntando…" : "Actualizar desde Amazon"}
                    </button>
                  )}
                  <Link
                    href={verEliminados ? base : `${base}?eliminados=1`}
                    className="texto-2 text-sm underline"
                  >
                    {verEliminados ? "Volver a la lista" : `Ver eliminados (${eliminados})`}
                  </Link>
                </header>

                {seleccion.size > 0 ? (
                  <div
                    className="flex flex-wrap items-center gap-3 border-b px-4 py-3 hairline"
                    style={{ background: "color-mix(in oklab, var(--acento) 8%, transparent)" }}
                  >
                    <span className="text-sm font-medium">
                      {seleccion.size} seleccionado{seleccion.size === 1 ? "" : "s"}
                    </span>
                    <select
                      value={categoriaMasiva}
                      onChange={(e) => setCategoriaMasiva(e.target.value)}
                      className="rounded border px-2 py-1 text-sm"
                      style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
                    >
                      <option value="">— elegir categoría —</option>
                      {cats.map((c) => (
                        <option key={c.nombre} value={c.nombre}>
                          {c.nombre}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void asignarMasivo(categoriaMasiva || null)}
                      disabled={soloLectura || asignando || (!categoriaMasiva && true)}
                      className="boton boton-primario boton-chico disabled:opacity-60"
                    >
                      {asignando ? "Asignando…" : "Asignar categoría"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void asignarMasivo(null)}
                      disabled={soloLectura || asignando}
                      className="boton boton-borde boton-chico disabled:opacity-50"
                    >
                      Quitar categoría
                    </button>
                    <button
                      type="button"
                      onClick={() => setSeleccion(new Set())}
                      className="texto-2 ml-auto text-xs underline"
                    >
                      Limpiar selección
                    </button>
                  </div>
                ) : null}

                <div className="max-h-[46rem] overflow-auto">
                  <table className="datos">
                    <thead>
                      <tr>
                        <th>
                          <input
                            type="checkbox"
                            className="h-4 w-4 cursor-pointer"
                            checked={visibles.length > 0 && visibles.every((m) => seleccion.has(m.modelo))}
                            onChange={(e) =>
                              setSeleccion(e.target.checked ? new Set(visibles.map((m) => m.modelo)) : new Set())
                            }
                            title="Seleccionar todos los visibles"
                          />
                        </th>
                        <th className="num">Prio</th>
                        <th>Modelos</th>
                        <th>Publicación</th>
                        <th>Categoría</th>
                        <th>Imágenes</th>
                        <th>A+</th>
                        <th>Notas</th>
                        <th>Amazon</th>
                        <th>Fotos</th>
                        <th>ASINs</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {visibles.map((m) => (
                        <tr key={m.modelo} style={m.eliminado ? { opacity: 0.55 } : undefined}>
                          <td>
                            <input
                              type="checkbox"
                              className="h-4 w-4 cursor-pointer"
                              checked={seleccion.has(m.modelo)}
                              onChange={(e) =>
                                setSeleccion((sel) => {
                                  const nuevo = new Set(sel);
                                  if (e.target.checked) nuevo.add(m.modelo);
                                  else nuevo.delete(m.modelo);
                                  return nuevo;
                                })
                              }
                            />
                          </td>
                          <td className="num whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => void guardar(m, { prioridad: Math.max(0, m.prioridad - 1) })}
                              disabled={soloLectura || m.prioridad <= 0}
                              className="px-1 disabled:opacity-30"
                              title="Bajar prioridad"
                            >
                              ▼
                            </button>
                            <span className="cifra px-1">{m.prioridad}</span>
                            <button
                              type="button"
                              onClick={() => void guardar(m, { prioridad: Math.min(5, m.prioridad + 1) })}
                              disabled={soloLectura || m.prioridad >= 5}
                              className="px-1 disabled:opacity-30"
                              title="Subir prioridad"
                            >
                              ▲
                            </button>
                          </td>
                          <td className="font-medium">
                            <div className="flex items-center gap-2">
                              {m.imagenUrl ? (
                                /* eslint-disable-next-line @next/next/no-img-element */
                                <img
                                  src={m.imagenUrl}
                                  alt=""
                                  loading="lazy"
                                  className="h-10 w-10 shrink-0 rounded object-cover"
                                  style={{ border: "1px solid var(--borde)" }}
                                />
                              ) : (
                                <FotoModelo modelo={m.codigos[0] ?? m.modelo} tamano={40} />
                              )}
                              <span className="max-w-[10rem]">
                                {m.codigos.join(" · ")} <Marca estado={estado[m.modelo]} />
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="flex items-center gap-2">
                              <span
                                className="rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase"
                                style={{
                                  background: m.activo
                                    ? "color-mix(in oklab, var(--estado-bien) 18%, transparent)"
                                    : "color-mix(in oklab, var(--estado-alerta) 18%, transparent)",
                                }}
                              >
                                {m.activo ? "Activo" : "Inactivo"}
                              </span>
                              <span className="texto-2 text-xs">
                                {m.activos}/{m.skus} SKUs
                              </span>
                              {m.nuevo ? (
                                <span
                                  className="rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase"
                                  style={{
                                    background: "color-mix(in oklab, var(--acento) 18%, transparent)",
                                    color: "var(--acento)",
                                  }}
                                >
                                  Nuevo
                                </span>
                              ) : null}
                            </div>
                            {m.titulo ? (
                              <div
                                className="texto-tenue mt-0.5 max-w-[26rem] truncate text-xs"
                                title={m.titulo}
                              >
                                {m.titulo}
                              </div>
                            ) : null}
                          </td>
                          <td>
                            <select
                              value={m.categoria ?? ""}
                              disabled={soloLectura}
                              onChange={(e) => void guardar(m, { categoria: e.target.value || null })}
                              className="rounded border px-2 py-1 text-sm"
                              style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
                            >
                              <option value="">—</option>
                              {cats.map((c) => (
                                <option key={c.nombre} value={c.nombre}>
                                  {c.nombre}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <Palomeo
                              valor={m.imagenes}
                              deshabilitado={soloLectura}
                              onCambio={(v) => void guardar(m, { imagenes: v })}
                            />
                          </td>
                          <td>
                            <Palomeo
                              valor={m.aplus}
                              deshabilitado={soloLectura}
                              onCambio={(v) => void guardar(m, { aplus: v })}
                            />
                          </td>
                          <td>
                            <input
                              defaultValue={m.notas}
                              disabled={soloLectura}
                              onBlur={(e) => {
                                if (e.target.value !== m.notas) void guardar(m, { notas: e.target.value });
                              }}
                              placeholder="—"
                              className="w-full min-w-[9rem] rounded border px-2 py-1 text-sm"
                              style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
                            />
                          </td>
                          <td>
                            {m.url ? (
                              <a
                                href={m.url}
                                target="_blank"
                                rel="noreferrer"
                                className="enlace text-sm"
                              >
                                Ver ↗
                              </a>
                            ) : (
                              <span className="texto-tenue text-xs">
                                sin ASIN
                              </span>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              onClick={() => void descargar(m.modelo)}
                              disabled={zip !== null}
                              className="boton boton-borde boton-chico disabled:opacity-50"
                            >
                              {zip === m.modelo ? "armando…" : "⬇ Bajar fotos"}
                            </button>
                          </td>
                          <td>
                            <button
                              type="button"
                              onClick={() => void descargarAsins(m.modelo)}
                              disabled={excel !== null}
                              title="Todos los ASINs de la publicación, para pegarlos al contenido A+"
                              className="boton boton-borde boton-chico disabled:opacity-50"
                            >
                              {excel === m.modelo ? "armando…" : "⬇ Excel ASINs"}
                            </button>
                          </td>
                          <td>
                            <button
                              type="button"
                              onClick={() => void guardar(m, { eliminado: !m.eliminado })}
                              disabled={soloLectura}
                              className="texto-2 text-xs underline disabled:opacity-50"
                            >
                              {m.eliminado ? "Restaurar" : "Quitar"}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <footer className="texto-2 border-t p-3 text-xs hairline">
                  {visibles.length} de {filas.filter((m) => verEliminados || !m.eliminado).length} modelos
                </footer>
              </section>
            ),
          },
          {
            id: "categorias",
            titulo: "Categorías",
            cuenta: cats.length,
            contenido: (
              <section className="tarjeta overflow-hidden">
                <header className="flex flex-wrap items-center gap-3 border-b p-4 hairline">
                  <h2 className="seccion-titulo">Categorías de la store</h2>
                  <span className="texto-2 text-xs">
                    {cats.length} capturadas
                  </span>
                  <div className="ml-auto flex items-center gap-2">
                    <input
                      value={nuevaCategoria}
                      onChange={(e) => setNuevaCategoria(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void agregarCategoria();
                      }}
                      placeholder="Nueva categoría…"
                      disabled={soloLectura}
                      className="rounded-lg border px-2 py-1.5 text-sm"
                      style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
                    />
                    <button
                      type="button"
                      onClick={() => void agregarCategoria()}
                      disabled={soloLectura || !nuevaCategoria.trim()}
                      className="boton boton-borde boton-chico disabled:opacity-60"
                    >
                      Agregar categoría
                    </button>
                  </div>
                </header>

                {cats.length === 0 ? (
                  <p className="texto-2 p-4 text-sm">
                    Todavía no hay categorías.
                  </p>
                ) : (
                  <div className="max-h-[24rem] overflow-auto">
                    <table className="datos">
                      <thead>
                        <tr>
                          <th>Categoría</th>
                          <th>Creada</th>
                          <th>Imágenes</th>
                          <th>Página en la store</th>
                          <th className="num">Modelos</th>
                          <th>Notas</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {cats.map((c) => (
                          <tr key={c.nombre}>
                            <td className="font-medium">{c.nombre}</td>
                            <td>
                              <Palomeo
                                valor={c.creada}
                                deshabilitado={soloLectura}
                                onCambio={(v) => {
                                  setCats((l) =>
                                    l.map((x) => (x.nombre === c.nombre ? { ...x, creada: v } : x)),
                                  );
                                  void guardarCategoria(c.nombre, { creada: v });
                                }}
                              />
                            </td>
                            <td>
                              <Palomeo
                                valor={c.imagenes}
                                deshabilitado={soloLectura}
                                onCambio={(v) => {
                                  setCats((l) =>
                                    l.map((x) => (x.nombre === c.nombre ? { ...x, imagenes: v } : x)),
                                  );
                                  void guardarCategoria(c.nombre, { imagenes: v });
                                }}
                              />
                            </td>
                            <td>
                              <Palomeo
                                valor={c.paginaStore}
                                deshabilitado={soloLectura}
                                onCambio={(v) => {
                                  setCats((l) =>
                                    l.map((x) => (x.nombre === c.nombre ? { ...x, paginaStore: v } : x)),
                                  );
                                  void guardarCategoria(c.nombre, { paginaStore: v });
                                }}
                              />
                            </td>
                            <td className="num cifra">{usoCategoria.get(c.nombre) ?? 0}</td>
                            <td>
                              <input
                                defaultValue={c.notas}
                                disabled={soloLectura}
                                onBlur={(e) => {
                                  if (e.target.value !== c.notas) {
                                    // Al cambiar de pestaña el campo se vuelve a montar: la nota
                                    // nueva se queda en la lista o reaparecería la vieja.
                                    const notas = e.target.value;
                                    setCats((l) => l.map((x) => (x.nombre === c.nombre ? { ...x, notas } : x)));
                                    void guardarCategoria(c.nombre, { notas });
                                  }
                                }}
                                placeholder="—"
                                className="w-full min-w-[10rem] rounded border px-2 py-1 text-sm"
                                style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
                              />
                            </td>
                            <td className="whitespace-nowrap">
                              <Marca estado={estado[`cat:${c.nombre}`]} />{" "}
                              <button
                                type="button"
                                onClick={() => void borrarCategoria(c.nombre)}
                                disabled={soloLectura}
                                className="texto-2 text-xs underline disabled:opacity-50"
                              >
                                Quitar
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            ),
          },
          !publico && link ? {
            id: "acceso",
            titulo: "Acceso sin contraseña",
            contenido: (
              <section className="tarjeta p-4">
                <h2 className="seccion-titulo">Acceso sin contraseña</h2>
                <p className="texto-2 mt-1 text-xs">
                  Al generar otro, el anterior deja de servir.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    readOnly
                    value={link}
                    onFocus={(e) => e.currentTarget.select()}
                    className="min-w-[18rem] flex-1 rounded-lg border px-2 py-1.5 font-mono text-xs"
                    style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(link).then(() => setCopiado(true));
                    }}
                    className="boton boton-borde boton-chico"
                  >
                    {copiado ? "Copiado ✓" : "Copiar link"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void regenerarLink()}
                    disabled={rotando}
                    className="boton boton-borde boton-chico disabled:opacity-50"
                  >
                    {rotando ? "Generando…" : "Generar otro link"}
                  </button>
                </div>
              </section>
            ),
          } : null,
        ]}
      />
    </div>
  );
}
