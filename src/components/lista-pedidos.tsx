"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LigarColores, type ColorFantasma, type ColorLigado } from "./ligar-colores";
import { Aviso } from "@/components/ui/pagina";
import { ConFoto } from "@/components/ui/foto-modelo";
import { confirmar } from "@/components/ui/confirmar";

interface Contenedor {
  numero: string;
  estado: string;
  llegadaEst: string | null;
  cajas: number;
}

interface Pedido {
  id: string;
  pedido: string;
  proveedor: string | null;
  fechaPi: string | null;
  estado: string;
  cajas: number;
  pares: number;
  modelos: number;
  modelosLista: string[];
  cajasAsignadas: number;
  contenedores: Contenedor[];
  creadoEn: string;
  /** colores del pedido que MELI no tiene para ese modelo (color fantasma) */
  sinSku?: ColorFantasma[];
  /** colores que el dueño ya ligó a mano con MELI (o confirmó nuevos) */
  ligados?: ColorLigado[];
  /**
   * Pedido sin barco contra el sheet de China: «confirmado» si China ya lo
   * subió (con la fecha de su columna «Confirm», si la llenaron), «falta» si
   * todavía no aparece. Se revisa solo a las 8:00 y cada 10 min en pantalla.
   */
  confirmacionChina?: { estado: "confirmado" | "falta" | "fuera"; fecha: string | null };
  /** el pedido nació en Nuevo pedido: con su borrador se reenvía el correo a la fábrica */
  borradorId?: string | null;
  correo?: { enviado: boolean; para: string[]; en: string; motivo?: string; etiquetas?: string } | null;
}

interface AmarreLinea {
  estado: "ligado" | "color_fantasma" | "modelo_nuevo" | "color_nuevo";
  skuMeli: string | null;
  coloresMeli: string[];
  ligadoA?: string | null;
}

const ETIQUETA_ESTADO: Record<string, { texto: string; color: string }> = {
  creado: { texto: "Sin embarcar", color: "var(--ink-muted)" },
  con_contenedor: { texto: "Parcialmente embarcado", color: "var(--estado-alerta)" },
  en_transito: { texto: "En tránsito", color: "var(--acento)" },
  recibido: { texto: "Recibido", color: "var(--exito-texto)" },
  cancelado: { texto: "Cancelado", color: "var(--estado-critico)" },
};

function n(x: number): string {
  return Math.round(x).toLocaleString("es-MX");
}

function fecha(s: string | null): string {
  if (!s) return "—";
  return s.slice(0, 10);
}

/**
 * Los pedidos vivos y en qué contenedor viene cada uno.
 *
 * Un pedido puede irse partido en varios contenedores y un contenedor puede
 * traer pedazos de varios pedidos, así que lo que se muestra no es "pedido →
 * contenedor" sino cuántas de sus cajas ya tienen barco y cuántas siguen
 * esperando. Ese resto es el dato que de verdad se persigue.
 */
/**
 * Vuelve a mandar el correo del pedido a la fábrica (Excel en su formato +
 * ZIP de etiquetas, armados de nuevo en el momento). Dueño, 16-nov-2026:
 * «quiero poder reenviar el correo de un pedido nuevo que hice con sus
 * etiquetas de nuevo». Solo los pedidos que nacieron en Nuevo pedido tienen
 * correo; la proforma subida a mano no.
 */
function ReenviarCorreo({ p, alCambiar }: { p: Pedido; alCambiar: (correo: NonNullable<Pedido["correo"]>) => void }) {
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!p.borradorId) return null;

  async function reenviar() {
    setEnviando(true);
    setError(null);
    try {
      const r = await fetch("/api/pedidos/borradores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion: "correo", id: p.borradorId }),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string; borrador?: { correo: Pedido["correo"] } };
      if (!r.ok) throw new Error(j.error ?? `Error ${r.status}`);
      if (j.borrador?.correo) alCambiar(j.borrador.correo);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setEnviando(false);
    }
  }

  const c = p.correo;
  return (
    <div className="flex flex-col items-start gap-0.5 text-[11px]">
      <button
        onClick={reenviar}
        disabled={enviando}
        className="boton boton-borde boton-chico"
        title="Vuelve a mandar a la fábrica el Excel del pedido y el ZIP de etiquetas, armados de nuevo"
      >
        {enviando ? "Enviando…" : "Reenviar correo"}
      </button>
      {c ? (
        c.enviado ? (
          <div className="texto-tenue" title={c.para.join(", ")}>
            Correo enviado {fecha(c.en)}
            {c.etiquetas ? " · sin etiquetas" : " · con etiquetas"}
          </div>
        ) : (
          <div style={{ color: "var(--critico-texto)" }}>
            Correo no salió: {c.motivo ?? "sin intento"}
          </div>
        )
      ) : null}
      {c?.etiquetas ? (
        <div className="texto-tenue" title={c.etiquetas}>
          Etiquetas: {c.etiquetas}
        </div>
      ) : null}
      {error ? <div style={{ color: "var(--critico-texto)" }}>{error}</div> : null}
    </div>
  );
}

export function ListaPedidos({ pedidos: iniciales }: { pedidos: Pedido[] }) {
  const router = useRouter();
  // Copia local: al reenviar un correo se actualiza su constancia sin recargar.
  const [pedidos, setPedidos] = useState(iniciales);
  useEffect(() => setPedidos(iniciales), [iniciales]);
  const [asignando, setAsignando] = useState<Pedido | null>(null);
  const [editando, setEditando] = useState<Pedido | null>(null);
  const [ligando, setLigando] = useState<Pedido | null>(null);
  const [borrando, setBorrando] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState("");
  const [soloEstado, setSoloEstado] = useState("");

  // Filtro por modelo, número de pedido o número de contenedor: cada palabra
  // tiene que aparecer en alguno de los tres.
  const palabras = busqueda.trim().toUpperCase().split(/\s+/).filter(Boolean);
  const visibles = pedidos.filter((p) => {
    if (soloEstado === "vivos" && (p.estado === "recibido" || p.estado === "cancelado")) return false;
    if (soloEstado && soloEstado !== "vivos" && p.estado !== soloEstado) return false;
    if (!palabras.length) return true;
    const texto = [p.pedido, p.proveedor ?? "", ...p.modelosLista, ...p.contenedores.map((c) => c.numero)]
      .join(" ")
      .toUpperCase();
    return palabras.every((w) => texto.includes(w));
  });

  async function eliminar(p: Pedido) {
    const seguro = await confirmar({
      titulo: `¿Borrar el pedido ${p.pedido} (${n(p.cajas)} cajas, ${n(p.pares)} pares)?`,
      mensaje: "Se quitan sus renglones y deja de contar como en camino. Las corridas se quedan.",
      confirmar: "Borrar",
      peligro: true,
    });
    if (!seguro) return;
    setBorrando(p.id);
    try {
      const r = await fetch(`/api/pedidos?id=${p.id}`, { method: "DELETE" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "No se pudo borrar.");
      router.refresh();
    } catch (e) {
      window.alert((e as Error).message);
    } finally {
      setBorrando(null);
    }
  }

  if (!pedidos.length) {
    return (
      <section className="tarjeta p-6 text-center">
        <p className="texto-2 text-sm">
          Todavía no hay pedidos.
        </p>
      </section>
    );
  }

  return (
    <>
      <section className="tarjeta overflow-hidden">
        <header className="flex flex-wrap items-center gap-3 border-b p-3 hairline">
          <h2 className="seccion-titulo">
            Pedidos cargados
            <span className="texto-tenue ml-2 cifra font-normal">
              {visibles.length === pedidos.length ? pedidos.length : `${visibles.length} de ${pedidos.length}`}
            </span>
          </h2>
          <input
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="Buscar por modelo, pedido o contenedor…"
            className="min-w-64 flex-1 rounded-lg border px-3 py-1.5 text-sm md:max-w-md"
            style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
            aria-label="Filtrar pedidos"
          />
          <select
            value={soloEstado}
            onChange={(e) => setSoloEstado(e.target.value)}
            className="rounded-lg border px-2 py-1.5 text-sm"
            style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
            aria-label="Filtrar por estado"
          >
            <option value="">Todos los estados</option>
            <option value="vivos">Solo vivos</option>
            <option value="creado">Sin embarcar</option>
            <option value="con_contenedor">Parcialmente embarcados</option>
            <option value="en_transito">En tránsito</option>
            <option value="recibido">Recibidos</option>
            <option value="cancelado">Cancelados</option>
          </select>
        </header>

        <div className="overflow-auto">
          <table className="datos">
            <thead>
              <tr>
                <th>Pedido</th>
                <th>Modelos</th>
                <th className="num">Cajas</th>
                <th className="num">Pares</th>
                <th className="num">Sin barco</th>
                <th>Contenedores</th>
                <th>Estado</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {visibles.map((p) => {
                const pendientes = Math.max(0, p.cajas - p.cajasAsignadas);
                const e = ETIQUETA_ESTADO[p.estado] ?? ETIQUETA_ESTADO.creado;
                return (
                  <tr
                    key={p.id}
                    style={p.sinSku?.length ? { boxShadow: "inset 3px 0 0 var(--estado-critico)" } : undefined}
                  >
                    <td className="font-medium">
                      {p.pedido}
                      {p.proveedor ? (
                        <div
                          className="texto-tenue max-w-56 truncate text-[11px]"
                          title={p.proveedor}
                        >
                          {p.proveedor}
                        </div>
                      ) : null}
                    </td>
                    <td className="max-w-64 text-xs" title={p.modelosLista.join(", ")}>
                      {p.modelosLista.length ? (
                        <ConFoto modelo={p.modelosLista[0]} tamano={24}>
                          {p.modelosLista.join(", ")}
                        </ConFoto>
                      ) : (
                        "—"
                      )}
                      {p.sinSku?.length ? (
                        <div
                          className="mt-0.5 text-[11px] font-medium"
                          style={{ color: "var(--estado-critico)" }}
                          title={p.sinSku
                            .map((s) => `${s.modelo} ${s.color}: MELI tiene ${s.coloresMeli.join(", ") || "ningún color"}`)
                            .join("\n")}
                        >
                          ⚠ {p.sinSku.length} {p.sinSku.length === 1 ? "color" : "colores"} sin SKU en MELI:{" "}
                          {p.sinSku.map((s) => `${s.modelo} ${s.color}`).join(", ")}. Elige la variante en «Ligar a MELI».
                        </div>
                      ) : null}
                    </td>
                    <td className="num cifra">{n(p.cajas)}</td>
                    <td className="num cifra">{n(p.pares)}</td>
                    <td
                      className="num cifra font-medium"
                      style={{ color: pendientes ? "var(--estado-alerta)" : "var(--ink-muted)" }}
                    >
                      {pendientes ? n(pendientes) : "—"}
                    </td>
                    <td className="text-xs">
                      {p.contenedores.length ? (
                        p.contenedores.map((c) => (
                          <div key={c.numero}>
                            <span className="font-medium">{c.numero}</span>{" "}
                            <span className="texto-2">
                              {n(c.cajas)} cajas
                              {c.llegadaEst ? ` · llega ${fecha(c.llegadaEst)}` : ""}
                            </span>
                          </div>
                        ))
                      ) : (
                        <span className="texto-tenue">—</span>
                      )}
                    </td>
                    <td>
                      <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                        style={{
                          background: `color-mix(in oklab, ${e.color} 15%, transparent)`,
                          color: e.color,
                        }}
                      >
                        {e.texto}
                      </span>
                      {p.confirmacionChina ? (
                        <div
                          className="mt-1 text-[11px] font-medium"
                          style={{
                            color:
                              p.confirmacionChina.estado === "falta"
                                ? "var(--critico-texto)"
                                : p.confirmacionChina.estado === "fuera"
                                  ? "var(--ink-muted)"
                                  : "var(--exito-texto)",
                          }}
                          title="Según el sheet de pedidos pendientes de China"
                        >
                          {p.confirmacionChina.estado === "falta"
                            ? "Falta confirmar en China"
                            : p.confirmacionChina.estado === "fuera"
                              ? "Ya no está en el sheet de China"
                              : `Confirmado en China${p.confirmacionChina.fecha ? ` · ${p.confirmacionChina.fecha}` : ""}`}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <div className="flex gap-1.5">
                        <button
                          onClick={() => setAsignando(p)}
                          className="boton boton-borde boton-chico"
                        >
                          Contenedor
                        </button>
                        <button
                          onClick={() => setEditando(p)}
                          className="boton boton-borde boton-chico"
                        >
                          Renglones
                        </button>
                        <ReenviarCorreo
                          p={p}
                          alCambiar={(correo) =>
                            setPedidos((xs) => xs.map((x) => (x.id === p.id ? { ...x, correo } : x)))
                          }
                        />
                        {/* Colores que MELI no tiene como los escribió la fábrica: se
                            ligan a mano con la variante publicada (en rojo mientras falte). */}
                        {p.sinSku?.length || p.ligados?.length ? (
                          <button
                            onClick={() => setLigando(p)}
                            className="rounded-lg border px-2 py-1 text-xs font-medium"
                            style={
                              p.sinSku?.length
                                ? {
                                    borderColor: "var(--estado-critico)",
                                    color: "var(--estado-critico)",
                                    background: "color-mix(in oklab, var(--estado-critico) 10%, transparent)",
                                  }
                                : { borderColor: "var(--borde)" }
                            }
                            title={
                              p.sinSku?.length
                                ? `${p.sinSku.length} ${p.sinSku.length === 1 ? "color" : "colores"} sin SKU en MELI`
                                : "Colores ligados a mano con MELI"
                            }
                          >
                            {p.sinSku?.length ? `Ligar a MELI (${p.sinSku.length})` : "Amarres"}
                          </button>
                        ) : null}
                        {/* ZIP con las etiquetas MELI + Amazon de cada modelo/color,
                            el Excel de códigos y las etiquetas de cartón (CTNS LABELS). */}
                        <a
                          href={`/api/pedidos/${p.id}/etiquetas`}
                          className="boton boton-borde boton-chico"
                        >
                          Etiquetas
                        </a>
                        <button
                          onClick={() => eliminar(p)}
                          disabled={borrando === p.id}
                          className="boton boton-peligro boton-chico disabled:opacity-50"
                        >
                          {borrando === p.id ? "Borrando…" : "Borrar"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!visibles.length ? (
            <p className="texto-2 p-4 text-sm">
              Ningún pedido coincide con la búsqueda.
            </p>
          ) : null}
        </div>
      </section>

      {asignando ? (
        <AsignarContenedor
          pedido={asignando}
          onCerrar={() => setAsignando(null)}
          onGuardado={() => {
            setAsignando(null);
            router.refresh();
          }}
        />
      ) : null}

      {editando ? (
        <EditarRenglones
          pedido={editando}
          onCerrar={() => setEditando(null)}
          onGuardado={() => {
            setEditando(null);
            router.refresh();
          }}
        />
      ) : null}

      {ligando ? (
        <LigarColores
          titulo={`Pedido ${ligando.pedido}`}
          fantasmas={ligando.sinSku ?? []}
          ligados={ligando.ligados ?? []}
          onCerrar={() => setLigando(null)}
          onCambio={() => router.refresh()}
        />
      ) : null}
    </>
  );
}

/* -------------------------------------------------------------------------- */

interface LineaPedido {
  id: string;
  modelo: string;
  color: string;
  /** vacía en renglones de corrida; la talla en cajas de una sola talla */
  talla: string | null;
  cajas: number;
  paresPorCaja: number;
  yaAsignadas: number;
  amarre?: AmarreLinea | null;
}

function AsignarContenedor({
  pedido,
  onCerrar,
  onGuardado,
}: {
  pedido: Pedido;
  onCerrar: () => void;
  onGuardado: () => void;
}) {
  const [lineas, setLineas] = useState<LineaPedido[] | null>(null);
  const [cantidades, setCantidades] = useState<Record<string, number>>({});
  const [busqueda, setBusqueda] = useState("");
  const [numero, setNumero] = useState("");
  const [numeroNaviera, setNumeroNaviera] = useState("");
  const [naviera, setNaviera] = useState("");
  const [salida, setSalida] = useState("");
  const [llegada, setLlegada] = useState("");
  const [estado, setEstado] = useState("en_transito");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Se cargan los renglones al abrir; no se traen antes porque un pedido de
  // 40 modelos multiplicado por todos los pedidos de la lista sería mucho
  // dato para algo que casi nunca se abre.
  useEffect(() => {
    let vivo = true;
    fetch(`/api/pedidos/${pedido.id}/lineas`)
      .then((r) => r.json())
      .then((j) => {
        if (!vivo) return;
        const ls: LineaPedido[] = j.lineas ?? [];
        setLineas(ls);
        // Se arranca en CERO: un pedido de 100 SKUs repartido en 8
        // contenedores obligaba a borrar a mano todo lo que no iba en este.
        // El botón "Todo lo pendiente" recupera el atajo del caso simple.
        const inicial: Record<string, number> = {};
        for (const l of ls) inicial[l.id] = 0;
        setCantidades(inicial);
      })
      .catch(() => {
        if (vivo) setLineas([]);
      });
    return () => {
      vivo = false;
    };
  }, [pedido.id]);

  const filtro = busqueda.trim().toUpperCase();
  const visibles = (lineas ?? []).filter(
    (l) => !filtro || `${l.modelo} ${l.color} ${l.talla ?? ""}`.toUpperCase().includes(filtro),
  );

  const total = Object.values(cantidades).reduce((a, b) => a + (Number(b) || 0), 0);

  /** Pone todos los renglones VISIBLES en su pendiente (o en cero). */
  function marcarVisibles(todo: boolean) {
    setCantidades((c) => {
      const nuevo = { ...c };
      for (const l of visibles) {
        nuevo[l.id] = todo ? Math.max(0, l.cajas - l.yaAsignadas) : 0;
      }
      return nuevo;
    });
  }

  async function guardar() {
    if (!numero.trim()) {
      setError("Falta el número de contenedor.");
      return;
    }
    setGuardando(true);
    setError(null);

    try {
      const r = await fetch("/api/contenedores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          numero,
          numeroNaviera: numeroNaviera || null,
          naviera: naviera || null,
          fechaSalida: salida || null,
          fechaLlegadaEst: llegada || null,
          estado,
          lineas: Object.entries(cantidades)
            .filter(([, c]) => Number(c) > 0)
            .map(([pedidoLineaId, cajas]) => ({ pedidoLineaId, cajas: Number(cajas) })),
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "No se pudo guardar.");
      onGuardado();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4"
      style={{ background: "rgba(0,0,0,.45)" }}
      role="dialog"
      aria-modal="true"
      aria-label={`Asignar contenedor al pedido ${pedido.pedido}`}
    >
      <div className="tarjeta my-8 w-full max-w-3xl p-5" style={{ background: "var(--surface-1)" }}>
        <h3 className="titulo-seccion">Contenedor del pedido {pedido.pedido}</h3>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <Campo etiqueta="Nuestro ID del contenedor">
            <input
              value={numero}
              onChange={(e) => setNumero(e.target.value.toUpperCase())}
              placeholder="C-2026-01"
              className="w-full rounded-lg border px-2 py-1.5 text-sm"
              style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
            />
          </Campo>
          <Campo etiqueta="Núm. de la naviera (opcional)">
            <input
              value={numeroNaviera}
              onChange={(e) => setNumeroNaviera(e.target.value.toUpperCase())}
              placeholder="MSKU1234567"
              className="w-full rounded-lg border px-2 py-1.5 text-sm"
              style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
            />
          </Campo>
          <Campo etiqueta="Naviera (opcional)">
            <input
              value={naviera}
              onChange={(e) => setNaviera(e.target.value)}
              className="w-full rounded-lg border px-2 py-1.5 text-sm"
              style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
            />
          </Campo>
          <Campo etiqueta="Estado">
            <select
              value={estado}
              onChange={(e) => setEstado(e.target.value)}
              className="w-full rounded-lg border px-2 py-1.5 text-sm"
              style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
            >
              <option value="en_transito">En tránsito</option>
              <option value="en_aduana">En aduana</option>
              <option value="recibido">Recibido</option>
            </select>
          </Campo>
          <Campo etiqueta="Salida">
            <input
              type="date"
              value={salida}
              onChange={(e) => setSalida(e.target.value)}
              className="w-full rounded-lg border px-2 py-1.5 text-sm"
              style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
            />
          </Campo>
          <Campo etiqueta="Llegada estimada">
            <input
              type="date"
              value={llegada}
              onChange={(e) => setLlegada(e.target.value)}
              className="w-full rounded-lg border px-2 py-1.5 text-sm"
              style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
            />
          </Campo>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <input
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="Buscar modelo, color o talla…"
            className="min-w-48 flex-1 rounded-lg border px-3 py-1.5 text-sm"
            style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
          />
          <button
            onClick={() => marcarVisibles(true)}
            className="boton boton-borde boton-chico"
            title="Los renglones visibles quedan con todo su pendiente"
          >
            Todo lo pendiente{filtro ? " (filtrados)" : ""}
          </button>
          <button
            onClick={() => marcarVisibles(false)}
            className="boton boton-borde boton-chico"
          >
            Nada
          </button>
        </div>

        <div className="mt-2 max-h-72 overflow-auto">
          <table className="datos">
            <thead>
              <tr>
                <th>Modelo</th>
                <th>Color</th>
                <th>Talla</th>
                <th className="num">Cajas del pedido</th>
                <th className="num">Ya embarcadas</th>
                <th className="num">En este contenedor</th>
              </tr>
            </thead>
            <tbody>
              {visibles.map((l) => {
                const tope = Math.max(0, l.cajas - l.yaAsignadas);
                const valor = cantidades[l.id] ?? 0;
                return (
                  <tr key={l.id}>
                    <td className="font-medium whitespace-nowrap">
                      <ConFoto modelo={l.modelo} color={l.color}>{l.modelo}</ConFoto>
                    </td>
                    <td>{l.color}</td>
                    <td className="cifra">
                      {l.talla || <span className="texto-tenue">corrida</span>}
                    </td>
                    <td className="num cifra">{n(l.cajas)}</td>
                    <td className="num cifra">{l.yaAsignadas ? n(l.yaAsignadas) : "—"}</td>
                    <td className="num">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          onClick={() => setCantidades((c) => ({ ...c, [l.id]: valor > 0 ? 0 : tope }))}
                          className="boton boton-borde boton-chico text-[11px]"
                          title={valor > 0 ? "Quitar de este contenedor" : `Poner el pendiente (${tope})`}
                        >
                          {valor > 0 ? "0" : "todo"}
                        </button>
                        <input
                          type="number"
                          min={0}
                          max={tope}
                          value={valor}
                          onChange={(e) =>
                            setCantidades((c) => ({
                              ...c,
                              [l.id]: Math.max(0, Math.min(tope, Number(e.target.value) || 0)),
                            }))
                          }
                          className="cifra w-20 rounded-lg border px-2 py-1 text-right text-sm"
                          style={{
                            borderColor: valor > 0 ? "var(--acento)" : "var(--borde)",
                            background: "var(--surface-2)",
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {lineas === null ? (
            <p className="texto-2 p-4 text-sm">
              Cargando renglones…
            </p>
          ) : null}
          {lineas !== null && !visibles.length ? (
            <p className="texto-2 p-4 text-sm">
              Ningún renglón coincide con la búsqueda.
            </p>
          ) : null}
        </div>

        {error ? (
          <p className="mt-3 text-sm" style={{ color: "var(--estado-critico)" }}>
            {error}
          </p>
        ) : null}

        <div className="mt-4 flex items-center gap-3">
          <span className="texto-2 text-sm">
            Se van <strong className="cifra">{n(total)}</strong> cajas en este contenedor.
          </span>
          <div className="ml-auto flex gap-2">
            <button
              onClick={onCerrar}
              disabled={guardando}
              className="boton boton-borde"
            >
              Cancelar
            </button>
            <button
              onClick={guardar}
              disabled={guardando || !numero.trim()}
              className="boton boton-primario disabled:opacity-50"
            >
              {guardando ? "Guardando…" : "Guardar contenedor"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Campo({ etiqueta, children }: { etiqueta: string; children: React.ReactNode }) {
  return (
    <label className="text-sm">
      <span className="texto-2 block text-xs">
        {etiqueta}
      </span>
      <div className="mt-1">{children}</div>
    </label>
  );
}

/* -------------------------------------------------------------------------- */

interface RenglonNuevo {
  modelo: string;
  color: string;
  talla: string;
  cajas: string;
  paresPorCaja: string;
}

type Edicion = Partial<Pick<LineaPedido, "modelo" | "color" | "cajas" | "paresPorCaja">> & {
  talla?: string;
};

/**
 * Corrección de los RENGLONES del pedido: el modelo, el color o la talla
 * (un SKU mal capturado en la proforma), las cajas (una parte ya no se
 * fabricó), los pares por caja de una caja de talla única, y renglones
 * que faltaban. El piso siempre es lo ya embarcado en contenedores: eso se
 * corrige primero en la sección Contenedores.
 */
function EditarRenglones({
  pedido,
  onCerrar,
  onGuardado,
}: {
  pedido: Pedido;
  onCerrar: () => void;
  onGuardado: () => void;
}) {
  const [lineas, setLineas] = useState<LineaPedido[] | null>(null);
  const [ediciones, setEdiciones] = useState<Record<string, Edicion>>({});
  const [quitar, setQuitar] = useState<Set<string>>(new Set());
  const [nuevos, setNuevos] = useState<RenglonNuevo[]>([]);
  const [busqueda, setBusqueda] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    fetch(`/api/pedidos/${pedido.id}/lineas`)
      .then((r) => r.json())
      .then((j) => {
        if (!vivo) return;
        setLineas(j.lineas ?? []);
      })
      .catch(() => {
        if (vivo) setLineas([]);
      });
    return () => {
      vivo = false;
    };
  }, [pedido.id]);

  function editar(id: string, cambio: Edicion) {
    setEdiciones((e) => ({ ...e, [id]: { ...e[id], ...cambio } }));
  }

  /** El renglón como quedaría con lo editado. */
  function efectivo(l: LineaPedido) {
    const e = ediciones[l.id] ?? {};
    return {
      modelo: e.modelo ?? l.modelo,
      color: e.color ?? l.color,
      talla: e.talla ?? (l.talla ?? ""),
      cajas: e.cajas ?? l.cajas,
      paresPorCaja: e.paresPorCaja ?? l.paresPorCaja,
    };
  }

  function cambiado(l: LineaPedido): boolean {
    const v = efectivo(l);
    return (
      v.modelo.trim().toUpperCase() !== l.modelo ||
      v.color.trim().toUpperCase() !== l.color ||
      v.talla.trim() !== (l.talla ?? "") ||
      v.cajas !== l.cajas ||
      v.paresPorCaja !== l.paresPorCaja
    );
  }

  const filtro = busqueda.trim().toUpperCase();
  const visibles = (lineas ?? []).filter(
    (l) => !filtro || `${l.modelo} ${l.color} ${l.talla ?? ""}`.toUpperCase().includes(filtro),
  );

  // Color fantasma: el modelo está en MELI pero no con ese color. Se grita
  // mientras el color siga como vino; en cuanto se corrige a mano, se calla.
  const esFantasma = (l: LineaPedido) =>
    l.amarre?.estado === "color_fantasma" && efectivo(l).color.trim().toUpperCase() === l.color;
  const fantasmas = (lineas ?? []).filter(esFantasma);

  const nuevosValidos = nuevos.filter((r) => r.modelo.trim() && Number(r.cajas) > 0);

  async function guardar() {
    if (!lineas) return;
    setGuardando(true);
    setError(null);
    const nombre = (l: { modelo: string; color: string; talla?: string | null }) =>
      `${l.modelo} ${l.color}${l.talla ? ` T${l.talla}` : ""}`;
    try {
      // En serie para que un error diga exactamente en qué renglón se
      // detuvo: primero las bajas (así un renombre puede ocupar el lugar
      // de un renglón que se quita), luego las ediciones, al final los nuevos.
      for (const l of lineas) {
        if (!quitar.has(l.id)) continue;
        const r = await fetch(`/api/pedidos/${pedido.id}/lineas?linea=${l.id}`, { method: "DELETE" });
        const j = await r.json();
        if (!r.ok) throw new Error(`${nombre(l)}: ${j.error}`);
      }
      for (const l of lineas) {
        if (quitar.has(l.id) || !cambiado(l)) continue;
        const v = efectivo(l);
        const r = await fetch(`/api/pedidos/${pedido.id}/lineas`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lineaId: l.id,
            modelo: v.modelo,
            color: v.color,
            talla: v.talla,
            cajas: v.cajas,
            paresPorCaja: v.paresPorCaja,
          }),
        });
        const j = await r.json();
        if (!r.ok) throw new Error(`${nombre(l)}: ${j.error}`);
      }
      const sinCorrida: string[] = [];
      for (const nvo of nuevosValidos) {
        const r = await fetch(`/api/pedidos/${pedido.id}/lineas`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            modelo: nvo.modelo,
            color: nvo.color,
            talla: nvo.talla,
            cajas: Number(nvo.cajas),
            paresPorCaja: Number(nvo.paresPorCaja) || 0,
          }),
        });
        const j = await r.json();
        if (!r.ok) throw new Error(`${nombre({ modelo: nvo.modelo, color: nvo.color, talla: nvo.talla })}: ${j.error}`);
        if (j.sinCorrida) sinCorrida.push(`${nvo.modelo} ${nvo.color}`);
      }
      if (sinCorrida.length) {
        window.alert(
          `Se agregaron, pero sin corrida (qué tallas trae la caja): ${sinCorrida.join(", ")}. Captúrala en Corridas para que el planeador pueda usarlas.`,
        );
      }
      onGuardado();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  }

  const hayCambios =
    quitar.size > 0 ||
    nuevosValidos.length > 0 ||
    (lineas ?? []).some((l) => !quitar.has(l.id) && cambiado(l));

  const estiloCampo = (activo: boolean) => ({
    borderColor: activo ? "var(--acento)" : "var(--borde)",
    background: "var(--surface-2)",
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4"
      style={{ background: "rgba(0,0,0,.45)" }}
      role="dialog"
      aria-modal="true"
      aria-label={`Renglones del pedido ${pedido.pedido}`}
    >
      <div className="tarjeta my-8 w-full max-w-4xl p-5" style={{ background: "var(--surface-1)" }}>
        <h3 className="titulo-seccion">Renglones del pedido {pedido.pedido}</h3>
        <input
          value={busqueda}
          onChange={(e) => setBusqueda(e.target.value)}
          placeholder="Buscar modelo, color o talla…"
          className="mt-3 w-full rounded-lg border px-3 py-1.5 text-sm"
          style={{ borderColor: "var(--borde)", background: "var(--surface-2)" }}
        />

        {fantasmas.length ? (
          <Aviso tono="critico" className="mt-3">
            <strong>{fantasmas.length} {fantasmas.length === 1 ? "renglón no existe" : "renglones no existen"} en MELI
            como {fantasmas.length === 1 ? "está escrito" : "están escritos"}.</strong> Escribe el color como lo tiene MELI.
          </Aviso>
        ) : null}

        <div className="mt-3 max-h-96 overflow-auto">
          <table className="datos">
            <thead>
              <tr>
                <th>Modelo</th>
                <th>Color</th>
                <th>Talla</th>
                <th className="num">Pares/caja</th>
                <th className="num">Embarcadas</th>
                <th className="num">Cajas</th>
                <th className="num">Pares</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {visibles.map((l) => {
                const marcada = quitar.has(l.id);
                const v = efectivo(l);
                const tachado = marcada ? { textDecoration: "line-through" as const } : undefined;
                return (
                  <tr key={l.id} style={marcada ? { opacity: 0.5 } : undefined}>
                    <td>
                      <ConFoto modelo={l.modelo} color={l.color} tamano={24}>
                      <input
                        value={v.modelo}
                        disabled={marcada}
                        onChange={(e) => editar(l.id, { modelo: e.target.value.toUpperCase() })}
                        className="w-24 rounded border px-1.5 py-0.5 text-sm font-medium disabled:opacity-50"
                        style={{ ...estiloCampo(v.modelo !== l.modelo), ...tachado }}
                        aria-label={`Modelo de ${l.modelo} ${l.color}`}
                      />
                      </ConFoto>
                    </td>
                    <td>
                      <input
                        value={v.color}
                        disabled={marcada}
                        list={l.amarre?.coloresMeli.length ? `colores-meli-${l.id}` : undefined}
                        onChange={(e) => editar(l.id, { color: e.target.value.toUpperCase() })}
                        className="w-28 rounded border px-1.5 py-0.5 text-sm disabled:opacity-50"
                        style={{
                          ...estiloCampo(v.color !== l.color),
                          ...(esFantasma(l) ? { borderColor: "var(--estado-critico)", color: "var(--estado-critico)" } : {}),
                          ...tachado,
                        }}
                        title={
                          esFantasma(l)
                            ? `MELI no tiene ${l.modelo} ${l.color}. Tiene: ${l.amarre?.coloresMeli.join(", ") || "ningún color"}`
                            : undefined
                        }
                        aria-label={`Color de ${l.modelo} ${l.color}`}
                        aria-invalid={esFantasma(l) || undefined}
                      />
                      {l.amarre?.coloresMeli.length ? (
                        <datalist id={`colores-meli-${l.id}`}>
                          {l.amarre.coloresMeli.map((c) => (
                            <option key={c} value={c} />
                          ))}
                        </datalist>
                      ) : null}
                      {esFantasma(l) ? (
                        <div className="text-[11px]" style={{ color: "var(--estado-critico)" }}>
                          sin SKU en MELI
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <input
                        value={v.talla}
                        disabled={marcada}
                        placeholder="corrida"
                        onChange={(e) => editar(l.id, { talla: e.target.value })}
                        className="cifra w-16 rounded border px-1.5 py-0.5 text-sm disabled:opacity-50"
                        style={estiloCampo(v.talla !== (l.talla ?? ""))}
                        title="Vacío = caja de corrida; un número = caja de una sola talla"
                        aria-label={`Talla de ${l.modelo} ${l.color}`}
                      />
                    </td>
                    <td className="num">
                      {v.talla ? (
                        <input
                          type="number"
                          min={1}
                          value={v.paresPorCaja}
                          disabled={marcada}
                          onChange={(e) => editar(l.id, { paresPorCaja: Math.max(0, Number(e.target.value) || 0) })}
                          className="cifra w-16 rounded border px-1.5 py-0.5 text-right text-sm disabled:opacity-50"
                          style={estiloCampo(v.paresPorCaja !== l.paresPorCaja)}
                          aria-label={`Pares por caja de ${l.modelo} ${l.color}`}
                        />
                      ) : (
                        <span className="cifra" title="Sale de la corrida; se edita en Corridas">
                          {n(l.paresPorCaja)}
                        </span>
                      )}
                    </td>
                    <td className="num cifra">{l.yaAsignadas ? n(l.yaAsignadas) : "—"}</td>
                    <td className="num">
                      <input
                        type="number"
                        min={l.yaAsignadas}
                        value={v.cajas}
                        disabled={marcada}
                        onChange={(e) =>
                          editar(l.id, { cajas: Math.max(l.yaAsignadas, Number(e.target.value) || 0) })
                        }
                        className="cifra w-20 rounded-lg border px-2 py-1 text-right text-sm disabled:opacity-50"
                        style={estiloCampo(v.cajas !== l.cajas)}
                        aria-label={`Cajas de ${l.modelo} ${l.color}`}
                      />
                    </td>
                    <td className="num cifra">{n(v.cajas * v.paresPorCaja)}</td>
                    <td>
                      <button
                        onClick={() =>
                          setQuitar((s) => {
                            const nuevo = new Set(s);
                            if (nuevo.has(l.id)) nuevo.delete(l.id);
                            else nuevo.add(l.id);
                            return nuevo;
                          })
                        }
                        disabled={l.yaAsignadas > 0}
                        title={
                          l.yaAsignadas > 0
                            ? "Tiene cajas embarcadas: quítalas primero del contenedor"
                            : marcada
                              ? "Conservar el renglón"
                              : "Quitar el renglón (ya no se surte)"
                        }
                        className="rounded-lg border px-2 py-1 text-xs font-medium disabled:opacity-40"
                        style={{
                          borderColor: marcada ? "var(--borde)" : "var(--estado-critico)",
                          color: marcada ? "var(--ink-2)" : "var(--estado-critico)",
                        }}
                      >
                        {marcada ? "Conservar" : "Quitar"}
                      </button>
                    </td>
                  </tr>
                );
              })}

              {/* ---- Renglones nuevos ------------------------------------ */}
              {nuevos.map((r, i) => (
                <tr key={`nuevo-${i}`} style={{ background: "color-mix(in oklab, var(--acento) 6%, transparent)" }}>
                  <td>
                    <input
                      value={r.modelo}
                      placeholder="GT104-1"
                      onChange={(e) => setNuevos((ns) => ns.map((x, k) => (k === i ? { ...x, modelo: e.target.value.toUpperCase() } : x)))}
                      className="w-24 rounded border px-1.5 py-0.5 text-sm font-medium"
                      style={estiloCampo(true)}
                      aria-label={`Modelo del renglón nuevo ${i + 1}`}
                    />
                  </td>
                  <td>
                    <input
                      value={r.color}
                      placeholder="BLK"
                      onChange={(e) => setNuevos((ns) => ns.map((x, k) => (k === i ? { ...x, color: e.target.value.toUpperCase() } : x)))}
                      className="w-28 rounded border px-1.5 py-0.5 text-sm"
                      style={estiloCampo(true)}
                      aria-label={`Color del renglón nuevo ${i + 1}`}
                    />
                  </td>
                  <td>
                    <input
                      value={r.talla}
                      placeholder="corrida"
                      onChange={(e) => setNuevos((ns) => ns.map((x, k) => (k === i ? { ...x, talla: e.target.value } : x)))}
                      className="cifra w-16 rounded border px-1.5 py-0.5 text-sm"
                      style={estiloCampo(true)}
                      aria-label={`Talla del renglón nuevo ${i + 1}`}
                    />
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      min={0}
                      value={r.paresPorCaja}
                      placeholder={r.talla ? "24" : "corrida"}
                      disabled={!r.talla}
                      title={r.talla ? "Pares por caja de esa talla" : "Sale de la corrida del pedido (si existe)"}
                      onChange={(e) => setNuevos((ns) => ns.map((x, k) => (k === i ? { ...x, paresPorCaja: e.target.value } : x)))}
                      className="cifra w-16 rounded border px-1.5 py-0.5 text-right text-sm disabled:opacity-50"
                      style={estiloCampo(true)}
                      aria-label={`Pares por caja del renglón nuevo ${i + 1}`}
                    />
                  </td>
                  <td className="num cifra">—</td>
                  <td className="num">
                    <input
                      type="number"
                      min={1}
                      value={r.cajas}
                      onChange={(e) => setNuevos((ns) => ns.map((x, k) => (k === i ? { ...x, cajas: e.target.value } : x)))}
                      className="cifra w-20 rounded-lg border px-2 py-1 text-right text-sm"
                      style={estiloCampo(true)}
                      aria-label={`Cajas del renglón nuevo ${i + 1}`}
                    />
                  </td>
                  <td className="num cifra">
                    {r.talla && Number(r.cajas) > 0 && Number(r.paresPorCaja) > 0
                      ? n(Number(r.cajas) * Number(r.paresPorCaja))
                      : "—"}
                  </td>
                  <td>
                    <button
                      onClick={() => setNuevos((ns) => ns.filter((_, k) => k !== i))}
                      className="boton boton-borde boton-chico"
                    >
                      Descartar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {lineas === null ? (
            <p className="texto-2 p-4 text-sm">
              Cargando renglones…
            </p>
          ) : null}
        </div>

        <button
          onClick={() => setNuevos((ns) => [...ns, { modelo: "", color: "", talla: "", cajas: "", paresPorCaja: "" }])}
          disabled={guardando || lineas === null}
          className="boton boton-borde boton-chico mt-3 disabled:opacity-50"
        >
          + Agregar renglón
        </button>

        {error ? (
          <p className="mt-3 text-sm" style={{ color: "var(--estado-critico)" }}>
            {error}
          </p>
        ) : null}

        <div className="mt-4 flex items-center gap-3">
          {quitar.size > 0 ? (
            <span className="text-sm" style={{ color: "var(--estado-critico)" }}>
              Se van a quitar {quitar.size} renglones.
            </span>
          ) : null}
          {nuevosValidos.length > 0 ? (
            <span className="text-sm" style={{ color: "var(--acento)" }}>
              Se agregan {nuevosValidos.length} renglones.
            </span>
          ) : null}
          <div className="ml-auto flex gap-2">
            <button
              onClick={onCerrar}
              disabled={guardando}
              className="boton boton-borde"
            >
              Cancelar
            </button>
            <button
              onClick={guardar}
              disabled={guardando || !hayCambios}
              className="boton boton-primario disabled:opacity-50"
            >
              {guardando ? "Guardando…" : "Guardar cambios"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
