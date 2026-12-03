import { describe, expect, it } from "vitest";
import { armarConsolidado, type BloqueCanal } from "./consolidado";
import { esFunda, informeInversionistas } from "./consolidado-inversionistas";
import { pdfDelConsolidado } from "./consolidado-pdf";

function bloque(over: Partial<BloqueCanal> & Pick<BloqueCanal, "canal">): BloqueCanal {
  return {
    unidades: 100, ordenes: 90, ventaBruta: 10_000, neto: 6_300, fuenteNeto: "prueba", coberturaNeto: 1,
    descuentos: [], desglosePlataforma: { comision: 1_500, envio: 1_800, isr: 100, iva: 300, otros: 0, ajusteLiquidacion: 0 },
    devoluciones: 0, devolucionesIncluidasEnNeto: 0, costoRecuperado: 0, costoProducto: 2_500, unidadesConCosto: 100,
    adsPorModelo: 0, adsGenerales: 0, gastos: [],
    porModelo: [], avisos: ["un aviso que el informe NO enseña"], exacto: true, ...over,
  };
}

const cns = armarConsolidado({
  periodo: "2026-11", desde: "2026-11-01", hasta: "2026-11-30", generadoEn: "2026-12-02T00:00:00Z",
  bloques: [
    bloque({
      canal: "meli_calzado",
      porModelo: [
        { modelo: "GT135", categoria: "CORCHO", unidades: 60, importe: 6_000, neto: 4_000, costo: 1_500, ads: 0 },
        { modelo: "GT148", categoria: "UGG PANTUFLAS", unidades: 40, importe: 4_000, neto: 2_300, costo: 1_000, ads: 0 },
      ],
    }),
    bloque({
      canal: "meli_fundas",
      porModelo: [
        { modelo: "499", categoria: "Fundas", unidades: 70, importe: 7_000, neto: 4_500, costo: 1_800, ads: 0 },
        { modelo: "N-462", categoria: null, unidades: 30, importe: 3_000, neto: 1_800, costo: 700, ads: 0 },
      ],
    }),
    bloque({
      canal: "amazon",
      porModelo: [
        { modelo: "GT135", categoria: "CORCHO", unidades: 50, importe: 5_000, neto: 3_000, costo: 1_250, ads: 0 },
        { modelo: "601", categoria: "Fundas", unidades: 40, importe: 4_000, neto: 2_500, costo: 1_000, ads: 0 },
        { modelo: "X1", categoria: null, unidades: 10, importe: 1_000, neto: 800, costo: 250, ads: 0 },
      ],
    }),
  ],
});

describe("informeInversionistas", () => {
  const inf = informeInversionistas(cns);

  it("cuánto se ganó en cada lugar, de más a menos", () => {
    expect(inf.lugares.map((l) => l.nombre)).toHaveLength(3);
    expect(inf.lugares.reduce((a, l) => a + l.ganancia, 0)).toBeCloseTo(cns.total.utilidadAntesGastosEmpresariales, 2);
    for (let i = 1; i < inf.lugares.length; i++) expect(inf.lugares[i - 1].ganancia).toBeGreaterThanOrEqual(inf.lugares[i].ganancia);
  });

  it("separa calzado y fundas: la categoría manda y, sin ella, el canal", () => {
    expect(inf.fundas.top.map((m) => m.modelo).sort()).toEqual(["499", "601", "N-462"]);
    expect(inf.calzado.top.map((m) => m.modelo)).toEqual(expect.arrayContaining(["GT135", "GT148", "X1"]));
    expect(inf.calzado.categorias.map((c) => c.nombre)).toEqual(expect.arrayContaining(["CORCHO", "UGG PANTUFLAS", "Otros"]));
    // GT135 suma sus dos canales.
    expect(inf.calzado.top[0]).toMatchObject({ modelo: "GT135", unidades: 110 });
    expect(inf.calzado.ganancia + inf.fundas.ganancia).toBeCloseTo(cns.porModelo.reduce((a, m) => a + (m.ganancia ?? 0), 0), 2);
  });

  it("esFunda", () => {
    expect(esFunda({ categoria: "Fundas", canales: ["amazon"] })).toBe(true);
    expect(esFunda({ categoria: "Sin categoría", canales: ["meli_fundas"] })).toBe(true);
    expect(esFunda({ categoria: "Sin categoría", canales: ["amazon"] })).toBe(false);
    expect(esFunda({ categoria: "CORCHO", canales: ["meli_fundas"] })).toBe(false);
  });

  it("el PDF sale con y sin fotos, y no lleva avisos", async () => {
    const sin = await pdfDelConsolidado(cns, { preliminar: true });
    expect(new TextDecoder().decode(sin.slice(0, 5))).toBe("%PDF-");
    // PNG de 1×1 válido.
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const con = await pdfDelConsolidado(cns, { fotos: new Map([["GT135", png], ["GT148", new Uint8Array([1, 2, 3])]]) });
    expect(new TextDecoder().decode(con.slice(0, 5))).toBe("%PDF-");
    expect(new TextDecoder("latin1").decode(con)).not.toContain("un aviso que el informe");
  });
});

describe("fotoReducida", () => {
  it("pide la foto de Amazon a 300 px y deja las demás tal cual", async () => {
    const { fotoReducida } = await import("./fotos-informe");
    expect(fotoReducida("https://m.media-amazon.com/images/I/91D2rYh2WEL.jpg")).toBe("https://m.media-amazon.com/images/I/91D2rYh2WEL._AC_SL300_.jpg");
    expect(fotoReducida("https://m.media-amazon.com/images/I/91D2rYh2WEL._AC_SL1500_.jpg")).toBe("https://m.media-amazon.com/images/I/91D2rYh2WEL._AC_SL300_.jpg");
    expect(fotoReducida("https://p16.tiktokcdn.com/foto.png")).toBe("https://p16.tiktokcdn.com/foto.png");
  });
});

describe("guardadoSirveParaCorte", () => {
  it("congela lo guardado solo si está vigente y trae todos los canales", async () => {
    const { guardadoSirveParaCorte } = await import("./consolidado-cargar");
    // Noviembre sin TikTok: le falta un canal.
    expect(guardadoSirveParaCorte(cns, true)).toBe(false);
    const conTikTok = { ...cns, canales: [...cns.canales, { ...cns.canales[0], canal: "tiktok" as const }] };
    expect(guardadoSirveParaCorte(conTikTok, true)).toBe(true);
    expect(guardadoSirveParaCorte(conTikTok, false)).toBe(false);
    expect(guardadoSirveParaCorte(null, true)).toBe(false);
    const sinCalzado = { ...conTikTok, canales: conTikTok.canales.filter((c) => c.canal !== "meli_calzado") };
    expect(guardadoSirveParaCorte(sinCalzado, true)).toBe(false);
    expect(guardadoSirveParaCorte({ ...cns, hasta: "2026-08-31" }, true)).toBe(true);
  });
});

describe("unidadesPorCanal", () => {
  it("cada modelo dice cuánto vendió en cada canal", () => {
    const gt135 = cns.porModelo.find((m) => m.modelo === "GT135")!;
    expect(gt135.unidadesPorCanal).toEqual({ meli_calzado: 60, amazon: 50 });
    expect(Object.values(gt135.unidadesPorCanal!).reduce((a, b) => a + b, 0)).toBe(gt135.unidades);
    expect(cns.porModelo.find((m) => m.modelo === "499")!.unidadesPorCanal).toEqual({ meli_fundas: 70 });
  });
});
