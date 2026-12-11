import { clienteServidor } from "@/lib/supabase/server";
import { contarMuestras } from "@/lib/tiktok/corte-modelos";
import { contarVencenHoy, resumirPlazos } from "@/lib/tiktok/plazos";
import { cuentaActiva } from "@/lib/datos/repos";
import { avanceDeCortes, pendientesDeCorte, pendientesPartidos, plazosDeCortes, preparadosDesde, tiemposDeCortes, pendientesPorModeloDeCuenta } from "@/lib/servicios/tiktok-despacho";
import { inicioDeHoyMx, resumirPreparadosHoy } from "@/lib/tiktok/despacho";
import { rolDeSesion } from "@/lib/acceso/roles";
import { DespachoTikTok, type CorteResumen } from "@/components/despacho-tiktok";
import { EnlacePreparar } from "@/components/enlace-preparar";
import { tokenPreparar } from "@/lib/servicios/acceso-preparar";
import { Aviso, Encabezado, Pagina, SinCuenta } from "@/components/ui/pagina";
import Link from "next/link";
import { clavesDeVendedores, fichaDeVendedor, nombreDeVendedor, normalizarVendedor } from "@/lib/tiktok/externos";

export const dynamic = "force-dynamic";

/**
 * Despacho de TikTok por cortes: confirmar todo, etiquetas y lista de empaque.
 * `?vendedor=david` (o `saldos`) enseña los cortes y pendientes de ese
 * vendedor externo (David despacha desde su bodega; los saldos salen de otra
 * bodega): sus pedidos nunca entran al corte del dueño ni al revés, ni al de
 * otro vendedor.
 */
export default async function Despacho({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const supabase = await clienteServidor();
  const [cuenta, sesion] = await Promise.all([cuentaActiva(supabase), supabase.auth.getUser()]);
  if (!cuenta) return <SinCuenta titulo="Despacho de pedidos" />;
  const esDueno = rolDeSesion(sesion.data.user) === "dueño";
  const params = await searchParams;
  const vendedor = normalizarVendedor(params?.vendedor);

  // Los pendientes se leen UNA vez (el selector por modelo los reusa) y el
  // avance sale SOLO de los cortes que se enseñan: antes se bajaba el
  // historial completo de preparaciones y de pedidos cortados.
  // Promise.resolve: el builder de Supabase vuelve a consultar cada vez que
  // se le pide `then`; así la consulta sale una sola vez para los dos usos.
  const consultaCortes = supabase
    .from("tiktok_cortes")
    .select("id, numero, creado_en, pedidos, pares, handover, errores, modelos, color, vendedor, muestras, vence_hoy")
    .eq("account_id", cuenta.id);
  const cortesP = Promise.resolve(
    (vendedor ? consultaCortes.eq("vendedor", vendedor) : consultaCortes.is("vendedor", null))
      .order("numero", { ascending: false })
      .limit(30),
  );
  // Lo RETENIDO (preventa) sale aparte: no entra a ningún corte.
  const partidosP = pendientesPartidos(supabase, cuenta.id, vendedor);
  const pendientesP = partidosP.then((r) => r.pendientes);
  const pedidosRetenidosP = partidosP.then((r) => r.pedidosRetenidos);
  // Los OTROS despachos (el dueño y cada vendedor externo que no sea este), para los enlaces de arriba.
  const otros: (string | null)[] = [null, ...clavesDeVendedores()].filter((v) => v !== vendedor);
  const [pendientes, cortesResultado, token, porModelo, avance, tiempos, deLosOtros, retenidos, pedidosRetenidos, preparadosHoy, plazosEnvio] = await Promise.all([
    pendientesP,
    cortesP,
    tokenPreparar(cuenta.id),
    // Corte por modelo: cuántos pendientes son de un solo modelo, por modelo.
    pendientesP
      .then((p) => pendientesPorModeloDeCuenta(supabase, cuenta.id, p, vendedor))
      .catch(() => ({ modelos: [], revueltos: { pedidos: 0, pares: 0 }, sinSku: 0, colores: [], revueltosDeModelo: [] })),
    // Preparados, cancelados DESPUÉS de entrar al corte (conservan su número
    // en la hoja) y los que TikTok ya tiene en camino o entregados (se fueron
    // con el repartidor; con solo la guía creada, AWAITING_COLLECTION, no).
    // Si la lectura falla, el avance se DECLARA no disponible (null) en vez
    // de pintar ceros como si fueran dato: los cortes y el despacho siguen.
    cortesP
      .then((r) => avanceDeCortes(supabase, cuenta.id, (r.data ?? []).map((c: any) => Number(c.id))))
      .catch((err: Error): null => {
        console.error("avance de los cortes de TikTok:", err.message);
        return null;
      }),
    // Cuánto tardó la preparación de cada corte (primera y última constancia).
    cortesP
      .then((r) => tiemposDeCortes(supabase, cuenta.id, (r.data ?? []).map((c: any) => Number(c.id))))
      .catch(() => new Map<number, { primera: string; ultima: string }>()),
    // Cuántos pendientes tiene cada OTRO despacho (el dueño, David, saldos), para los enlaces de arriba.
    Promise.all(
      otros.map((v) =>
        pendientesDeCorte(supabase, cuenta.id, v)
          .then((p) => p.length)
          .catch(() => 0),
      ),
    ),
    partidosP.then((r) => r.retenidos),
    pedidosRetenidosP,
    // Paquetes PREPARADOS HOY (México) en los cortes de la lista, para la
    // cifra de arriba (dueño, 11-dic-2026).
    cortesP.then((r) => preparadosDesde(supabase, cuenta.id, (r.data ?? []).map((c: any) => Number(c.id)), inicioDeHoyMx())),
    // Fecha máxima de envío (plazo de recolección de TikTok) por corte, con
    // cuántos pedidos vencen cada día (dueño, 11-dic-2026).
    cortesP.then((r) => plazosDeCortes(supabase, cuenta.id, (r.data ?? []).map((c: any) => Number(c.id)))),
  ]);
  if (cortesResultado.error) {
    throw new Error(`No se pudieron leer los cortes de TikTok: ${cortesResultado.error.message}`);
  }
  const cortesRaw = cortesResultado.data;
  // El link de los empleados va SIEMPRE al dominio de producción que Vercel
  // reporta (VERCEL_PROJECT_PRODUCTION_URL), no a lo que diga la variable
  // de la app: los otros dominios del proyecto (git-main, getac) están
  // detrás de la autenticación de Vercel y ahí el link pediría contraseña.
  // Sin diagonal final: con ella salía "//preparar/…" y rebotaba al login.
  const dominioVercel = (process.env.VERCEL_PROJECT_PRODUCTION_URL ?? "").trim();
  const origen = (
    dominioVercel ? `https://${dominioVercel}` : (process.env.NEXT_PUBLIC_APP_URL ?? "https://meli-erp-full.vercel.app")
  ).replace(/\/+$/, "");
  const sinAvance = avance === null;
  const ficha = fichaDeVendedor(vendedor);

  const cortes: CorteResumen[] = (cortesRaw ?? []).map((c: any) => ({
    id: c.id,
    numero: c.numero,
    creadoEn: c.creado_en,
    pedidos: c.pedidos,
    pares: c.pares,
    handover: c.handover,
    errores: c.errores ?? [],
    modelos: c.modelos ?? null,
    color: c.color ?? null,
    muestras: c.muestras === true,
    venceHoy: c.vence_hoy === true,
    preparados: avance === null ? null : (avance.get(Number(c.id))?.preparados ?? 0),
    cancelados: avance?.get(Number(c.id))?.cancelados ?? 0,
    enviados: avance?.get(Number(c.id))?.enviados ?? 0,
    primeraPrep: tiempos.get(Number(c.id))?.primera ?? null,
    ultimaPrep: tiempos.get(Number(c.id))?.ultima ?? null,
    plazosEnvio: plazosEnvio.get(Number(c.id)) ?? null,
  }));
  const hoyMx = inicioDeHoyMx().slice(0, 10);

  // «Preparados hoy: X de Y»: Y = lo preparado hoy más lo que sigue pendiente
  // en los cortes de la lista (lo que había en la mesa para preparar).
  const hoy = preparadosHoy === null ? null : resumirPreparadosHoy(cortes, preparadosHoy);

  return (
    <Pagina>
      <Encabezado
        ceja="TikTok Shop"
        titulo={vendedor ? `Despacho de ${nombreDeVendedor(vendedor)}` : "Despacho de pedidos"}
        descripcion={
          vendedor
            ? ficha?.persona === false
              ? `Los pedidos con algún producto de ${nombreDeVendedor(vendedor).toLowerCase()} (también los que traen algo de GETAC): se despachan desde su propia bodega.`
              : `Los pedidos con algún producto de ${nombreDeVendedor(vendedor)} (también los que traen algo de GETAC): los despacha él desde su bodega.`
            : undefined
        }
        acciones={
          <div className="flex flex-wrap items-center gap-2">
            <div className="tarjeta px-3 py-1.5 text-right" title="Paquetes con constancia de preparado desde las 0:00 de hoy (México), contra los que había para preparar: esos más los que siguen pendientes en los cortes de la lista.">
              <div className="texto-tenue text-[11px] uppercase tracking-wide">Preparados hoy</div>
              {hoy ? (
                <div className="cifra text-base font-semibold">
                  {hoy.preparados.toLocaleString("es-MX")}
                  <span className="texto-2 text-sm font-normal"> de {hoy.disponibles.toLocaleString("es-MX")}</span>
                </div>
              ) : (
                <div className="texto-tenue text-sm">sin dato</div>
              )}
            </div>
            {otros.map((v, i) => (
              <Link key={v ?? "getac"} href={v ? `/tiktok/despacho?vendedor=${v}` : "/tiktok/despacho"} className="boton boton-borde boton-chico">
                Cortes de {nombreDeVendedor(v)} ({deLosOtros[i]} pendientes)
              </Link>
            ))}
          </div>
        }
      />
      {sinAvance ? (
        <Aviso tono="alerta">
          No se pudo leer el avance de preparación. Recarga la página para reintentar.
        </Aviso>
      ) : null}
      <DespachoTikTok
        pendientes={pendientes.length}
        muestrasPendientes={contarMuestras(pendientes)}
        vencenHoyPendientes={contarVencenHoy(pendientes)}
        plazos={resumirPlazos(pendientes)}
        plazosRetenidos={pedidosRetenidos.length ? resumirPlazos(pedidosRetenidos) : null}
        cortes={cortes}
        porModelo={porModelo}
        vendedor={vendedor}
        retenidos={retenidos}
        puedeRetener={esDueno}
        hoyMx={hoyMx}
      />
      <EnlacePreparar tokenInicial={token} origen={origen} />
    </Pagina>
  );
}
