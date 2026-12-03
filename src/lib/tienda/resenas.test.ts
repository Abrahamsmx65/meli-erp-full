import { describe, expect, it } from "vitest";
import { interpretarResenasItem, juntarResenas, tocaLeer } from "./resenas";

const crudo = (total: number, promedio: number, textos: [string, number, string][]) => ({
  paging: { total },
  rating_average: promedio,
  rating_levels: { five_star: total - 1, four_star: 1, three_star: 0, two_star: 0, one_star: 0 },
  reviews: textos.map(([content, rate, date_created], i) => ({ id: `${content}-${i}`, content, rate, date_created, status: "published", title: "Bien" })),
});

describe("interpretarResenasItem", () => {
  it("lee promedio, niveles y solo las reseñas con texto", () => {
    const l = interpretarResenasItem({
      ...crudo(10, 4.66, [["Muy cómodas", 5, "2026-11-01"]]),
      reviews: [
        { id: 1, content: "Muy cómodas", rate: 5, status: "published", date_created: "2026-11-01" },
        { id: 2, content: "", rate: 4 },
        { id: 3, content: "Oculta", rate: 1, status: "hidden" },
      ],
    });
    expect(l.promedio).toBe(4.7);
    expect(l.total).toBe(10);
    expect(l.niveles["5"]).toBe(9);
    expect(l.resenas.map((r) => r.texto)).toEqual(["Muy cómodas"]);
  });
  it("sin opiniones no inventa promedio", () => {
    const l = interpretarResenasItem({ paging: { total: 0 }, rating_average: 0, reviews: [] });
    expect(l.promedio).toBeNull();
    expect(l.total).toBe(0);
  });
});

describe("juntarResenas", () => {
  it("toma el promedio de la publicación con más opiniones y no repite reseñas", () => {
    const a = interpretarResenasItem(crudo(5, 4.2, [["Buenas", 4, "2026-10-01"]]));
    const b = interpretarResenasItem(crudo(40, 4.8, [["Buenas", 4, "2026-10-01"], ["Excelentes", 5, "2026-11-20"]]));
    const m = juntarResenas([a, b], "2026-12-03T00:00:00Z");
    expect(m.promedio).toBe(4.8);
    expect(m.total).toBe(40);
    expect(m.resenas.map((r) => r.texto)).toEqual(["Excelentes", "Buenas"]);
  });
  it("sin lecturas queda vacío", () => {
    const m = juntarResenas([], "x");
    expect(m.total).toBe(0);
    expect(m.promedio).toBeNull();
  });
});

describe("tocaLeer", () => {
  it("una vez al día", () => {
    const ahora = Date.parse("2026-12-03T12:00:00Z");
    expect(tocaLeer(undefined, ahora)).toBe(true);
    expect(tocaLeer({ leidoEn: "2026-12-03T01:00:00Z" }, ahora)).toBe(false);
    expect(tocaLeer({ leidoEn: "2026-12-02T11:00:00Z" }, ahora)).toBe(true);
  });
});
