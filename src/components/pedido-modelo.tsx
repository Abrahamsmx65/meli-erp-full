"use client";

import { Fragment, useMemo, useState } from "react";
import { Ayuda } from "@/components/ui/pagina";
import { ConFoto } from "@/components/ui/foto-modelo";

interface Renglon {
  modelo: string;
  color: string;
  /** familia de modelos que se piden juntos (GT117…GT122); los planes viejos no la traen */
  familia?: string | null;
  cajasSugeridas: number;
  paresSugeridos: number;
  paresPorCaja: number | null;
  cajasCorrida: number;
  unitallas: { talla: string; cajas: number }[];
  corridaPropuesta: Record<string, number> | null;
  faltantePorTalla: Record<string, number>;
  coberturaDias: number | null;
  tieneCorrida: boolean;
  faltante: number;
  motivo: string;
  enBodega: number;
  enFull: number;
  enTransferencia: number;
  enFba: number;
  enCamino: number;
  ventaMes: number;
  ventaMesReal: number;
  ventaMesAmazon: number;
  ventaMesRealAmazon?: number;
  /** venta observada de TikTok (sin corrección); los planes viejos no la traen */
  ventaMesTikTok?: number;
  enTikTok?: number;
}

function n(x: number): string {
  return Math.round(x).toLocaleString("es-MX");
}

/**
 * El pedido a China visto como se negocia con la fábrica: POR MODELO.
 *
 * Picas el modelo y aparece cada color con sus cajas de corrida (y la
 * corrida CALCULADA según lo que falta de cada talla, no la histórica),
 * más las cajas unitalla cuando el volumen las justifica. El Excel del
 * modelo sale de aquí, listo para mandar.
 */
export function PedidoPorModelo({ renglones }: { renglones: Renglon[] }) {
  const [abierto, setAbierto] = useState<string | null>(null);

  const modelos = useMemo(() => {
    const porModelo = new Map<
      string,
      {
        colores: Renglon[];
        cajas: number;
        pares: number;
        bodega: number;
        meli: number;
        amazon: number;
        tiktok: number;
        china: number;
        vMeli: number;
        vAmz: number;
        vReal: number;
        vAmzReal: number;
        vTt: number;
      }
    >();
    // El modelo se suma COMPLETO, con todos sus colores — también los que no
    // llevan cajas en este pedido. Antes solo se sumaban los colores con
    // cajas y el "vendido real" salía corto: el GT110 enseñaba la venta de 4
    // de sus colores y parecía que el sistema perdía ventas.
    // Una FAMILIA (GT117…GT122, modelos que la fábrica hace como un solo
    // zapato) se enseña como un solo modelo: cada número es un color más.
    for (const r of renglones) {
      const nombre = r.familia || r.modelo;
      const m =
        porModelo.get(nombre) ??
        { colores: [], cajas: 0, pares: 0, bodega: 0, meli: 0, amazon: 0, tiktok: 0, china: 0, vMeli: 0, vAmz: 0, vReal: 0, vAmzReal: 0, vTt: 0 };
      m.colores.push(r);
      m.cajas += r.cajasSugeridas;
      m.pares += r.paresSugeridos;
      m.bodega += r.enBodega;
      m.meli += r.enFull + r.enTransferencia;
      m.amazon += r.enFba;
      m.tiktok += r.enTikTok ?? 0;
      m.china += r.enCamino;
      m.vMeli += r.ventaMes;
      m.vAmz += r.ventaMesAmazon;
      m.vReal += r.ventaMesReal ?? r.ventaMes;
      m.vAmzReal += r.ventaMesRealAmazon ?? r.ventaMesAmazon;
      m.vTt += r.ventaMesTikTok ?? 0;
      porModelo.set(nombre, m);
    }
    return (
      [...porModelo.entries()]
        .map(([modelo, m]) => ({ modelo, ...m }))
        // La tabla sigue siendo el PEDIDO: un modelo sin cajas no aparece.
        .filter((m) => m.cajas > 0)
        .map((m) => ({
          ...m,
          // Los colores con más pares primero; los sin cajas abajo, de referencia.
          colores: [...m.colores].sort(
            (a, b) =>
              b.paresSugeridos - a.paresSugeridos ||
              a.modelo.localeCompare(b.modelo, "en", { numeric: true }) ||
              a.color.localeCompare(b.color),
          ),
        }))
        // De más a menos PARES por pedir (dueño, 20-oct-2026); a pares
        // iguales, más cajas primero.
        .sort((a, b) => b.pares - a.pares || b.cajas - a.cajas)
    );
  }, [renglones]);

  if (!modelos.length) return null;

  return (
    <section className="tarjeta overflow-hidden">
      <header className="border-b p-4 hairline">
        <h2 className="seccion-titulo">Pedido por modelo</h2>
        <div className="mt-2">
          <Ayuda titulo="¿Cómo se arma la corrida?">
            <p>
              La corrida propuesta se calcula con lo que falta de cada talla —venta menos stock
              completo—, no con la corrida vieja. Una talla se separa como unitalla cuando ella
              sola justifica 5+ cajas.
            </p>
          </Ayuda>
        </div>
      </header>

      <div className="max-h-[36rem] overflow-auto">
      <table className="datos">
        <thead>
          <tr>
            <th>Modelo</th>
            <th className="num">Colores</th>
            <th className="num">Bodega</th>
            <th className="num">MELI</th>
            <th className="num">Amazon</th>
            <th className="num" title="Pares libres en la bodega de TikTok (saldo del kardex menos apartados)">
              TikTok
            </th>
            <th className="num">De China</th>
            <th
              className="num"
              title="Unidades realmente vendidas en MELI en los últimos 30 días, sin corrección (todos los colores del modelo)"
            >
              Vendido MELI real
            </th>
            <th className="num" title="Demanda corregida por agotamiento y tendencia (la que usa el cálculo)">
              Vta MELI/mes
            </th>
            <th
              className="num"
              title="Unidades realmente vendidas en Amazon en los últimos 30 días, sin corrección"
            >
              Vendido AMZ real
            </th>
            <th
              className="num"
              title="Venta de Amazon corregida por agotamiento con las fotos diarias del inventario FBA (la que usa el cálculo)"
            >
              Vta AMZ/mes
            </th>
            <th
              className="num"
              title="Unidades vendidas en TikTok en los últimos 30 días. Entra tal cual al cálculo: sin corrección por agotamiento ni tendencia (decisión del dueño)"
            >
              Vta TikTok/mes
            </th>
            <th className="num">Cajas a pedir</th>
            <th className="num">Pares</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {modelos.map((m) => (
            <Fragment key={m.modelo}>
              <tr
                onClick={() => setAbierto(abierto === m.modelo ? null : m.modelo)}
                style={{ cursor: "pointer" }}
              >
                <td className="font-semibold">
                  <span aria-hidden="true" className="texto-tenue">
                    {abierto === m.modelo ? "▾ " : "▸ "}
                  </span>
                  <ConFoto modelo={m.colores[0]?.modelo ?? m.modelo}>{m.modelo}</ConFoto>
                  {m.colores.some((c) => c.familia) ? (
                    <span className="texto-tenue ml-2 text-xs font-normal">
                      familia · {[...new Set(m.colores.map((c) => c.modelo))].join(", ")}
                    </span>
                  ) : null}
                </td>
                <td className="num cifra">{m.colores.length}</td>
                <td className="num cifra">{n(m.bodega)}</td>
                <td className="num cifra">{n(m.meli)}</td>
                <td className="num cifra">{n(m.amazon)}</td>
                <td className="num cifra">{n(m.tiktok)}</td>
                <td className="texto-2 num cifra">
                  {m.china ? n(m.china) : "—"}
                </td>
                <td className="num cifra">{n(m.vReal)}</td>
                <td
                  className="num cifra"
                  style={
                    m.vReal > 0 && m.vMeli > m.vReal * 2
                      ? { color: "var(--estado-critico)" }
                      : undefined
                  }
                  title={
                    m.vReal > 0
                      ? `${(m.vMeli / m.vReal).toFixed(1)}× lo realmente vendido`
                      : undefined
                  }
                >
                  {n(m.vMeli)}
                </td>
                <td className="num cifra">{n(m.vAmzReal)}</td>
                <td
                  className="num cifra"
                  style={
                    m.vAmzReal > 0 && m.vAmz > m.vAmzReal * 2
                      ? { color: "var(--estado-critico)" }
                      : undefined
                  }
                  title={
                    m.vAmzReal > 0
                      ? `${(m.vAmz / m.vAmzReal).toFixed(1)}× lo realmente vendido`
                      : undefined
                  }
                >
                  {n(m.vAmz)}
                </td>
                <td className="num cifra">{n(m.vTt)}</td>
                <td className="num cifra font-semibold">{n(m.cajas)}</td>
                <td className="num cifra">{n(m.pares)}</td>
                <td className="text-right">
                  <a
                    href={`/api/pedidos/excel?modelo=${encodeURIComponent(m.modelo)}`}
                    onClick={(e) => e.stopPropagation()}
                    className="boton boton-borde boton-chico"
                  >
                    Excel del pedido
                  </a>
                </td>
              </tr>

              {abierto === m.modelo
                ? m.colores.map((c) => <DetalleColor key={`${c.modelo}|${c.color}`} r={c} />)
                : null}
            </Fragment>
          ))}
        </tbody>
      </table>
      </div>
    </section>
  );
}

function DetalleColor({ r }: { r: Renglon }) {
  const tallas = Object.keys({ ...(r.corridaPropuesta ?? {}), ...r.faltantePorTalla }).sort(
    (a, b) => Number(a) - Number(b),
  );

  return (
    <tr style={{ background: "var(--surface-2)" }}>
      <td colSpan={15} className="p-4">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-semibold">
              <ConFoto modelo={r.modelo} color={r.color} tamano={24}>
                {r.familia ? `${r.modelo} ${r.color || "(sin color)"}` : r.color || "(sin color)"}
              </ConFoto>
            </span>
            <span className="cifra text-sm">
              {n(r.cajasSugeridas)} cajas · {n(r.paresSugeridos)} pares
            </span>
            <span className="texto-2 text-xs">
              bodega {n(r.enBodega)} · MELI {n(r.enFull + r.enTransferencia)} · Amazon{" "}
              {n(r.enFba)} · TikTok {n(r.enTikTok ?? 0)} · de China {n(r.enCamino)} · vendió{" "}
              {n(r.ventaMesReal ?? r.ventaMes)} MELI + {n(r.ventaMesRealAmazon ?? r.ventaMesAmazon)} AMZ
              + {n(r.ventaMesTikTok ?? 0)} TikTok real / usa {n(r.ventaMes)} + {n(r.ventaMesAmazon)} +{" "}
              {n(r.ventaMesTikTok ?? 0)} al mes
            </span>
            {r.unitallas.length ? (
              <span className="text-sm" style={{ color: "var(--acento)" }}>
                {r.cajasCorrida > 0 ? `${n(r.cajasCorrida)} de corrida + ` : ""}
                {r.unitallas.map((u) => `${n(u.cajas)} unitalla T${u.talla}`).join(" + ")}
              </span>
            ) : null}
          </div>

          {r.corridaPropuesta && r.cajasCorrida > 0 ? (
            <div className="overflow-x-auto">
              <table className="datos" style={{ width: "auto" }}>
                <thead>
                  <tr>
                    <th>Corrida propuesta</th>
                    {tallas
                      .filter((t) => (r.corridaPropuesta?.[t] ?? 0) > 0)
                      .map((t) => (
                        <th key={t} className="num">
                          {t}
                        </th>
                      ))}
                    <th className="num">Total</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="texto-2">pares por caja</td>
                    {tallas
                      .filter((t) => (r.corridaPropuesta?.[t] ?? 0) > 0)
                      .map((t) => (
                        <td key={t} className="num cifra">
                          {r.corridaPropuesta?.[t]}
                        </td>
                      ))}
                    <td className="num cifra font-medium">{r.paresPorCaja ?? "—"}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}

          <p className="texto-2 text-sm">
            {r.motivo}
          </p>
        </div>
      </td>
    </tr>
  );
}
