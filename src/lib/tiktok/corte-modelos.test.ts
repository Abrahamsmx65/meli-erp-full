import { describe, expect, it } from "vitest";
import {
  COLOR_REVUELTOS,
  colorDelSku,
  contarMuestras,
  etiquetaDeModelos,
  mismoFiltro,
  modelosDelPedido,
  normalizarColor,
  normalizarModelos,
  pedidosConModelos,
  pedidosDeMuestras,
  pedidosDeSoloModelos,
  pendientesPorModelo,
  resumirRetenidos,
} from "./corte-modelos";

const renglones = new Map([
  ["a", [{ sku: "GT148-CREAM-24-MX", cantidad: 1 }]],
  ["b", [{ sku: "GT148-BLK-25-MX", cantidad: 2 }, { sku: "GT148-CREAM-23-MX", cantidad: 1 }]],
  ["c", [{ sku: "GT148-BLK-25-MX", cantidad: 1 }, { sku: "GT114-BEIGE-24-MX", cantidad: 1 }]],
  ["d", [{ sku: "GT114-BEIGE-24-MX", cantidad: 1 }]],
  ["e", [{ sku: "(sin SKU)", cantidad: 1 }]],
  ["f", [{ sku: "GT148-BLK-25-MX", cantidad: 1 }, { sku: "(sin SKU)", cantidad: 1 }]],
]);

describe("corte por modelo", () => {
  it("entra solo lo que es de UN modelo del filtro; los revueltos se quedan para el general", () => {
    expect([...pedidosDeSoloModelos(renglones, ["gt148"])]).toEqual(["a", "b"]);
    expect([...pedidosDeSoloModelos(renglones, ["GT148", "GT114"])]).toEqual(["a", "b", "d"]);
    // Sin filtro entran todos.
    expect(pedidosDeSoloModelos(renglones, []).size).toBe(6);
  });

  it("resume los pendientes por modelo para el selector", () => {
    const r = pendientesPorModelo(renglones);
    expect(r.modelos).toEqual([
      { modelo: "GT148", pedidos: 2, pares: 4 },
      { modelo: "GT114", pedidos: 1, pares: 1 },
    ]);
    expect(r.revueltos).toEqual({ pedidos: 2, pares: 4 });
    expect(r.sinSku).toBe(1);
    // Por color: solo los de UN SKU; «b» trae dos SKU del GT148 y es revuelto del modelo.
    expect(r.colores).toEqual([
      { modelo: "GT114", color: "BEIGE", pedidos: 1, pares: 1 },
      { modelo: "GT148", color: "CREAM", pedidos: 1, pares: 1 },
    ]);
    expect(r.revueltosDeModelo).toEqual([{ modelo: "GT148", pedidos: 1, pares: 3 }]);
  });

  it("saca los modelos de un pedido y normaliza el filtro", () => {
    expect(modelosDelPedido([{ sku: "GT135-DK BROWN-26", cantidad: 1 }, { sku: "gt135-blk-24-mx", cantidad: 1 }])).toEqual(["GT135"]);
    expect(normalizarModelos([" gt148 ", "GT114", "gt148", "", "mal valor!"])).toEqual(["GT114", "GT148"]);
    expect(normalizarModelos("GT148")).toEqual([]);
  });

  it("nombra el filtro y compara dos filtros", () => {
    expect(etiquetaDeModelos(["GT148"])).toBe("solo GT148");
    expect(etiquetaDeModelos(["GT148", "GT114"])).toBe("solo GT114 y GT148");
    expect(etiquetaDeModelos([])).toBeNull();
    expect(etiquetaDeModelos(null)).toBeNull();
    expect(mismoFiltro(["GT148"], ["gt148"])).toBe(true);
    expect(mismoFiltro(null, [])).toBe(true);
    expect(mismoFiltro(["GT148"], null)).toBe(false);
    expect(mismoFiltro(["GT148"], ["GT148", "GT114"])).toBe(false);
  });
});

describe("corte por COLOR dentro de un modelo (dueño, 7-dic-2026)", () => {
  const r = new Map([
    ["blk1", [{ sku: "GT148-BLK-24-MX", cantidad: 1 }]],
    ["blk2", [{ sku: "GT148-BLK-24-MX", cantidad: 2 }]], // dos pares del MISMO SKU: no es revuelto
    ["blk3", [{ sku: "GT148-BLK-24-MX", cantidad: 1 }, { sku: "GT148-BLK-24-MX", cantidad: 1 }]], // mismo SKU en dos renglones
    ["dk", [{ sku: "GT148-DK BROWN-25-MX", cantidad: 1 }]],
    ["tallas", [{ sku: "GT148-BLK-24-MX", cantidad: 1 }, { sku: "GT148-BLK-25-MX", cantidad: 1 }]], // mismo color, otra talla: revuelto
    ["colores", [{ sku: "GT148-BLK-24-MX", cantidad: 1 }, { sku: "GT148-CREAM-24-MX", cantidad: 1 }]], // revuelto
    ["otro", [{ sku: "GT148-BLK-24-MX", cantidad: 1 }, { sku: "GT114-BEIGE-24-MX", cantidad: 1 }]], // varios modelos: al general
    ["gt114", [{ sku: "GT114-BEIGE-24-MX", cantidad: 1 }]],
  ]);

  it("un color toma solo los pedidos de UN SKU de ese color; dos pares del mismo SKU sí entran", () => {
    expect([...pedidosDeSoloModelos(r, ["GT148"], "blk")]).toEqual(["blk1", "blk2", "blk3"]);
    expect([...pedidosDeSoloModelos(r, ["GT148"], "DK BROWN")]).toEqual(["dk"]);
    expect([...pedidosDeSoloModelos(r, ["GT148"], "CREAM")]).toEqual([]);
  });

  it("«(revueltos)» toma los del modelo con dos o más SKU distintos; lo de varios modelos sigue al general", () => {
    expect([...pedidosDeSoloModelos(r, ["GT148"], COLOR_REVUELTOS)]).toEqual(["tallas", "colores"]);
    // Sin color, el corte por modelo de siempre.
    expect([...pedidosDeSoloModelos(r, ["GT148"])]).toEqual(["blk1", "blk2", "blk3", "dk", "tallas", "colores"]);
    // Con dos modelos el color no aplica.
    expect([...pedidosDeSoloModelos(r, ["GT148", "GT114"], "BLK")]).toHaveLength(7);
  });

  it("el selector cuenta por color y los revueltos del modelo", () => {
    const p = pendientesPorModelo(r);
    expect(p.colores).toEqual([
      { modelo: "GT148", color: "BLK", pedidos: 3, pares: 5 },
      { modelo: "GT114", color: "BEIGE", pedidos: 1, pares: 1 },
      { modelo: "GT148", color: "DK BROWN", pedidos: 1, pares: 1 },
    ]);
    expect(p.revueltosDeModelo).toEqual([{ modelo: "GT148", pedidos: 2, pares: 4 }]);
    expect(p.revueltos).toEqual({ pedidos: 1, pares: 2 });
  });

  it("normaliza, nombra y compara el filtro de color", () => {
    expect(colorDelSku("GT148-DK BROWN-24-MX")).toBe("DK BROWN");
    expect(normalizarColor(" blk ")).toBe("BLK");
    expect(normalizarColor("(Revueltos)")).toBe(COLOR_REVUELTOS);
    expect(normalizarColor("")).toBeNull();
    expect(normalizarColor("mal;valor")).toBeNull();
    expect(etiquetaDeModelos(["GT148"], "BLK")).toBe("solo GT148 · BLK");
    expect(etiquetaDeModelos(["GT148"], COLOR_REVUELTOS)).toBe("solo GT148 · revueltos (varios SKU)");
    expect(etiquetaDeModelos(["GT148", "GT114"], "BLK")).toBe("solo GT114 y GT148");
    expect(mismoFiltro(["GT148"], ["GT148"], "BLK", "blk")).toBe(true);
    expect(mismoFiltro(["GT148"], ["GT148"], "BLK", null)).toBe(false);
    expect(mismoFiltro(["GT148"], ["GT148"], COLOR_REVUELTOS, "BLK")).toBe(false);
  });
});

describe("corte de MUESTRAS", () => {
  const pendientes = [
    { orderId: "1", esMuestra: true },
    { orderId: "2", esMuestra: false },
    { orderId: "3" },
    { orderId: "4", esMuestra: true },
  ];

  it("con el filtro solo entran las muestras gratis; sin él, todas (revueltas)", () => {
    expect(pedidosDeMuestras(pendientes, true).map((p) => p.orderId)).toEqual(["1", "4"]);
    expect(pedidosDeMuestras(pendientes, false).map((p) => p.orderId)).toEqual(["1", "2", "3", "4"]);
  });

  it("cuenta cuántas muestras hay pendientes", () => {
    expect(contarMuestras(pendientes)).toBe(2);
    expect(contarMuestras([])).toBe(0);
  });
});

describe("modelos RETENIDOS (preventa, 23-nov-2026)", () => {
  it("un pedido con ALGÚN par del modelo retenido se queda fuera, también el revuelto", () => {
    expect([...pedidosConModelos(renglones, ["gt148"])]).toEqual(["a", "b", "c", "f"]);
    expect([...pedidosConModelos(renglones, ["GT114"])]).toEqual(["c", "d"]);
    // Sin lista no se retiene nada.
    expect(pedidosConModelos(renglones, []).size).toBe(0);
    expect(pedidosConModelos(renglones, ["mal valor!"]).size).toBe(0);
  });

  it("resume lo retenido para la pantalla: pedidos, pares del pedido completo y por modelo", () => {
    const retenidos = pedidosConModelos(renglones, ["GT148"]);
    const r = resumirRetenidos(renglones, ["GT148"], retenidos);
    expect(r.modelos).toEqual(["GT148"]);
    expect(r.pedidos).toBe(4);
    // a: 1, b: 3, c: 2, f: 2 = 8 pares en los pedidos retenidos…
    expect(r.pares).toBe(8);
    // …de los cuales 6 son del GT148 (c y f llevan 1 par de otra cosa).
    expect(r.porModelo).toEqual([{ modelo: "GT148", pedidos: 4, pares: 6 }]);
  });

  it("un modelo retenido sin pedidos sale en cero", () => {
    const r = resumirRetenidos(renglones, ["GT999"], pedidosConModelos(renglones, ["GT999"]));
    expect(r).toEqual({ modelos: ["GT999"], pedidos: 0, pares: 0, porModelo: [{ modelo: "GT999", pedidos: 0, pares: 0 }] });
  });
});
