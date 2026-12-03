import { clienteServidor } from "@/lib/supabase/server";
import { cuentaActiva } from "@/lib/datos/repos";
import { leerPlanParcial, obtenerPlan, type PlanGuardado } from "@/lib/servicios/cache";
import { FormularioCorrida, FormularioMapeo } from "@/components/pendientes";
import { Encabezado, Pagina, Seccion, SinCuenta, Vacio } from "@/components/ui/pagina";
import { Pestanas } from "@/components/ui/pestanas";
import { ConFoto, FotoModelo } from "@/components/ui/foto-modelo";
import Link from "next/link";
import { grupoDeDevolucion } from "@/lib/tiktok/devoluciones";

export const dynamic = "force-dynamic";

export default async function Pendientes() {
  const supabase = await clienteServidor();
  const cuenta = await cuentaActiva(supabase);

  if (!cuenta) return <SinCuenta titulo="Pendientes" />;

  // Esta pantalla solo usa los pendientes del plan: se leen esas claves del
  // caché sin bajar el JSON completo (pesa varios megas); si no hay plan
  // guardado todavía, se cae a obtenerPlan como siempre.
  const [parcial, { data: rojosRaw }, { data: ttSinAmarreRaw }, { data: desfasesRaw }, { data: devolucionesRaw }] = await Promise.all([
    leerPlanParcial(supabase, cuenta.id, ["pendientes"]),
    // TikTok: un saldo negativo es que se vendió algo que nunca entró al
    // kardex. No se puede frenar a TikTok, pero sí gritar aquí.
    supabase.from("tiktok_inventario").select("sku, saldo, apartado").eq("account_id", cuenta.id).lt("saldo", 0),
    supabase
      .from("tiktok_skus")
      .select("sku_id, seller_sku, titulo")
      .eq("account_id", cuenta.id)
      .eq("activo", true)
      .eq("estado", "ACTIVATE")
      .is("sku_interno", null),
    // La guardia del cron: SKUs donde el kardex quedó ARRIBA del estante.
    supabase
      .from("tiktok_desfases")
      .select("sku, kardex, estante, desde, motivo")
      .eq("account_id", cuenta.id)
      .order("desde", { ascending: true }),
    // Devoluciones que el cliente ya mandó y falta confirmar: TikTok da un
    // plazo y, vencido, decide él.
    supabase
      .from("tiktok_devoluciones")
      .select("return_id, order_id, estado, tipo, siguiente_accion, plazo, guia, paqueteria, renglones")
      .eq("account_id", cuenta.id)
      .is("confirmada_en", null)
      .in("estado", ["BUYER_SHIPPED_ITEM", "AWAITING_BUYER_SHIP"]),
  ]);
  const pendientes = (parcial?.pendientes ??
    (await obtenerPlan(supabase, cuenta.id)).plan.pendientes) as PlanGuardado["pendientes"];
  const { sinCorrida, sinAmarre } = pendientes;
  const rojosTikTok = (rojosRaw ?? []) as { sku: string; saldo: number; apartado: number }[];
  const tiktokSinAmarre = (ttSinAmarreRaw ?? []) as { sku_id: string; seller_sku: string | null; titulo: string | null }[];
  const desfasesTikTok = (desfasesRaw ?? []) as {
    sku: string; kardex: number; estante: number | null; desde: string; motivo: string;
  }[];

  const devolucionesPorRecibir = ((devolucionesRaw ?? []) as any[])
    .filter((d) => grupoDeDevolucion({ estado: d.estado, tipo: d.tipo, siguienteAccion: d.siguiente_accion }) === "por_recibir")
    .sort((a, b) => (a.plazo ?? "9").localeCompare(b.plazo ?? "9")) as {
    return_id: string; order_id: string; plazo: string | null; guia: string | null; paqueteria: string | null;
    renglones: { sku: string | null; sellerSku: string | null }[];
  }[];
  const devolucionesVencen = devolucionesPorRecibir.filter((d) => d.plazo && Date.parse(d.plazo) - Date.now() < 48 * 3_600_000).length;
  const hayTikTok = rojosTikTok.length > 0 || tiktokSinAmarre.length > 0 || desfasesTikTok.length > 0 || devolucionesPorRecibir.length > 0;
  const nadaPendiente = sinCorrida.length === 0 && sinAmarre.length === 0 && !hayTikTok;

  const paresBloqueados = sinCorrida.reduce(
    (a, s) => a + s.cajasDisponibles * s.paresPorCaja,
    0,
  );

  return (
    <Pagina>
      <Encabezado
        ceja="Sistema"
        titulo="Pendientes por resolver"
        descripcion="Inventario que existe pero que el sistema todavía no puede planear. Nada se descarta en silencio."
      />

      {nadaPendiente ? (
        <Vacio>
          Nada pendiente.
        </Vacio>
      ) : null}

      <Pestanas
        pestanas={[
          sinCorrida.length > 0 && {
            id: "corridas",
            titulo: "Cajas sin receta",
            cuenta: sinCorrida.length,
            contenido: (
              <>
                <Seccion
                  titulo="Cajas de corrida sin receta"
                  descripcion={`${sinCorrida.length} combinaciones · ${paresBloqueados.toLocaleString("es-MX")} pares fuera del plan`}
                  sinRelleno
                >

                    <div className="max-h-[30rem] overflow-auto">
                      <table className="datos">
                        <thead>
                          <tr>
                            <th>Caja</th>
                            <th>Almacén</th>
                            <th>Pedido</th>
                            <th className="num">Cajas</th>
                            <th className="num">Pares/caja</th>
                            <th>Capturar corrida</th>
                          </tr>
                        </thead>
                        <tbody>
                          {sinCorrida.map((s) => (
                            <tr key={`${s.almacen}-${s.skuCaja}`}>
                              <td>
                                <div className="flex items-start gap-2">
                                  <FotoModelo modelo={s.modelo} color={s.color} tamano={28} />
                                  <div className="min-w-0">
                                    <div className="font-medium">{s.skuCaja}</div>
                                    <div className="text-xs texto-tenue">
                                      {s.modelo} · {s.color}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="text-sm">{s.almacen}</td>
                              <td className="text-sm">{s.pedido}</td>
                              <td className="num cifra">{s.cajasDisponibles}</td>
                              <td className="num cifra">{s.paresPorCaja}</td>
                              <td>
                                <FormularioCorrida
                                  pedido={s.pedido}
                                  modelo={s.modelo}
                                  color={s.color}
                                  paresPorCaja={s.paresPorCaja}
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                </Seccion>
              </>
            ),
          },
          sinAmarre.length > 0 && {
            id: "amarre",
            titulo: "SKUs sin amarre",
            cuenta: sinAmarre.length,
            contenido: (
              <>
                <Seccion
                  titulo="SKUs de bodega sin publicación en MELI"
                  descripcion={`${sinAmarre.length} SKUs`}
                  sinRelleno
                >

                    <div className="max-h-[30rem] overflow-auto">
                      <table className="datos">
                        <thead>
                          <tr>
                            <th>SKU de bodega</th>
                            <th>Modelo</th>
                            <th>Color</th>
                            <th>Talla</th>
                            <th className="num">Pares</th>
                            <th>Amarrar a SKU de MELI</th>
                          </tr>
                        </thead>
                        <tbody>
                          {sinAmarre.slice(0, 400).map((s) => (
                            <tr key={s.skuConstruido}>
                              <td className="font-medium">
                                <ConFoto modelo={s.modelo} color={s.color}>{s.skuConstruido}</ConFoto>
                              </td>
                              <td className="text-sm">{s.modelo}</td>
                              <td className="text-sm">{s.color}</td>
                              <td className="text-sm">{s.talla}</td>
                              <td className="num cifra">{s.paresAfectados.toLocaleString("es-MX")}</td>
                              <td>
                                <FormularioMapeo skuConstruido={s.skuConstruido} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                </Seccion>
              </>
            ),
          },
          hayTikTok && {
            id: "tiktok",
            titulo: "TikTok",
            cuenta: rojosTikTok.length + desfasesTikTok.length + tiktokSinAmarre.length + devolucionesPorRecibir.length,
            alerta: rojosTikTok.length + desfasesTikTok.length + devolucionesVencen > 0,
            contenido: (
              <>
                <Seccion titulo="TikTok Shop" sinRelleno>
                  {devolucionesPorRecibir.length ? (
                    <div className="px-4 pt-3">
                      <h3 className="text-sm font-semibold" style={{ color: devolucionesVencen ? "var(--critico-texto)" : undefined }}>
                        {devolucionesPorRecibir.length} {devolucionesPorRecibir.length === 1 ? "devolución" : "devoluciones"} por recibir
                        {devolucionesVencen ? ` · ${devolucionesVencen} con el plazo de TikTok a menos de 48 h` : ""}
                      </h3>
                      <p className="text-xs" style={{ color: "var(--ink-2)" }}>
                        El cliente ya mandó el paquete. Al llegar, se confirma en{" "}
                        <Link href="/tiktok/devoluciones" className="underline">Devoluciones</Link> para que TikTok reembolse.
                      </p>
                      <ul className="mt-2 flex flex-wrap gap-2 text-sm">
                        {devolucionesPorRecibir.slice(0, 40).map((d) => (
                          <li key={d.return_id} className="rounded-lg border px-2 py-1" style={{ borderColor: "var(--grid)" }}>
                            <span className="font-mono">{d.order_id}</span>
                            <span className="ml-2">{(d.renglones ?? []).map((r) => r.sku ?? r.sellerSku ?? "?").join(", ")}</span>
                            {d.guia ? <span className="ml-2 font-mono" style={{ color: "var(--ink-2)" }}>{d.guia}</span> : null}
                            {d.plazo ? (
                              <span className="ml-2" style={{ color: "var(--ink-2)" }}>
                                plazo {new Date(d.plazo).toLocaleString("es-MX", { timeZone: "America/Mexico_City", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {rojosTikTok.length ? (
                    <div className="px-4 pt-3">
                      <h3 className="text-sm font-semibold" style={{ color: "var(--critico-texto)" }}>
                        {rojosTikTok.length} SKU con saldo negativo
                      </h3>
                      <p className="text-xs texto-2">
                        Falta la entrada de Industher o un conteo.
                      </p>
                      <ul className="mt-2 flex flex-wrap gap-2 text-sm">
                        {rojosTikTok.map((r) => (
                          <li key={r.sku} className="rounded-lg border px-2 py-1" style={{ borderColor: "var(--grid)" }}>
                            <ConFoto sku={r.sku} tamano={22}>
                              <span className="font-medium">{r.sku}</span>
                            </ConFoto>
                            <span className="cifra ml-2" style={{ color: "var(--critico-texto)" }}>{r.saldo}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {desfasesTikTok.length ? (
                    <div className="px-4 pt-3">
                      <h3 className="text-sm font-semibold" style={{ color: "var(--critico-texto)" }}>
                        {desfasesTikTok.length} SKU donde el kardex trae más que la bodega
                      </h3>
                      <ul className="mt-2 flex flex-col gap-1 text-sm">
                        {desfasesTikTok.slice(0, 40).map((d) => (
                          <li key={d.sku} className="rounded-lg border px-2 py-1" style={{ borderColor: "var(--grid)" }}>
                            <ConFoto sku={d.sku} tamano={22}>
                              <span className="font-medium">{d.sku}</span>
                            </ConFoto>
                            <span className="ml-2 texto-2">
                              kardex <b className="cifra">{d.kardex}</b> · bodega{" "}
                              <b className="cifra">{d.estante ?? "—"}</b> · desde{" "}
                              {new Date(d.desde).toLocaleString("es-MX", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {tiktokSinAmarre.length ? (
                    <div className="px-4 py-3">
                      <h3 className="text-sm font-semibold">{tiktokSinAmarre.length} publicaciones activas de TikTok sin SKU del ERP</h3>
                      <p className="text-xs texto-2">
                        Se amarran en Almacén TikTok.
                      </p>
                      <ul className="mt-2 flex flex-wrap gap-2 text-sm">
                        {tiktokSinAmarre.slice(0, 60).map((s) => (
                          <li key={s.sku_id} className="rounded-lg border px-2 py-1" style={{ borderColor: "var(--grid)" }}>
                            {s.seller_sku ?? s.sku_id}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </Seccion>
              </>
            ),
          },
        ]}
      />
    </Pagina>
  );
}
