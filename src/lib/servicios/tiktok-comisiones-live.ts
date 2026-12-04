/**
 * Comisión de hosts de los LIVE propios: los pedidos del rango que cubren los
 * tramos elegidos (RPC `tiktok_ventas_pedidos`, el mismo de Mis LIVE, con el
 * `room_id` de cada renglón = el LIVE del que salió), sin lo de los
 * vendedores externos y con las devoluciones de esos pedidos, para que el
 * motor puro (`tiktok/comisiones-live.ts`) saque el GMV de cada tramo.
 *
 * También entrega los LIVE propios registrados por TikTok en un rango como
 * tramos sugeridos, para no teclear los horarios a mano.
 */
import { porTandas, traerTodo } from "../datos/repos";
import { skusExternos } from "./tiktok-externos";
import { sinVentasExternas } from "../tiktok/externos";
import { CUENTAS_PROPIAS, ventaEnPesos, type LiveSesion, type OrdenDeLive, type ProductoDeLive } from "../tiktok/lives";
import { deDesglose, type RenglonParaVentas } from "../tiktok/ventas";
import {
  calcularComision,
  rangoDeTramos,
  tramosDeLives,
  type AtribuidoTikTok,
  type DevolucionDePedido,
  type ResultadoComision,
  type Tramo,
} from "../tiktok/comisiones-live";

type DB = any;

const TANDA_IDS = 300;

function diaCorrido(fecha: string, dias: number): string {
  return new Date(Date.parse(`${fecha}T00:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10);
}

/** Los LIVE propios que EMPEZARON en el rango (días de México), como tramos. */
export async function tramosDeLivesPropios(db: DB, accountId: string, rango: { desde: string; hasta: string }): Promise<Tramo[]> {
  const desdeUtc = `${rango.desde}T06:00:00Z`;
  const hastaUtc = `${diaCorrido(rango.hasta, 1)}T06:00:00Z`;
  const { data, error } = await db
    .from("tiktok_lives")
    .select("live_id, titulo, inicio, fin")
    .eq("account_id", accountId)
    .in("cuenta_tipo", [...CUENTAS_PROPIAS])
    .gte("inicio", desdeUtc)
    .lt("inicio", hastaUtc)
    .order("inicio", { ascending: true });
  if (error) throw new Error(`tiktok_lives: ${error.message}`);
  return tramosDeLives(
    ((data ?? []) as any[]).map((l) => ({
      liveId: String(l.live_id),
      titulo: l.titulo ?? null,
      inicio: l.inicio ?? null,
      fin: l.fin ?? null,
    })),
  );
}

/** Lo que TikTok atribuye a cada live de los tramos (pedidos y venta en pesos, como Mis LIVE). */
async function atribuidoPorLive(db: DB, accountId: string, liveIds: string[]): Promise<Map<string, AtribuidoTikTok>> {
  const salida = new Map<string, AtribuidoTikTok>();
  if (!liveIds.length) return salida;
  const filas = await porTandas<any>(liveIds, TANDA_IDS, async (tanda) =>
    traerTodo<any>(db, "tiktok_lives", "live_id, cuenta_tipo, inicio, fin, datos, productos", (q) =>
      q.eq("account_id", accountId).in("live_id", tanda).order("live_id", { ascending: true }),
    ),
  );
  for (const f of filas) {
    const sesion = { ...(f.datos as LiveSesion), liveId: String(f.live_id), cuentaTipo: f.cuenta_tipo, inicio: f.inicio, fin: f.fin };
    const productos = Array.isArray(f.productos) ? (f.productos as ProductoDeLive[]) : null;
    const venta = ventaEnPesos(sesion, productos);
    salida.set(String(f.live_id), { pedidos: Number(sesion.ventas?.pedidos ?? 0) || 0, gmv: venta.monto });
  }
  return salida;
}

/** El GMV por tramo y la comisión al porcentaje dado. */
export async function calcularComisionLives(db: DB, accountId: string, tramos: Tramo[], porcentaje: number): Promise<ResultadoComision> {
  const rango = rangoDeTramos(tramos);
  if (!rango) return calcularComision([], [], tramos, [], porcentaje);
  // Un día de margen a cada lado por el cambio de día entre México y UTC.
  const desdeUtc = `${diaCorrido(rango.desde, -1)}T00:00:00Z`;
  const hastaUtc = `${diaCorrido(rango.hasta, 2)}T00:00:00Z`;
  const liveIds = [...new Set(tramos.map((t) => t.liveId).filter((x): x is string => Boolean(x)))];
  const [rpc, externos, atribuido] = await Promise.all([
    db.rpc("tiktok_ventas_pedidos", { p_account: accountId, p_desde: desdeUtc, p_hasta: hastaUtc }),
    skusExternos(db, accountId).catch(() => new Map<string, string>()),
    atribuidoPorLive(db, accountId, liveIds).catch(() => new Map<string, AtribuidoTikTok>()),
  ]);
  if (rpc.error) throw new Error(`tiktok_ventas_pedidos: ${rpc.error.message}`);
  const ordenesCrudas: OrdenDeLive[] = ((rpc.data?.ordenes ?? []) as any[]).map((o) => ({
    orderId: String(o.orderId),
    estado: o.estado ?? null,
    creadoEn: o.creadoEn ?? null,
    esMuestra: Boolean(o.esMuestra),
    netoRecibido: o.netoRecibido != null ? Number(o.netoRecibido) : null,
    pagoEsperado: o.pagoEsperado != null ? Number(o.pagoEsperado) : null,
    ...deDesglose({ ingreso: o.ingreso, anuncios: o.anuncios }, o.netoRecibido != null || o.pagoEsperado != null),
    creador: o.creador ?? null,
    afiliadoLeido: Boolean(o.afiliadoLeido),
  }));
  const renglonesCrudos: RenglonParaVentas[] = ((rpc.data?.renglones ?? []) as any[]).map((i) => ({
    orderId: String(i.orderId),
    skuInterno: i.skuInterno ?? null,
    cantidad: Number(i.cantidad ?? 0) || 0,
    precio: i.precio != null ? Number(i.precio) : null,
    estado: i.estado ?? null,
    roomId: i.roomId != null ? String(i.roomId) : null,
  }));
  const { ordenes, renglones } = sinVentasExternas(ordenesCrudas, renglonesCrudos, externos);

  const ids = [...new Set(ordenes.map((o) => o.orderId))];
  const devoluciones = await porTandas<DevolucionDePedido>(ids, TANDA_IDS, async (tanda) => {
    const filas = await traerTodo<any>(db, "tiktok_devoluciones", "order_id, estado, reembolso", (q) =>
      q.eq("account_id", accountId).in("order_id", tanda).order("id", { ascending: true }),
    );
    return filas.map((d) => ({
      orderId: String(d.order_id),
      estado: d.estado ?? null,
      reembolso: d.reembolso != null ? Number(d.reembolso) : null,
    }));
  });

  return calcularComision(ordenes as OrdenDeLive[], renglones, tramos, devoluciones, porcentaje, atribuido);
}
