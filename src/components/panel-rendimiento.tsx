"use client";

import { Fragment, useDeferredValue, useMemo, useState } from "react";
import Link from "next/link";
import { ConFoto } from "@/components/ui/foto-modelo";
import type { CategoriaRendimiento } from "@/lib/servicios/rendimiento";
import {
  ORDENES_RENDIMIENTO,
  compararRendimiento,
  filtrarRendimiento,
  type ModeloEnLista,
  type OrdenRendimiento,
} from "@/lib/servicios/rendimiento-vista";

const n = (x: number) => Math.round(x).toLocaleString("es-MX");
const pesos = (x: number | null | undefined) => (x == null ? "—" : (x < 0 ? "-$" : "$") + Math.round(Math.abs(x)).toLocaleString("es-MX"));
const pct = (x: number | null | undefined) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);
const colorGanancia = (g: number | null | undefined) => (g == null ? undefined : g < 0 ? "var(--critico-texto)" : "var(--exito-texto)");

type GananciaCanal = { unidades: number; ganancia: number | null } | undefined;

/** MELI junta calzado y fundas: un modelo solo vive en uno de los dos. */
function meliDe(p: { meli_calzado?: GananciaCanal; meli_fundas?: GananciaCanal }): GananciaCanal {
  const a = p.meli_calzado;
  const b = p.meli_fundas;
  if (!a && !b) return undefined;
  const g = a?.ganancia == null && b?.ganancia == null ? null : (a?.ganancia ?? 0) + (b?.ganancia ?? 0);
  return { unidades: (a?.unidades ?? 0) + (b?.unidades ?? 0), ganancia: g };
}

function CeldaCanal({ c }: { c: GananciaCanal }) {
  if (!c || (!c.unidades && c.ganancia == null)) return <span className="texto-tenue">—</span>;
  return (
    <span className="inline-flex flex-col items-end leading-tight">
      <span className="cifra" style={{ color: colorGanancia(c.ganancia) }}>
        {c.ganancia == null ? "sin costo" : pesos(c.ganancia)}
      </span>
      <span className="texto-tenue text-[11px]">{n(c.unidades)} u</span>
    </span>
  );
}

function Alcanza({ dias }: { dias: number | null }) {
  if (dias == null) return <span className="texto-tenue">—</span>;
  const tono = dias < 15 ? "var(--estado-critico)" : dias < 30 ? "var(--estado-alerta)" : undefined;
  return (
    <span className="cifra" style={tono ? { color: tono, fontWeight: 600 } : undefined}>
      {n(dias)} d
    </span>
  );
}

function Tacos({ tacos, ads }: { tacos: number | null; ads: number }) {
  if (!ads) return <span className="texto-tenue">—</span>;
  return (
    <span className="inline-flex flex-col items-end leading-tight">
      <span className="cifra">{pesos(ads)}</span>
      <span className="text-[11px]" style={{ color: tacos != null && tacos > 0.1 ? "var(--critico-texto)" : "var(--ink-muted)" }}>
        {pct(tacos)}
      </span>
    </span>
  );
}

/**
 * Rendimiento por CATEGORÍA que se abre por MODELO; cada modelo lleva a su
 * página de detalle. Con búsqueda sale la lista de modelos sin agrupar.
 */
export function PanelRendimiento({ categorias, modelos }: { categorias: CategoriaRendimiento[]; modelos: ModeloEnLista[] }) {
  const [busqueda, setBusqueda] = useState("");
  const [orden, setOrden] = useState<OrdenRendimiento>("ganancia");
  const [abiertas, setAbiertas] = useState<Set<string>>(new Set());
  const [soloAlertas, setSoloAlertas] = useState(false);
  const diferida = useDeferredValue(busqueda);

  const visibles = useMemo(
    () =>
      filtrarRendimiento(modelos, diferida)
        .filter((m) => !soloAlertas || m.senal != null)
        .sort(compararRendimiento(orden)),
    [modelos, diferida, soloAlertas, orden],
  );
  const porCategoria = useMemo(() => {
    const m = new Map<string, ModeloEnLista[]>();
    for (const x of visibles) m.set(x.categoria, [...(m.get(x.categoria) ?? []), x]);
    return m;
  }, [visibles]);

  const plano = diferida.trim() !== "" || soloAlertas;
  const alternar = (c: string) =>
    setAbiertas((s) => {
      const z = new Set(s);
      if (z.has(c)) z.delete(c);
      else z.add(c);
      return z;
    });
  const todasAbiertas = categorias.length > 0 && abiertas.size >= categorias.length;

  const filaModelo = (m: ModeloEnLista, sangria: boolean) => (
    <tr key={m.modelo}>
      <td style={sangria ? { paddingLeft: 28 } : undefined}>
        <Link href={`/rendimiento/${encodeURIComponent(m.modelo)}`} className="enlace">
          <ConFoto modelo={m.modelo}>{m.modelo}</ConFoto>
        </Link>
        {plano ? <span className="texto-tenue ml-2 text-[11px]">{m.categoria}</span> : null}
        {m.senal ? (
          <span
            className={`chip ml-2 text-[11px] ${m.senal.tono === "critico" ? "aviso-critico" : "aviso-alerta"}`}
            title={m.senal.texto}
            style={{ display: "inline-block", maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", verticalAlign: "middle" }}
          >
            {m.senal.texto}
          </span>
        ) : null}
      </td>
      <td className="num cifra">{n(m.unidades)}</td>
      <td className="num cifra">{pesos(m.importe)}</td>
      <td className="num cifra" style={{ color: colorGanancia(m.ganancia), fontWeight: 600 }}>
        {m.ganancia == null ? (m.unidades ? "sin costo" : "—") : pesos(m.ganancia)}
        {m.parcial && m.ganancia != null ? "*" : ""}
      </td>
      <td className="num cifra">{pesos(m.gananciaPorUnidad)}</td>
      <td className="num cifra">{pct(m.margen)}</td>
      <td className="num"><CeldaCanal c={meliDe(m.porCanal)} /></td>
      <td className="num"><CeldaCanal c={m.porCanal.amazon} /></td>
      <td className="num"><CeldaCanal c={m.porCanal.tiktok} /></td>
      <td className="num"><Tacos tacos={m.tacos} ads={m.ads} /></td>
      <td className="num cifra">{m.inversion == null ? (m.pares ? "sin costo" : "—") : pesos(m.inversion)}</td>
      <td className="num cifra">{m.pares ? n(m.pares) : "—"}</td>
      <td className="num"><Alcanza dias={m.alcanza} /></td>
      <td className="num cifra">{pct(m.retorno)}</td>
      <td className="num cifra" style={m.faltantes ? { color: "var(--critico-texto)", fontWeight: 600 } : undefined}>
        {m.faltantes || "—"}
      </td>
    </tr>
  );

  return (
    <section className="tarjeta overflow-hidden">
      <header className="flex flex-wrap items-center gap-2 border-b p-4 hairline">
        <input
          type="search"
          value={busqueda}
          onChange={(e) => setBusqueda(e.target.value)}
          placeholder="Buscar modelo o categoría…"
          className="min-w-[16rem] flex-1"
          aria-label="Buscar modelo o categoría"
        />
        <select
          value={orden}
          onChange={(e) => setOrden(e.target.value as OrdenRendimiento)}
          aria-label="Ordenar modelos"
          className="rounded-lg border px-2 py-1.5 text-sm"
          style={{ borderColor: "var(--borde)", background: "var(--surface-1)" }}
        >
          {ORDENES_RENDIMIENTO.map((o) => (
            <option key={o.valor} value={o.valor}>
              {o.texto}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-sm texto-2">
          <input type="checkbox" checked={soloAlertas} onChange={(e) => setSoloAlertas(e.target.checked)} />
          Solo con focos rojos
        </label>
        {!plano ? (
          <button
            type="button"
            className="boton boton-borde boton-chico"
            onClick={() => setAbiertas(todasAbiertas ? new Set() : new Set(categorias.map((c) => c.categoria)))}
          >
            {todasAbiertas ? "Cerrar todas" : "Abrir todas"}
          </button>
        ) : (
          <span className="texto-2 text-sm">{n(visibles.length)} modelos</span>
        )}
      </header>
      <div className="tabla-caja alta">
        <table className="datos">
          <thead>
            <tr>
              <th>{plano ? "Modelo" : "Categoría / modelo"}</th>
              <th className="num">Vendidos</th>
              <th className="num">Venta</th>
              <th className="num">Ganancia</th>
              <th className="num">Por unidad</th>
              <th className="num">Margen</th>
              <th className="num">Mercado Libre</th>
              <th className="num">Amazon</th>
              <th className="num">TikTok</th>
              <th className="num">Publicidad</th>
              <th className="num">Invertido</th>
              <th className="num">Pares</th>
              <th className="num">Alcanza</th>
              <th className="num" title="Ganancia del periodo ÷ dinero invertido hoy">Retorno</th>
              <th className="num" title="Tallas que faltan en Full">Faltan</th>
            </tr>
          </thead>
          <tbody>
            {plano
              ? visibles.map((m) => filaModelo(m, false))
              : categorias.map((c) => {
                  const abierta = abiertas.has(c.categoria);
                  const suyos = porCategoria.get(c.categoria) ?? [];
                  return (
                    <Fragment key={c.categoria}>
                      <tr onClick={() => alternar(c.categoria)} style={{ cursor: "pointer", background: "var(--surface-2, transparent)" }}>
                        <td style={{ fontWeight: 650 }}>
                          <button
                            type="button"
                            aria-expanded={abierta}
                            onClick={(e) => {
                              e.stopPropagation();
                              alternar(c.categoria);
                            }}
                            className="inline-flex items-center gap-2"
                            style={{ fontWeight: 650 }}
                          >
                            <span aria-hidden="true" style={{ display: "inline-block", width: 12 }}>{abierta ? "▾" : "▸"}</span>
                            {c.categoria}
                          </button>
                          <span className="texto-tenue ml-2 text-[11px]">{c.modelos} modelos</span>
                        </td>
                        <td className="num cifra">{n(c.unidades)}</td>
                        <td className="num cifra">{pesos(c.importe)}</td>
                        <td className="num cifra" style={{ color: colorGanancia(c.ganancia), fontWeight: 650 }}>
                          {pesos(c.ganancia)}
                          {c.parcial && c.ganancia != null ? "*" : ""}
                        </td>
                        <td className="num cifra">{c.ganancia != null && c.unidades ? pesos(c.ganancia / c.unidades) : "—"}</td>
                        <td className="num cifra">{pct(c.margen)}</td>
                        <td className="num"><CeldaCanal c={meliDe(c.porCanal)} /></td>
                        <td className="num"><CeldaCanal c={c.porCanal.amazon} /></td>
                        <td className="num"><CeldaCanal c={c.porCanal.tiktok} /></td>
                        <td className="num"><Tacos tacos={c.tacos} ads={c.ads} /></td>
                        <td className="num cifra">{c.inversion ? pesos(c.inversion) : "—"}</td>
                        <td className="num cifra">{c.pares ? n(c.pares) : "—"}</td>
                        <td className="num"><Alcanza dias={c.alcanza} /></td>
                        <td className="num cifra">{pct(c.retorno)}</td>
                        <td className="num cifra" style={c.faltantes ? { color: "var(--critico-texto)", fontWeight: 600 } : undefined}>
                          {c.faltantes || "—"}
                        </td>
                      </tr>
                      {abierta ? suyos.map((m) => filaModelo(m, true)) : null}
                    </Fragment>
                  );
                })}
          </tbody>
        </table>
      </div>
      <p className="texto-tenue border-t p-3 text-xs hairline">* Algún canal de ese renglón no tiene costo capturado: su ganancia no entra.</p>
    </section>
  );
}
