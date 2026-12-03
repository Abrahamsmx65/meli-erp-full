import type { LiveGuardado } from "@/lib/servicios/tiktok-lives";
import { NOMBRE_CUENTA, ventaEnPesos } from "@/lib/tiktok/lives";
import { Seccion } from "@/components/ui/pagina";
import { ConFoto } from "@/components/ui/foto-modelo";

function n(x: number): string {
  return Math.round(x).toLocaleString("es-MX");
}

function pesos(x: number): string {
  return "$" + Math.round(x).toLocaleString("es-MX");
}

function pct(x: number | null): string {
  if (x == null) return "—";
  const v = x * 100;
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10}%`;
}

function fechaHora(iso: string | null, conFecha = true): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("es-MX", {
    ...(conFecha ? { day: "2-digit", month: "short" } : {}),
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Mexico_City",
  });
}

function duracion(min: number | null): string {
  if (min == null) return "—";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function segundos(s: number): string {
  if (!s) return "—";
  if (s < 60) return `${Math.round(s)} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

/** Un monto en la moneda en que TikTok lo dio: en pesos sin marca, en otra moneda con su código. */
function dinero(x: number, moneda: string): string {
  return moneda === "MXN" ? pesos(x) : `${moneda} ${x.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * La lista de los LIVE propios del rango, cada uno con lo que TikTok dice
 * (venta atribuida, pedidos, espectadores, pico). Al abrir un renglón: los
 * productos vendidos en ese live según TikTok, el tráfico y la interacción.
 * SOLO lo que TikTok atribuye al live: los pedidos de la tienda que entraron
 * en su ventana se siguen guardando, pero no se enseñan (dueño, 29-nov-2026:
 * «quiero que sea lo que se atribuye directamente al live, no los demás
 * pedidos»; «bórralo de la gráfica, todo lo que tiene que ver con eso»).
 */
export function LivesTikTok({ lives }: { lives: LiveGuardado[] }) {
  return (
    <Seccion titulo="Cada LIVE" descripcion="Del más reciente al más viejo, con lo que TikTok le atribuye a cada uno. Abre un renglón para ver los productos y el tráfico." sinRelleno>
      <div className="tabla-caja">
        <table className="datos">
          <thead>
            <tr>
              <th>LIVE</th>
              <th className="num">Duración</th>
              <th className="num">Espectadores</th>
              <th className="num">Pico</th>
              <th className="num">Seguidores</th>
              <th className="num">Venta TikTok</th>
              <th className="num">Pedidos TikTok</th>
              <th className="num">Piezas</th>
            </tr>
          </thead>
          <tbody>
            {lives.map((l) => {
              const s = l.sesion;
              const venta = ventaEnPesos(s, l.productos);
              const mon = s.ventas.moneda;
              return (
                <tr key={s.liveId} className="align-top">
                  <td>
                    <details>
                      <summary className="cursor-pointer">
                        <span className="font-medium">{fechaHora(s.inicio)}</span>
                        {s.fin ? <span className="texto-2"> → {fechaHora(s.fin, false)}</span> : null}
                        <div className="text-xs texto-2">
                          {s.titulo ?? "(sin título)"}
                          {s.creador?.usuario ? ` · @${s.creador.usuario}` : ""}
                          {" · "}
                          {NOMBRE_CUENTA[s.cuentaTipo] ?? s.cuentaTipo}
                        </div>
                      </summary>
                      <DetalleLive live={l} />
                    </details>
                  </td>
                  <td className="num cifra">{duracion(s.duracionMin)}</td>
                  <td className="num cifra" title={`${n(s.trafico.vistas)} vistas`}>{n(s.trafico.espectadores)}</td>
                  <td className="num cifra" title={`${n(s.trafico.promedioConcurrentes)} en promedio al mismo tiempo`}>{n(s.trafico.pico)}</td>
                  <td className="num cifra" title={`seguidores nuevos durante el live · ${n(s.interaccion.likes)} likes · ${n(s.interaccion.comentarios)} comentarios · ${n(s.interaccion.compartidos)} compartidos`}>
                    {s.interaccion.seguidoresNuevos ? `+${n(s.interaccion.seguidoresNuevos)}` : "—"}
                  </td>
                  <td
                    className="num cifra font-medium"
                    title={
                      venta.fuente === "tiktok"
                        ? `${pesos(s.ventas.gmvDirecto)} durante el live + ${pesos(s.ventas.gmvIndirecto)} después (indirecta)`
                        : venta.fuente === "productos"
                          ? `Suma de lo vendido por producto en pesos (venta directa). TikTok dio la sesión en ${mon}: ${dinero(s.ventas.gmv, mon)} atribuidos, ${dinero(s.ventas.gmvIndirecto, mon)} indirectos`
                          : `TikTok dio la sesión en ${mon} y aún no se leen sus productos`
                    }
                  >
                    {venta.monto != null ? pesos(venta.monto) : dinero(s.ventas.gmv, mon)}
                    {venta.fuente === "productos" ? <div className="text-xs texto-2">directa · {dinero(s.ventas.gmv, mon)}</div> : null}
                  </td>
                  <td className="num cifra" title={`${n(s.ventas.clientes)} clientes · ${n(s.ventas.productosVendidos)} productos distintos`}>{n(s.ventas.pedidos)}</td>
                  <td className="num cifra">{n(s.ventas.piezas)}</td>
                </tr>
              );
            })}
            {!lives.length ? (
              <tr>
                <td className="px-4 py-6 text-center text-sm texto-2" colSpan={8}>
                  Sin LIVE propios en estas fechas.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </Seccion>
  );
}

function DetalleLive({ live }: { live: LiveGuardado }) {
  const s = live.sesion;
  const mon = s.ventas.moneda;
  return (
    <div className="mt-3 grid gap-4 text-xs lg:grid-cols-2">
      <div>
        <div className="mb-1 font-medium">Según TikTok{mon !== "MXN" ? <span className="texto-2 font-normal"> · montos en {mon}, como los entrega TikTok</span> : null}</div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          <dt className="texto-2">Venta durante el live</dt>
          <dd className="num">{dinero(s.ventas.gmvDirecto, mon)}</dd>
          <dt className="texto-2">Venta después (indirecta)</dt>
          <dd className="num">{dinero(s.ventas.gmvIndirecto, mon)}</dd>
          <dt className="texto-2">Ticket promedio</dt>
          <dd className="num">{s.ventas.ticketPromedio ? dinero(s.ventas.ticketPromedio, mon) : "—"}</dd>
          <dt className="texto-2">Pedidos pagados</dt>
          <dd className="num">{pct(s.ventas.tasaPago)}</dd>
          <dt className="texto-2">Productos agregados / vendidos</dt>
          <dd className="num">{n(s.ventas.productosAgregados)} / {n(s.ventas.productosVendidos)}</dd>
          <dt className="texto-2">Vistas / espectadores</dt>
          <dd className="num">{n(s.trafico.vistas)} / {n(s.trafico.espectadores)}</dd>
          <dt className="texto-2">Al mismo tiempo (pico / promedio)</dt>
          <dd className="num">{n(s.trafico.pico)} / {n(s.trafico.promedioConcurrentes)}</dd>
          <dt className="texto-2">Tiempo promedio viendo</dt>
          <dd className="num">{segundos(s.trafico.duracionPromedioVista)}</dd>
          <dt className="texto-2">Clics a producto</dt>
          <dd className="num">{n(s.trafico.clicsProducto)} · {pct(s.trafico.ctr)} de las vistas</dd>
          <dt className="texto-2">Venta por hora / por mil vistas</dt>
          <dd className="num">{dinero(s.trafico.gmvPorHora, mon)} / {dinero(s.trafico.gpm, mon)}</dd>
          <dt className="texto-2">Likes · comentarios · compartidos</dt>
          <dd className="num">{n(s.interaccion.likes)} · {n(s.interaccion.comentarios)} · {n(s.interaccion.compartidos)}</dd>
          <dt className="texto-2">Seguidores nuevos</dt>
          <dd className="num">{n(s.interaccion.seguidoresNuevos)}</dd>
        </dl>
      </div>
      <div>
        <div className="mb-1 font-medium">Productos vendidos en el live</div>
        {live.productos == null ? (
          <p className="texto-2">Todavía no se leen: llegan en la siguiente hora.</p>
        ) : !live.productos.length ? (
          <p className="texto-2">TikTok no atribuye ningún producto a este live.</p>
        ) : (
          <table className="datos">
            <thead>
              <tr>
                <th>Producto</th>
                <th className="num">Piezas</th>
                <th className="num">Venta</th>
                <th className="num">Pedidos</th>
                <th className="num">Clics</th>
                <th className="num">Al carrito</th>
              </tr>
            </thead>
            <tbody>
              {live.productos.map((pr) => (
                <tr key={pr.productId}>
                  <td title={pr.productId}>
                    <ConFoto modelo={pr.nombre?.match(/\b[A-Z]{2,3}\d{3,4}\b/i)?.[0]?.toUpperCase() ?? null}>{pr.nombre ?? pr.productId}</ConFoto>
                  </td>
                  <td className="num">{n(pr.piezas)}</td>
                  <td className="num">{pesos(pr.gmv)}</td>
                  <td className="num">{n(pr.pedidos || pr.pedidosSku)}</td>
                  <td className="num" title={`${n(pr.impresiones)} impresiones · ${pct(pr.ctr)}`}>{n(pr.clics)}</td>
                  <td className="num">{n(pr.alCarrito)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
