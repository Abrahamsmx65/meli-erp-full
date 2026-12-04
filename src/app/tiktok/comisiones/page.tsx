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
 * Comisión de hosts: el GMV de los pedidos de la TIENDA que entraron en los
 * horarios en que cada host estuvo al aire, para pagarle su comisión.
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
        descripcion="Elige los días y horarios en que el host estuvo al aire y te da el GMV de lo que se vendió en la tienda en esas horas, para pagarle su comisión."
        ayuda={
          <>
            <p>
              Los horarios van en hora de México; se precargan con los LIVE propios que TikTok registró en el rango (de su inicio a su
              fin más 30 minutos, como en Mis LIVE) y se pueden corregir, quitar o agregar a mano, con horas distintas en cada día.
            </p>
            <p>
              TikTok no dice qué pedido salió de qué live, así que «atribuido al live propio» es la misma regla de Mis LIVE: un pedido
              de la TIENDA (sin creador afiliado) que entró dentro del horario. Los pedidos que trajo un creador no son del host y se
              enseñan aparte; los que TikTok aún no ha dicho si traen creador no se cuentan hasta la siguiente hora.
            </p>
            <p>
              Cuentan solo los pedidos pagados y no cancelados, sin muestras gratis ni lo de los vendedores externos; un pedido con
              reembolso ya hecho por TikTok sale completo del GMV. El GMV es la venta según TikTok (la misma cifra de Ventas TikTok);
              aparte se enseña lo que pagaron los clientes.
            </p>
            <p>
              Junto a cada tramo que salió de un LIVE va lo que TikTok le ATRIBUYE a ese live (sus pedidos y su venta en pesos, como en
              Mis LIVE): suele ser menor, porque durante un live también se vende por la tarjeta de producto y esos pedidos no son del
              host (el 3-dic-2026: 149 pedidos de la tienda en la ventana contra 108 atribuidos por TikTok). Esa cifra no quita cancelados
              ni reembolsos. Se elige sobre cuál de las dos pagar.
            </p>
          </>
        }
      />
      {aviso ? <p className="texto-tenue text-sm">No se pudieron leer los LIVE del rango ({aviso}); agrega los horarios a mano.</p> : null}
      <ComisionesLiveTikTok hoy={fechaMx()} rangoInicial={rango} tramosIniciales={tramos} porcentajeInicial={PORCENTAJE_POR_OMISION} />
    </Pagina>
  );
}
