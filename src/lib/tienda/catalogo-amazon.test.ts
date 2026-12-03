import { describe, expect, it } from "vitest";
import { agruparAmazon, armarCatalogoAmazon, esModeloVigente, preciosTikTokPorModelo, SIN_CATEGORIA, stockPorModelo } from "./catalogo-amazon";

const filas = [
  { seller_sku: "GT135-BEIGE-23-MX", asin: "B1", estado: "Inactive", titulo: "Zueco GETAC (Beige, measurement_23)" },
  { seller_sku: "GT135-BEIGE-25-MX", asin: "B2", estado: "Active", titulo: null },
  { seller_sku: "GT135-DK BROWN-24-MX", asin: "D1", estado: "Inactive", titulo: null },
  { seller_sku: "GT128-23-BLK-MX", asin: "N1", estado: "Inactive", titulo: "Bota" },
  { seller_sku: "499-IPAD10-BLK", asin: "F1", estado: "Active", titulo: "Funda" },
  { seller_sku: "GT074-BLUE-25-MX", asin: "V1", estado: "Active", titulo: "Viejo" },
];

describe("catálogo completo desde Amazon", () => {
  it("los GT hasta el 100 son viejos; otros prefijos entran", () => {
    expect([esModeloVigente("GT100"), esModeloVigente("GT101"), esModeloVigente("GT074"), esModeloVigente("MY2304")]).toEqual([false, true, false, true]);
  });

  it("agrupa por modelo y color, activas primero, sin fundas", () => {
    const m = agruparAmazon(filas);
    expect(m.map((x) => x.modelo)).toEqual(["GT128", "GT135"]);
    const beige = m[1].colores.find((c) => c.codigo === "BEIGE")!;
    expect(beige.asins).toEqual(["B2", "B1"]);
    expect(beige.skus).toEqual(["GT135-BEIGE-25-MX", "GT135-BEIGE-23-MX"]);
    expect(beige.tallas).toEqual(["23", "25"]);
    expect(m[0].colores[0]).toMatchObject({ codigo: "BLK", tallas: ["23"], activo: false });
  });

  it("pregunta por TODOS los ASINs del color, no solo dos (GT135 Negro: las fotos propias estaban en la 25 y la 28)", () => {
    const m = agruparAmazon([
      { seller_sku: "GT135-BLK-23-MX", asin: "K23", estado: "Inactive", titulo: null },
      { seller_sku: "GT135-BLK-24-MX", asin: "K24", estado: "Inactive", titulo: null },
      { seller_sku: "GT135-BLK-25-MX", asin: "K25", estado: "Inactive", titulo: null },
      { seller_sku: "GT135-BLK-28-MX", asin: "K28", estado: "Active", titulo: null },
      { seller_sku: "GT135-BEIGE-26-MX", asin: "G26", estado: "Active", titulo: null },
    ]);
    const negro = m[0].colores.find((c) => c.codigo === "BLK")!;
    expect(negro.asins).toEqual(["K28", "K23", "K24", "K25"]);
    const beige = ["beige1.jpg", "beige2.jpg"];
    const fichas = new Map([
      ["G26", { f: beige, c: null, t: null }],
      ["K28", { f: beige, c: null, t: null }],
      ["K23", { f: beige, c: null, t: null }],
      ["K24", { f: beige, c: null, t: null }],
      ["K25", { f: ["negro1.jpg", "negro2.jpg"], c: null, t: null }],
    ]);
    const r = armarCatalogoAmazon(m, fichas, new Map());
    expect(r[0].colores.find((c) => c.color === "Negro")?.fotos).toEqual(["negro1.jpg", "negro2.jpg"]);
    expect(r[0].colores.find((c) => c.color === "Beige")?.fotos).toEqual(beige);
  });

  it("mandan las fotos CAPTURADAS en la publicación de cada talla; el catálogo público solo es respaldo (GT135, 3-dic-2026)", () => {
    const m = agruparAmazon([
      { seller_sku: "GT135-BLK-23-MX", asin: "K23", estado: "Inactive", titulo: null },
      { seller_sku: "GT135-BLK-25-MX", asin: "K25", estado: "Inactive", titulo: null },
      { seller_sku: "GT135-DK BROWN-24-MX", asin: "D24", estado: "Inactive", titulo: null },
      { seller_sku: "GT135-BEIGE-26-MX", asin: "G26", estado: "Active", titulo: null },
    ]);
    const beige = ["beige1.jpg", "beige2.jpg"];
    // El catálogo público ya presta el beige a TODAS las tallas del negro; lo propio solo vive en la ficha capturada de la 25.
    const fichas = new Map([
      ["G26", { f: beige, c: null, t: null, p: beige }],
      ["K23", { f: beige, c: null, t: null, p: [] }],
      ["K25", { f: beige, c: null, t: null, p: ["negro1.jpg", "negro2.jpg"] }],
      // Café oscuro sin foto propia en ninguna talla: se queda con el respaldo del catálogo.
      ["D24", { f: beige, c: null, t: null, p: [] }],
    ]);
    const r = armarCatalogoAmazon(m, fichas, new Map());
    const de = (color: string) => r[0].colores.find((c) => c.color === color)?.fotos;
    expect(de("Negro")).toEqual(["negro1.jpg", "negro2.jpg"]);
    expect(de("Beige")).toEqual(beige);
    expect(de("Café oscuro")).toEqual(beige);
  });

  it("solo con fotos, categoría del ERP y si no la de Amazon", () => {
    const m = agruparAmazon(filas);
    const fichas = new Map([
      ["B2", { f: ["beige.jpg"], c: "Zuecos", t: null }],
      ["D1", { f: [], c: null, t: null }],
      ["N1", { f: ["negro.jpg"], c: null, t: null }],
    ]);
    const r = armarCatalogoAmazon(m, fichas, new Map([["GT135", "CORCHO"]]));
    expect(r.map((p) => [p.modelo, p.categoria])).toEqual([
      ["GT128", SIN_CATEGORIA],
      ["GT135", "CORCHO"],
    ]);
    // El café oscuro no tiene fotos: no sale.
    expect(r[1].colores.map((c) => c.color)).toEqual(["Beige"]);
    expect(r[1].titulo).toBe("Zueco GETAC");
    expect(r[1].activo).toBe(true);
    const sinErp = armarCatalogoAmazon(m, fichas, new Map());
    expect(sinErp[1].categoria).toBe("ZUECOS");
  });

  it("marca lo oculto y suma bodega y mar por modelo", () => {
    const stock = stockPorModelo([
      { sku: "GT135-BEIGE-23-MX", enBodega: 24, enCamino: 0 },
      { sku: "GT135-BLK-24-MX", enBodega: 6, enCamino: 120 },
      { sku: "GT128-BLK-23-MX", enBodega: -2, enCamino: 0 },
    ], [{ sku: "GT135-BEIGE-24-MX", saldo: 7 }, { sku: "GT135-BLK-24-MX", saldo: -1 }]);
    expect(stock.get("GT135")).toEqual({ bodega: 30, mar: 120, tiktok: 7 });
    expect(stock.get("GT128")).toEqual({ bodega: 0, mar: 0, tiktok: 0 });
    const fichas = new Map([["B2", { f: ["b.jpg"], c: null, t: null }], ["N1", { f: ["n.jpg"], c: null, t: null }]]);
    const r = armarCatalogoAmazon(agruparAmazon(filas), fichas, new Map(), new Map(), { ocultos: new Set(["GT128"]), stock });
    expect(r.map((p) => [p.modelo, p.oculto, p.bodega, p.mar, p.tiktok, p.total])).toEqual([
      ["GT128", true, 0, 0, 0, 0],
      ["GT135", false, 30, 120, 7, 157],
    ]);
  });

  it("pone el precio de la lista de TikTok: «Mi precio» manda, si no el relámpago de MELI", () => {
    const precios = preciosTikTokPorModelo(
      [
        { modelo: "GT135", precio_relampago: 299, pares_relampago: 40, neto_relampago: 220 },
        { modelo: "GT128", precio_relampago: 399, pares_relampago: 10, neto_relampago: 300 },
      ],
      [{ modelo: "GT128", precio: 450, quitar_retencion: false }],
    );
    expect(precios.get("GT128")?.normal).toBe(450);
    const gt135 = precios.get("GT135")!;
    expect(gt135.live).toBeLessThan(gt135.normal);
    expect(gt135.campana).toBeGreaterThan(gt135.normal);
    const fichas = new Map([["B2", { f: ["b.jpg"], c: null, t: null }]]);
    const r = armarCatalogoAmazon(agruparAmazon(filas), fichas, new Map(), new Map(), { precios });
    expect(r.find((p) => p.modelo === "GT135")).toMatchObject({ precioDesde: gt135.normal, precios: gt135 });
  });
  it("dos códigos con el mismo nombre en español son un solo color", () => {
    const m = agruparAmazon([
      { seller_sku: "GT134-BLK-24-MX", asin: "K1", estado: "Active", titulo: null },
      { seller_sku: "GT134-BLACK-23-MX", asin: "K2", estado: "Inactive", titulo: null },
    ]);
    const fichas = new Map([
      ["K1", { f: ["negro1.jpg"], c: null, t: null }],
      ["K2", { f: ["negro2.jpg"], c: null, t: null }],
    ]);
    const [p] = armarCatalogoAmazon(m, fichas, new Map());
    expect(p.colores.map((c) => [c.color, c.tallas, c.fotos])).toEqual([["Negro", ["23", "24"], ["negro1.jpg"]]]);
  });
});
