import { after, NextResponse } from "next/server";
import { cuentaActiva, type DB } from "@/lib/datos/repos";
import { clienteAdmin, clienteServidor } from "@/lib/supabase/server";
import { leerRendimiento, refrescarRendimiento } from "@/lib/servicios/rendimiento-cargar";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 800;

async function sesion() {
  const supabase = await clienteServidor();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "No has iniciado sesión." }, { status: 401 }) };
  const cuenta = await cuentaActiva(supabase);
  if (!cuenta) return { error: NextResponse.json({ error: "No hay cuenta conectada." }, { status: 400 }) };
  return { supabase, cuenta };
}

/** De cuándo es lo guardado: la pantalla pregunta mientras se recalcula. */
export async function GET() {
  const s = await sesion();
  if ("error" in s) return s.error;
  const g = await leerRendimiento(s.supabase as DB, s.cuenta.id).catch(() => null);
  return NextResponse.json({ generadoEn: g?.generadoEn ?? null });
}

/** «Recalcular»: el trabajo (minutos) corre por atrás; aquí solo se arranca. */
export async function POST() {
  const s = await sesion();
  if ("error" in s) return s.error;
  const { cuenta } = s;
  after(async () => {
    try {
      await refrescarRendimiento(clienteAdmin() as DB, cuenta, { forzar: true });
    } catch (err) {
      console.error("rendimiento:", (err as Error).message);
    }
  });
  return NextResponse.json({ ok: true }, { status: 202 });
}
