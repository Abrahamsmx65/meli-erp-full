import { clienteAdmin, clienteServidor } from "@/lib/supabase/server";
import { cuentaActiva } from "@/lib/datos/repos";
import { fechaMx, normalizarRango } from "@/lib/servicios/ventas-monitor";
import { tramosDeLivesPropios } from "@/lib/servicios/tiktok-comisiones-live";
import type { Tramo } from "@/lib/tiktok/comisiones-live";
import { Encabezado, Pagina, SinCuenta } from "@/components/ui/pagina";
import { ComisionesLiveTikTok } from "@/components/comisiones-live-tiktok";

export const dynamic = "force-dynamic";

/** Comisión por omisión al abrir; se cambia en la pantalla. */
const PORCENTAJE_POR_OMISION = 10;

/**
 * Comisión de hosts: el GMV de los pedidos que TikTok marca como de cada
 * LIVE propio (`room_id`), para pagarle al host su comisión.
 * Pedido del dueño (3-dic-2026): «elegir un rango de fechas y la hora en esas
 * fechas (en algunos días serían diferentes horas) y que me salga el GMV de
 * las ventas confirmadas y pagadas, no canceladas ni reembolsos; solo los
 * pedidos atribuidos a los live propios de mi cuenta en esos horarios».
 * Los horarios se precargan con los LIVE propios del rango (Mis LIVE) y se
 * corrigen a mano; el cálculo vive en `tiktok/comisiones-live.ts`.
 */
export default async function ComisionesLivePage({ searchParams }: { searchParams: Promise<{ desde?: string; hasta?: string }> }) {
  const sp = await searchParams;
  const rango = normalizarRango(sp.desde ?? fechaMx(6), sp.hasta);

  const supabase = await clienteServidor();
  const cuenta = await cuentaActiva(supabase);
  if (!cuenta) return <SinCuenta titulo="Comisión de hosts" />;

  let tramos: Tramo[] = [];
  let aviso: string | null = null;
  try {
    tramos = await tramosDeLivesPropios(clienteAdmin(), cuenta.id, rango);
  } catch (err) {
    aviso = (err as Error).message;
  }

  return (
    <Pagina>
      <Encabezado
        ceja="TikTok Shop"
        titulo="Comisión de hosts"
        descripcion="Elige los LIVE (o los días y horarios) en que el host estuvo al aire y te da el GMV de los pedidos que TikTok marca como de ese live, para pagarle su comisión."
        ayuda={
          <>
            <p>
              Los horarios van en hora de México; se precargan con los LIVE propios que TikTok registró en el rango (de su inicio a su
              fin más 30 minutos, como en Mis LIVE) y se pueden corregir, quitar o agregar a mano, con horas distintas en cada día.
            </p>
            <p>
              Desde el 22-oct-2026 TikTok dice de qué LIVE salió cada renglón del pedido (su «room_id»). Un horario que viene de un
              LIVE propio cuenta los pedidos que TikTok marca con ese live, a la hora que hayan entrado; lo que entró en la ventana sin ser
              del live (tarjeta de producto, video) se enseña aparte y no cuenta. Los pedidos de antes de esa fecha no traen el dato: para
              un horario a mano, o de un live anterior, se cuentan los pedidos de la TIENDA (sin creador afiliado) que entraron dentro del
              horario, como en Mis LIVE. Los pedidos guardados antes del cambio se releen por atrás, los más nuevos primero.
            </p>
            <p>
              Cuentan solo los pedidos pagados y no cancelados, sin muestras gratis ni lo de los vendedores externos; un pedido con
              reembolso ya hecho por TikTok sale completo del GMV. El GMV es la venta según TikTok (la misma cifra de Ventas TikTok);
              aparte se enseña lo que pagaron los clientes.
            </p>
            <p>
              Junto a cada tramo que salió de un LIVE va lo que la ANALÍTICA de TikTok le atribuye a ese live (sus pedidos y su venta
              en pesos, como en Mis LIVE). Esa cifra no quita cancelados ni reembolsos y puede sumar venta indirecta, así que puede no
              coincidir con los pedidos marcados. Se elige sobre cuál de las dos pagar.
            </p>
          </>
        }
      />
      {aviso ? <p className="texto-tenue text-sm">No se pudieron leer los LIVE del rango ({aviso}); agrega los horarios a mano.</p> : null}
      <ComisionesLiveTikTok hoy={fechaMx()} rangoInicial={rango} tramosIniciales={tramos} porcentajeInicial={PORCENTAJE_POR_OMISION} />
    </Pagina>
  );
}
