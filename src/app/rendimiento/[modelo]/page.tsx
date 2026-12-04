import Link from "next/link";
import { clienteServidor } from "@/lib/supabase/server";
import { cuentaActiva, type DB } from "@/lib/datos/repos";
import { NOMBRE_CANAL, type Canal } from "@/lib/servicios/consolidado";
import { leerRendimiento } from "@/lib/servicios/rendimiento-cargar";
import { CANALES_RENDIMIENTO, type CifrasCanal, type EstadoTalla, type VentaPorCanal } from "@/lib/servicios/rendimiento";
import { Ficha } from "@/components/tiles";
import { Aviso, Cifras, Encabezado, Pagina, Seccion, SinCuenta, Tabla } from "@/components/ui/pagina";
import { ConFoto, FotoModelo } from "@/components/ui/foto-modelo";

export const dynamic = "force-dynamic";

const n = (x: number) => Math.round(x).toLocaleString("es-MX");
const pesos = (x: number | null | undefined) => (x == null ? "—" : (x < 0 ? "-$" : "$") + Math.round(Math.abs(x)).toLocaleString("es-MX"));
const pesos2 = (x: number | null | undefined) =>
  x == null ? "—" : (x < 0 ? "-$" : "$") + Math.abs(x).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (x: number | null | undefined, d = 1) => (x == null ? "—" : `${(x * 100).toFixed(d)}%`);
const fecha = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const colorGanancia = (g: number | null | undefined) => (g == null ? undefined : g < 0 ? "var(--critico-texto)" : "var(--exito-texto)");

const ESTADO_TALLA: Record<EstadoTalla, { texto: string; clase: string } | null> = {
  falta_seguido: { texto: "Falta seguido", clase: "aviso-critico" },
  agotada: { texto: "Agotada hoy", clase: "aviso-alerta" },
  ok: null,
  sin_venta: { texto: "Sin venta", clase: "aviso-info" },
};

function Barra({ parte, color = "var(--acento)" }: { parte: number; color?: string }) {
  return (
    <div aria-hidden="true" style={{ height: 8, borderRadius: 4, background: "var(--borde)", minWidth: 90 }}>
      <div style={{ height: 8, borderRadius: 4, width: `${Math.max(0, Math.min(100, Math.round(parte * 100)))}%`, background: color }} />
    </div>
  );
}

function PorCanal({ v }: { v: VentaPorCanal }) {
  const partes = [v.meli ? `MELI ${n(v.meli)}` : null, v.amazon ? `Amazon ${n(v.amazon)}` : null, v.tiktok ? `TikTok ${n(v.tiktok)}` : null].filter(Boolean);
  return <span className="texto-tenue text-[11px] whitespace-nowrap">{partes.join(" · ") || "—"}</span>;
}

/** Todo lo de UN modelo: dinero por marketplace, inversión, colores, tallas y lo que falta. */
export default async function RendimientoDeModelo({ params }: { params: Promise<{ modelo: string }> }) {
  const { modelo: crudo } = await params;
  const pedido = decodeURIComponent(crudo).trim().toUpperCase();

  const supabase = await clienteServidor();
  const cuenta = await cuentaActiva(supabase);
  if (!cuenta) return <SinCuenta titulo="Rendimiento" />;

  const guardado = await leerRendimiento(supabase as DB, cuenta.id);
  const r = guardado?.datos;
  const m = r?.modelos.find((x) => x.modelo === pedido);
  const volver = (
    <Link href="/rendimiento" className="boton boton-borde boton-chico">
      ← Todos los modelos
    </Link>
  );
  if (!r || !m) {
    return (
      <Pagina>
        <Encabezado ceja="Rendimiento" titulo={pedido} acciones={volver} />
        <Aviso tono="info">Este modelo no tuvo ventas, publicidad ni existencias en los últimos 30 días.</Aviso>
      </Pagina>
    );
  }

  const t = m.total;
  const canales = CANALES_RENDIMIENTO.filter((c) => m.canales[c]).map((c) => [c, m.canales[c] as CifrasCanal] as [Canal, CifrasCanal]);
  const maxColor = Math.max(1, ...m.colores.map((c) => c.ventas.total));
  const maxTalla = Math.max(1, ...m.tallas.map((x) => x.ventas.total));
  const mejorTalla = m.tallas.reduce<string | null>((a, x) => (x.ventas.total > (m.tallas.find((y) => y.talla === a)?.ventas.total ?? 0) ? x.talla : a), null);
  const lugares: { clave: "enBodega" | "enCamino" | "enFull" | "enFba" | "enTikTok"; nombre: string }[] = [
    { clave: "enBodega", nombre: "Bodega" },
    { clave: "enCamino", nombre: "En barco" },
    { clave: "enFull", nombre: "Full (MELI)" },
    { clave: "enFba", nombre: "FBA (Amazon)" },
    { clave: "enTikTok", nombre: "Bodega TikTok" },
  ];
  const hermanos = r.modelos.filter((x) => x.categoria === m.categoria);
  const lugar = hermanos.findIndex((x) => x.modelo === m.modelo) + 1;

  return (
    <Pagina>
      <Encabezado
        ceja="Rendimiento"
        titulo={
          <span className="inline-flex items-center gap-3">
            <FotoModelo modelo={m.modelo} tamano={48} />
            {m.modelo}
          </span>
        }
        descripcion={`${m.categoria} · del ${fecha(r.desde)} al ${fecha(r.hasta)}`}
        frescura={guardado!.generadoEn}
        acciones={volver}
      />

      <p className="texto-2 text-sm">
        {m.categoria} · #{lugar} de {hermanos.length} en ganancia de su categoría · del {fecha(r.desde)} al {fecha(r.hasta)}
        {m.costoUnitario != null ? ` · costo ${pesos2(m.costoUnitario)}` : " · sin costo capturado"}
      </p>

      <Cifras columnas={6}>
        <Ficha
          titulo="Ganancia 30 días"
          valor={t.ganancia == null ? "—" : pesos(t.ganancia)}
          nota={t.ganancia == null ? "Sin costo capturado" : `${pesos2(m.gananciaPorUnidad)} por unidad · ${pct(m.margen)} de la venta`}
          tono={t.ganancia == null ? "alerta" : t.ganancia < 0 ? "critico" : "bien"}
        />
        <Ficha titulo="Vendidos" valor={n(t.unidades)} nota={`${pesos(t.importe)} · ${m.ventaDiaria.toLocaleString("es-MX")} al día`} />
        <Ficha
          titulo="Publicidad"
          valor={pesos(t.ads)}
          nota={t.ads ? `${pct(m.tacos)} de la venta · ${t.unidades ? pesos2(t.ads / t.unidades) : "—"} por unidad` : "Sin gasto"}
          tono={m.tacos != null && m.tacos > 0.1 ? "alerta" : "neutro"}
        />
        <Ficha
          titulo="Invertido hoy"
          valor={m.inversion ? pesos(m.inversion.total) : "—"}
          nota={`${n(m.pares.total)} pares${m.enFabrica ? ` · ${n(m.enFabrica)} más en la fábrica` : ""}`}
        />
        <Ficha
          titulo="Alcanza"
          valor={m.alcanza == null ? "—" : `${n(m.alcanza)} días`}
          nota="Lo que hay hoy, al ritmo de 30 días"
          tono={m.alcanza != null && m.alcanza < 30 ? "alerta" : "neutro"}
        />
        <Ficha titulo="Retorno" valor={pct(m.retorno)} nota="Ganancia del periodo ÷ lo invertido hoy" />
      </Cifras>

      {m.senales.length ? (
        <Seccion titulo="Qué salta a la vista">
          <ul className="flex flex-col gap-1.5">
            {m.senales.map((s, i) => (
              <li key={i} className="flex items-start gap-2 text-sm">
                <span className={`chip aviso-${s.tono} text-[11px]`}>{s.tono === "critico" ? "Urge" : s.tono === "alerta" ? "Ojo" : s.tono === "bien" ? "Bien" : "Dato"}</span>
                <span>{s.texto}</span>
              </li>
            ))}
          </ul>
        </Seccion>
      ) : null}

      <Seccion titulo="Por marketplace" sinRelleno>
        <Tabla vacia={!canales.length} textoVacio="Sin ventas en el periodo.">
          <table className="datos">
            <thead>
              <tr>
                <th>Marketplace</th>
                <th className="num">Vendidos</th>
                <th className="num">Venta</th>
                <th className="num">Pagó la plataforma</th>
                <th className="num">Producto</th>
                <th className="num">Publicidad</th>
                <th className="num" title="Su parte de los gastos generales de la plataforma">Gastos</th>
                <th className="num">Ganancia</th>
                <th className="num">Por unidad</th>
                <th className="num">Margen</th>
                <th className="num" title="Publicidad ÷ venta">TACOS</th>
              </tr>
            </thead>
            <tbody>
              {canales.map(([canal, c]) => (
                <tr key={canal}>
                  <td>{NOMBRE_CANAL[canal]}</td>
                  <td className="num cifra">{n(c.unidades)}</td>
                  <td className="num cifra">{pesos(c.importe)}</td>
                  <td className="num cifra">{pesos(c.neto)}</td>
                  <td className="num cifra">{c.costo == null ? "sin costo" : pesos(-c.costo)}</td>
                  <td className="num cifra">{pesos(-c.ads)}</td>
                  <td className="num cifra">{pesos(-c.cargoGeneral)}</td>
                  <td className="num cifra" style={{ color: colorGanancia(c.ganancia), fontWeight: 600 }}>
                    {pesos(c.ganancia)}
                  </td>
                  <td className="num cifra">{c.ganancia != null && c.unidades ? pesos2(c.ganancia / c.unidades) : "—"}</td>
                  <td className="num cifra">{c.ganancia != null && c.importe ? pct(c.ganancia / c.importe) : "—"}</td>
                  <td className="num cifra" style={c.importe && c.ads / c.importe > 0.1 ? { color: "var(--critico-texto)" } : undefined}>
                    {c.importe && c.ads ? pct(c.ads / c.importe) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
            {canales.length > 1 ? (
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="num cifra">{n(t.unidades)}</td>
                  <td className="num cifra">{pesos(t.importe)}</td>
                  <td className="num cifra">{pesos(t.neto)}</td>
                  <td className="num cifra">{t.costo == null ? "—" : pesos(-t.costo)}</td>
                  <td className="num cifra">{pesos(-t.ads)}</td>
                  <td className="num cifra">{pesos(-t.cargoGeneral)}</td>
                  <td className="num cifra" style={{ color: colorGanancia(t.ganancia) }}>
                    {pesos(t.ganancia)}
                  </td>
                  <td className="num cifra">{pesos2(m.gananciaPorUnidad)}</td>
                  <td className="num cifra">{pct(m.margen)}</td>
                  <td className="num cifra">{t.ads ? pct(m.tacos) : "—"}</td>
                </tr>
              </tfoot>
            ) : null}
          </table>
        </Tabla>
      </Seccion>

      {m.pares.total > 0 || m.enFabrica > 0 ? (
        <Seccion titulo="Dónde está el dinero" sinRelleno>
          <Tabla>
            <table className="datos">
              <thead>
                <tr>
                  <th>Lugar</th>
                  <th className="num">Pares</th>
                  <th className="num">A costo</th>
                  <th style={{ width: "35%" }} aria-label="Parte" />
                </tr>
              </thead>
              <tbody>
                {lugares
                  .filter((l) => m.pares[l.clave] > 0)
                  .map((l) => (
                    <tr key={l.clave}>
                      <td>{l.nombre}</td>
                      <td className="num cifra">{n(m.pares[l.clave])}</td>
                      <td className="num cifra">{m.inversion ? pesos(m.inversion[l.clave]) : "sin costo"}</td>
                      <td>
                        <Barra parte={m.pares.total ? m.pares[l.clave] / m.pares.total : 0} />
                      </td>
                    </tr>
                  ))}
                {m.enFabrica > 0 ? (
                  <tr>
                    <td className="texto-tenue">En la fábrica (sin pagar, no cuenta)</td>
                    <td className="num cifra texto-tenue">{n(m.enFabrica)}</td>
                    <td className="num texto-tenue">—</td>
                    <td />
                  </tr>
                ) : null}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="num cifra">{n(m.pares.total)}</td>
                  <td className="num cifra">{m.inversion ? pesos(m.inversion.total) : "—"}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </Tabla>
        </Seccion>
      ) : null}

      {m.colores.length ? (
        <Seccion titulo="Colores" descripcion="Del más vendido al menos" sinRelleno>
          <Tabla>
            <table className="datos">
              <thead>
                <tr>
                  <th>Color</th>
                  <th className="num">Vendidos</th>
                  <th className="num">Parte</th>
                  <th style={{ width: "25%" }} aria-label="Venta" />
                  <th>Por marketplace</th>
                  <th className="num">Pares hoy</th>
                  <th className="num">Alcanza</th>
                </tr>
              </thead>
              <tbody>
                {m.colores.map((c) => (
                  <tr key={c.color}>
                    <td>
                      <ConFoto modelo={m.modelo} color={c.color}>
                        {c.color}
                      </ConFoto>
                    </td>
                    <td className="num cifra">{n(c.ventas.total)}</td>
                    <td className="num cifra">{c.ventas.total ? pct(c.parte, 0) : "—"}</td>
                    <td>
                      <Barra parte={c.ventas.total / maxColor} />
                    </td>
                    <td>
                      <PorCanal v={c.ventas} />
                    </td>
                    <td className="num cifra">{n(c.stock)}</td>
                    <td
                      className="num cifra"
                      style={c.alcanza != null && c.alcanza < 30 ? { color: "var(--critico-texto)", fontWeight: 600 } : undefined}
                    >
                      {c.alcanza == null ? (c.stock ? "sin venta" : "—") : `${n(c.alcanza)} d`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Tabla>
        </Seccion>
      ) : null}

      {m.tallas.length ? (
        <Seccion
          titulo="Tallas"
          descripcion={r.diasPlan ? `«Sin stock» = parte de los últimos ${r.diasPlan} días sin stock en Full` : undefined}
          sinRelleno
        >
          <Tabla>
            <table className="datos">
              <thead>
                <tr>
                  <th>Talla</th>
                  <th className="num">Vendidos</th>
                  <th className="num">Parte</th>
                  <th style={{ width: "22%" }} aria-label="Venta" />
                  <th>Por marketplace</th>
                  <th className="num" title="Full + FBA + bodega de TikTok">Listos para vender</th>
                  <th className="num" title="Bodega + barco">Por mandar</th>
                  <th className="num" title="Días sin stock en Full">Sin stock</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {m.tallas.map((x) => {
                  const e = ESTADO_TALLA[x.estado];
                  return (
                    <tr key={x.talla}>
                      <td style={{ fontWeight: 600 }}>
                        {x.talla}
                        {x.talla === mejorTalla && x.ventas.total > 0 ? <span className="chip aviso-bien ml-2 text-[11px]">La que más vende</span> : null}
                      </td>
                      <td className="num cifra">{n(x.ventas.total)}</td>
                      <td className="num cifra">{x.ventas.total ? pct(x.parte, 0) : "—"}</td>
                      <td>
                        <Barra parte={x.ventas.total / maxTalla} color={x.estado === "falta_seguido" ? "var(--estado-critico)" : undefined} />
                      </td>
                      <td>
                        <PorCanal v={x.ventas} />
                      </td>
                      <td className="num cifra" style={x.enVenta <= 0 && x.ventas.total > 0 ? { color: "var(--critico-texto)", fontWeight: 600 } : undefined}>
                        {n(x.enVenta)}
                      </td>
                      <td className="num cifra">{n(x.enReserva)}</td>
                      <td className="num cifra" style={x.sinStock != null && x.sinStock >= 0.35 ? { color: "var(--critico-texto)", fontWeight: 600 } : undefined}>
                        {x.sinStock == null ? "—" : pct(x.sinStock, 0)}
                      </td>
                      <td>{e ? <span className={`chip ${e.clase} text-[11px]`}>{e.texto}</span> : <span className="texto-tenue">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Tabla>
        </Seccion>
      ) : null}

      {m.faltantes.length ? (
        <Seccion titulo="Lo que falta en Full" descripcion={`${m.faltantes.length} variantes agotadas o que faltan seguido`} sinRelleno>
          <Tabla alta>
            <table className="datos">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Color</th>
                  <th>Talla</th>
                  <th className="num">Días sin stock</th>
                  <th className="num">En Full hoy</th>
                  <th className="num" title="Bodega + barco de ese SKU">Hay para mandar</th>
                  <th className="num">Vende al día</th>
                  <th>Qué hacer</th>
                </tr>
              </thead>
              <tbody>
                {m.faltantes.map((f) => (
                  <tr key={f.sku}>
                    <td>{f.sku}</td>
                    <td>{f.color ?? "—"}</td>
                    <td>{f.talla ?? "—"}</td>
                    <td className="num cifra">{n(f.diasSinStock)}</td>
                    <td className="num cifra">{n(f.enFull)}</td>
                    <td className="num cifra">{n(f.enReserva)}</td>
                    <td className="num cifra">{f.demandaDiaria.toLocaleString("es-MX")}</td>
                    <td>
                      {f.enFull > 0 ? (
                        <span className="chip aviso-info text-[11px]">Ya tiene, faltó antes</span>
                      ) : f.enReserva > 0 ? (
                        <span className="chip aviso-alerta text-[11px]">Mandar a Full</span>
                      ) : (
                        <span className="chip aviso-critico text-[11px]">Pedir a China</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Tabla>
        </Seccion>
      ) : null}
    </Pagina>
  );
}
