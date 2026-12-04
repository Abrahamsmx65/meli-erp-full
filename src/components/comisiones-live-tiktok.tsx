"use client";

import { useState } from "react";
import type { ResultadoComision, Tramo, TramoCalculado } from "@/lib/tiktok/comisiones-live";
import { Aviso, Cifras, Seccion, Tabla } from "@/components/ui/pagina";
import { Ficha } from "@/components/tiles";

function n(x: number): string {
  return Math.round(x).toLocaleString("es-MX");
}

function pesos(x: number): string {
  return "$" + x.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fechaLarga(fecha: string): string {
  return new Date(`${fecha}T12:00:00Z`).toLocaleDateString("es-MX", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });
}

const CAMPO = "rounded-lg border px-2 py-1 text-sm";

/**
 * Comisión de hosts: el dueño elige los días y los horarios (distintos por
 * día si hace falta, o los de sus LIVE propios con un clic), pone el
 * porcentaje y ve el GMV de los pedidos que TikTok marca como de cada LIVE
 * (`room_id`; un horario a mano cuenta los pedidos de la tienda en la
 * ventana). Todo se calcula en el servidor (`/api/tiktok/comisiones-live`);
 * aquí solo se arma la lista y se enseña el resultado.
 */
export function ComisionesLiveTikTok({
  hoy,
  rangoInicial,
  tramosIniciales,
  porcentajeInicial,
}: {
  hoy: string;
  rangoInicial: { desde: string; hasta: string };
  tramosIniciales: Tramo[];
  porcentajeInicial: number;
}) {
  const [desde, setDesde] = useState(rangoInicial.desde);
  const [hasta, setHasta] = useState(rangoInicial.hasta);
  const [tramos, setTramos] = useState<Tramo[]>(tramosIniciales);
  const [porcentaje, setPorcentaje] = useState(String(porcentajeInicial));
  const [resultado, setResultado] = useState<(ResultadoComision & { invalidos?: number[] }) | null>(null);
  const [ocupado, setOcupado] = useState<"" | "lives" | "calculo">("");
  /** sobre qué GMV se paga: los pedidos del live según su `room_id` (ERP) o lo que la analítica de TikTok atribuye al live */
  const [base, setBase] = useState<"erp" | "tiktok">("erp");
  const [error, setError] = useState<string | null>(null);

  function cambiar(i: number, cambio: Partial<Tramo>) {
    setTramos((lista) => lista.map((t, k) => (k === i ? { ...t, ...cambio, ...(cambio.desde || cambio.hasta || cambio.fecha ? { liveId: null, titulo: t.titulo } : {}) } : t)));
    setResultado(null);
  }

  function agregar() {
    const ultimo = tramos[tramos.length - 1];
    setTramos([...tramos, { fecha: ultimo?.fecha ?? hasta, desde: ultimo?.desde ?? "18:00", hasta: ultimo?.hasta ?? "21:00", liveId: null, titulo: null }]);
    setResultado(null);
  }

  function quitar(i: number) {
    setTramos(tramos.filter((_, k) => k !== i));
    setResultado(null);
  }

  async function cargarLives() {
    setOcupado("lives");
    setError(null);
    try {
      const r = await fetch(`/api/tiktok/comisiones-live?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`, { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
      const nuevos = (j.tramos ?? []) as Tramo[];
      if (!nuevos.length) setError("TikTok no registró ningún LIVE propio en esas fechas: agrega los horarios a mano.");
      setTramos(nuevos);
      setResultado(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setOcupado("");
    }
  }

  async function calcular() {
    setOcupado("calculo");
    setError(null);
    try {
      const r = await fetch("/api/tiktok/comisiones-live", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tramos, porcentaje: Number(porcentaje) || 0 }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
      setResultado(j);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setOcupado("");
    }
  }

  const t = resultado?.total;
  const fuera = t ? t.deCreadores + t.sinRevisar + t.reembolsados : 0;
  const hayTikTok = Boolean(t && t.gmvTikTok != null);
  const baseActiva = base === "tiktok" && hayTikTok ? "tiktok" : "erp";
  const comisionTotal = baseActiva === "tiktok" ? (t?.comisionTikTok ?? 0) : (t?.comision ?? 0);
  const porLive = resultado ? resultado.tramos.filter((tc) => tc.fuente === "live" && !tc.error).length : 0;
  const porHorario = resultado ? resultado.tramos.filter((tc) => tc.fuente === "horario" && !tc.error).length : 0;

  return (
    <div className="space-y-4">
      <Seccion
        titulo="Horarios del host"
        descripcion="Un renglón por día y horario, en hora de México. Si el host estuvo al aire dos veces en un día, dos renglones."
        acciones={
          <>
            <label className="flex items-center gap-1 text-xs">
              <span className="texto-2">Del</span>
              <input type="date" className={CAMPO} value={desde} max={hoy} onChange={(e) => setDesde(e.target.value)} />
            </label>
            <label className="flex items-center gap-1 text-xs">
              <span className="texto-2">al</span>
              <input type="date" className={CAMPO} value={hasta} max={hoy} onChange={(e) => setHasta(e.target.value)} />
            </label>
            <button type="button" className="boton boton-secundario boton-chico" onClick={cargarLives} disabled={ocupado !== ""}>
              {ocupado === "lives" ? "Buscando…" : "Usar los horarios de mis LIVE"}
            </button>
          </>
        }
        sinRelleno
      >
        <Tabla vacia={!tramos.length} textoVacio="Sin horarios todavía: usa los de tus LIVE o agrega uno.">
          <table className="datos">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>De</th>
                <th>A</th>
                <th>LIVE</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {tramos.map((tr, i) => (
                <tr key={i}>
                  <td>
                    <input type="date" className={CAMPO} value={tr.fecha} max={hoy} onChange={(e) => cambiar(i, { fecha: e.target.value })} />
                  </td>
                  <td>
                    <input type="time" className={CAMPO} value={tr.desde} onChange={(e) => cambiar(i, { desde: e.target.value })} />
                  </td>
                  <td>
                    <input type="time" className={CAMPO} value={tr.hasta} onChange={(e) => cambiar(i, { hasta: e.target.value })} />
                    {tr.hasta && tr.desde && tr.hasta <= tr.desde ? <span className="texto-tenue ml-2 text-xs">termina al día siguiente</span> : null}
                  </td>
                  <td className="texto-2 text-xs">{tr.liveId ? (tr.titulo || `LIVE ${tr.liveId}`) + " · fin + 30 min" : "a mano"}</td>
                  <td className="text-right">
                    <button type="button" className="boton boton-fantasma boton-chico" onClick={() => quitar(i)} title="Quitar este horario">
                      Quitar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Tabla>
        <div className="hairline flex flex-wrap items-center justify-between gap-3 border-t p-3">
          <button type="button" className="boton boton-borde boton-chico" onClick={agregar}>
            + Agregar horario
          </button>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1 text-sm">
              <span className="texto-2">Comisión</span>
              <input
                type="number"
                className={`${CAMPO} num w-20 text-right`}
                min={0}
                max={100}
                step={0.5}
                inputMode="decimal"
                value={porcentaje}
                onChange={(e) => {
                  setPorcentaje(e.target.value);
                  setResultado(null);
                }}
              />
              <span className="texto-2">% del GMV</span>
            </label>
            <button type="button" className="boton boton-primario" onClick={calcular} disabled={ocupado !== "" || !tramos.length}>
              {ocupado === "calculo" ? "Calculando…" : "Calcular"}
            </button>
          </div>
        </div>
      </Seccion>

      {error ? <Aviso tono="alerta">{error}</Aviso> : null}

      {resultado && t ? (
        <>
          {resultado.invalidos?.length ? (
            <Aviso tono="alerta">
              {resultado.invalidos.length === 1 ? "El horario" : "Los horarios"} {resultado.invalidos.join(", ")} no se contaron: la fecha o la hora están mal escritas.
            </Aviso>
          ) : null}
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="texto-2">Pagar la comisión sobre:</span>
            <label className="flex items-center gap-1">
              <input type="radio" name="base" checked={baseActiva === "erp"} onChange={() => setBase("erp")} />
              los pedidos que TikTok marca como de ese LIVE (pagados, sin cancelados ni reembolsos)
            </label>
            <label className={`flex items-center gap-1${hayTikTok ? "" : " texto-tenue"}`} title={hayTikTok ? "" : "Ningún tramo viene de un LIVE con venta en pesos según TikTok"}>
              <input type="radio" name="base" checked={baseActiva === "tiktok"} disabled={!hayTikTok} onChange={() => setBase("tiktok")} />
              lo que la analítica de TikTok atribuye al LIVE (no quita cancelados ni reembolsos)
            </label>
          </div>
          {porHorario ? (
            <Aviso tono="info">
              {porHorario === 1 ? "Un horario" : `${n(porHorario)} horarios`} {porHorario === 1 ? "no viene" : "no vienen"} de un LIVE de TikTok (a mano, o anterior al 22-oct-2026, cuando TikTok empezó a decir de qué live sale cada pedido):
              ahí se cuentan los pedidos de la tienda que entraron en la ventana, sin los de creadores.
              {porLive ? ` Los otros ${n(porLive)} van por el LIVE que TikTok le pone a cada pedido.` : ""}
            </Aviso>
          ) : null}
          <Cifras columnas={4}>
            <Ficha
              titulo={baseActiva === "tiktok" ? "GMV según TikTok" : "GMV"}
              valor={pesos(baseActiva === "tiktok" ? (t.gmvTikTok ?? 0) : t.gmv)}
              nota={
                baseActiva === "tiktok"
                  ? `lo que la analítica de TikTok atribuye a ${n(resultado.tramos.length - t.tramosSinTikTok)} LIVE · ${n(t.pedidosTikTok)} pedidos${t.tramosSinTikTok ? ` · ${n(t.tramosSinTikTok)} tramos sin dato de TikTok` : ""}`
                  : `venta según TikTok de los pedidos del live, pagados, sin cancelados ni reembolsos${t.gmvTikTok != null ? ` · la analítica de TikTok atribuye ${pesos(t.gmvTikTok)}` : ""}`
              }
            />
            <Ficha titulo="Comisión" valor={pesos(comisionTotal)} nota={`${resultado.porcentaje}% del GMV ${baseActiva === "tiktok" ? "según TikTok" : "de los pedidos"}`} tono={comisionTotal > 0 ? "bien" : "neutro"} />
            <Ficha
              titulo="Pedidos"
              valor={n(t.pedidos)}
              nota={[
                `${n(t.pares)} pares · ${pesos(t.pagoCliente)} pagados por los clientes`,
                t.gmvTikTok != null ? `la analítica atribuye ${n(t.pedidosTikTok)}` : null,
                t.enHorarioSinLive ? `${n(t.enHorarioSinLive)} más entraron en el horario sin ser del live` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            />
            <Ficha
              titulo="Fuera"
              valor={n(fuera)}
              nota={
                fuera
                  ? [
                      t.reembolsados ? `${n(t.reembolsados)} con reembolso (${pesos(t.gmvReembolsado)})` : null,
                      t.deCreadores ? `${n(t.deCreadores)} de creadores` : null,
                      t.sinRevisar ? `${n(t.sinRevisar)} sin revisar contra afiliados` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : "ningún pedido del horario quedó fuera"
              }
              tono={t.sinRevisar || t.sinLeerLive ? "alerta" : "neutro"}
            />
          </Cifras>
          {t.sinLeerLive ? (
            <Aviso tono="alerta">
              {n(t.sinLeerLive)} {t.sinLeerLive === 1 ? "pedido" : "pedidos"} del horario todavía no {t.sinLeerLive === 1 ? "tiene" : "tienen"} leído de qué live {t.sinLeerLive === 1 ? "salió" : "salieron"}: el fondo los relee cada 15 minutos (los más nuevos primero). Vuelve a calcular más tarde.
            </Aviso>
          ) : null}
          {t.conDevolucionEnProceso ? (
            <Aviso tono="info">
              {n(t.conDevolucionEnProceso)} {t.conDevolucionEnProceso === 1 ? "pedido tiene" : "pedidos tienen"} una devolución en proceso: cuentan hoy y, si TikTok la reembolsa, al volver a calcular saldrán.
            </Aviso>
          ) : null}
          {t.sinRevisar ? (
            <Aviso tono="alerta">
              {n(t.sinRevisar)} {t.sinRevisar === 1 ? "pedido" : "pedidos"} del horario todavía no se {t.sinRevisar === 1 ? "ha" : "han"} revisado contra la lista de afiliados (TikTok no ha dicho si los trajo un creador), así que no se cuentan aún. El cron de pagos los revisa cada hora: vuelve a calcular más tarde.
            </Aviso>
          ) : null}
          <Seccion titulo="Por horario" sinRelleno>
            <Tabla>
              <table className="datos">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Horario</th>
                    <th className="num">Pedidos</th>
                    <th className="num">Pares</th>
                    <th className="num">GMV</th>
                    <th className="num">Pagó el cliente</th>
                    <th className="num">Fuera</th>
                    <th className="num" title="lo que la analítica de TikTok (Mis LIVE) le atribuye al live">Pedidos analítica</th>
                    <th className="num" title="lo que la analítica de TikTok (Mis LIVE) le atribuye al live">GMV analítica</th>
                    <th className="num">Comisión</th>
                  </tr>
                </thead>
                <tbody>
                  {resultado.tramos.map((tc, i) => (
                    <RenglonTramo key={i} tc={tc} base={baseActiva} />
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2}>Total</td>
                    <td className="num cifra">{n(t.pedidos)}</td>
                    <td className="num cifra">{n(t.pares)}</td>
                    <td className={`num cifra${baseActiva === "erp" ? " font-medium" : ""}`}>{pesos(t.gmv)}</td>
                    <td className="num cifra">{pesos(t.pagoCliente)}</td>
                    <td className="num cifra">{n(fuera)}</td>
                    <td className="num cifra">{t.gmvTikTok != null ? n(t.pedidosTikTok) : "—"}</td>
                    <td className={`num cifra${baseActiva === "tiktok" ? " font-medium" : ""}`}>{t.gmvTikTok != null ? pesos(t.gmvTikTok) : "—"}</td>
                    <td className="num cifra font-medium">{pesos(comisionTotal)}</td>
                  </tr>
                </tfoot>
              </table>
            </Tabla>
          </Seccion>
        </>
      ) : null}
    </div>
  );
}

function RenglonTramo({ tc, base }: { tc: TramoCalculado; base: "erp" | "tiktok" }) {
  const t = tc.totales;
  const fuera = t.deCreadores + t.sinRevisar + t.reembolsados;
  const comision = base === "tiktok" ? t.comisionTikTok : t.comision;
  return (
    <>
      <tr>
        <td>{fechaLarga(tc.tramo.fecha)}</td>
        <td>
          {tc.tramo.desde} a {tc.tramo.hasta}
          {tc.tramo.titulo ? <span className="texto-tenue ml-2 text-xs">{tc.tramo.titulo}</span> : null}
          {!tc.error ? (
            <span className="texto-tenue ml-2 text-xs" title={tc.fuente === "live" ? "pedidos que TikTok marca con el room_id de este live, a la hora que sea" : "pedidos de la tienda que entraron en la ventana, sin los de creadores"}>
              {tc.fuente === "live" ? "por LIVE de TikTok" : "por horario"}
            </span>
          ) : null}
          {tc.error ? <span className="ml-2 text-xs" style={{ color: "var(--critico-texto)" }}>{tc.error}</span> : null}
          {t.pedidos ? (
            <details className="mt-1">
              <summary className="texto-2 cursor-pointer text-xs">ver los {n(t.pedidos)} pedidos</summary>
              <table className="mt-1 text-xs">
                <tbody>
                  {tc.pedidos.map((p) => (
                    <tr key={p.orderId}>
                      <td className="pr-3 texto-2">{p.hora}</td>
                      <td className="pr-3 font-mono">{p.orderId}</td>
                      <td className="pr-3">{p.skus.map((s) => `${s.sku}${s.cantidad > 1 ? ` ×${s.cantidad}` : ""}`).join(", ")}</td>
                      <td className="num cifra">{pesos(p.gmv)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ) : null}
        </td>
        <td className="num cifra">{n(t.pedidos)}</td>
        <td className="num cifra">{n(t.pares)}</td>
        <td className={`num cifra${base === "erp" ? " font-medium" : ""}`}>{pesos(t.gmv)}</td>
        <td className="num cifra">{pesos(t.pagoCliente)}</td>
        <td
          className="num cifra"
          title={[
            t.reembolsados ? `${t.reembolsados} con reembolso (${pesos(t.gmvReembolsado)})` : null,
            t.deCreadores ? `${t.deCreadores} de creadores` : null,
            t.sinRevisar ? `${t.sinRevisar} sin revisar contra afiliados` : null,
            t.conDevolucionEnProceso ? `${t.conDevolucionEnProceso} con devolución en proceso (sí cuentan)` : null,
            t.enHorarioSinLive ? `${t.enHorarioSinLive} en el horario sin ser del live (no cuentan)` : null,
            t.sinLeerLive ? `${t.sinLeerLive} del horario sin leer de qué live salieron` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          {fuera ? n(fuera) : "—"}
        </td>
        <td className="num cifra" title={tc.tiktok ? "pedidos que la analítica de TikTok atribuye al live (incluye cancelados y reembolsos)" : tc.tramo.liveId ? "TikTok no da la venta en pesos de este live (sesión en dólares sin productos, o live en curso)" : "horario a mano: sin live de TikTok"}>
          {tc.tiktok ? n(tc.tiktok.pedidos) : "—"}
        </td>
        <td className={`num cifra${base === "tiktok" ? " font-medium" : ""}`}>{tc.tiktok?.gmv != null ? pesos(tc.tiktok.gmv) : "—"}</td>
        <td className="num cifra font-medium" title={base === "tiktok" && comision == null ? "sin GMV de TikTok para este tramo" : ""}>
          {comision != null ? pesos(comision) : "—"}
        </td>
      </tr>
    </>
  );
}
