import { NextResponse, type NextRequest } from "next/server";
import { clienteAdmin } from "@/lib/supabase/server";
import type { Cuenta, DB } from "@/lib/datos/repos";
import { refrescarRendimiento } from "@/lib/servicios/rendimiento-cargar";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 800;

/**
 * Deja masticado el panel de rendimiento (/rendimiento): los últimos 30
 * días por modelo, canal, color y talla. Cada 3 horas (vercel.json).
 */
export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  const presentado = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!presentado || !process.env.CRON_SECRET || presentado !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }
  const admin = clienteAdmin();
  const { data: cuentas } = await admin.from("meli_accounts").select("id, meli_user_id, nickname, site_id").order("creado_en", { ascending: true });
  const resultados: Record<string, unknown>[] = [];
  for (const c of (cuentas ?? []) as Cuenta[]) {
    try {
      resultados.push({ cuenta: c.nickname, ...(await refrescarRendimiento(admin as DB, c)) });
    } catch (err) {
      resultados.push({ cuenta: c.nickname, error: (err as Error).message });
    }
  }
  return NextResponse.json({ resultados });
}
