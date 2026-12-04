import { NextResponse, type NextRequest } from "next/server";
import { cuentaActiva } from "@/lib/datos/repos";
import { normalizarRango } from "@/lib/servicios/ventas-monitor";
import { calcularComisionLives, tramosDeLivesPropios } from "@/lib/servicios/tiktok-comisiones-live";
import { normalizarTramo, type Tramo } from "@/lib/tiktok/comisiones-live";
import { clienteAdmin, clienteServidor } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_TRAMOS = 200;

/**
 * Comisión de hosts de los LIVE propios (dueño, 3-dic-2026).
 *
 * GET ?desde=&hasta= → { tramos } con los LIVE propios del rango como
 * horarios sugeridos (hora de México).
 * POST { tramos: [{ fecha, desde, hasta }], porcentaje } → el GMV de los
 * pedidos de la tienda en cada tramo (pagados, no cancelados, sin reembolso,
 * sin muestras, sin creadores ni vendedores externos) y la comisión.
 */
async function sesion() {
  const supabase = await clienteServidor();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "No has iniciado sesión." }, { status: 401 }) };
  const cuenta = await cuentaActiva(supabase);
  if (!cuenta) return { error: NextResponse.json({ error: "No hay cuenta conectada." }, { status: 400 }) };
  return { cuenta };
}

export async function GET(req: NextRequest) {
  const s = await sesion();
  if ("error" in s) return s.error;
  const sp = req.nextUrl.searchParams;
  const rango = normalizarRango(sp.get("desde") ?? undefined, sp.get("hasta") ?? undefined);
  try {
    const tramos = await tramosDeLivesPropios(clienteAdmin(), s.cuenta!.id, rango);
    return NextResponse.json({ rango, tramos });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const s = await sesion();
  if ("error" in s) return s.error;
  const body = await req.json().catch(() => ({}));
  const crudos = Array.isArray(body?.tramos) ? body.tramos : [];
  if (!crudos.length) return NextResponse.json({ error: "Falta al menos un horario." }, { status: 400 });
  if (crudos.length > MAX_TRAMOS) return NextResponse.json({ error: `Son demasiados horarios (máximo ${MAX_TRAMOS}).` }, { status: 400 });
  const tramos: Tramo[] = [];
  const invalidos: number[] = [];
  crudos.forEach((c: unknown, i: number) => {
    const t = normalizarTramo(c);
    if (t) tramos.push(t);
    else invalidos.push(i + 1);
  });
  if (!tramos.length) return NextResponse.json({ error: "Ningún horario está bien escrito (fecha y horas HH:MM)." }, { status: 400 });
  const porcentaje = Number(body?.porcentaje);
  const pct = Number.isFinite(porcentaje) && porcentaje >= 0 && porcentaje <= 100 ? porcentaje : 0;
  try {
    const resultado = await calcularComisionLives(clienteAdmin(), s.cuenta!.id, tramos, pct);
    return NextResponse.json({ ...resultado, invalidos });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
