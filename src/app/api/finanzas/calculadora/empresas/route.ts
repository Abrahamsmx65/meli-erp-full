import { NextResponse, type NextRequest } from "next/server";
import { clienteServidor } from "@/lib/supabase/server";
import { cuentaActiva, type DB } from "@/lib/datos/repos";
import { guardarEmpresaFactura, leerEmpresasFactura, quitarEmpresaFactura } from "@/lib/servicios/empresas-factura";

export const dynamic = "force-dynamic";

/** Proveedores y receptor de la solicitud de factura. Cuerpo: { accion: "guardar" | "quitar", ... }. */
export async function POST(req: NextRequest) {
  const supabase = await clienteServidor();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "No has iniciado sesión." }, { status: 401 });
  const cuenta = await cuentaActiva(supabase);
  if (!cuenta) return NextResponse.json({ error: "No hay cuenta conectada." }, { status: 400 });
  const cuerpo = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const db = supabase as DB;
  try {
    if (cuerpo.accion === "quitar") {
      if (typeof cuerpo.id !== "string") throw new Error("Falta cuál proveedor quitar.");
      await quitarEmpresaFactura(db, cuenta.id, cuerpo.id);
    } else {
      await guardarEmpresaFactura(db, cuenta.id, cuerpo);
    }
    return NextResponse.json({ ok: true, empresas: await leerEmpresasFactura(db, cuenta.id) });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
