import { NextResponse, type NextRequest } from "next/server";
import { clienteAdmin } from "@/lib/supabase/admin";
import { fotosMeliCalzado, fotosMeliFundas, type ResultadoFotosMeli } from "@/lib/servicios/fotos-meli";
import { refrescarFotosProducto } from "@/lib/servicios/fotos-producto";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Cada hora (vercel.json): fotos de MELI de calzado y fundas (dueño,
 * 3-dic-2026: «debe haber foto del modelo siempre»). Lee lo nunca leído y
 * relee lo de más de 7 días; luego rearma el mapa de fotos del calzado.
 * `?forzar=1` no cambia nada: la pasada siempre es incremental.
 */
export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  const presentado = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!presentado || !process.env.CRON_SECRET || presentado !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }
  const admin = clienteAdmin();
  const inicio = Date.now();
  const r: ResultadoFotosMeli = {};

  const { data: cuentas } = await admin.from("meli_accounts").select("id").order("creado_en", { ascending: true }).limit(1);
  const cuenta = (cuentas ?? [])[0] as { id: string } | undefined;

  if (cuenta) {
    try {
      r.calzado = await fotosMeliCalzado(admin, cuenta.id, inicio + 110_000);
    } catch (e) {
      r.calzado = { publicaciones: 0, leidas: 0, fallidas: 0, error: (e as Error).message };
    }
  }
  try {
    r.fundas = await fotosMeliFundas(admin, inicio + 230_000);
  } catch (e) {
    r.fundas = { publicaciones: 0, leidas: 0, fallidas: 0, disenos: 0, error: (e as Error).message };
  }
  if (cuenta) {
    try {
      await refrescarFotosProducto(admin, cuenta.id);
    } catch {
      /* el mapa viejo se queda */
    }
  }
  await admin
    .from("sync_log")
    .insert({ tarea: "fotos-meli", fin: new Date().toISOString(), estado: r.calzado?.error || r.fundas?.error ? "error" : "ok", detalle: r, account_id: cuenta?.id ?? null })
    .then(
      () => null,
      () => null,
    );
  return NextResponse.json({ ok: true, ms: Date.now() - inicio, ...r });
}
