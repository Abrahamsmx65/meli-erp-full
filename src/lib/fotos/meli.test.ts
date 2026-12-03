import { describe, expect, it } from "vitest";
import { armarMapaFundas, fotoDeFunda, fotosDeItem, idDeFotoMeli, itemsPorLeer, urlFotoMeli } from "./meli";
import { fotoDe, esFunda } from "./resolver";
import { armarMapaFotos } from "./producto";

describe("fotos de MELI", () => {
  it("saca el id de la foto de la URL del thumbnail", () => {
    expect(idDeFotoMeli("http://http2.mlstatic.com/D_612345-MLM1234567890_012024-I.jpg")).toBe("612345-MLM1234567890_012024");
    expect(idDeFotoMeli("https://http2.mlstatic.com/D_NQ_NP_2X_99-MLM5_112025-F.webp")).toBe("99-MLM5_112025");
    expect(urlFotoMeli("99-MLM5_112025")).toBe("https://http2.mlstatic.com/D_99-MLM5_112025-O.jpg");
  });

  it("guarda la foto de la publicación y la de cada variación", () => {
    const f = fotosDeItem(
      { id: "MLM1", thumbnail_id: "1-MLM1_1", pictures: [{ id: "2-MLM1_1" }], variations: [{ id: 77, picture_ids: ["3-MLM1_1"] }] },
      10,
    );
    expect(f).toEqual({ f: "1-MLM1_1", v: { "77": "3-MLM1_1" }, en: 10 });
    expect(fotosDeItem({ id: "MLM2", pictures: [{ id: "5-MLM2_1" }] }, 1).f).toBe("5-MLM2_1");
  });

  it("lee primero lo nunca leído y luego lo viejo", () => {
    const g = { A: { f: "x", en: 0 }, B: { f: "y", en: 900 } };
    expect(itemsPorLeer(["A", "B", "C"], g, 1000, 500, 10)).toEqual(["C", "A"]);
  });

  it("arma las fundas por diseño y por diseño + celular, abiertas primero", () => {
    const items = { I1: { f: "1-MLM1_1", en: 0 }, I2: { f: "2-MLM2_1", en: 0 }, I3: { f: "3-MLM3_1", en: 0 } };
    const mapa = armarMapaFundas(
      [
        { sku: "499-iPad10-blk", item_id: "I1", estado: "closed" },
        { sku: "N-499-iPad10-blue", item_id: "I2", estado: "active" },
        { sku: "499-A24-4G", item_id: "I3", estado: "active" },
      ],
      items,
    );
    expect(mapa.disenos["499"]).toBe("2-MLM2_1");
    expect(mapa.modelos["499|IPAD10"]).toBe("2-MLM2_1");
    expect(fotoDeFunda(mapa, "499-A24-4G")).toBe(urlFotoMeli("3-MLM3_1"));
    expect(fotoDeFunda(mapa, "499")).toBe(urlFotoMeli("2-MLM2_1"));
  });
});

describe("una foto para cualquier cosa", () => {
  const calzado = armarMapaFotos(
    [{ modelo: "GT114", color: "BLK", url: "https://a/blk.jpg", activo: true }],
    [],
    [
      { modelo: "GT114", color: "BEIGE", url: "https://m/beige.jpg", activo: true },
      { modelo: "GT400", color: "BLK", url: "https://m/gt400.jpg", activo: true },
    ],
  );
  const fundas = { disenos: { "662": "9-MLM9_1" }, modelos: {} };
  const mapas = { calzado, fundas };

  it("Amazon gana y MELI llena lo que falta", () => {
    expect(fotoDe(mapas, { modelo: "GT114", color: "BLK" })).toBe("https://a/blk.jpg");
    expect(fotoDe(mapas, { modelo: "GT114", color: "BEIGE" })).toBe("https://m/beige.jpg");
    expect(fotoDe(mapas, { modelo: "GT114" })).toBe("https://a/blk.jpg");
    expect(fotoDe(mapas, { modelo: "GT400" })).toBe("https://m/gt400.jpg");
  });

  it("entiende SKU de calzado y de funda", () => {
    expect(fotoDe(mapas, { sku: "GT114-BEIGE-25-MX" })).toBe("https://m/beige.jpg");
    expect(fotoDe(mapas, { sku: "662-A07-BLK" })).toBe(urlFotoMeli("9-MLM9_1"));
    expect(fotoDe(mapas, { modelo: "662" })).toBe(urlFotoMeli("9-MLM9_1"));
    expect(esFunda("N-462-A57")).toBe(true);
    expect(esFunda("GT114")).toBe(false);
    expect(esFunda("MY2304")).toBe(false);
  });
});
