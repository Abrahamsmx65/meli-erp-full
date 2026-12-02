import { NextResponse, type NextRequest } from "next/server";
import { clienteServidor } from "@/lib/supabase/server";
import { cuentaActiva, type DB } from "@/lib/datos/repos";
import { excelSolicitudFactura } from "@/lib/servicios/calculadora-precios";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** La solicitud de factura a Industher de un contenedor, en el formato del dueño, con el proveedor elegido. */
export async function GET(req: NextRequest) {
  const supabase = await clienteServidor();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "No has iniciado sesión." }, { status: 401 });
  const cuenta = await cuentaActiva(supabase);
  if (!cuenta) return NextResponse.json({ error: "No hay cuenta conectada." }, { status: 400 });
  const numero = req.nextUrl.searchParams.get("numero");
  const proveedor = req.nextUrl.searchParams.get("proveedor");
  if (!numero) return NextResponse.json({ error: "Falta el contenedor." }, { status: 400 });
  if (!proveedor) return NextResponse.json({ error: "Elige un proveedor." }, { status: 400 });
  try {
    const archivo = await excelSolicitudFactura(supabase as DB, cuenta, numero, proveedor);
    if (!archivo) return NextResponse.json({ error: "Contenedor no encontrado." }, { status: 404 });
    return new NextResponse(new Uint8Array(archivo.buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${archivo.nombre}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
