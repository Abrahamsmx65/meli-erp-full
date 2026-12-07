import { NextResponse } from "next/server";
import { clienteServidor } from "@/lib/supabase/server";
import { clienteAdmin } from "@/lib/supabase/admin";
import { cuentaActiva } from "@/lib/datos/repos";
import { leerFotosProducto } from "@/lib/servicios/fotos-producto";
import { leerFotosFundas } from "@/lib/servicios/fotos-meli";

export const dynamic = "force-dynamic";

/**
 * El mapa de fotos completo para el navegador (`<FotoModelo>`): calzado
 * (Amazon → TikTok → MELI) y fundas (MELI). Se baja UNA vez por sesión del
 * navegador y se reutiliza en todas las pantallas. Solo con sesión.
 */
export async function GET() {
  const supabase = await clienteServidor();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sin sesión." }, { status: 401 });
  const cuenta = await cuentaActiva(supabase);
  // Con el cliente admin: el rol de TikTok no puede escribir `app_cache` y,
  // si el mapa estaba vencido, lo rearmaba en cada visita sin poder guardarlo.
  const admin = clienteAdmin();
  const [calzado, fundas] = await Promise.all([
    cuenta ? leerFotosProducto(admin, cuenta.id) : Promise.resolve({ modelos: {}, colores: {} }),
    leerFotosFundas(admin),
  ]);
  return NextResponse.json(
    { calzado, fundas },
    { headers: { "Cache-Control": "private, max-age=600, stale-while-revalidate=3600" } },
  );
}
