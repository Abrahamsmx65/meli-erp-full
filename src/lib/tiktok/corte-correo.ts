/**
 * El CORREO DEL CORTE: al terminar de armarse las etiquetas de un corte se
 * le manda a quien prepara (Daniel) un correo con el PDF COMPLETO de las
 * etiquetas (4 × 6 pulgadas) ADJUNTO, más la lista de empaque y el surtido.
 * Dueño, 11-dic-2026: «cada vez que haga un corte, por atrás se mande un
 * correo a danidarwish1@gmail.com con las etiquetas y demás documentos» y,
 * al ver la primera versión con enlaces a los tomos: «no me sirve que no
 * vaya el PDF, hay que encontrar cómo y también tiene que ir todo junto».
 *
 * Lo que lo hace posible es `pdf/compactar.ts`: cada guía de TikTok trae
 * sus fuentes adentro y el PDF del corte las repetía una vez por hoja (~45 KB
 * por guía, ~50 MB un corte de 1,000); compactado cabe en un correo. Si aun
 * así no cabe en lo que Gmail acepta (`LIMITE_ADJUNTOS_BYTES`), las
 * etiquetas salen en PARTES, cada una en su propio correo con su rango de
 * «#n», y el primero lleva la lista de empaque y el surtido.
 *
 * Aquí vive lo PURO (asunto, cuerpo, cómo se parten los tomos); el envío y
 * las lecturas están en `servicios/tiktok-corte-correo.ts`.
 */
import { escaparHtml, LETRA_TEXTO, plantillaCorreo, TONO, URL_ERP } from "../servicios/correo-marca";

/** A quién va el correo del corte si `CORREO_CORTES_TIKTOK` no dice otra cosa. */
export const DESTINATARIO_CORTES = "danidarwish1@gmail.com";

/**
 * Cuánto pueden pesar TODOS los adjuntos de un correo. Gmail rechaza el
 * correo que pasa de 25 MB ya codificado (base64 agrega un tercio), así que
 * los archivos deben quedar en ~18 MB; se deja un margen. Resend admite 40.
 */
export const LIMITE_ADJUNTOS_BYTES = Math.floor(17.5 * 1024 * 1024);

export interface EtiquetasDelCorreo {
  nombre: string;
  /** primer y último «#n» que trae este PDF */
  desde: number;
  hasta: number;
  /** guías (hojas con paquete) que trae */
  guias: number;
  bytes: number;
}

export interface DatosCorreoCorte {
  numero: number;
  /** ISO de cuándo se hizo el corte */
  creadoEn: string;
  pedidos: number;
  pares: number;
  paquetes: number;
  /** «solo GT148 · BLK», «solo muestras», «solo lo que vence hoy»…; null = corte general */
  filtro: string | null;
  handover: string;
  /** el PDF de etiquetas adjunto en ESTE correo (null si no se pudo armar) */
  etiquetas: EtiquetasDelCorreo | null;
  /** si las etiquetas no cupieron en un correo: cuál parte es esta y cuántas son */
  parte: { n: number; de: number } | null;
  /** nombres de todos los adjuntos que van en este correo */
  adjuntos: string[];
}

/** Lista de destinatarios: `CORREO_CORTES_TIKTOK` separados por coma, o el de omisión. */
export function destinatariosDeCortes(env: string | undefined): string[] {
  const lista = (env ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return lista.length ? lista : [DESTINATARIO_CORTES];
}

/** Fecha y hora del corte en México («07-dic, 11:56 a.m.»). */
export function cuandoMx(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return new Intl.DateTimeFormat("es-MX", { timeZone: "America/Mexico_City", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true })
    .format(d)
    .replace(/\.\s*,/, ",")
    .replace(/\s+/g, " ");
}

const n = (x: number) => x.toLocaleString("es-MX");

/** «12.4 MB», «850 KB». */
export function pesoLegible(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toLocaleString("es-MX", { maximumFractionDigits: 1 })} MB`;
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("es-MX")} KB`;
}

export interface TomoParaPartir {
  tomo: number;
  bytes: number;
}

/**
 * Reparte los tomos (en orden) en el menor número de PARTES que quepan en
 * `limite` bytes cada una: se van sumando tomos seguidos y, cuando el
 * siguiente ya no cabe, se abre otra parte. Un tomo que solo pesa más que el
 * límite va solo en su parte (no hay forma de partirlo sin perder el orden
 * de las guías). Con todo cabiendo en una, devuelve una sola parte.
 */
export function partirTomos(tomos: TomoParaPartir[], limite: number): number[][] {
  const partes: number[][] = [];
  let actual: number[] = [];
  let peso = 0;
  for (const t of tomos) {
    if (actual.length && peso + t.bytes > limite) {
      partes.push(actual);
      actual = [];
      peso = 0;
    }
    actual.push(t.tomo);
    peso += t.bytes;
  }
  if (actual.length) partes.push(actual);
  return partes;
}

/** El nombre del adjunto de etiquetas: «Corte-190-etiquetas.pdf» o «Corte-190-etiquetas-parte-2-de-3.pdf». */
export function nombreDeEtiquetas(numero: number, parte: { n: number; de: number } | null): string {
  return parte && parte.de > 1 ? `Corte-${numero}-etiquetas-parte-${parte.n}-de-${parte.de}.pdf` : `Corte-${numero}-etiquetas.pdf`;
}

/**
 * El asunto del correo: «Corte #190 (solo GT148 · DK BROWN): 1,061 pedidos ·
 * etiquetas y lista de empaque»; en partes, «… · etiquetas parte 2 de 3
 * (#401 a #800)».
 */
export function asuntoDeCorte(d: DatosCorreoCorte): string {
  const base = `Corte #${d.numero}${d.filtro ? ` (${d.filtro})` : ""}: ${n(d.pedidos)} pedidos`;
  if (d.parte && d.parte.de > 1) {
    const rango = d.etiquetas ? ` (#${n(d.etiquetas.desde)} a #${n(d.etiquetas.hasta)})` : "";
    return `${base} · etiquetas parte ${d.parte.n} de ${d.parte.de}${rango}${d.parte.n === 1 ? " y lista de empaque" : ""}`;
  }
  return `${base} · etiquetas y lista de empaque`;
}

/** El cuerpo del correo (HTML con la cara de la página) y su versión en texto. */
export function cuerpoDeCorte(d: DatosCorreoCorte): { html: string; texto: string } {
  const e = escaparHtml;
  const base = `font-family:${LETRA_TEXTO};font-size:14px;line-height:1.5;color:${TONO.tinta}`;
  const cifras = [
    ["Pedidos", n(d.pedidos)],
    ["Pares", n(d.pares)],
    ["Paquetes", n(d.paquetes)],
    ["Entrega", d.handover === "DROP_OFF" ? "a la paquetería" : "pasa el repartidor"],
  ];
  const enPartes = Boolean(d.parte && d.parte.de > 1);
  const et = d.etiquetas;
  const lineaEtiquetas = et
    ? `<strong>${e(et.nombre)}</strong> · ${n(et.guias)} guías · #${n(et.desde)} a #${n(et.hasta)} · ${e(pesoLegible(et.bytes))}`
    : `<span style="color:${TONO.mal}">El PDF de etiquetas no se pudo armar; bájalo desde Despacho.</span>`;
  const notaPartes = enPartes
    ? `<p style="${base};margin:0 0 14px;color:${TONO.tinta2}">Las etiquetas de este corte no caben en un solo correo (Gmail no admite más de 25 MB), así que van en ${d.parte!.de} partes, cada una en su propio correo con su rango de números. Esta es la <strong>parte ${d.parte!.n} de ${d.parte!.de}</strong>; imprímelas en orden.</p>`
    : "";
  const cuerpo =
    `<p style="${base};margin:0 0 14px">${e(cuandoMx(d.creadoEn))}${d.filtro ? ` · <strong>${e(d.filtro)}</strong>` : ""}</p>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px"><tr>` +
    cifras.map(([k, v]) => `<td class="g-cifra" style="padding:0 22px 0 0;${base}"><div style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:${TONO.tenue}">${e(k)}</div><div style="font-size:20px;font-weight:700">${e(v)}</div></td>`).join("") +
    `</tr></table>` +
    `<p style="${base};margin:0 0 6px;font-weight:700">Etiquetas (guías de TikTok, PDF de 4 × 6 pulgadas, adjunto)</p>` +
    `<p style="${base};margin:0 0 14px">${lineaEtiquetas}</p>` +
    notaPartes +
    `<p style="${base};margin:0 0 14px;color:${TONO.tinta2}">Las guías van en el orden del corte, con su «#n», el SKU y el número de corte abajo.</p>` +
    `<p style="${base};margin:0 0 6px;font-weight:700">Adjuntos</p>` +
    `<ul style="${base};margin:0 0 16px;padding-left:18px">${d.adjuntos.map((a) => `<li>${e(a)}</li>`).join("")}</ul>` +
    (d.adjuntos.some((a) => a.includes("lista-de-empaque"))
      ? `<p style="${base};margin:0;color:${TONO.tinta2}">La lista de empaque va en el mismo orden y con los mismos números que las etiquetas; cada modelo empieza en su propia hoja con lo que hay que surtir arriba.</p>`
      : `<p style="${base};margin:0;color:${TONO.tinta2}">La lista de empaque y el surtido van en el correo de la parte 1.</p>`);
  const html = plantillaCorreo({
    preencabezado: `Corte #${d.numero}: ${n(d.pedidos)} pedidos${enPartes ? `, etiquetas parte ${d.parte!.n} de ${d.parte!.de}` : ", etiquetas adjuntas"}.`,
    ceja: "TikTok Shop · Despacho",
    titulo: `Corte #${d.numero}${d.filtro ? ` · ${d.filtro}` : ""}${enPartes ? ` · parte ${d.parte!.n} de ${d.parte!.de}` : ""}`,
    subtitulo: "Etiquetas, lista de empaque y surtido",
    cuerpo,
    boton: { texto: "Abrir Despacho", url: `${URL_ERP}/tiktok/despacho` },
  });
  const texto = [
    `Corte #${d.numero}${d.filtro ? ` (${d.filtro})` : ""} · ${cuandoMx(d.creadoEn)}`,
    `${n(d.pedidos)} pedidos · ${n(d.pares)} pares · ${n(d.paquetes)} paquetes`,
    "",
    et
      ? `Etiquetas (PDF 4 × 6 pulgadas, adjunto): ${et.nombre} · ${n(et.guias)} guías · #${n(et.desde)} a #${n(et.hasta)} · ${pesoLegible(et.bytes)}`
      : "Etiquetas: el PDF no se pudo armar; bájalo desde Despacho.",
    ...(enPartes ? [`Parte ${d.parte!.n} de ${d.parte!.de}: las etiquetas no caben en un solo correo (Gmail no admite más de 25 MB).`] : []),
    "",
    `Adjuntos: ${d.adjuntos.join(", ")}`,
    `Despacho: ${URL_ERP}/tiktok/despacho`,
  ].join("\n");
  return { html, texto };
}
