/**
 * PDF del ESTADO DE RESULTADOS: un informe para inversionistas (dueño,
 * 2-dic-2026: «mucha información no me interesa; quiero saber cuánto gané en
 * cada lugar, luego en cada categoría de calzado y de fundas, cuáles son los
 * modelos que más gané, con sus fotos; sin notas de cosas por revisar; todo
 * muy claro, sin textos pequeños»). Antes llevaba cascada, reparto del peso,
 * tablas de detalle, avisos y «cómo se calcula»: todo eso sigue en la
 * pantalla del Estado de resultados, no aquí.
 *
 * Hoja carta, pdf-lib y Helvetica (cubre los acentos sin incrustar nada):
 *   1. Portada: la utilidad del mes en grande, venta, unidades, margen y
 *      contra el mes anterior.
 *   2. ¿Dónde ganamos?: una tarjeta por canal.
 *   3. Calzado por categoría y el total de fundas.
 *   4. Los modelos de calzado que más ganaron, con su foto.
 *   5. Las fundas que más ganaron.
 * Los números salen de `informeInversionistas` (motor puro); el PDF no
 * recalcula nada. Las fotos las baja la ruta y llegan ya en bytes.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { nombreDelPeriodo } from "./corte-meli";
import type { Consolidado } from "./consolidado";
import type { ComparacionMensual } from "./consolidado-comparar";
import { informeInversionistas, type ModeloDelInforme } from "./consolidado-inversionistas";

const CARTA: [number, number] = [612, 792];
const M = 44;
const ANCHO = CARTA[0] - 2 * M;

// Paleta de la marca GETAC (globals.css).
const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const OSCURO = hex("#2b2119");
const ACENTO = hex("#8b6640");
const ARENA = hex("#c8aa8c");
const CREMA = hex("#efe6da");
const TINTA = hex("#2a2019");
const GRIS = hex("#5e5146");
const LINEA = hex("#e9e1d6");
const FONDO = hex("#faf7f2");
const VERDE = hex("#00854a");
const ROJO = hex("#c4182b");
const BLANCO = rgb(1, 1, 1);

/** Un color por canal, el mismo de las gráficas de la página. */
const COLOR_CANAL: Record<string, RGB> = {
  meli_calzado: hex("#a35f1c"),
  meli_fundas: hex("#2f9c63"),
  amazon: hex("#3a72b8"),
  tiktok: hex("#d3a52e"),
};

function pesos(x: number): string {
  return (x < 0 ? "-$" : "$") + Math.round(Math.abs(x)).toLocaleString("es-MX");
}
function compacto(x: number): string {
  const a = Math.abs(x);
  const s = x < 0 ? "-$" : "$";
  if (a >= 1_000_000) return `${s}${(a / 1_000_000).toFixed(2)} M`;
  if (a >= 10_000) return `${s}${Math.round(a / 1000)} mil`;
  return `${s}${Math.round(a).toLocaleString("es-MX")}`;
}
function enteros(x: number): string {
  return Math.round(x).toLocaleString("es-MX");
}
function pct(x: number | null | undefined): string {
  return x == null ? "—" : `${Math.round(x * 100)}%`;
}

/** Texto en WinAnsi: lo que Helvetica estándar no tiene se sustituye. */
function ansi(t: string): string {
  return t
    .replace(/[−]/g, "-")
    .replace(/[▲]/g, "+")
    .replace(/[▼]/g, "-")
    .replace(/[^\x00-\xff–—‘’“”•…]/g, "?");
}

export async function pdfDelConsolidado(
  cns: Consolidado,
  opts?: { comparacion?: ComparacionMensual | null; preliminar?: boolean; /** modelo → foto (JPG o PNG) */ fotos?: Map<string, Uint8Array> },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const negrita = await doc.embedFont(StandardFonts.HelveticaBold);
  const mes = nombreDelPeriodo(cns.periodo);
  const Mes = mes.charAt(0).toUpperCase() + mes.slice(1);
  doc.setTitle(`Informe de resultados · ${Mes}`);
  doc.setAuthor("GETAC");

  const inf = informeInversionistas(cns, 10);
  const comp = opts?.comparacion ?? null;

  const imagenes = new Map<string, PDFImage>();
  for (const [modelo, bytes] of opts?.fotos ?? []) {
    try {
      if (bytes[0] === 0xff && bytes[1] === 0xd8) imagenes.set(modelo, await doc.embedJpg(bytes));
      else if (bytes[0] === 0x89 && bytes[1] === 0x50) imagenes.set(modelo, await doc.embedPng(bytes));
    } catch {
      // Una foto que no se puede leer no tumba el informe: va sin foto.
    }
  }

  const paginas: PDFPage[] = [];
  let pagina!: PDFPage;
  let y = 0;

  const texto = (t: string, x: number, yy: number, size: number, font: PDFFont = normal, color: RGB = TINTA) =>
    pagina.drawText(ansi(t), { x, y: yy, size, font, color });
  const ancho = (t: string, size: number, font: PDFFont = normal) => font.widthOfTextAtSize(ansi(t), size);
  const textoDer = (t: string, xDer: number, yy: number, size: number, font: PDFFont = normal, color: RGB = TINTA) =>
    texto(t, xDer - ancho(t, size, font), yy, size, font, color);
  const recorta = (t: string, max: number, size: number, font: PDFFont = normal): string => {
    let s = ansi(t);
    if (font.widthOfTextAtSize(s, size) <= max) return s;
    while (s.length > 1 && font.widthOfTextAtSize(s + "…", size) > max) s = s.slice(0, -1);
    return s + "…";
  };
  const caja = (x: number, yy: number, w: number, h: number, color: RGB, borde?: RGB) =>
    pagina.drawRectangle({ x, y: yy, width: w, height: h, color, ...(borde ? { borderColor: borde, borderWidth: 1 } : {}) });

  /** Hoja con su encabezado: una franja oscura con el título grande. */
  const hoja = (titulo: string, subtitulo?: string) => {
    pagina = doc.addPage(CARTA);
    paginas.push(pagina);
    caja(0, CARTA[1] - 96, CARTA[0], 96, OSCURO);
    caja(0, CARTA[1] - 100, CARTA[0], 4, ACENTO);
    texto(`GETAC · ${Mes.toUpperCase()}`, M, CARTA[1] - 34, 11, negrita, ARENA);
    texto(titulo, M, CARTA[1] - 68, 28, negrita, BLANCO);
    if (subtitulo) textoDer(subtitulo, M + ANCHO, CARTA[1] - 66, 14, negrita, ARENA);
    y = CARTA[1] - 100 - 30;
  };

  // ===========================================================================
  // 1. Portada
  // ===========================================================================
  pagina = doc.addPage(CARTA);
  paginas.push(pagina);
  caja(0, CARTA[1] - 330, CARTA[0], 330, OSCURO);
  caja(0, CARTA[1] - 336, CARTA[0], 6, ACENTO);
  texto("GETAC", M, CARTA[1] - 56, 14, negrita, ARENA);
  texto("Informe de resultados", M, CARTA[1] - 98, 30, negrita, BLANCO);
  texto(Mes, M, CARTA[1] - 136, 22, normal, CREMA);
  if (opts?.preliminar) textoDer("VISTA PREVIA", M + ANCHO, CARTA[1] - 56, 12, negrita, ARENA);
  texto("UTILIDAD DEL MES", M, CARTA[1] - 200, 13, negrita, ARENA);
  texto(pesos(inf.utilidad), M, CARTA[1] - 262, 56, negrita, inf.utilidad < 0 ? hex("#ff9b9b") : hex("#9fe0b9"));
  if (comp) {
    const c = comp.utilidadNeta.cambio;
    const base = comp.base === "mismos-dias" ? "contra los mismos días de" : "contra";
    const frase = c == null ? `${base} ${nombreDelPeriodo(comp.periodoAnterior)}` : `${c >= 0 ? "+" : "-"}${Math.round(Math.abs(c) * 100)}% ${base} ${nombreDelPeriodo(comp.periodoAnterior)}`;
    texto(frase, M, CARTA[1] - 298, 16, negrita, c == null ? CREMA : c >= 0 ? hex("#9fe0b9") : hex("#ff9b9b"));
  }

  y = CARTA[1] - 336 - 40;
  const fichas = [
    { t: "VENTA", v: compacto(inf.venta) },
    { t: "PARES Y PIEZAS", v: enteros(inf.unidades) },
    { t: "MARGEN", v: pct(inf.margen) },
  ];
  const wf = (ANCHO - 2 * 16) / 3;
  fichas.forEach((f, i) => {
    const x = M + i * (wf + 16);
    caja(x, y - 100, wf, 100, FONDO, LINEA);
    texto(f.t, x + 18, y - 32, 12, negrita, GRIS);
    texto(f.v, x + 18, y - 74, 30, negrita, TINTA);
  });
  y -= 100 + 34;

  // Calzado y fundas, lado a lado.
  const wm = (ANCHO - 16) / 2;
  [
    { t: "CALZADO", g: inf.calzado.ganancia, u: inf.calzado.unidades, color: COLOR_CANAL.meli_calzado, s: "pares" },
    { t: "FUNDAS", g: inf.fundas.ganancia, u: inf.fundas.unidades, color: COLOR_CANAL.meli_fundas, s: "piezas" },
  ].forEach((b, i) => {
    const x = M + i * (wm + 16);
    caja(x, y - 110, wm, 110, BLANCO, LINEA);
    caja(x, y - 110, 8, 110, b.color);
    texto(b.t, x + 26, y - 32, 13, negrita, GRIS);
    texto(pesos(b.g), x + 26, y - 72, 30, negrita, b.g < 0 ? ROJO : VERDE);
    texto(`${enteros(b.u)} ${b.s}`, x + 26, y - 96, 14, normal, GRIS);
  });
  y -= 110 + 30;
  if (inf.gastosEmpresa > 0) {
    texto(`Ganancia de las plataformas ${pesos(inf.utilidadAntesGastos)}  ·  Gastos de la empresa ${pesos(-inf.gastosEmpresa)}`, M, y - 14, 13, normal, GRIS);
  }

  // ===========================================================================
  // 2. ¿Dónde ganamos?
  // ===========================================================================
  hoja("¿Dónde ganamos?", pesos(inf.utilidadAntesGastos));
  const maxLugar = Math.max(...inf.lugares.map((l) => Math.abs(l.ganancia)), 1);
  const alto = Math.min(130, (y - M - 30) / Math.max(inf.lugares.length, 1) - 14);
  for (const l of inf.lugares) {
    const color = COLOR_CANAL[l.canal] ?? ACENTO;
    caja(M, y - alto, ANCHO, alto, BLANCO, LINEA);
    caja(M, y - alto, 10, alto, color);
    texto(l.nombre, M + 30, y - 36, 20, negrita, TINTA);
    texto(pesos(l.ganancia), M + 30, y - 78, 34, negrita, l.ganancia < 0 ? ROJO : VERDE);
    const xd = M + ANCHO - 20;
    textoDer(`Venta ${compacto(l.venta)}`, xd, y - 34, 14, normal, GRIS);
    textoDer(`${enteros(l.unidades)} vendidos`, xd, y - 56, 14, normal, GRIS);
    textoDer(`Margen ${pct(l.margen)}`, xd, y - 78, 14, negrita, TINTA);
    const anchoBarra = ANCHO - 60;
    caja(M + 30, y - alto + 18, anchoBarra, 10, CREMA);
    caja(M + 30, y - alto + 18, Math.max(2, (Math.max(0, l.ganancia) / maxLugar) * anchoBarra), 10, color);
    y -= alto + 14;
  }

  // ===========================================================================
  // 3. Categorías
  // ===========================================================================
  hoja("Calzado por categoría", pesos(inf.calzado.ganancia));
  const cats = inf.calzado.categorias.slice(0, 12);
  const maxCat = Math.max(...cats.map((c) => Math.abs(c.ganancia)), 1);
  const altoCat = Math.min(44, (y - M - 170) / Math.max(cats.length, 1));
  const anchoNombre = 170;
  const anchoValor = 120;
  const anchoBarraCat = ANCHO - anchoNombre - anchoValor - 16;
  for (const c of cats) {
    texto(recorta(c.nombre, anchoNombre - 10, 14, negrita), M, y - 20, 14, negrita, TINTA);
    texto(`${enteros(c.unidades)} pares`, M, y - 37, 12, normal, GRIS);
    const w = Math.max(2, (Math.abs(c.ganancia) / maxCat) * anchoBarraCat);
    caja(M + anchoNombre, y - 28, w, 18, c.ganancia < 0 ? ROJO : ACENTO);
    textoDer(pesos(c.ganancia), M + ANCHO, y - 24, 16, negrita, c.ganancia < 0 ? ROJO : TINTA);
    y -= altoCat;
  }
  y -= 16;
  caja(M, y - 110, ANCHO, 110, FONDO, LINEA);
  caja(M, y - 110, 10, 110, COLOR_CANAL.meli_fundas);
  texto("FUNDAS", M + 30, y - 34, 14, negrita, GRIS);
  texto(pesos(inf.fundas.ganancia), M + 30, y - 76, 34, negrita, inf.fundas.ganancia < 0 ? ROJO : VERDE);
  textoDer(`${enteros(inf.fundas.unidades)} piezas`, M + ANCHO - 20, y - 50, 16, normal, GRIS);
  textoDer("Mercado Libre y Amazon", M + ANCHO - 20, y - 74, 14, normal, GRIS);

  // ===========================================================================
  // 4 y 5. Los que más ganaron
  // ===========================================================================
  const tarjetas = (lista: ModeloDelInforme[], unidad: string, conFoto: boolean) => {
    const cols = 2;
    const gap = 16;
    const w = (ANCHO - gap) / cols;
    const h = Math.min(118, (y - M - 20) / Math.ceil(Math.max(lista.length, 1) / cols) - 12);
    lista.forEach((m, i) => {
      const x = M + (i % cols) * (w + gap);
      const yy = y - Math.floor(i / cols) * (h + 12);
      caja(x, yy - h, w, h, BLANCO, LINEA);
      const lado = conFoto ? h - 20 : 0;
      const xf = x + 10;
      const yf = yy - h + 10;
      const img = conFoto ? imagenes.get(m.modelo) : undefined;
      if (!conFoto) {
        // Sin foto (fundas): solo el lugar, grande, a la izquierda.
        const n = String(i + 1);
        pagina.drawCircle({ x: x + 34, y: yy - h / 2, size: 22, color: OSCURO });
        texto(n, x + 34 - ancho(n, 20, negrita) / 2, yy - h / 2 - 7, 20, negrita, BLANCO);
      } else if (img) {
        caja(xf, yf, lado, lado, BLANCO);
        const esc = Math.min(lado / img.width, lado / img.height);
        const iw = img.width * esc;
        const ih = img.height * esc;
        pagina.drawImage(img, { x: xf + (lado - iw) / 2, y: yf + (lado - ih) / 2, width: iw, height: ih });
      } else {
        caja(xf, yf, lado, lado, CREMA);
        const s = recorta(m.modelo, lado - 8, 16, negrita);
        texto(s, xf + (lado - ancho(s, 16, negrita)) / 2, yf + lado / 2 - 6, 16, negrita, ACENTO);
      }
      if (conFoto) {
        // El lugar.
        pagina.drawCircle({ x: xf + 12, y: yf + lado - 12, size: 12, color: OSCURO });
        const n = String(i + 1);
        texto(n, xf + 12 - ancho(n, 12, negrita) / 2, yf + lado - 16, 12, negrita, BLANCO);
      }
      const xt = conFoto ? xf + lado + 14 : x + 70;
      const anchoTexto = x + w - xt - 10;
      texto(recorta(conFoto ? m.modelo : `Diseño ${m.modelo}`, anchoTexto, 20, negrita), xt, yy - 32, 20, negrita, TINTA);
      if (conFoto) texto(recorta(m.categoria && !/^sin categor/i.test(m.categoria) ? m.categoria : "", anchoTexto, 11, normal), xt, yy - 48, 11, normal, GRIS);
      texto(recorta(pesos(m.ganancia), anchoTexto, 22, negrita), xt, yy - 78, 22, negrita, VERDE);
      texto(recorta(`${enteros(m.unidades)} ${unidad}${m.porUnidad != null ? ` · ${pesos(m.porUnidad)} c/u` : ""}`, anchoTexto, 12, normal), xt, yy - 98, 12, normal, GRIS);
    });
  };

  if (inf.calzado.top.length) {
    hoja("Los modelos que más ganaron", "Calzado");
    tarjetas(inf.calzado.top, "pares", true);
  }
  if (inf.fundas.top.length) {
    hoja("Las fundas que más ganaron", "Por diseño");
    tarjetas(inf.fundas.top, "piezas", false);
  }

  // Pie de página.
  paginas.forEach((pg, i) => {
    const s = ansi(`GETAC · Informe de resultados · ${Mes}`);
    pg.drawText(s, { x: M, y: 24, size: 10, font: normal, color: GRIS });
    const d = ansi(`${i + 1} / ${paginas.length}`);
    pg.drawText(d, { x: M + ANCHO - normal.widthOfTextAtSize(d, 10), y: 24, size: 10, font: normal, color: GRIS });
  });

  return doc.save();
}
