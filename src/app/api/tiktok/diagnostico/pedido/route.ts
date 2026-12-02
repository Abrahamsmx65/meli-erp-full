import { NextResponse, type NextRequest } from "next/server";
import { cuentaActiva } from "@/lib/datos/repos";
import { clienteDeCuenta } from "@/lib/servicios/tiktok";
import { normalizarPedido } from "@/lib/tiktok/api";
import { plazosDePedido } from "@/lib/tiktok/plazos";
import { clienteAdmin, clienteServidor } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Sonda de solo lectura: el pedido CRUDO tal como lo contesta TikTok (sin la
 * dirección del comprador) y cómo lo lee el ERP, con sus PLAZOS (hasta
 * cuándo confirmar el envío, recolección, entrega). Para ver qué campos
 * manda TikTok MX de verdad. No escribe nada.
 *
 *   /api/tiktok/diagnostico/pedido?order=585847154291017119
 */
export async function GET(req: NextRequest) {
  const supabase = await clienteServidor();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "No has iniciado sesión." }, { status: 401 });

  const cuenta = await cuentaActiva(supabase);
  if (!cuenta) return NextResponse.json({ error: "No hay cuenta conectada." }, { status: 400 });

  const orderId = req.nextUrl.searchParams.get("order")?.trim();
  if (!orderId) return NextResponse.json({ error: "Falta ?order=" }, { status: 400 });

  const admin = clienteAdmin();
  const cliente = await clienteDeCuenta(admin, cuenta.id, 50_000);
  if (!cliente) return NextResponse.json({ error: "TikTok Shop no está conectado." }, { status: 400 });

  try {
    const d = await cliente.llamar<any>("GET", "/order/202309/orders", { params: { ids: orderId } });
    const crudo = (d?.orders ?? [])[0] ?? null;
    if (!crudo) return NextResponse.json({ orderId, error: "TikTok no devolvió el pedido.", respuesta: d });
    const { recipient_address: _direccion, ...sinDireccion } = crudo;
    const leido = normalizarPedido(crudo);
    return NextResponse.json({
      orderId,
      plazos: plazosDePedido(crudo),
      venceConfirmarEn: leido.venceConfirmarEn,
      llaves: Object.keys(crudo),
      pedido: sinDireccion,
    });
  } catch (err) {
    return NextResponse.json({ orderId, error: (err as Error).message }, { status: 502 });
  }
}
