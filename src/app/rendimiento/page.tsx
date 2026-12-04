import { clienteServidor } from "@/lib/supabase/server";
import { cuentaActiva, type DB } from "@/lib/datos/repos";
import { leerRendimiento } from "@/lib/servicios/rendimiento-cargar";
import { modeloParaLista } from "@/lib/servicios/rendimiento-vista";
import { Ficha } from "@/components/tiles";
import { Aviso, Cifras, Encabezado, Pagina, Seccion, SinCuenta, Tabla } from "@/components/ui/pagina";
import { PanelRendimiento } from "@/components/panel-rendimiento";
import { RecalcularRendimiento } from "@/components/recalcular-rendimiento";

export const dynamic = "force-dynamic";

const n = (x: number) => Math.round(x).toLocaleString("es-MX");
const pesos = (x: number | null | undefined) => (x == null ? "—" : (x < 0 ? "-$" : "$") + Math.round(Math.abs(x)).toLocaleString("es-MX"));
const pct = (x: number | null | undefined) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);
const fecha = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/**
 * Panel de rendimiento (dueño, 4-dic-2026): los últimos 30 días por
 * categoría y por modelo —ganancia en cada marketplace, publicidad, dinero
 * invertido, cuánto alcanza y qué tallas faltan—. Lee un renglón masticado.
 */
export default async function Rendimiento() {
  const supabase = await clienteServidor();
  const cuenta = await cuentaActiva(supabase);
  if (!cuenta) return <SinCuenta titulo="Rendimiento" />;

  const guardado = await leerRendimiento(supabase as DB, cuenta.id);
  if (!guardado) {
    return (
      <Pagina>
        <Encabezado ceja="Negocio" titulo="Rendimiento" acciones={<RecalcularRendimiento generadoEn={null} auto />} />
        <Aviso tono="info" titulo="Se está calculando por primera vez">
          Tarda unos minutos; la pantalla se abre sola cuando termine.
        </Aviso>
      </Pagina>
    );
  }
  const r = guardado.datos;
  const t = r.total;
  const lista = r.modelos.map(modeloParaLista);

  return (
    <Pagina>
      <Encabezado
        ceja="Negocio"
        titulo="Rendimiento"
        descripcion={`Últimos ${r.dias} días (${fecha(r.desde)} al ${fecha(r.hasta)}), por categoría y por modelo.`}
        frescura={guardado.generadoEn}
        acciones={<RecalcularRendimiento generadoEn={guardado.generadoEn} />}
      />

      <p className="texto-2 text-sm">
        Del {fecha(r.desde)} al {fecha(r.hasta)} · {r.dias} días completos
      </p>

      <Cifras columnas={5}>
        <Ficha
          titulo="Ganancia"
          valor={pesos(t.ganancia)}
          nota={`${pct(t.margen)} de la venta · antes de gastos del negocio`}
          tono={t.ganancia < 0 ? "critico" : "bien"}
        />
        <Ficha titulo="Venta" valor={pesos(t.importe)} nota={`${n(t.unidades)} unidades`} />
        <Ficha
          titulo="Publicidad"
          valor={pesos(t.ads)}
          nota={`${pct(t.tacos)} de la venta`}
          tono={t.tacos != null && t.tacos > 0.1 ? "alerta" : "neutro"}
        />
        <Ficha titulo="Invertido hoy" valor={pesos(t.inversion)} nota={`${n(t.pares)} pares y piezas a costo`} />
        <Ficha titulo="Retorno" valor={pct(t.retorno)} nota="Ganancia del periodo ÷ lo invertido hoy" />
      </Cifras>

      {r.avisos.length ? (
        <Aviso tono="alerta" titulo="Faltó leer algo">
          <ul className="list-disc pl-5">
            {r.avisos.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </Aviso>
      ) : null}

      <Seccion titulo="Por marketplace" sinRelleno>
        <Tabla>
          <table className="datos">
            <thead>
              <tr>
                <th>Marketplace</th>
                <th className="num">Vendidos</th>
                <th className="num">Venta</th>
                <th className="num">Publicidad</th>
                <th className="num">Ganancia</th>
                <th className="num">Por unidad</th>
              </tr>
            </thead>
            <tbody>
              {r.canales.map((c) => (
                <tr key={c.canal}>
                  <td>{c.nombre}</td>
                  <td className="num cifra">{n(c.unidades)}</td>
                  <td className="num cifra">{pesos(c.importe)}</td>
                  <td className="num cifra">{pesos(c.ads)}</td>
                  <td
                    className="num cifra"
                    style={{ fontWeight: 600, color: c.ganancia == null ? undefined : c.ganancia < 0 ? "var(--critico-texto)" : "var(--exito-texto)" }}
                  >
                    {c.ganancia == null ? "sin leer" : pesos(c.ganancia)}
                  </td>
                  <td className="num cifra">{c.ganancia != null && c.unidades ? pesos(c.ganancia / c.unidades) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Tabla>
      </Seccion>

      <PanelRendimiento categorias={r.categorias} modelos={lista} />
    </Pagina>
  );
}
