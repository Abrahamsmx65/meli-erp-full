"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Loader2, RefreshCw, Trash2, Upload, XCircle } from "lucide-react";
import { Aviso } from "@/components/ui/pagina";
import { ConFoto, FotoModelo } from "@/components/ui/foto-modelo";
import type { ProductosNuevosTikTok, PublicacionEnCola } from "@/lib/servicios/tiktok-publicar";
import type { ProductoAmazonParaTikTok } from "@/lib/tiktok/publicar";
import { PublicacionesMeliTikTok } from "./publicaciones-meli-tiktok";
import { confirmar } from "@/components/ui/confirmar";

function dinero(x: number | null | undefined, moneda: string): string {
  if (x == null) return "—";
  return x.toLocaleString("es-MX", { style: "currency", currency: moneda, maximumFractionDigits: 0 });
}

function cuando(iso: string): string {
  return new Date(iso).toLocaleString("es-MX", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function normalizar(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

const ETIQUETA_ESTADO: Record<PublicacionEnCola["estado"], { texto: string; color: string }> = {
  pendiente: { texto: "En cola", color: "var(--ink-2)" },
  publicando: { texto: "Publicando…", color: "var(--acento)" },
  publicado: { texto: "Publicado", color: "var(--ok, #15803d)" },
  error: { texto: "Error", color: "var(--peligro, #b91c1c)" },
};

/**
 * Productos nuevos de TikTok: el catálogo de calzado de Amazon, listo para
 * publicarse en TikTok Shop con el precio que se le ponga. Se marcan los
 * modelos, se captura el precio (o uno para todos) y «Publicar en TikTok»
 * los deja en la cola; la publicación corre por atrás y la tabla de abajo
 * enseña cómo va.
 */
export function ProductosNuevosTikTok({ inicial, esDueno }: { inicial: ProductosNuevosTikTok; esDueno: boolean }) {
  const [datos, setDatos] = useState(inicial);
  const [filtro, setFiltro] = useState("");
  const [verPublicados, setVerPublicados] = useState(false);
  const [soloActivos, setSoloActivos] = useState(false);
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [precios, setPrecios] = useState<Record<string, string>>({});
  const [titulos, setTitulos] = useState<Record<string, string>>({});
  const [precioTodos, setPrecioTodos] = useState("");
  const [borrador, setBorrador] = useState(false);
  const [incluirApagados, setIncluirApagados] = useState(false);
  // Volver a publicar lo que TikTok ya tiene (crea otro producto; el malo se
  // borra en el Seller Center). Dueño, 2-oct-2026: «quiero volver a publicar
  // el GT168 porque quedó mal pero ya no me sale».
  const [volverAPublicar, setVolverAPublicar] = useState(false);
  // Un modelo que TikTok ya vende ACTIVO recibe sus colores nuevos como
  // variantes del MISMO producto (dueño, 15-oct-2026: «agregar colores
  // nuevos a listados ya hechos, por ejemplo el GT125»); aquí se anota el
  // que el dueño prefiera publicar aparte como producto nuevo.
  const [comoNuevo, setComoNuevo] = useState<Record<string, boolean>>({});
  // Colores que el dueño DESMARCÓ en el renglón: de los que van a publicarse,
  // solo salen los que se queden marcados (dueño, 27-oct-2026: «me gustaría
  // poder seleccionar cuáles colores puedo aumentar»).
  const [quitados, setQuitados] = useState<Record<string, string[]>>({});
  const [enviando, setEnviando] = useState(false);
  // Fusionar un listado en otro (dueño, 17-nov-2026: «fusionar el GT170 en el
  // listado de GT135»): el modelo de origen, el listado destino, el prefijo
  // con que se renombran los SKU del origen y el precio de las variantes.
  const [fusion, setFusion] = useState<{ origen: string; destino: string; prefijo: string; precio: string }>({ origen: "", destino: "", prefijo: "E-", precio: "" });
  const [fusionando, setFusionando] = useState(false);
  const [refrescando, setRefrescando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [abierto, setAbierto] = useState<string | null>(null);
  const sondeo = useRef<ReturnType<typeof setInterval> | null>(null);

  const enCola = useMemo(() => {
    const m = new Map<string, PublicacionEnCola>();
    for (const c of datos.cola) if (!m.has(c.modelo)) m.set(c.modelo, c);
    return m;
  }, [datos.cola]);

  const trabajando = datos.cola.some((c) => c.estado === "pendiente" || c.estado === "publicando");

  async function recargar(refrescar = false) {
    const r = await fetch(`/api/tiktok/publicar-productos${refrescar ? "?refrescar=1" : ""}`, { cache: "no-store" });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? "No se pudo leer la lista.");
    setDatos(j);
  }

  // Mientras haya pendientes, la pantalla EMPUJA la cola cada 45 s (el
  // candado evita que dos empujones se encimen): si el eslabón de fondo no
  // prendió, la cola sigue avanzando con la pestaña abierta, y el cron de
  // TikTok la termina si se cierra.
  const hayPendientes = datos.cola.some((c) => c.estado === "pendiente");
  useEffect(() => {
    if (!hayPendientes || !esDueno) return;
    const t = setInterval(() => {
      fetch("/api/tiktok/publicar-productos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion: "continuar" }),
      }).catch(() => {});
    }, 45_000);
    return () => clearInterval(t);
  }, [hayPendientes, esDueno]);

  // Mientras haya algo en cola, se vuelve a leer SOLO la cola cada 5 s
  // (`?soloCola=1`; antes viajaba la lista completa de productos cada vez),
  // y no se pregunta con la pestaña escondida. Cuando la cola se vacía, la
  // lista se relee una vez recalculada para que lo publicado salga tachado.
  const trabajabaAntes = useRef(trabajando);
  useEffect(() => {
    if (trabajabaAntes.current && !trabajando) recargar(true).catch(() => {});
    trabajabaAntes.current = trabajando;
    if (!trabajando) {
      if (sondeo.current) clearInterval(sondeo.current);
      sondeo.current = null;
      return;
    }
    if (sondeo.current) return;
    sondeo.current = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetch("/api/tiktok/publicar-productos?soloCola=1", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (j && Array.isArray(j.cola)) setDatos((d) => ({ ...d, cola: j.cola }));
        })
        .catch(() => {});
    }, 5000);
    return () => {
      if (sondeo.current) clearInterval(sondeo.current);
      sondeo.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trabajando]);

  const visibles = useMemo(() => {
    const q = normalizar(filtro.trim());
    return datos.productos.filter((p) => {
      const estado = enCola.get(p.modelo)?.estado;
      const bloqueado = estado === "pendiente" || estado === "publicando";
      if (!verPublicados && !volverAPublicar && !p.coloresPorPublicar.length) return false;
      if (!verPublicados && bloqueado) return false;
      if (soloActivos && !p.activas) return false;
      if (q && !normalizar(`${p.modelo} ${p.titulo} ${p.colores.map((c) => c.color).join(" ")}`).includes(q)) return false;
      return true;
    });
  }, [datos.productos, enCola, filtro, verPublicados, soloActivos, volverAPublicar]);

  function marcar(modelo: string, si: boolean) {
    setMarcados((s) => {
      const n = new Set(s);
      if (si) n.add(modelo);
      else n.delete(modelo);
      return n;
    });
  }

  function marcarTodos(si: boolean) {
    setMarcados(si ? new Set(visibles.filter((p) => volverAPublicar || p.coloresPorPublicar.length).map((p) => p.modelo)) : new Set());
  }

  function aplicarPrecioATodos() {
    const n = Number(precioTodos);
    if (!(n > 0)) return;
    setPrecios((p) => {
      const nuevo = { ...p };
      for (const m of marcados) nuevo[m] = String(n);
      return nuevo;
    });
  }

  /** Los colores que PODRÍAN publicarse de este modelo con los filtros de hoy. */
  const coloresElegibles = (p: ProductoAmazonParaTikTok) =>
    volverAPublicar ? p.colores.map((c) => c.color) : incluirApagados ? p.coloresPorPublicar : p.coloresActivosPorPublicar;
  /** Los que se publican: los elegibles menos los que el dueño desmarcó. */
  const coloresDe = (p: ProductoAmazonParaTikTok) => {
    const fuera = new Set(quitados[p.modelo] ?? []);
    return coloresElegibles(p).filter((c) => !fuera.has(c));
  };
  function elegirColor(modelo: string, color: string, si: boolean) {
    setQuitados((q) => {
      const lista = new Set(q[modelo] ?? []);
      if (si) lista.delete(color);
      else lista.add(color);
      return { ...q, [modelo]: [...lista] };
    });
  }
  const porModelo = useMemo(() => new Map(datos.productos.map((p) => [p.modelo, p])), [datos.productos]);
  /** A qué producto de TikTok se le AGREGAN los colores (null = se crea uno nuevo). */
  const agregarA = (p: ProductoAmazonParaTikTok): string | null =>
    !volverAPublicar && p.productoTikTok && p.coloresPorPublicar.length && !comoNuevo[p.modelo] ? p.productoTikTok : null;
  /** El precio con el que se publica: el capturado o, al agregar a un listado, el que ese producto ya tiene en TikTok. */
  const precioEfectivo = (m: string): number => {
    const p = porModelo.get(m);
    const capturado = Number(precios[m]);
    if (capturado > 0) return capturado;
    return p && agregarA(p) ? (p.precioTikTok ?? 0) : 0;
  };
  const listos = [...marcados].filter((m) => precioEfectivo(m) > 0 && (coloresDe(porModelo.get(m)!)?.length ?? 0) > 0);
  const sinPrecio = [...marcados].filter((m) => !(precioEfectivo(m) > 0)).length;
  const sinColores = [...marcados].filter((m) => precioEfectivo(m) > 0 && !(coloresDe(porModelo.get(m)!)?.length)).length;
  const seAgregan = listos.filter((m) => agregarA(porModelo.get(m)!)).length;

  async function publicar() {
    if (!listos.length) return;
    const n = listos.length;
    const nuevos = n - seAgregan;
    if (
      !(await confirmar({
        titulo: nuevos ? "¿Publicar en TikTok?" : "¿Agregar colores en TikTok?",
        mensaje:
          (nuevos ? `¿Publicar ${nuevos} producto${nuevos === 1 ? "" : "s"} nuevo${nuevos === 1 ? "" : "s"} en TikTok${borrador ? " como borrador" : ""}? ` : "") +
          (seAgregan ? `${nuevos ? "Y a" : "¿A"} ${seAgregan} listado${seAgregan === 1 ? "" : "s"} que ya existe${seAgregan === 1 ? "" : "n"} se le${seAgregan === 1 ? "" : "s"} agregan sus colores nuevos como variantes${nuevos ? "." : "?"} ` : "") +
          "Con sus colores y tallas y el precio capturado." +
          (volverAPublicar ? " Lo que TikTok ya tiene se publica OTRA VEZ como producto nuevo: borra el viejo en el Seller Center." : ""),
        confirmar: nuevos ? "Publicar" : "Agregar colores",
      }))
    )
      return;
    setEnviando(true);
    setError(null);
    setAviso(null);
    try {
      const r = await fetch("/api/tiktok/publicar-productos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productos: listos.map((m) => ({
            modelo: m,
            precio: precioEfectivo(m),
            colores: coloresDe(porModelo.get(m)!),
            titulo: (titulos[m] ?? porModelo.get(m)!.titulo).trim(),
            forzar: volverAPublicar,
            agregarA: agregarA(porModelo.get(m)!),
          })),
          borrador,
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "No se pudo encolar.");
      const rechazos = (j.rechazados ?? []) as { modelo: string; motivo: string }[];
      setAviso(
        `${j.encolados} en la cola; se publican por atrás.` +
          (rechazos.length ? ` No entraron: ${rechazos.map((x) => `${x.modelo} (${x.motivo})`).join(", ")}.` : ""),
      );
      setMarcados(new Set());
      await recargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setEnviando(false);
    }
  }

  /** Una publicación de MELI con varios modelos, como UN producto de TikTok. */
  async function encolarDeMeli(pedidos: { itemId: string; precio: number; titulo: string }[]) {
    setError(null);
    setAviso(null);
    try {
      const r = await fetch("/api/tiktok/publicar-productos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publicacionesMeli: pedidos, borrador }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "No se pudo encolar.");
      const rechazos = (j.rechazados ?? []) as { modelo: string; motivo: string }[];
      setAviso(
        `${j.encolados} en la cola; se publica por atrás.` +
          (rechazos.length ? ` No entraron: ${rechazos.map((x) => `${x.modelo} (${x.motivo})`).join(", ")}.` : ""),
      );
      await recargar();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function accion(accionNombre: "reintentar" | "quitar" | "continuar", id?: number) {
    setError(null);
    try {
      const r = await fetch("/api/tiktok/publicar-productos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion: accionNombre, id }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "No se pudo.");
      await recargar();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  /** Los modelos que TikTok vende hoy en un listado activo (origen o destino de una fusión). */
  const conListado = useMemo(() => datos.productos.filter((p) => p.productoTikTok), [datos.productos]);
  const origenFusion = porModelo.get(fusion.origen) ?? null;
  const destinoFusion = porModelo.get(fusion.destino) ?? null;
  const puedeFusionar =
    Boolean(origenFusion?.productoTikTok && destinoFusion?.productoTikTok) &&
    origenFusion!.productoTikTok !== destinoFusion!.productoTikTok &&
    fusion.prefijo.trim().length > 0;

  async function fusionar() {
    if (!puedeFusionar || !origenFusion || !destinoFusion) return;
    const precio = Number(fusion.precio) > 0 ? Number(fusion.precio) : origenFusion.precioTikTok;
    if (
      !(await confirmar({
        titulo: `¿Fusionar ${origenFusion.modelo} en el listado del ${destinoFusion.modelo}?`,
        mensaje:
          `1) En TikTok, a las variantes del listado actual del ${origenFusion.modelo} (${origenFusion.productoTikTok}) se les pone «${fusion.prefijo.trim()}» adelante del SKU: el ERP deja de escribirles inventario. ` +
          `2) Sus colores entran a la cola como variantes nuevas del listado del ${destinoFusion.modelo} (${destinoFusion.productoTikTok}), con nombre «${origenFusion.modelo} Color»` +
          (precio ? ` a ${dinero(precio, datos.moneda)}.` : ".") +
          " El listado viejo NO se apaga ni se pone en cero: eso se hace en el Seller Center.",
        confirmar: "Fusionar",
        peligro: true,
      }))
    )
      return;
    setFusionando(true);
    setError(null);
    setAviso(null);
    try {
      const r = await fetch("/api/tiktok/publicar-productos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accion: "fusionar",
          modelo: origenFusion.modelo,
          productoOrigen: origenFusion.productoTikTok,
          productoDestino: destinoFusion.productoTikTok,
          prefijo: fusion.prefijo.trim(),
          precio: fusion.precio.trim() ? Number(fusion.precio) : null,
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "No se pudo fusionar.");
      setAviso(
        `${j.renombrados} variantes del ${j.modelo} renombradas en TikTok con «${j.prefijo}». ` +
          `${j.colores.length} color${j.colores.length === 1 ? "" : "es"} (${j.colores.join(", ")}) en la cola para agregarse al listado ${j.productoDestino} a ${dinero(j.precio, datos.moneda)}; se agregan por atrás.` +
          (j.avisos?.length ? ` ${j.avisos.join(" ")}` : ""),
      );
      setFusion({ origen: "", destino: "", prefijo: "E-", precio: "" });
      await recargar(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setFusionando(false);
    }
  }

  async function refrescarLista() {
    setRefrescando(true);
    setError(null);
    try {
      await recargar(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRefrescando(false);
    }
  }

  const estiloCampo = { borderColor: "var(--grid)", color: "var(--ink-1)" } as const;
  const resumen = {
    productos: datos.productos.length,
    porPublicar: datos.productos.filter((p) => p.coloresPorPublicar.length).length,
    enTikTok: datos.productos.filter((p) => p.coloresEnTikTok.length).length,
  };

  return (
    <div className="flex flex-col gap-6">
      {datos.avisos.map((a) => (
        <Aviso key={a} tono="alerta">
          {a}
        </Aviso>
      ))}

      <section className="tarjeta p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col text-xs texto-2">
            Buscar
            <input value={filtro} onChange={(e) => setFiltro(e.target.value)} placeholder="GT134, sandalia, BLK…" className="w-56 rounded-lg border px-2 py-1.5 text-sm" style={estiloCampo} />
          </label>
          <label className="flex items-center gap-1.5 text-sm texto-2">
            <input type="checkbox" checked={soloActivos} onChange={(e) => setSoloActivos(e.target.checked)} /> Solo con tallas activas en Amazon
          </label>
          <label className="flex items-center gap-1.5 text-sm texto-2">
            <input type="checkbox" checked={verPublicados} onChange={(e) => setVerPublicados(e.target.checked)} /> Ver también lo que TikTok ya vende
          </label>
          <button onClick={refrescarLista} disabled={refrescando} className="boton boton-borde boton-chico">
            <RefreshCw size={14} className={refrescando ? "animate-spin" : ""} /> Releer Amazon
          </button>
          <span className="text-xs texto-2">
            {resumen.productos} modelos en Amazon · {resumen.porPublicar} con colores por publicar · {resumen.enTikTok} ya en TikTok · lista de {cuando(datos.generadoEn)}
          </span>
        </div>

        {esDueno ? (
          <div className="mt-4 flex flex-wrap items-end gap-3 border-t pt-4" style={{ borderColor: "var(--grid)" }}>
            <label className="flex flex-col text-xs texto-2">
              Mismo precio para los marcados ({datos.moneda})
              <div className="flex gap-1">
                <input type="number" min={1} step={1} value={precioTodos} onChange={(e) => setPrecioTodos(e.target.value)} className="w-28 rounded-lg border px-2 py-1.5 text-sm" style={estiloCampo} />
                <button onClick={aplicarPrecioATodos} disabled={!marcados.size || !(Number(precioTodos) > 0)} className="boton boton-borde boton-chico">
                  Aplicar
                </button>
              </div>
            </label>
            <label className="flex items-center gap-1.5 text-sm texto-2" title="Un modelo sin ninguna talla activa en Amazon publica todos sus colores de todos modos">
              <input type="checkbox" checked={incluirApagados} onChange={(e) => setIncluirApagados(e.target.checked)} /> Incluir colores sin tallas activas
            </label>
            <label className="flex items-center gap-1.5 text-sm texto-2">
              <input type="checkbox" checked={borrador} onChange={(e) => setBorrador(e.target.checked)} /> Dejarlos como borrador en TikTok
            </label>
            <label
              className="flex items-center gap-1.5 text-sm"
              style={{ color: volverAPublicar ? "var(--alerta-texto)" : "var(--ink-2)" }}
              title="Para un producto que quedó mal: se publica OTRA VEZ con TODOS sus colores como producto nuevo. El viejo hay que borrarlo en el Seller Center; en la siguiente lectura del catálogo deja de contar."
            >
              <input type="checkbox" checked={volverAPublicar} onChange={(e) => setVolverAPublicar(e.target.checked)} /> Volver a publicar aunque TikTok ya lo tenga
            </label>
            <button onClick={publicar} disabled={enviando || !listos.length} className="boton boton-primario">
              {enviando ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} Publicar en TikTok ({listos.length})
            </button>
            {sinPrecio > 0 ? (
              <span className="text-xs" style={{ color: "var(--alerta-texto)" }}>
                {sinPrecio} marcado{sinPrecio === 1 ? "" : "s"} sin precio: no se publica{sinPrecio === 1 ? "" : "n"} hasta capturarlo.
              </span>
            ) : null}
            {sinColores > 0 ? (
              <span className="text-xs" style={{ color: "var(--alerta-texto)" }}>
                {sinColores} marcado{sinColores === 1 ? "" : "s"} sin ningún color elegido: marca algún color en su renglón o «Incluir colores sin tallas activas».
              </span>
            ) : null}
          </div>
        ) : null}
        {esDueno ? (
          <details className="mt-4 border-t pt-4" style={{ borderColor: "var(--grid)" }}>
            <summary className="cursor-pointer text-sm texto-2">Fusionar un listado en otro</summary>
            <p className="mt-2 text-xs texto-tenue">
              A las variantes del listado de origen se les pone el prefijo en el SKU (el ERP deja de escribirles inventario) y sus colores se agregan como
              variantes del listado destino con nombre «MODELO Color», con el SKU original. El listado viejo se apaga o se pone en cero en el Seller Center.
            </p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <label className="flex flex-col text-xs texto-2">
                Modelo que se mueve
                <select value={fusion.origen} onChange={(e) => setFusion((f) => ({ ...f, origen: e.target.value }))} className="w-44 rounded-lg border px-2 py-1.5 text-sm" style={estiloCampo}>
                  <option value="">—</option>
                  {conListado.map((p) => (
                    <option key={p.modelo} value={p.modelo}>
                      {p.modelo} · {p.coloresEnTikTok.length} colores
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col text-xs texto-2">
                Al listado de
                <select value={fusion.destino} onChange={(e) => setFusion((f) => ({ ...f, destino: e.target.value }))} className="w-44 rounded-lg border px-2 py-1.5 text-sm" style={estiloCampo}>
                  <option value="">—</option>
                  {conListado
                    .filter((p) => p.modelo !== fusion.origen)
                    .map((p) => (
                      <option key={p.modelo} value={p.modelo}>
                        {p.modelo} · {p.coloresEnTikTok.length} colores
                      </option>
                    ))}
                </select>
              </label>
              <label className="flex flex-col text-xs texto-2">
                Prefijo para los SKU viejos
                <input value={fusion.prefijo} onChange={(e) => setFusion((f) => ({ ...f, prefijo: e.target.value }))} className="w-20 rounded-lg border px-2 py-1.5 text-sm" style={estiloCampo} />
              </label>
              <label className="flex flex-col text-xs texto-2">
                Precio ({datos.moneda})
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={fusion.precio}
                  onChange={(e) => setFusion((f) => ({ ...f, precio: e.target.value }))}
                  placeholder={origenFusion?.precioTikTok ? String(origenFusion.precioTikTok) : ""}
                  title="Vacío = el precio que el listado de origen tiene hoy en TikTok"
                  className="w-28 rounded-lg border px-2 py-1.5 text-sm"
                  style={estiloCampo}
                />
              </label>
              <button onClick={fusionar} disabled={fusionando || !puedeFusionar} className="boton boton-primario boton-chico">
                {fusionando ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} Fusionar
              </button>
              {origenFusion && destinoFusion ? (
                <span className="text-xs texto-tenue">
                  {origenFusion.productoTikTok} → {destinoFusion.productoTikTok}
                </span>
              ) : null}
            </div>
          </details>
        ) : null}
        {error ? <Aviso tono="critico" className="mt-3">{error}</Aviso> : null}
        {aviso ? <Aviso tono="bien" className="mt-3">{aviso}</Aviso> : null}
      </section>

      <section className="tarjeta overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs texto-2">
              {esDueno ? (
                <th className="px-3 py-2">
                  <input type="checkbox" checked={visibles.length > 0 && visibles.every((p) => !p.coloresPorPublicar.length || marcados.has(p.modelo))} onChange={(e) => marcarTodos(e.target.checked)} />
                </th>
              ) : null}
              <th className="px-3 py-2">Producto</th>
              <th className="px-3 py-2">Colores</th>
              <th className="px-3 py-2 text-right">Tallas</th>
              <th className="px-3 py-2 text-right">Precio Amazon</th>
              {esDueno ? <th className="px-3 py-2">Precio TikTok</th> : null}
              <th className="px-3 py-2">Estado</th>
            </tr>
          </thead>
          <tbody>
            {visibles.map((p) => (
              <FilaProducto
                key={p.modelo}
                p={p}
                moneda={datos.moneda}
                esDueno={esDueno}
                marcado={marcados.has(p.modelo)}
                precio={precios[p.modelo] ?? ""}
                titulo={titulos[p.modelo] ?? p.titulo}
                enCola={enCola.get(p.modelo) ?? null}
                forzar={volverAPublicar}
                agregarA={agregarA(p)}
                elegibles={coloresElegibles(p)}
                elegidos={coloresDe(p)}
                onColor={(color, si) => elegirColor(p.modelo, color, si)}
                abierto={abierto === p.modelo}
                onAbrir={() => setAbierto(abierto === p.modelo ? null : p.modelo)}
                onMarcar={(si) => marcar(p.modelo, si)}
                onPrecio={(v) => setPrecios((s) => ({ ...s, [p.modelo]: v }))}
                onTitulo={(v) => setTitulos((s) => ({ ...s, [p.modelo]: v }))}
                onComoNuevo={(si) => setComoNuevo((s) => ({ ...s, [p.modelo]: si }))}
              />
            ))}
            {!visibles.length ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-sm texto-2">
                  Nada que enseñar con estos filtros.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>

      <PublicacionesMeliTikTok
        publicaciones={datos.publicacionesMeli ?? []}
        cola={datos.cola}
        moneda={datos.moneda}
        esDueno={esDueno}
        borrador={borrador}
        onEncolar={encolarDeMeli}
      />

      {datos.cola.length ? (
        <section className="tarjeta p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="seccion-titulo">Cola de publicación</h2>
            <div className="flex items-center gap-2 text-xs texto-2">
              {trabajando ? (
                <>
                  <Loader2 size={14} className="animate-spin" /> Publicando por atrás…
                </>
              ) : (
                "Sin trabajo pendiente."
              )}
              {esDueno && datos.cola.some((c) => c.estado === "pendiente") ? (
                <button onClick={() => accion("continuar")} className="boton boton-borde boton-chico">
                  Empujar la cola
                </button>
              ) : null}
            </div>
          </div>
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-xs texto-2">
                <th className="px-2 py-1">Modelo</th>
                <th className="px-2 py-1">Colores</th>
                <th className="px-2 py-1 text-right">Precio</th>
                <th className="px-2 py-1">Estado</th>
                <th className="px-2 py-1">Detalle</th>
                <th className="px-2 py-1">Cuándo</th>
                {esDueno ? <th className="px-2 py-1"></th> : null}
              </tr>
            </thead>
            <tbody>
              {datos.cola.map((c) => {
                const e = ETIQUETA_ESTADO[c.estado];
                return (
                  <tr key={c.id} className="border-t" style={{ borderColor: "var(--grid)" }}>
                    <td className="px-2 py-1.5 font-medium">
                      <ConFoto modelo={c.fuente === "meli" ? c.colores[0] ?? null : c.modelo} tamano={24}>
                        {c.modelo}
                        {c.fuente === "meli" ? (
                          <div className="text-xs font-normal texto-tenue">
                            publicación de MELI · {c.titulo}
                          </div>
                        ) : null}
                      </ConFoto>
                    </td>
                    <td className="px-2 py-1.5">{c.colores.join(", ")}</td>
                    <td className="px-2 py-1.5 text-right">{dinero(c.precio, datos.moneda)}</td>
                    <td className="px-2 py-1.5">
                      <span className="inline-flex items-center gap-1" style={{ color: e.color }}>
                        {c.estado === "publicado" ? <CheckCircle2 size={14} /> : c.estado === "error" ? <XCircle size={14} /> : c.estado === "publicando" ? <Loader2 size={14} className="animate-spin" /> : null}
                        {e.texto}
                        {c.borrador ? " (borrador)" : ""}
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-xs" style={{ color: c.estado === "error" ? "var(--critico-texto)" : "var(--ink-2)" }}>
                      {c.productoDestino ? `Al listado ${c.productoDestino} · ` : ""}
                      {c.estado === "error" ? c.error : c.productId ? `Producto ${c.productId}` : c.intentos > 1 ? `Intento ${c.intentos}` : ""}
                      {c.avisos.length ? ` · TikTok avisa: ${c.avisos.join("; ")}` : ""}
                    </td>
                    <td className="px-2 py-1.5 text-xs texto-2">{cuando(c.publicadoEn ?? c.creadoEn)}</td>
                    {esDueno ? (
                      <td className="px-2 py-1.5 text-right">
                        {c.estado === "error" ? (
                          <button onClick={() => accion("reintentar", c.id)} className="boton boton-borde boton-chico mr-2 gap-1">
                            <RefreshCw size={12} /> Reintentar
                          </button>
                        ) : null}
                        {c.estado === "error" || c.estado === "pendiente" ? (
                          <button onClick={() => accion("quitar", c.id)} className="boton boton-borde boton-chico gap-1">
                            <Trash2 size={12} /> Quitar
                          </button>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ) : null}
    </div>
  );
}

function FilaProducto({
  p,
  moneda,
  esDueno,
  marcado,
  precio,
  titulo,
  enCola,
  forzar,
  agregarA,
  elegibles,
  elegidos,
  onColor,
  abierto,
  onAbrir,
  onMarcar,
  onPrecio,
  onTitulo,
  onComoNuevo,
}: {
  p: ProductoAmazonParaTikTok;
  moneda: string;
  esDueno: boolean;
  marcado: boolean;
  precio: string;
  titulo: string;
  enCola: PublicacionEnCola | null;
  /** «Volver a publicar»: también lo que TikTok ya tiene */
  forzar: boolean;
  /** el producto de TikTok al que se le agregan los colores que faltan; null = producto nuevo */
  agregarA: string | null;
  /** los colores que podrían publicarse con los filtros de hoy */
  elegibles: string[];
  /** los que el dueño dejó marcados (los que se publican) */
  elegidos: string[];
  onColor: (color: string, si: boolean) => void;
  abierto: boolean;
  onAbrir: () => void;
  onMarcar: (si: boolean) => void;
  onPrecio: (v: string) => void;
  onTitulo: (v: string) => void;
  onComoNuevo: (si: boolean) => void;
}) {
  const bloqueado = enCola?.estado === "pendiente" || enCola?.estado === "publicando";
  const publicable = (forzar || p.coloresPorPublicar.length > 0) && !bloqueado;
  const puedeAgregar = Boolean(p.productoTikTok) && p.coloresPorPublicar.length > 0 && !forzar;
  const elegibleSet = new Set(elegibles);
  const elegidoSet = new Set(elegidos);
  const estado = !p.coloresPorPublicar.length
    ? { texto: forzar ? "Ya en TikTok · se vuelve a publicar" : "Ya en TikTok", color: forzar ? "var(--alerta-texto)" : "var(--exito-texto)" }
    : bloqueado
      ? { texto: enCola?.estado === "publicando" ? "Publicando…" : "En cola", color: "var(--acento)" }
      : enCola?.estado === "error"
        ? { texto: "Falló; ver cola", color: "var(--critico-texto)" }
        : p.coloresEnTikTok.length
          ? {
              texto:
                `Faltan ${p.coloresPorPublicar.length} de ${p.colores.length} colores` +
                (elegidos.length !== elegibles.length ? ` · ${elegidos.length} elegido${elegidos.length === 1 ? "" : "s"}` : "") +
                (agregarA ? " · se agregan al listado" : puedeAgregar ? " · producto nuevo" : ""),
              color: "var(--alerta-texto)",
            }
          : { texto: "Sin publicar", color: "var(--ink-2)" };

  return (
    <>
      <tr className="border-t align-top" style={{ borderColor: "var(--grid)", opacity: publicable ? 1 : 0.7 }}>
        {esDueno ? (
          <td className="px-3 py-2">
            <input type="checkbox" checked={marcado} disabled={!publicable} onChange={(e) => onMarcar(e.target.checked)} />
          </td>
        ) : null}
        <td className="px-3 py-2">
          <div className="flex items-start gap-3">
            {p.imagenUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.imagenUrl} alt="" className="h-14 w-14 flex-none rounded-md object-cover" style={{ background: "var(--grid)" }} />
            ) : (
              <FotoModelo modelo={p.modelo} tamano={56} />
            )}
            <div className="min-w-0 flex-1">
              <button onClick={onAbrir} className="font-semibold hover:underline">
                {p.modelo}
              </button>
              {esDueno && publicable && puedeAgregar ? (
                // Un modelo que TikTok ya vende: sus colores nuevos van al
                // mismo listado, salvo que el dueño lo quiera aparte.
                <select
                  value={agregarA ? "agregar" : "nuevo"}
                  onChange={(e) => onComoNuevo(e.target.value === "nuevo")}
                  className="mt-0.5 w-full min-w-64 rounded-lg border px-2 py-1 text-xs"
                  style={{ borderColor: agregarA ? "var(--acento)" : "var(--grid)", color: "var(--ink-1)" }}
                  title={`Producto de TikTok ${p.productoTikTok}`}
                >
                  <option value="agregar">Agregar los colores al listado que ya existe en TikTok</option>
                  <option value="nuevo">Publicar los colores como producto nuevo</option>
                </select>
              ) : esDueno && publicable ? (
                // El título con el que se publica: se puede corregir aquí antes de confirmar.
                <textarea
                  value={titulo}
                  onChange={(e) => onTitulo(e.target.value)}
                  rows={2}
                  maxLength={255}
                  className="mt-0.5 w-full min-w-64 rounded-lg border px-2 py-1 text-xs"
                  style={{ borderColor: "var(--grid)", color: "var(--ink-1)" }}
                  title="Título con el que se publica en TikTok (hasta 255 caracteres)"
                />
              ) : (
                <p className="line-clamp-2 text-xs texto-2" title={p.titulo}>
                  {p.titulo}
                </p>
              )}
            </div>
          </div>
        </td>
        <td className="px-3 py-2">
          <div className="flex flex-wrap gap-1">
            {p.colores.map((c) => {
              const titulo =
                (c.enTikTok.length ? `Ya en TikTok: ${c.enTikTok.join(", ")}. ` : `${c.activas} de ${c.tallas.length} tallas activas en Amazon. `) +
                `Código en Amazon: ${c.color}` +
                (c.traducido ? "" : " (sin traducción al español: se publica tal cual)");
              const texto = `${c.nombre || c.color}${!c.traducido ? " ⚠" : ""}${!c.activas ? " (sin activas)" : ""}`;
              // Un color que puede publicarse lleva su casilla: el dueño elige
              // cuáles se mandan; desmarcado se queda para otra vez.
              if (esDueno && publicable && elegibleSet.has(c.color)) {
                const si = elegidoSet.has(c.color);
                return (
                  <label
                    key={c.color}
                    title={`${titulo}. ${si ? "Se publica" : "No se publica esta vez"}.`}
                    className="flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-xs"
                    style={si ? { borderColor: "var(--acento)", color: "var(--ink-1)" } : { borderColor: "var(--grid)", color: "var(--ink-2)", opacity: 0.7 }}
                  >
                    <input type="checkbox" checked={si} onChange={(e) => onColor(c.color, e.target.checked)} />
                    {texto}
                  </label>
                );
              }
              return (
                <span
                  key={c.color}
                  title={titulo}
                  className="rounded-full border px-2 py-0.5 text-xs"
                  style={
                    c.enTikTok.length
                      ? { borderColor: "var(--grid)", color: "var(--ink-2)", textDecoration: "line-through" }
                      : { borderColor: "var(--acento)", color: "var(--ink-1)" }
                  }
                >
                  {texto}
                </span>
              );
            })}
          </div>
        </td>
        <td className="px-3 py-2 text-right tabular-nums">
          {p.skus}
          <span className="text-xs texto-2">
            {" "}
            ({p.activas} act.)
          </span>
        </td>
        <td className="px-3 py-2 text-right tabular-nums">{dinero(p.precioAmazon, moneda)}</td>
        {esDueno ? (
          <td className="px-3 py-2">
            <input
              type="number"
              min={1}
              step={1}
              value={precio}
              disabled={!publicable}
              placeholder={agregarA && p.precioTikTok ? String(p.precioTikTok) : p.precioAmazon ? String(p.precioAmazon) : ""}
              title={agregarA && p.precioTikTok ? `Vacío = el precio que el listado ya tiene en TikTok (${dinero(p.precioTikTok, moneda)})` : undefined}
              onChange={(e) => onPrecio(e.target.value)}
              className="w-24 rounded-lg border px-2 py-1 text-sm"
              style={{ borderColor: "var(--grid)", color: "var(--ink-1)" }}
            />
          </td>
        ) : null}
        <td className="px-3 py-2 text-xs" style={{ color: estado.color }}>
          {estado.texto}
        </td>
      </tr>
      {abierto ? (
        <tr className="border-t" style={{ borderColor: "var(--grid)", background: "var(--fondo-suave, transparent)" }}>
          <td colSpan={7} className="px-3 py-2">
            <div className="flex flex-wrap gap-4">
              {p.colores.map((c) => (
                <div key={c.color} className="min-w-48 text-xs">
                  <div className="flex items-center gap-2">
                    {c.imagenUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={c.imagenUrl} alt="" className="h-10 w-10 rounded object-cover" />
                    ) : null}
                    <span className="font-medium">{c.nombre || c.color}</span>
                    <span className="texto-2">{c.color}</span>
                    {c.enTikTok.length ? <span style={{ color: "var(--exito-texto)" }}>ya en TikTok</span> : null}
                  </div>
                  <table className="mt-1">
                    <tbody>
                      {c.tallas.map((t) => (
                        <tr key={t.sellerSku} style={{ color: t.estado === "Active" ? "var(--ink-1)" : "var(--ink-2)" }}>
                          <td className="pr-2 tabular-nums">{t.talla}</td>
                          <td className="pr-2 font-mono">{t.skuTikTok}</td>
                          <td className="pr-2">{t.estado ?? "—"}</td>
                          <td className="tabular-nums">{dinero(t.precio, moneda)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}
