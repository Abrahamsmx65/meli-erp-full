/**
 * Lee las reseñas de Mercado Libre de cada modelo que vende la tienda en
 * línea y las deja masticadas en `app_cache` clave `tienda:resenas`, donde la
 * tienda las lee (`tienda/src/lib/catalogo.ts`). La tienda no tiene llave de
 * MELI: el endpoint `/reviews/item/{id}` contesta 403 sin token, por eso lo
 * hace el ERP. Corre en el cron de la tienda (`/api/cron/tienda`, cada hora)
 * con su propio rato y relee cada modelo una vez al día.
 */
import { traerTodo, type DB } from "../datos/repos";
import { interpretarResenasItem, juntarResenas, tocaLeer, type LecturaItem, type ResenasModelo } from "../tienda/resenas";
import { clienteDeCuenta } from "./webhooks";

export const CLAVE_RESENAS = "tienda:resenas";
/** Publicaciones por modelo que se preguntan (cada color + talla es una publicación). */
const ITEMS_POR_MODELO = 12;

export interface ResultadoResenas {
  modelosLeidos: number;
  modelosPendientes: number;
  conOpiniones: number;
  errores: string[];
}

export async function refrescarResenasTienda(db: DB, accountId: string, presupuestoMs: number): Promise<ResultadoResenas> {
  const inicio = Date.now();
  const resultado: ResultadoResenas = { modelosLeidos: 0, modelosPendientes: 0, conOpiniones: 0, errores: [] };

  const productos = await traerTodo<{ modelo: string | null }>(db, "tienda_productos", "modelo", (q) =>
    q.eq("account_id", accountId).eq("activo", true).order("product_id", { ascending: true }),
  );
  const modelos = [...new Set(productos.map((p) => p.modelo).filter(Boolean) as string[])].sort();
  if (!modelos.length) return resultado;

  const { data: guardado } = await db.from("app_cache").select("datos").eq("account_id", accountId).eq("clave", CLAVE_RESENAS).maybeSingle();
  const previas = (((guardado as any)?.datos?.modelos ?? {}) as Record<string, ResenasModelo>);
  const pendientes = modelos.filter((m) => tocaLeer(previas[m], Date.now()));
  resultado.modelosPendientes = pendientes.length;
  if (!pendientes.length) return resultado;

  const cliente = await clienteDeCuenta(db, accountId);
  if (!cliente) {
    resultado.errores.push("La cuenta no tiene token de Mercado Libre.");
    return resultado;
  }

  const nuevas: Record<string, ResenasModelo> = { ...previas };
  for (const modelo of pendientes) {
    if (Date.now() - inicio > presupuestoMs - 5_000) break;
    const { data: skus, error } = await db
      .from("skus")
      .select("item_id")
      .eq("account_id", accountId)
      .eq("modelo", modelo)
      .eq("activo", true)
      .not("item_id", "is", null)
      .order("item_id", { ascending: true })
      .limit(200);
    if (error) {
      resultado.errores.push(`${modelo}: ${error.message}`);
      continue;
    }
    const items = [...new Set((skus ?? []).map((s: any) => String(s.item_id)))].slice(0, ITEMS_POR_MODELO);
    const lecturas: LecturaItem[] = [];
    for (const item of items) {
      if (Date.now() - inicio > presupuestoMs - 3_000) break;
      try {
        lecturas.push(interpretarResenasItem(await cliente.get(`/reviews/item/${item}`, { limit: 20 }, { reintentos: 1 })));
      } catch (err) {
        // Una publicación sin reseñas o que MELI no contesta no frena al modelo.
        if (resultado.errores.length < 10) resultado.errores.push(`${modelo} ${item}: ${(err as Error).message.slice(0, 120)}`);
      }
    }
    nuevas[modelo] = juntarResenas(lecturas, new Date().toISOString());
    resultado.modelosLeidos++;
    if (nuevas[modelo].total > 0) resultado.conOpiniones++;
  }

  const { error: e2 } = await db
    .from("app_cache")
    .upsert(
      { account_id: accountId, clave: CLAVE_RESENAS, datos: { modelos: nuevas, generado: new Date().toISOString() }, generado_en: new Date().toISOString(), vigente: true },
      { onConflict: "account_id,clave" },
    );
  if (e2) resultado.errores.push(`Guardar: ${e2.message}`);
  return resultado;
}
