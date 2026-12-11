/**
 * El CORREO DEL CORTE: al terminar de armarse las etiquetas de un corte se
 * le manda a quien prepara (Daniel) un correo con los enlaces a los tomos
 * de etiquetas (PDF 4 × 6 pulgadas), la lista de empaque y el surtido
 * adjuntos. Dueño, 11-dic-2026: «cada vez que haga un corte, por atrás se
 * mande un correo a danidarwish1@gmail.com con las etiquetas y demás
 * documentos».
 *
 * Aquí vive lo PURO (asunto, cuerpo); el envío y las lecturas están en
 * `servicios/tiktok-corte-correo.ts`.
 */
import { escaparHtml, LETRA_TEXTO, plantillaCorreo, TONO, URL_ERP } from "../servicios/correo-marca";

/** A quién va el correo del corte si `CORREO_CORTES_TIKTOK` no dice otra cosa. */
export const DESTINATARIO_CORTES = "danidarwish1@gmail.com";

/** Cuánto vive cada enlace a un tomo en el correo: una semana. */
export const SEGUNDOS_ENLACE_CORREO = 7 * 86_400;

export interface TomoDeCorreo {
  tomo: number;
  /** primer y último «#n» del tomo */
  desde: number;
  hasta: number;
  url: string | null;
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
  tomos: TomoDeCorreo[];
  /** nombres de los adjuntos que van en el correo */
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

/** El asunto del correo: «Corte #190 (solo GT148 · DK BROWN): 1,061 pedidos · etiquetas y lista de empaque». */
export function asuntoDeCorte(d: DatosCorreoCorte): string {
  return `Corte #${d.numero}${d.filtro ? ` (${d.filtro})` : ""}: ${n(d.pedidos)} pedidos · etiquetas y lista de empaque`;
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
  const tomosHtml = d.tomos
    .map((t) => {
      const texto = `Etiquetas · tomo ${t.tomo} de ${d.tomos.length} (#${t.desde} a #${t.hasta})`;
      return t.url
        ? `<li style="margin:0 0 8px"><a href="${e(t.url)}" style="color:${TONO.acento};font-weight:600">${e(texto)}</a> <span style="color:${TONO.tenue}">PDF 4 × 6 pulgadas</span></li>`
        : `<li style="margin:0 0 8px;color:${TONO.mal}">${e(texto)}: el enlace no se pudo armar; bájalo desde Despacho.</li>`;
    })
    .join("");
  const cuerpo =
    `<p style="${base};margin:0 0 14px">${e(cuandoMx(d.creadoEn))}${d.filtro ? ` · <strong>${e(d.filtro)}</strong>` : ""}</p>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px"><tr>` +
    cifras.map(([k, v]) => `<td class="g-cifra" style="padding:0 22px 0 0;${base}"><div style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:${TONO.tenue}">${e(k)}</div><div style="font-size:20px;font-weight:700">${e(v)}</div></td>`).join("") +
    `</tr></table>` +
    `<p style="${base};margin:0 0 6px;font-weight:700">Etiquetas (guías de TikTok, listas para la térmica de 4 × 6)</p>` +
    `<ul style="${base};margin:0 0 16px;padding-left:18px">${tomosHtml}</ul>` +
    `<p style="${base};margin:0 0 14px;color:${TONO.tinta2}">Los enlaces viven 7 días. Cada tomo trae hasta 200 guías en el orden del corte, con su «#n», el SKU y el número de corte abajo; imprime los tomos en orden.</p>` +
    `<p style="${base};margin:0 0 6px;font-weight:700">Adjuntos</p>` +
    `<ul style="${base};margin:0 0 16px;padding-left:18px">${d.adjuntos.map((a) => `<li>${e(a)}</li>`).join("")}</ul>` +
    `<p style="${base};margin:0;color:${TONO.tinta2}">La lista de empaque va en el mismo orden y con los mismos números que las etiquetas; cada modelo empieza en su propia hoja con lo que hay que surtir arriba.</p>`;
  const html = plantillaCorreo({
    preencabezado: `Corte #${d.numero}: ${n(d.pedidos)} pedidos, ${d.tomos.length} ${d.tomos.length === 1 ? "tomo" : "tomos"} de etiquetas.`,
    ceja: "TikTok Shop · Despacho",
    titulo: `Corte #${d.numero}${d.filtro ? ` · ${d.filtro}` : ""}`,
    subtitulo: "Etiquetas, lista de empaque y surtido",
    cuerpo,
    boton: { texto: "Abrir Despacho", url: `${URL_ERP}/tiktok/despacho` },
  });
  const texto = [
    `Corte #${d.numero}${d.filtro ? ` (${d.filtro})` : ""} · ${cuandoMx(d.creadoEn)}`,
    `${n(d.pedidos)} pedidos · ${n(d.pares)} pares · ${n(d.paquetes)} paquetes`,
    "",
    "Etiquetas (PDF 4 × 6 pulgadas, enlaces válidos 7 días):",
    ...d.tomos.map((t) => `- Tomo ${t.tomo} de ${d.tomos.length} (#${t.desde} a #${t.hasta}): ${t.url ?? "sin enlace; bájalo desde Despacho"}`),
    "",
    `Adjuntos: ${d.adjuntos.join(", ")}`,
    `Despacho: ${URL_ERP}/tiktok/despacho`,
  ].join("\n");
  return { html, texto };
}
