import { NextResponse, type NextRequest } from "next/server";
import { cuentaActiva } from "@/lib/datos/repos";
import { simularCorte } from "@/lib/servicios/tiktok-despacho";
import { normalizarColor, normalizarModelos } from "@/lib/tiktok/corte-modelos";
import { normalizarVendedor } from "@/lib/tiktok/externos";
import { clienteAdmin, clienteServidor } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Qué haría el siguiente corte, sin confirmar nada en TikTok. `?modelos=GT148,GT114` simula un corte por modelo. */
export async function GET(req: NextRequest) {
  const supabase = await clienteServidor();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "No has iniciado sesión." }, { status: 401 });
  const cuenta = await cuentaActiva(supabase);
  if (!cuenta) return NextResponse.json({ error: "No hay cuenta conectada." }, { status: 400 });
  try {
    const modelos = normalizarModelos((req.nextUrl.searchParams.get("modelos") ?? "").split(","));
    // `?vendedor=david` simula el corte del vendedor externo.
    const vendedor = normalizarVendedor(req.nextUrl.searchParams.get("vendedor"));
    // `?muestras=1` simula un corte de MUESTRAS.
    const muestras = req.nextUrl.searchParams.get("muestras") === "1";
    // `?color=BLK` o `?color=(revueltos)` simula un corte por color dentro del modelo.
    const color = normalizarColor(req.nextUrl.searchParams.get("color"));
    // `?venceHoy=1` simula un corte solo con lo que vence hoy (o ya venció).
    const venceHoy = req.nextUrl.searchParams.get("venceHoy") === "1";
    return NextResponse.json(await simularCorte(clienteAdmin(), cuenta.id, modelos, vendedor, muestras, color, venceHoy));
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
