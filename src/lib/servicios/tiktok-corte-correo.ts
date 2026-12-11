/**
 * El CORREO DEL CORTE a quien prepara (Daniel): en cuanto las etiquetas de
 * un corte quedan armadas por atrás, se manda un correo con el PDF COMPLETO
 * de las etiquetas (4 × 6 pulgadas) ADJUNTO y con la lista de empaque y el
 * surtido. Dueño, 11-dic-2026: «cada vez que haga un corte, por atrás se
 * mande un correo a danidarwish1@gmail.com con las etiquetas y demás
 * documentos»; y sobre la primera versión con enlaces: «no me sirve que no
 * vaya el PDF, hay que encontrar cómo y también tiene que ir todo junto».
 *
 * Cómo cabe: los tomos ya guardados en el bucket se unen en UN PDF y se
 * compacta (`pdf/compactar.ts`: las fuentes que cada guía repetía quedan en
 * una). Si aun así pasa de lo que Gmail acepta (`LIMITE_ADJUNTOS_BYTES`),
 * los tomos se reparten en PARTES que sí quepan (`partirTomos`) y cada parte
 * va en su propio correo con su rango de «#n»; la lista de empaque y el
 * surtido van en el de la parte 1.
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
import { PDFDocument } from "pdf-lib";
import { enviarCorreo } from "./correo";
import { registrarCorreo } from "./tiktok-faltantes-correo";
import { cargarCorte, estadoEtiquetasDelCorte, pdfEtiquetasDelCorte, pdfSurtidoDelCorte } from "./tiktok-despacho";
import { pdfListaDeEmpaque } from "../tiktok/empaque-pdf";
import { rangoDeTomo, tomosDeCorte } from "../tiktok/despacho";
import { etiquetaDeModelos } from "../tiktok/corte-modelos";
import { compactarPdf } from "../pdf/compactar";
import {
  asuntoDeCorte,
  cuerpoDeCorte,
  destinatariosDeCortes,
  LIMITE_ADJUNTOS_BYTES,
  nombreDeEtiquetas,
  partirTomos,
  type DatosCorreoCorte,
  type EtiquetasDelCorreo,
} from "../tiktok/corte-correo";

export const TAREA_CORREO_CORTE = "correo-corte";
/** Tras un envío fallido, cuánto se espera para volver a intentar. */
export const MINUTOS_ENTRE_INTENTOS = 30;

export interface ResultadoCorreoCorte {
  enviado: boolean;
  /** por qué no se intentó (ya se mandó, es de un vendedor externo, etiquetas incompletas…) */
  omitido?: string;
  motivo?: string;
  /** en cuántos correos salieron las etiquetas (1 = todo junto) */
  partes?: number;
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

interface TomoLeido {
  tomo: number;
  bytes: Uint8Array;
  /** primer y último «#n» del tomo y cuántos paquetes trae */
  desde: number;
  hasta: number;
  paquetes: number;
}

/**
 * Une varios tomos (ya armados, cada uno con sus hojas 4 × 6) en UN PDF y
 * lo compacta. Devuelve los bytes y cuánto se quitó.
 */
async function unirTomos(tomos: TomoLeido[]): Promise<{ bytes: Uint8Array; quitados: number }> {
  const todo = await PDFDocument.create();
  for (const t of tomos) {
    const origen = await PDFDocument.load(t.bytes, { ignoreEncryption: true });
    const paginas = await todo.copyPages(origen, origen.getPageIndices());
    for (const p of paginas) todo.addPage(p);
  }
  const r = await compactarPdf(todo);
  return { bytes: await todo.save(), quitados: r.quitados };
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
  const inicio = Date.now();
  try {
    const corte = await cargarCorte(admin, accountId, corteId);
    const [lista, surtido] = await Promise.all([pdfListaDeEmpaque(corte), pdfSurtidoDelCorte(admin, accountId, corteId)]);
    const documentos = [
      { nombre: `Corte-${c.numero}-lista-de-empaque.pdf`, contenido: Buffer.from(lista) },
      { nombre: `Corte-${c.numero}-surtido.pdf`, contenido: Buffer.from(surtido) },
    ];
    const pesoDocumentos = documentos.reduce((s, d) => s + d.contenido.length, 0);

    // 1. Los tomos ya armados (están guardados: `estado.completo`).
    const totalTomos = tomosDeCorte(Number(c.pedidos));
    const tomos: TomoLeido[] = [];
    for (let t = 1; t <= totalTomos; t++) {
      const rango = rangoDeTomo(t, Number(c.pedidos), corte.paquetes.length);
      const desde = rango ? (corte.paquetes[rango.desde]?.numero ?? rango.desde + 1) : (t - 1) * 200 + 1;
      const hasta = rango ? (corte.paquetes[Math.max(rango.desde, rango.hasta - 1)]?.numero ?? rango.hasta) : t * 200;
      const bytes = await pdfEtiquetasDelCorte(admin, accountId, corteId, t);
      tomos.push({ tomo: t, bytes, desde, hasta, paquetes: rango ? rango.hasta - rango.desde : 0 });
    }
    const pesoTomos = tomos.reduce((s, t) => s + t.bytes.length, 0);

    // 2. Todo junto si cabe; si no, en las partes que quepan.
    const presupuesto = Math.max(1, LIMITE_ADJUNTOS_BYTES - pesoDocumentos);
    const partes: { tomos: TomoLeido[]; bytes: Uint8Array; quitados: number }[] = [];
    const junto = await unirTomos(tomos);
    if (junto.bytes.length <= presupuesto) partes.push({ tomos, bytes: junto.bytes, quitados: junto.quitados });
    else {
      // El peso de cada tomo solo (compactado aparte) es un tope de lo que
      // pesa junto con otros: repartir con él nunca pasa del presupuesto.
      const pesosSolos = await Promise.all(tomos.map(async (t) => ({ tomo: t.tomo, bytes: (await unirTomos([t])).bytes.length })));
      for (const grupo of partirTomos(pesosSolos, presupuesto)) {
        const delGrupo = tomos.filter((t) => grupo.includes(t.tomo));
        const u = await unirTomos(delGrupo);
        partes.push({ tomos: delGrupo, bytes: u.bytes, quitados: u.quitados });
      }
    }

    // 3. Un correo por parte; el primero lleva la lista y el surtido.
    const filtro = filtroDelCorte({ modelos: c.modelos ?? null, color: c.color ?? null, muestras: c.muestras === true, vence_hoy: c.vence_hoy === true });
    const enviados: { asunto: string; bytes: number; id?: string }[] = [];
    for (let i = 0; i < partes.length; i++) {
      const parte = partes[i];
      const marca = partes.length > 1 ? { n: i + 1, de: partes.length } : null;
      const etiquetas: EtiquetasDelCorreo = {
        nombre: nombreDeEtiquetas(Number(c.numero), marca),
        desde: parte.tomos[0].desde,
        hasta: parte.tomos[parte.tomos.length - 1].hasta,
        guias: parte.tomos.reduce((s, t) => s + t.paquetes, 0),
        bytes: parte.bytes.length,
      };
      const adjuntos = [{ nombre: etiquetas.nombre, contenido: Buffer.from(parte.bytes) }, ...(i === 0 ? documentos : [])];
      const datos: DatosCorreoCorte = {
        numero: Number(c.numero),
        creadoEn: String(c.creado_en),
        pedidos: Number(c.pedidos),
        pares: Number(c.pares ?? 0),
        paquetes: corte.paquetes.length,
        filtro,
        handover: String(c.handover ?? "PICKUP"),
        etiquetas,
        parte: marca,
        adjuntos: adjuntos.map((a) => a.nombre),
      };
      asunto = asuntoDeCorte(datos);
      const { html, texto } = cuerpoDeCorte(datos);
      const r = await enviarCorreo({ para, asunto, html, texto, adjuntos });
      const detalle = {
        corteId,
        numero: c.numero,
        parte: marca,
        tomos: parte.tomos.map((t) => t.tomo),
        pesoTomos,
        pesoJunto: junto.bytes.length,
        quitados: parte.quitados,
        adjuntos: adjuntos.map((a) => ({ nombre: a.nombre, bytes: a.contenido.length })),
        ms: Date.now() - inicio,
        ...(enviados.length ? { yaEnviados: enviados } : {}),
      };
      await registrarCorreo(admin, accountId, TAREA_CORREO_CORTE, para.join(", "), asunto, r, detalle);
      if (!r.enviado) {
        // Lo que ya salió no se puede deshacer: el reintento vuelve a mandar
        // todo y la bitácora lo dice (`yaEnviados`).
        await soltar(admin, accountId, corteId);
        return { enviado: false, motivo: r.motivo, partes: partes.length };
      }
      enviados.push({ asunto, bytes: parte.bytes.length, id: r.id });
    }
    return { enviado: true, partes: partes.length };
  } catch (err) {
    const motivo = (err as Error).message;
    await registrarCorreo(admin, accountId, TAREA_CORREO_CORTE, para.join(", "), asunto, { enviado: false, motivo }, { corteId, numero: c.numero, ms: Date.now() - inicio });
    await soltar(admin, accountId, corteId);
    return { enviado: false, motivo };
  }
}

/** Devuelve el corte a «sin correo» para que se reintente después. */
async function soltar(admin: any, accountId: string, corteId: number): Promise<void> {
  await admin.from("tiktok_cortes").update({ correo_enviado_en: null }).eq("account_id", accountId).eq("id", corteId).then(() => undefined, () => undefined);
}
