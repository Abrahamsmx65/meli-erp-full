import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { PDFDocument, StandardFonts } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { compactarBytesPdf, compactarPdf } from "./compactar";

const ttf = readFileSync(join(process.cwd(), "src/fonts/roboto-condensed-bold.ttf"));

/** Una «guía» sintética: A6 con la fuente COMPLETA incrustada (como las de TikTok) y un texto distinto. */
async function guiaSintetica(texto: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const fuente = await doc.embedFont(ttf, { subset: false });
  const p = doc.addPage([297.64, 419.53]);
  p.drawText(texto, { x: 20, y: 300, size: 18, font: fuente });
  p.drawText("J&T Express · MX", { x: 20, y: 270, size: 10, font: fuente });
  p.drawRectangle({ x: 20, y: 100, width: 200, height: 60, borderWidth: 1 });
  return doc.save();
}

/** El armado del tomo tal como lo hace `pdfEtiquetasDelCorte`: cada guía incrustada en una hoja 4 × 6 y un estampado encima. */
async function tomoSintetico(guias: Uint8Array[]): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const sello = await doc.embedFont(StandardFonts.Helvetica);
  let n = 0;
  for (const g of guias) {
    const origen = await PDFDocument.load(g);
    const [inc] = await doc.embedPdf(origen, [0]);
    const pagina = doc.addPage([288, 432]);
    pagina.drawPage(inc, { x: 0, y: 26, width: 288, height: 406 });
    pagina.drawText(`#${++n} · GT148-BLK-24-MX`, { x: 6, y: 5, size: 7, font: sello });
  }
  return doc;
}

/** true si hay `pdftoppm` (poppler) para comparar el render; en el build de Vercel no está. */
const hayPdftoppm = (() => {
  try {
    execFileSync("pdftoppm", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** md5 del render en gris a 50 dpi; sin `pdftoppm`, una marca fija para que la comparación no decida nada. */
function renderMd5(bytes: Uint8Array, nombre: string): string {
  if (!hayPdftoppm) return "sin-pdftoppm";
  const dir = mkdtempSync(join(tmpdir(), "compactar-"));
  const ruta = join(dir, nombre);
  writeFileSync(ruta, bytes);
  const salida = execFileSync("pdftoppm", ["-r", "50", "-gray", ruta], { maxBuffer: 64 * 1024 * 1024 });
  return execFileSync("md5sum", { input: salida }).toString().split(" ")[0];
}

describe("compactarPdf", () => {
  it("deja UNA copia de la fuente que cada guía traía y el PDF se ve igual", async () => {
    const guias = await Promise.all(Array.from({ length: 12 }, (_, i) => guiaSintetica(`Pedido 58679704845972${i}`)));
    const pesoGuia = guias[0].length;
    const doc = await tomoSintetico(guias);
    const sinCompactar = await doc.save();
    const antes = renderMd5(sinCompactar, "antes.pdf");

    const r = await compactarPdf(doc);
    const compactado = await doc.save();
    expect(r.quitados).toBeGreaterThan(10);
    expect(doc.getPageCount()).toBe(12);
    // Doce fuentes completas (~170 KB cada una) se vuelven una: el tomo pesa
    // poco más que una guía, no doce.
    expect(compactado.length).toBeLessThan(sinCompactar.length / 4);
    expect(compactado.length).toBeLessThan(pesoGuia * 2);

    const releido = await PDFDocument.load(compactado);
    expect(releido.getPageCount()).toBe(12);
    // Lo impreso es idéntico píxel por píxel (pdftoppm en gris a 50 dpi).
    expect(renderMd5(compactado, "despues.pdf")).toBe(antes);
  });

  it("no junta páginas idénticas ni toca un PDF sin repetidos", async () => {
    const doc = await PDFDocument.create();
    const fuente = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 3; i++) doc.addPage([288, 432]).drawText("igual", { x: 10, y: 10, size: 9, font: fuente });
    // pdf-lib nombra el recurso de la fuente distinto en cada hoja, así que
    // ni los contenidos se repiten: no hay nada que juntar y nada cambia.
    const r = await compactarPdf(doc);
    expect(doc.getPageCount()).toBe(3);
    expect(r.quitados).toBe(0);
    const releido = await PDFDocument.load(await doc.save());
    expect(releido.getPageCount()).toBe(3);
  });

  it("dos hojas iguales siguen siendo dos hojas aunque compartan todo lo demás", async () => {
    const guias = await Promise.all([guiaSintetica("misma guia"), guiaSintetica("misma guia"), guiaSintetica("misma guia")]);
    const doc = await tomoSintetico(guias);
    const r = await compactarPdf(doc);
    expect(r.quitados).toBeGreaterThan(0);
    expect(doc.getPageCount()).toBe(3);
    const releido = await PDFDocument.load(await doc.save());
    expect(releido.getPageCount()).toBe(3);
    expect(releido.getPage(2).getSize()).toEqual({ width: 288, height: 432 });
  });

  it("varios tomos unidos con copyPages y compactados pesan como uno y se ven igual", async () => {
    const tomos: Uint8Array[] = [];
    for (let t = 0; t < 3; t++) {
      const guias = await Promise.all(Array.from({ length: 4 }, (_, i) => guiaSintetica(`Tomo ${t} pedido ${i}`)));
      const doc = await tomoSintetico(guias);
      await compactarPdf(doc);
      tomos.push(await doc.save());
    }
    const pesoTomo = tomos[0].length;
    const todo = await PDFDocument.create();
    for (const t of tomos) {
      const origen = await PDFDocument.load(t);
      for (const p of await todo.copyPages(origen, origen.getPageIndices())) todo.addPage(p);
    }
    const antes = renderMd5(await todo.save(), "unido.pdf");
    const r = await compactarPdf(todo);
    const bytes = await todo.save();
    expect(r.quitados).toBeGreaterThan(0);
    expect(todo.getPageCount()).toBe(12);
    expect(bytes.length).toBeLessThan(pesoTomo * 1.6);
    expect(renderMd5(bytes, "unido-compacto.pdf")).toBe(antes);
  });

  it("compacta unos bytes ya guardados", async () => {
    const guias = await Promise.all([guiaSintetica("uno"), guiaSintetica("dos"), guiaSintetica("tres")]);
    const bytes = await (await tomoSintetico(guias)).save();
    const { bytes: chicos, resultado } = await compactarBytesPdf(bytes);
    expect(resultado.quitados).toBeGreaterThan(0);
    expect(chicos.length).toBeLessThan(bytes.length / 2);
  });
});
