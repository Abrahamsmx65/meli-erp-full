import { describe, expect, it } from "vitest";
import { armarEstimador, estimarCaja, vistaValida, vistasUnicas, type MedidaVista } from "./medidas-cajas";

const v = (o: Partial<MedidaVista>): MedidaVista => ({ modelo: "GT129", paresPorCaja: 24, m3: 0.0694, orden: 240, ...o });

describe("medidas de caja: exacta, por pares y parecidas", () => {
  const e = armarEstimador(
    [
      v({}),
      v({ orden: 255, m3: 0.0731 }), // embarque más nuevo: manda
      v({ modelo: "GT154", paresPorCaja: 48, m3: 0.0588, orden: 250 }),
      v({ modelo: "GT252", paresPorCaja: 24, m3: 0.222, orden: 270 }),
      v({ modelo: "GT253", paresPorCaja: 24, m3: 0.197, orden: 270 }),
      v({ modelo: "GT148", paresPorCaja: 18528, m3: 68.07, orden: 277, soloPorPar: true }),
    ],
    {
      categorias: [["GT252", "Botas mujer"], ["GT253", "BOTAS MUJER"], ["GT400", "botas  mujer"], ["GT129", "CORCHO"]],
      fabricas: [["GT129", "CHAOZHOU"], ["GT154", "CHAOZHOU"], ["GT154", "CHAOZHOU"]],
    },
  );

  it("misma caja: la del embarque más nuevo; el CBM de la proforma manda", () => {
    expect(estimarCaja(e, { modelo: "gt129", paresPorCaja: 24 })).toEqual({ m3: 0.0731, nivel: "exacta" });
    expect(estimarCaja(e, { modelo: "GT129", paresPorCaja: 24, cbmCaja: 0.08 })).toEqual({ m3: 0.08, nivel: "exacta" });
  });

  it("mismo modelo con otros pares: se multiplica por los pares", () => {
    const r = estimarCaja(e, { modelo: "GT129", paresPorCaja: 48 });
    expect(r.nivel).toBe("por_pares");
    // mediana de 0.0694/24 y 0.0731/24, por 48
    expect(r.m3).toBeCloseTo(((0.0694 + 0.0731) / 2 / 24) * 48, 6);
    // el costeo de la fábrica solo da m³ por par
    const c = estimarCaja(e, { modelo: "GT148", paresPorCaja: 48 });
    expect(c.nivel).toBe("por_pares");
    expect(c.m3).toBeCloseTo((68.07 / 18528) * 48, 6);
  });

  it("modelo que nunca viajó: su categoría, luego su fábrica, luego todo el calzado", () => {
    const cat = estimarCaja(e, { modelo: "GT400", paresPorCaja: 24, fabrica: "CHAOZHOU" });
    expect(cat.nivel).toBe("parecidas");
    expect(cat.m3).toBeCloseTo(((0.222 + 0.197) / 2 / 24) * 24, 6);
    const fab = estimarCaja(e, { modelo: "GT500", paresPorCaja: 48, fabrica: "chaozhou" });
    expect(fab.m3).toBeCloseTo((((0.0694 + 0.0731) / 2 / 24 + 0.0588 / 48) / 2) * 48, 6);
    const gen = estimarCaja(e, { modelo: "GT600", paresPorCaja: 10, fabrica: "OTRA" });
    expect(gen.nivel).toBe("parecidas");
    expect(gen.m3).toBeCloseTo(e.general! * 10, 9);
  });

  it("sin categoría propia: fábrica + categoría de MELI, luego la categoría de MELI", () => {
    const m = armarEstimador(
      [
        v({ modelo: "A1", paresPorCaja: 48, m3: 0.096 }), // 2 L/par, sandalia de F1
        v({ modelo: "A2", paresPorCaja: 48, m3: 0.096 }),
        v({ modelo: "B1", paresPorCaja: 48, m3: 0.192 }), // 4 L/par, sandalia de F2
        v({ modelo: "B2", paresPorCaja: 48, m3: 0.192 }),
        v({ modelo: "B3", paresPorCaja: 48, m3: 0.192 }),
        v({ modelo: "C1", paresPorCaja: 24, m3: 0.24 }), // 10 L/par, bota de F1
        v({ modelo: "C2", paresPorCaja: 24, m3: 0.24 }),
      ],
      {
        categoriasMeli: [["A1", "Sandalias"], ["A2", "Sandalias"], ["B1", "Sandalias"], ["B2", "Sandalias"], ["B3", "Sandalias"], ["C1", "Botas"], ["C2", "Botas"], ["N1", "Sandalias"], ["N2", "Botas"]],
        fabricas: [["A1", "F1"], ["A2", "F1"], ["B1", "F2"], ["B2", "F2"], ["B3", "F2"], ["C1", "F1"], ["C2", "F1"]],
      },
    );
    // sandalia nueva de F1: las sandalias de F1 (2 L), no todas las sandalias (4 L) ni toda F1
    expect(estimarCaja(m, { modelo: "N1", paresPorCaja: 48, fabrica: "F1" }).m3).toBeCloseTo(0.096, 6);
    // sandalia nueva de una fábrica desconocida: todas las sandalias
    expect(estimarCaja(m, { modelo: "N1", paresPorCaja: 48, fabrica: "F9" }).m3).toBeCloseTo(0.192, 6);
    // bota nueva de F2 (que solo hace sandalias): las botas, no la fábrica
    expect(estimarCaja(m, { modelo: "N2", paresPorCaja: 24, fabrica: "F2" }).m3).toBeCloseTo(0.24, 6);
  });

  it("las cajas de resto (22, 113 pares) no ensucian el m³ por par del modelo", () => {
    const m = armarEstimador([
      v({ modelo: "GT114", paresPorCaja: 48, m3: 0.1389 }),
      v({ modelo: "GT114", paresPorCaja: 22, m3: 0.1663 }),
      v({ modelo: "GT114", paresPorCaja: 113, m3: 0.1663 }),
      v({ modelo: "GT114", paresPorCaja: 143, m3: 0.1663 }),
    ]);
    expect(estimarCaja(m, { modelo: "GT114", paresPorCaja: 24 }).m3).toBeCloseTo(0.1389 / 2, 6);
    // la caja de resto sí vale como caja exacta de esos pares
    expect(estimarCaja(m, { modelo: "GT114", paresPorCaja: 22 })).toEqual({ m3: 0.1663, nivel: "exacta" });
  });

  it("sin nada visto no inventa; lo absurdo no cuenta", () => {
    expect(estimarCaja(armarEstimador([]), { modelo: "GT1", paresPorCaja: 24 })).toEqual({ m3: null, nivel: "sin_medida" });
    expect(vistaValida(v({ paresPorCaja: 500.8 }))).toBe(false); // el peso leído como pares
    expect(vistaValida(v({ m3: 3 }))).toBe(false);
    expect(vistaValida(v({ m3: 0.001 }))).toBe(false);
    expect(vistasUnicas([v({}), v({ m3: 0.06941 }), v({ paresPorCaja: 0 })])).toHaveLength(1);
  });
});
