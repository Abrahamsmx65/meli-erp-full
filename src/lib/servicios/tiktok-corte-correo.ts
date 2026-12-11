/**
 * El CORREO DEL CORTE a quien prepara (Daniel): en cuanto las etiquetas de
 * un corte quedan armadas por atrás, se manda un correo con los enlaces a
 * los tomos de etiquetas (PDF 4 × 6 pulgadas, enlaces firmados de una
 * semana: un tomo pesa ~21 MB y adjuntarlo rebota en Gmail) y con la lista
 * de empaque y el surtido ADJUNTOS. Dueño, 11-dic-2026: «cada vez que haga
 * un corte, por atrás se mande un correo a danidarwish1@gmail.com con las
 * etiquetas y demás documentos».
 *
 * Reglas:
 * - UNA vez por corte (`tiktok_cortes.correo_enviado_en`, migración 0172,
 *   reclamado con un UPDATE condicional para que dos calentadores no manden
 *   dos correos). Al unir una ronda o al rearmar las etiquetas se vuelve a
 *   poner en null y el correo sale de nuevo con las etiquetas nuevas.
 * - Solo los cortes del DUEÑO (sin `vendedor`): los de David y saldos los
 *   despachan ellos desde otra bodega.
 * - Un envío que falla deja constancia en `tiktok_sync_log` (tarea
 *   `correo-corte`) y se reintenta a los `MINUTOS_ENTRE_INTENTOS`.
 */
import { enviarCorreo } from "./correo";
import { registrarCorreo } from "./tiktok-faltantes-correo";
import { cargarCorte, enlaceDeTomo, estadoEtiquetasDelCorte, pdfSurtidoDelCorte } from "./tiktok-despacho";
import { pdfListaDeEmpaque } from "../tiktok/empaque-pdf";
import { rangoDeTomo, tomosDeCorte } from "../tiktok/despacho";
import { etiquetaDeModelos } from "../tiktok/corte-modelos";
import { asuntoDeCorte, cuerpoDeCorte, destinatariosDeCortes, SEGUNDOS_ENLACE_CORREO, type DatosCorreoCorte, type TomoDeCorreo } from "../tiktok/corte-correo";

export const TAREA_CORREO_CORTE = "correo-corte";
/** Tras un envío fallido, cuánto se espera para volver a intentar. */
export const MINUTOS_ENTRE_INTENTOS = 30;

export interface ResultadoCorreoCorte {
  enviado: boolean;
  /** por qué no se intentó (ya se mandó, es de un vendedor externo, etiquetas incompletas…) */
  omitido?: string;
  motivo?: string;
}

/** Cómo se nombra el filtro del corte en el correo («solo GT148 · BLK · vence hoy», «solo muestras»). */
function filtroDelCorte(c: { modelos: string[] | null; color: string | null; muestras: boolean; vence_hoy: boolean }): string | null {
  const m = etiquetaDeModelos(c.modelos, c.color ?? null);
  const base = !c.muestras ? m : m ? `solo muestras de ${m.replace(/^solo /, "")}` : "solo muestras";
  if (!c.vence_hoy) return base;
  return base ? `${base} · vence hoy` : "solo lo que vence hoy";
}

/** true si hace menos de `MINUTOS_ENTRE_INTENTOS` hubo un intento fallido para este corte. */
async function intentoReciente(admin: any, accountId: string, corteId: number): Promise<boolean> {
  const desde = new Date(Date.now() - MINUTOS_ENTRE_INTENTOS * 60_000).toISOString();
  const { data } = await admin
    .from("tiktok_sync_log")
    .select("id")
    .eq("account_id", accountId)
    .eq("tarea", TAREA_CORREO_CORTE)
    .eq("estado", "error")
    .gte("inicio", desde)
    .contains("detalle", { corteId })
    .limit(1);
  return Boolean(data?.length);
}

/**
 * Manda el correo del corte si toca: etiquetas completas, corte del dueño
 * y todavía sin correo. Idempotente: se puede llamar en cada pasada del
 * calentamiento.
 */
export async function enviarCorreoDeCorte(admin: any, accountId: string, corteId: number): Promise<ResultadoCorreoCorte> {
  const { data: c } = await admin
    .from("tiktok_cortes")
    .select("id, numero, creado_en, pedidos, pares, handover, modelos, color, vendedor, muestras, vence_hoy, correo_enviado_en")
    .eq("account_id", accountId)
    .eq("id", corteId)
    .maybeSingle();
  if (!c) return { enviado: false, omitido: "el corte no existe" };
  if (c.correo_enviado_en) return { enviado: false, omitido: "ya se mandó" };
  if (c.vendedor) return { enviado: false, omitido: "corte de un vendedor externo" };
  if (!(Number(c.pedidos) > 0)) return { enviado: false, omitido: "corte sin pedidos" };
  const estado = await estadoEtiquetasDelCorte(admin, accountId, corteId, Number(c.pedidos));
  if (!estado.completo) return { enviado: false, omitido: `etiquetas incompletas (${estado.listos.length} de ${estado.tomos} tomos)` };
  if (await intentoReciente(admin, accountId, corteId)) return { enviado: false, omitido: "hubo un intento fallido hace poco; se reintenta después" };

  // Reclamar el envío: solo uno de los calentadores encimados lo manda.
  const ahora = new Date().toISOString();
  const { data: reclamado } = await admin
    .from("tiktok_cortes")
    .update({ correo_enviado_en: ahora })
    .eq("account_id", accountId)
    .eq("id", corteId)
    .is("correo_enviado_en", null)
    .select("id");
  if (!reclamado?.length) return { enviado: false, omitido: "otro proceso lo está mandando" };

  const para = destinatariosDeCortes(process.env.CORREO_CORTES_TIKTOK);
  let asunto = `Corte #${c.numero}`;
  try {
    const corte = await cargarCorte(admin, accountId, corteId);
    const [lista, surtido] = await Promise.all([pdfListaDeEmpaque(corte), pdfSurtidoDelCorte(admin, accountId, corteId)]);
    const totalTomos = tomosDeCorte(Number(c.pedidos));
    const tomos: TomoDeCorreo[] = [];
    for (let t = 1; t <= totalTomos; t++) {
      const rango = rangoDeTomo(t, Number(c.pedidos), corte.paquetes.length);
      const desde = rango ? (corte.paquetes[rango.desde]?.numero ?? rango.desde + 1) : (t - 1) * 200 + 1;
      const hasta = rango ? (corte.paquetes[Math.max(rango.desde, rango.hasta - 1)]?.numero ?? rango.hasta) : t * 200;
      tomos.push({ tomo: t, desde, hasta, url: await enlaceDeTomo(admin, accountId, corteId, t, SEGUNDOS_ENLACE_CORREO) });
    }
    const adjuntos = [
      { nombre: `Corte-${c.numero}-lista-de-empaque.pdf`, contenido: Buffer.from(lista) },
      { nombre: `Corte-${c.numero}-surtido.pdf`, contenido: Buffer.from(surtido) },
    ];
    const datos: DatosCorreoCorte = {
      numero: Number(c.numero),
      creadoEn: String(c.creado_en),
      pedidos: Number(c.pedidos),
      pares: Number(c.pares ?? 0),
      paquetes: corte.paquetes.length,
      filtro: filtroDelCorte({ modelos: c.modelos ?? null, color: c.color ?? null, muestras: c.muestras === true, vence_hoy: c.vence_hoy === true }),
      handover: String(c.handover ?? "PICKUP"),
      tomos,
      adjuntos: adjuntos.map((a) => a.nombre),
    };
    asunto = asuntoDeCorte(datos);
    const { html, texto } = cuerpoDeCorte(datos);
    const r = await enviarCorreo({ para, asunto, html, texto, adjuntos });
    await registrarCorreo(admin, accountId, TAREA_CORREO_CORTE, para.join(", "), asunto, r, {
      corteId,
      numero: c.numero,
      tomos: totalTomos,
      enlaces: tomos.filter((t) => t.url).length,
      adjuntos: adjuntos.map((a) => ({ nombre: a.nombre, bytes: a.contenido.length })),
    });
    if (!r.enviado) await soltar(admin, accountId, corteId);
    return r.enviado ? { enviado: true } : { enviado: false, motivo: r.motivo };
  } catch (err) {
    const motivo = (err as Error).message;
    await registrarCorreo(admin, accountId, TAREA_CORREO_CORTE, para.join(", "), asunto, { enviado: false, motivo }, { corteId, numero: c.numero });
    await soltar(admin, accountId, corteId);
    return { enviado: false, motivo };
  }
}

/** Devuelve el corte a «sin correo» para que se reintente después. */
async function soltar(admin: any, accountId: string, corteId: number): Promise<void> {
  await admin.from("tiktok_cortes").update({ correo_enviado_en: null }).eq("account_id", accountId).eq("id", corteId).then(() => undefined, () => undefined);
}
