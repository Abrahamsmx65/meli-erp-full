import { clienteServidor } from "@/lib/supabase/server";
import { cuentaActiva } from "@/lib/datos/repos";
import { cuentaAmazon } from "@/lib/servicios/amazon";
import { servirPublicidadAmazon } from "@/lib/servicios/publicidad-amazon";
import { diasDeRango, fechaMx, normalizarRango } from "@/lib/servicios/ventas-monitor";
import { Ficha } from "@/components/tiles";
import { FiltroFechas } from "@/components/filtro-fechas";
import { Aviso, Cifras, Encabezado, Pagina, Seccion, SinCuenta, Tabla } from "@/components/ui/pagina";
import { ConFoto } from "@/components/ui/foto-modelo";

export const dynamic = "force-dynamic";

function n(x: number): string {
  return Math.round(x).toLocaleString("es-MX");
}

function pesos(x: number): string {
  return "$" + Math.round(x).toLocaleString("es-MX");
}

function pesosFinos(x: number): string {
  return (
    "$" +
    x.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

/**
 * Publicidad de Amazon por modelo: el espejo del panel de MELI. El gasto sale
 * del reporte de economía por SKU (Data Kiosk), que llega con unos días de
 * retraso; por eso el por-unidad usa las unidades de ese mismo reporte.
 */
export default async function PublicidadAmazon({
  searchParams,
}: {
  searchParams: Promise<{ desde?: string; hasta?: string }>;
}) {
  const sp = await searchParams;
  // Sin rango en la URL, los últimos 30 días, igual que el panel de MELI.
  const rango = normalizarRango(sp.desde ?? fechaMx(29), sp.hasta);
  const dias = diasDeRango(rango);

  const supabase = await clienteServidor();
  const cuenta = await cuentaAmazon(supabase);
  if (!cuenta) return <SinCuenta titulo="Publicidad Amazon" servicio="amazon" />;

  const cuentaMeli = await cuentaActiva(supabase);
  const servida = await servirPublicidadAmazon(supabase, cuenta.id, cuentaMeli?.id ?? null, rango);
  const p = servida.datos;
  const t = p.totales;

  return (
    <Pagina>
      <Encabezado
        ceja="Amazon"
        titulo="Publicidad Amazon"
        descripcion={`Gasto de ads por modelo en Amazon ${cuenta.pais}: total, por unidad y % de la venta.`}
        frescura={servida.generadoEn}
        ayuda={
          <>
            <p>
              Qué se vendió y cuánto costó la publicidad —total, por unidad y como % de la
              venta— en el periodo. La ganancia vive en Ventas Amazon.
            </p>
            <p>
              El gasto sale del reporte de economía por SKU (Data Kiosk), que llega con unos
              días de retraso. Venta y unidades son TODAS las ventas del periodo; el gasto por
              unidad y el % se calculan sobre esas mismas unidades y venta, para que siempre
              cuadren con lo que ves.
            </p>
          </>
        }
      />

      <FiltroFechas
        base="/amazon/publicidad"
        desde={rango.desde}
        hasta={rango.hasta}
        hoy={fechaMx(0)}
      />

      {p.aviso ? (
        <Aviso tono="alerta" titulo="Sin datos de publicidad en el rango">
          {p.aviso}
        </Aviso>
      ) : null}

      {/* Decisión del dueño: esta pantalla NO enseña ganancia (esa vive en
          Ventas Amazon con la definición del corte). Solo lo de ads: unidades,
          venta, gasto, gasto por unidad y % sobre LA MISMA venta mostrada. */}
      <Cifras columnas={5}>
        <Ficha
          titulo="Unidades vendidas"
          valor={n(t.unidades)}
          nota={`Periodo de ${dias} días`}
        />
        <Ficha titulo="Venta del periodo" valor={pesos(t.importe)} nota="Todas las ventas del rango" />
        <Ficha
          titulo="Gasto en publicidad"
          valor={p.aviso ? "—" : pesos(t.gastoAds)}
          nota={p.aviso ? "Sin datos del rango" : "Reporte de economía por SKU"}
          tono={p.aviso ? "neutro" : "alerta"}
        />
        <Ficha
          titulo="Gasto por unidad"
          valor={!p.aviso && t.unidades > 0 ? pesosFinos(t.gastoAds / t.unidades) : "—"}
          nota="Gasto ÷ unidades vendidas del periodo"
        />
        <Ficha
          titulo="% de la venta"
          valor={!p.aviso && t.importe > 0 ? pct(t.gastoAds / t.importe) : "—"}
          nota="Gasto ÷ la misma venta de arriba"
        />
      </Cifras>

      {p.economiaHasta && p.economiaHasta < rango.hasta ? (
        <p className="texto-tenue text-xs">
          La economía por SKU tiene datos hasta el {p.economiaHasta}.
        </p>
      ) : null}

      <Seccion titulo="Por modelo" sinRelleno>
        <Tabla alta>
          <table className="datos">
            <thead>
              <tr>
                <th>Modelo</th>
                <th className="num">Unidades</th>
                <th className="num">Venta</th>
                <th className="num">Gasto ads</th>
                <th className="num">Gasto por unidad</th>
                <th className="num">% de la venta</th>
              </tr>
            </thead>
            <tbody>
              {p.filas.map((f) => {
                const gasto = f.gastoAds ?? 0;
                return (
                  <tr key={f.modelo}>
                    <td className="font-medium">
                      <ConFoto modelo={f.modelo}>{f.modelo}</ConFoto>
                    </td>
                    <td className="num cifra font-semibold">{n(f.unidades)}</td>
                    <td className="num cifra">{pesos(f.importe)}</td>
                    <td className="num cifra">{gasto > 0 ? pesos(gasto) : "—"}</td>
                    <td className="num cifra font-semibold">
                      {gasto > 0 && f.unidades > 0 ? pesosFinos(gasto / f.unidades) : "—"}
                    </td>
                    <td
                      className="num cifra texto-2"
                      style={gasto > 0 && f.importe > 0 && gasto / f.importe > 0.3 ? { color: "var(--estado-critico)" } : undefined}
                    >
                      {gasto > 0 && f.importe > 0 ? pct(gasto / f.importe) : "—"}
                    </td>
                  </tr>
                );
              })}
              {p.filas.length === 0 ? (
                <tr>
                  <td colSpan={6} className="texto-2 p-4 text-sm">
                    Sin ventas ni publicidad en el periodo.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Tabla>
      </Seccion>
    </Pagina>
  );
}
