"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { cambio, valorDe, type Cifra } from "@/lib/graficas/monitor-hoy";
import { rangoCorto, type Comparacion } from "@/lib/graficas/comparar-periodos";
import { etiquetaHora, type Medida } from "@/lib/graficas/ventas-tiempo";
import { compacto, escala } from "./graficas";

/**
 * Monitor de un periodo contra los anteriores (motor en
 * `graficas/comparar-periodos.ts`): hoy contra ayer y la semana pasada A LA
 * MISMA HORA, o cualquier rango contra el periodo anterior. Tres cifras, la
 * curva acumulada (por hora en un día, por día en varios) y el desglose por
 * canal.
 */

const ALTO = 180;
const MARGEN = { arriba: 10, abajo: 24, izq: 52, der: 96 };
// El periodo en el café de acento; los de comparación en grises cálidos, el
// segundo además punteado: la identidad no va solo en el color.
const LINEAS = [
  { color: "#8b6640", ancho: 2.5, guiones: undefined },
  { color: "#998a7b", ancho: 1.75, guiones: undefined },
  { color: "#c9b8a4", ancho: 1.75, guiones: "5 4" },
] as const;

export function MonitorPeriodo({ monitor }: { monitor: Comparacion }) {
  const [medida, setMedida] = useState<Medida>("importe");
  const m = monitor;
  const fmt = (x: number) => (medida === "importe" ? pesos(x) : n(x));
  const v = (c: Cifra | null | undefined) => valorDe(c, medida);
  // La otra medida, chica debajo de cada cifra: con Facturación se ven
  // también las unidades y al revés (dueño, 16-nov-2026: «puedes aumentar
  // unidades vendidas también»).
  const otra = (c: Cifra | null | undefined) =>
    !c ? null : medida === "importe" ? `${n(c.u)} ${c.u === 1 ? "unidad" : "unidades"}` : pesos(c.i);
  const fuera = [...new Set(m.total.bases.flatMap((b) => b.fuera))];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="texto-tenue text-xs">
          {m.incluyeHoy ? `Comparado hasta las ${horaMinuto(m.minuto)}` : "Periodos completos"}
        </span>
        <div role="group" className="inline-flex rounded-full border p-0.5" style={{ borderColor: "var(--borde)" }}>
          {(
            [
              ["importe", "Facturación"],
              ["unidades", "Unidades"],
            ] as const
          ).map(([id, texto]) => (
            <button
              key={id}
              type="button"
              aria-pressed={medida === id}
              onClick={() => setMedida(id)}
              className="rounded-full px-3 py-1 text-xs font-medium"
              style={medida === id ? { background: "var(--acento)", color: "#fff" } : { color: "var(--ink-2)" }}
            >
              {texto}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <div className="texto-2 text-xs font-medium">{capital(m.titulo)}</div>
          <div className="cifra mt-1 text-3xl font-semibold">{fmt(v(m.total.actual))}</div>
          <div className="texto-tenue mt-0.5 text-xs">{otra(m.total.actual)}</div>
        </div>
        {m.bases.map((b, k) => {
          const t = m.total.bases[k];
          // El periodo solo con los canales que entran a esta comparación.
          const d = t.aLaPar ? cambio(v(t.actualComparable), v(t.aLaPar)) : null;
          return (
            <div key={b.clave}>
              <div className="texto-2 text-xs font-medium">{b.titulo}</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="cifra text-2xl font-semibold">{t.aLaPar ? fmt(v(t.aLaPar)) : "—"}</span>
                <Cambio valor={d} grande />
              </div>
              {t.aLaPar ? <div className="texto-tenue mt-0.5 text-xs">{otra(t.aLaPar)}</div> : null}
              <div className="texto-tenue mt-0.5 text-xs">
                {m.esHoy ? null : `${rangoCorto(b)}${m.incluyeHoy ? " · " : ""}`}
                {m.incluyeHoy ? `Cerró en ${fmt(v(t.completo))}` : null}
              </div>
              {t.fuera.length && t.aLaPar ? (
                <div className="texto-tenue text-xs">
                  Contra {fmt(v(t.actualComparable))} sin {t.fuera.join(", ")}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <Curvas monitor={m} medida={medida} />

      <div className="-mx-4 overflow-x-auto sm:mx-0">
        <table className="datos">
          <thead>
            <tr>
              <th>Canal</th>
              <th className="num">{m.esHoy ? "Hoy" : "Periodo"}</th>
              {m.bases.map((b) => (
                <Fragment key={b.clave}>
                  <th className="num">{b.titulo}</th>
                  <th className="num">Cambio</th>
                </Fragment>
              ))}
              {m.incluyeHoy ? <th className="num">{`${m.bases[0].corto} completo`}</th> : null}
            </tr>
          </thead>
          <tbody>
            {m.canales.map((k) => (
              <tr key={k.canal}>
                <td>
                  <span className="flex items-center gap-2">
                    <span aria-hidden="true" className="inline-block size-2.5 rounded-sm" style={{ background: k.color }} />
                    {k.nombre}
                  </span>
                </td>
                <td className="num cifra font-medium">
                  {fmt(v(k.actual))}
                  <Otra texto={otra(k.actual)} />
                </td>
                {k.bases.map((b, i) => (
                  <Fragment key={i}>
                    <td className="num cifra">
                      {b.aLaPar ? fmt(v(b.aLaPar)) : "—"}
                      <Otra texto={otra(b.aLaPar)} />
                    </td>
                    <td className="num">
                      <Cambio valor={b.aLaPar ? cambio(v(k.actual), v(b.aLaPar)) : null} />
                    </td>
                  </Fragment>
                ))}
                {m.incluyeHoy ? (
                  <td className="num cifra texto-2">
                    {fmt(v(k.bases[0].completo))}
                    <Otra texto={otra(k.bases[0].completo)} />
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {fuera.length ? (
        <p className="texto-tenue -mt-2 text-xs">
          {fuera.join(", ")} sin hora registrada en el día de comparación: queda fuera de «a esta hora».
        </p>
      ) : null}
    </div>
  );
}

function Otra({ texto }: { texto: string | null }) {
  if (!texto) return null;
  return <span className="texto-tenue block text-[11px] font-normal">{texto}</span>;
}

function Cambio({ valor, grande }: { valor: number | null; grande?: boolean }) {
  if (valor == null) return <span className="texto-tenue text-xs">—</span>;
  const pct = Math.round(valor * 100);
  const color = pct > 0 ? "var(--exito-texto)" : pct < 0 ? "var(--critico-texto)" : "var(--ink-2)";
  return (
    <span className={`cifra font-medium ${grande ? "text-sm" : "text-xs"}`} style={{ color }}>
      {pct > 0 ? "▲ +" : pct < 0 ? "▼ " : ""}
      {pct.toLocaleString("es-MX")} %
    </span>
  );
}

function Curvas({ monitor, medida }: { monitor: Comparacion; medida: Medida }) {
  const [ancho, setAncho] = useState(640);
  const [activo, setActivo] = useState<number | null>(null);
  const caja = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = caja.current;
    if (!el) return;
    const medir = () => setAncho(Math.max(240, el.clientWidth));
    medir();
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const porHora = monitor.paso === "hora";
  // Las de comparación primero: el periodo se pinta encima.
  const series = [
    ...monitor.bases.map((b, k) => ({ linea: LINEAS[k + 1], nombre: b.corto, puntos: monitor.curvas.bases[k] })).reverse(),
    { linea: LINEAS[0], nombre: monitor.esHoy ? "Hoy" : "Periodo", puntos: monitor.curvas.actual },
  ];
  const pasos = Math.max(2, porHora ? 24 : Math.max(...series.map((s) => s.puntos.length)));
  const val = (c: Cifra) => valorDe(c, medida);
  const { max, ticks } = escala(series.flatMap((s) => s.puntos.map(val)));
  if (max <= 1 && series.every((s) => s.puntos.every((p) => val(p) === 0))) return null;

  const areaW = Math.max(1, ancho - MARGEN.izq - MARGEN.der);
  const areaH = ALTO - MARGEN.arriba - MARGEN.abajo;
  const x = (h: number) => MARGEN.izq + (h / (pasos - 1)) * areaW;
  const y = (v: number) => ALTO - MARGEN.abajo - (max > 0 ? (v / max) * areaH : 0);
  const fmt = (v: number) => (medida === "importe" ? pesos(v) : n(v));
  const marcas = porHora
    ? [0, 6, 12, 18, 23]
    : [...new Set([0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * (pasos - 1))))];

  // Etiquetas al final de cada línea, separadas para que no se encimen.
  const finales = series
    .filter((s) => s.puntos.length)
    .map((s) => ({ ...s, yy: y(val(s.puntos[s.puntos.length - 1])), xx: x(s.puntos.length - 1) }))
    .sort((a, b) => a.yy - b.yy);
  for (let i = 1; i < finales.length; i++) finales[i].yy = Math.max(finales[i].yy, finales[i - 1].yy + 13);

  return (
    <div ref={caja} className="relative select-none" onMouseLeave={() => setActivo(null)}>
      <svg width={ancho} height={ALTO} role="img" aria-label="Venta acumulada del periodo contra los anteriores" className="block">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={MARGEN.izq} x2={ancho - MARGEN.der} y1={y(t)} y2={y(t)} stroke="var(--grid)" strokeWidth={1} />
            <text x={MARGEN.izq - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--ink-muted)">
              {compacto(t)}
            </text>
          </g>
        ))}
        {marcas.map((h) => (
          <text key={h} x={x(h)} y={ALTO - 6} textAnchor="middle" fontSize={11} fill="var(--ink-muted)">
            {porHora ? etiquetaHora(h) : `Día ${h + 1}`}
          </text>
        ))}
        {activo != null ? <line x1={x(activo)} x2={x(activo)} y1={MARGEN.arriba} y2={ALTO - MARGEN.abajo} stroke="var(--axis)" /> : null}
        {series.map((s) =>
          s.puntos.length ? (
            <polyline
              key={s.nombre}
              points={s.puntos.map((p, h) => `${x(h)},${y(val(p))}`).join(" ")}
              fill="none"
              stroke={s.linea.color}
              strokeWidth={s.linea.ancho}
              strokeDasharray={s.linea.guiones}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ) : null,
        )}
        {finales.map((s) => (
          <g key={s.nombre}>
            <circle cx={s.xx} cy={y(val(s.puntos[s.puntos.length - 1]))} r={s.linea === LINEAS[0] ? 3.5 : 2.5} fill={s.linea.color} />
            <text x={Math.min(s.xx + 6, ancho - MARGEN.der + 6)} y={s.yy} dy="0.32em" fontSize={11} fill="var(--ink-2)">
              {s.nombre}
            </text>
          </g>
        ))}
        {Array.from({ length: pasos }, (_, h) => (
          <rect
            key={h}
            x={x(h) - areaW / (2 * (pasos - 1))}
            y={MARGEN.arriba}
            width={areaW / (pasos - 1)}
            height={areaH}
            fill="transparent"
            onMouseEnter={() => setActivo(h)}
            onClick={() => setActivo(h)}
          />
        ))}
      </svg>
      {activo != null ? (
        <div
          className="pointer-events-none absolute z-10 rounded-lg px-3 py-2 text-xs shadow-lg"
          style={{
            left: Math.min(Math.max(x(activo) - 90, 0), ancho - 180),
            top: 0,
            width: 180,
            background: "var(--marca)",
            color: "#fff",
          }}
        >
          <div style={{ color: "rgba(255,255,255,.65)" }}>
            {porHora ? `Acumulado hasta las ${etiquetaHora((activo + 1) % 24)}` : `Acumulado al día ${activo + 1}`}
          </div>
          <ul className="mt-1 flex flex-col gap-0.5">
            {[...series].reverse().map((s) => (
              <li key={s.nombre} className="flex justify-between gap-2">
                <span>{s.nombre}</span>
                <span className="cifra">{s.puntos[activo] ? fmt(val(s.puntos[activo])) : "—"}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function horaMinuto(minuto: number): string {
  const h = Math.floor(minuto / 60);
  const mm = String(minuto % 60).padStart(2, "0");
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mm} ${h < 12 ? "a. m." : "p. m."}`;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const n = (x: number) => Math.round(x).toLocaleString("es-MX");
const pesos = (x: number) => (x < 0 ? "-$" : "$") + Math.round(Math.abs(x)).toLocaleString("es-MX");
