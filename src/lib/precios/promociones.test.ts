import { describe, expect, it } from "vitest";
import { clasificarPromo, minimoCreible, modeloDeSku, ofertaAmazon, ordenarPlan, planDePromo, precioMinimoAmazon, redondear99, stockParaRelampago, precioPropuestoAceptable, esPrecioNoCreible, esErrorDePares, incumplePrecio } from "./promociones";

const obj = { modelo: "GT253", relampago: 549.99, normal: 585.99, pvpDeal: 899.99 };

describe("redondear99", () => {
  it("sube al .99 del mismo peso", () => {
    expect(redondear99(532.49)).toBe(532.99);
    expect(redondear99(585.74)).toBe(585.99);
    expect(redondear99(692.24)).toBe(692.99);
    expect(redondear99(585.99)).toBe(585.99);
    expect(redondear99(600)).toBe(600.99);
    expect(redondear99(null)).toBeNull();
  });
});

describe("clasificarPromo", () => {
  it("relámpago por tipo; Buen Fin y todos los días por nombre", () => {
    expect(clasificarPromo({ type: "LIGHTNING", name: "Oferta relámpago" })).toBe("relampago");
    expect(clasificarPromo({ type: "DEAL", name: "BUEN FIN 2026" })).toBe("buen_fin");
    expect(clasificarPromo({ type: "SELLER_CAMPAIGN", name: "Oferta de todos los días" })).toBe("todos_los_dias");
    expect(clasificarPromo({ type: "DEAL", name: "Hot Sale" })).toBeNull();
    // El precio lo fija MELI: no es Buen Fin de Números aunque se llame así.
    expect(clasificarPromo({ type: "SMART", name: "Descuento Buen Fin" })).toBeNull();
    expect(clasificarPromo({ type: "SMART", name: "Descuentos de moda BF" })).toBeNull();
    expect(clasificarPromo({ type: "PRICE_MATCHING", name: "Buen Fin" })).toBeNull();
  });
});

describe("planDePromo", () => {
  it("una relámpago guarda el folio de SU fecha (todas comparten LGH-MLM1000)", () => {
    const o = { modelo: "GT183", relampago: 199.99, normal: 249.99, pvpDeal: null };
    const a = planDePromo("MLM2771343295", { id: "LGH-MLM1000", type: "LIGHTNING", status: "candidate", offer_id: "LGH-A" }, o);
    const b = planDePromo("MLM2771343295", { id: "LGH-MLM1000", type: "LIGHTNING", status: "candidate", offer_id: "LGH-B" }, o);
    expect([a.offerId, b.offerId]).toEqual(["LGH-A", "LGH-B"]);
    expect(planDePromo("MLM1", { id: "LGH-MLM1000", type: "LIGHTNING", status: "candidate" }, o).offerId).toBeNull();
    // Así llega de verdad (20-oct-2026): el folio viene en `ref_id`.
    const real = { id: "LGH-MLM1000", type: "LIGHTNING", status: "candidate", ref_id: "CANDIDATE-MLM2742802077-75446388607" };
    expect(planDePromo("MLM2742802077", real, o).offerId).toBe("CANDIDATE-MLM2742802077-75446388607");
  });
  it("cambia una inscrita con otro precio y deja igual la que ya cuadra", () => {
    expect(planDePromo("MLM1", { id: "P1", type: "DEAL", name: "Buen Fin", status: "started", price: 600 }, obj).accion).toBe("cambiar");
    expect(planDePromo("MLM1", { id: "P1", type: "DEAL", name: "Buen Fin", status: "started", price: 585.99 }, obj).accion).toBe("igual");
  });

  it("inscribe la candidata, también la relámpago programada", () => {
    const r = planDePromo("MLM1", { id: "P2", type: "SELLER_CAMPAIGN", name: "Todos los días", status: "candidate" }, obj);
    expect(r.accion).toBe("inscribir");
    expect(r.nuevo).toBe(585.99);
    expect(planDePromo("MLM1", { id: "P3", type: "LIGHTNING", status: "candidate" }, obj).accion).toBe("inscribir");
  });

  it("fuera del rango de MELI solo avisa (MELI decide) y no toca lo ajeno", () => {
    const r = planDePromo("MLM1", { id: "P1", type: "DEAL", name: "Buen Fin", status: "candidate", max_discounted_price: 560 }, obj);
    expect(r.accion).toBe("inscribir");
    expect(r.fueraDeRango).toBe(true);
    expect(planDePromo("MLM1", { id: "P9", type: "DEAL", name: "Hot Sale", status: "started", price: 1 }, obj).accion).toBe("no_se_toca");
  });

  it("ordena relámpago, Buen Fin, todos los días", () => {
    const plan = ordenarPlan([
      planDePromo("MLM1", { type: "DEAL", name: "Todos los días", status: "started", price: 1 }, obj),
      planDePromo("MLM1", { type: "DEAL", name: "Buen Fin", status: "started", price: 1 }, obj),
      planDePromo("MLM1", { type: "LIGHTNING", status: "started", price: 1 }, obj),
    ]);
    expect(plan.map((p) => p.clase)).toEqual(["relampago", "buen_fin", "todos_los_dias"]);
  });
});

it("modeloDeSku", () => {
  expect(modeloDeSku("GT251-BLK-25-MX")).toBe("GT251");
  expect(modeloDeSku("gt128-23-blk-mx")).toBe("GT128");
});

it("lo que asigna el dueño manda sobre el nombre («Activa Tus Descuentos» es su oferta de todos los días)", () => {
  const p = { id: "P5", type: "SELLER_CAMPAIGN", name: "Activa Tus Descuentos", status: "started", price: 582.99 };
  const r = planDePromo("MLM1", p, obj);
  expect(r.clase).toBe("todos_los_dias");
  expect(r.accion).toBe("cambiar");
  expect(r.nuevo).toBe(585.99);
  expect(planDePromo("MLM1", p, obj, { "SELLER_CAMPAIGN|Activa Tus Descuentos": "no_tocar" }).accion).toBe("no_se_toca");
  expect(planDePromo("MLM1", { type: "LIGHTNING", status: "started", price: 1 }, obj, { "LIGHTNING|": "no_tocar" }).accion).toBe("no_se_toca");
});

it("pares del relámpago: lo del dueño; si no, TODO el stock (el máximo de MELI o sin mandar pares)", () => {
  const r = planDePromo("MLM1", { id: "L1", type: "LIGHTNING", status: "candidate", stock: { min: 5, max: 40 } }, obj);
  expect(stockParaRelampago(r, undefined)).toEqual({ intentos: [40, 5, 1] });
  expect(stockParaRelampago(r, 20)).toEqual({ intentos: [20] });
  expect(stockParaRelampago(r, 2)).toHaveProperty("error");
  expect(stockParaRelampago(r, 50)).toHaveProperty("error");
  // La propuesta con fecha del asesor llega sin rango: se inscribe sin `stock`.
  const sin = planDePromo("MLM1", { id: "L2", type: "LIGHTNING", status: "candidate", stock: {} }, obj);
  expect(stockParaRelampago(sin, undefined)).toEqual({ intentos: [null, 5, 1] });
  const chico = planDePromo("MLM1", { id: "L3", type: "LIGHTNING", status: "candidate", stock: { max: 3 } }, obj);
  expect(stockParaRelampago(chico, undefined)).toEqual({ intentos: [3, 1] });
  const soloMin = planDePromo("MLM1", { id: "L4", type: "LIGHTNING", status: "candidate", stock: { min: 5 } }, obj);
  expect(stockParaRelampago(soloMin, undefined)).toEqual({ intentos: [5] });
});

it("relámpago no creíble: se acepta el precio que propone MELI solo si queda a 2 % o menos", () => {
  expect(precioPropuestoAceptable({ nuevo: 199.99, propuesto: 197.87 })).toBe(197.87);
  expect(precioPropuestoAceptable({ nuevo: 199.99, propuesto: 180 })).toBeNull();
  expect(precioPropuestoAceptable({ nuevo: 199.99, propuesto: 210 })).toBe(210);
  expect(precioPropuestoAceptable({ nuevo: 141, propuesto: 143.2 })).toBe(143.2);
  expect(precioPropuestoAceptable({ nuevo: 199.99, propuesto: null })).toBeNull();
  expect(esPrecioNoCreible("Errors: ERROR_CREDIBILITY_DISCOUNTED_PRICE - The discounted price is not credible.")).toBe(true);
  expect(esErrorDePares("Stock must be between 5 and 111 (inclusive)")).toBe(true);
});

describe("Amazon: precio y mínimo", () => {
  it("el mínimo queda más de 15 % abajo, en .99", () => {
    expect(precioMinimoAmazon(616.99)).toBe(523.99);
    expect(precioMinimoAmazon(679.99)).toBe(576.99);
    expect(precioMinimoAmazon(616.99)).toBeLessThan(616.99 * 0.85);
  });

  it("cambia precio y mínimo y conserva lo demás de la oferta", () => {
    const actual = [
      {
        marketplace_id: "A1AM78C64UM0Y8",
        currency: "MXN",
        our_price: [{ schedule: [{ value_with_tax: 679.99 }] }],
        minimum_seller_allowed_price: [{ schedule: [{ value_with_tax: 600 }] }],
        maximum_seller_allowed_price: [{ schedule: [{ value_with_tax: 900 }] }],
        audience: "ALL",
      },
    ];
    const [o] = ofertaAmazon(actual, "A1AM78C64UM0Y8", 616.99);
    expect(o.our_price).toEqual([{ schedule: [{ value_with_tax: 616.99 }] }]);
    expect(o.minimum_seller_allowed_price).toEqual([{ schedule: [{ value_with_tax: 523.99 }] }]);
    expect(o.maximum_seller_allowed_price).toEqual([{ schedule: [{ value_with_tax: 900 }] }]);
    expect(o.audience).toBe("ALL");
  });

  it("quita un máximo que quedaría abajo del precio nuevo", () => {
    const actual = [{ marketplace_id: "M", maximum_seller_allowed_price: [{ schedule: [{ value_with_tax: 500 }] }] }];
    expect(ofertaAmazon(actual, "M", 616.99)[0]).not.toHaveProperty("maximum_seller_allowed_price");
    expect(ofertaAmazon(undefined, "M", 616.99)[0].currency).toBe("MXN");
  });
});

describe("aporte de MELI y el envío arriba de $299", () => {
  it("no inscribe si con el aporte la venta se cobra como ≥ $299 (GT266, Buen Fin 26)", () => {
    const p = { id: "B", type: "DEAL", name: "Buen Fin 26", status: "candidate", original_price: 298.99, meli_percentage: 3 };
    const r = planDePromo("MLM1", p, { ...obj, normal: 298.99 });
    expect(r.accion).toBe("pagarias_envio");
    expect(r.aporte).toBeCloseTo(8.97, 2);
  });

  it("Buen Fin sin el aporte en la candidata SÍ se inscribe (GT272 a $298.99, GT151 a $249.99)", () => {
    const p = { id: "B", type: "DEAL", name: "Buen Fin 26", status: "candidate", max_discounted_price: 484.99 };
    expect(planDePromo("MLM1", p, { ...obj, normal: 298.99 }).accion).toBe("inscribir");
    expect(planDePromo("MLM1", p, { ...obj, normal: 249.99 }).accion).toBe("inscribir");
  });

  it("sin aporte, o lejos del umbral, se inscribe normal", () => {
    expect(planDePromo("MLM1", { id: "B", type: "DEAL", name: "Todos los días", status: "candidate", original_price: 298.99 }, { ...obj, normal: 298.99 }).accion).toBe("inscribir");
    expect(planDePromo("MLM1", { id: "B", type: "DEAL", name: "Todos los días", status: "candidate", original_price: 220, meli_percentage: 3 }, { ...obj, normal: 199.99 }).accion).toBe("inscribir");
    expect(planDePromo("MLM1", { id: "B", type: "DEAL", name: "Buen Fin 26", status: "candidate", original_price: 700, meli_percentage: 5 }, obj).accion).toBe("inscribir");
  });
});

describe("minimoCreible", () => {
  it("toma el .99 más alto que no pasa del máximo de MELI (GT130 Buen Fin 26)", () => {
    expect(minimoCreible({ min_discounted_price: 99.8, max_discounted_price: 242.49 }, 249.99)).toBe(241.99);
  });
  it("un máximo que ya es .99 se toma tal cual", () => {
    expect(minimoCreible({ max_discounted_price: 242.99 }, 249.99)).toBe(242.99);
  });
  it("sin bajar del piso", () => {
    expect(minimoCreible({ min_discounted_price: 242.2, max_discounted_price: 242.49 }, 249.99)).toBe(242.49);
  });
  it("si el nuestro no pasa del máximo, o no hay máximo, no dice nada", () => {
    expect(minimoCreible({ max_discounted_price: 300 }, 298.99)).toBeNull();
    expect(minimoCreible({ min_discounted_price: 200 }, 298.99)).toBeNull();
  });
});

describe("guardia de ofertas", () => {
  const o = { relampago: 206, normal: 219.99 };
  const of = (x: object) => ({ id: "DOD-MLM1000", ref_id: "OFFER-MLM1-9", status: "started", ...x });
  it("quita la oferta del día o relámpago más de 2 % abajo del relámpago", () => {
    expect(incumplePrecio(of({ type: "DOD", price: 195 }), o)).toMatchObject({ piso: 206, vale: 195 });
    expect(incumplePrecio(of({ type: "LIGHTNING", price: 195, status: "pending" }), o)).not.toBeNull();
    expect(incumplePrecio(of({ type: "DOD", price: 206 }), o)).toBeNull();
    // Dentro del 2 % (lo que MELI obliga por «no creíble») se queda.
    expect(incumplePrecio(of({ type: "LIGHTNING", price: 203 }), o)).toBeNull();
  });
  it("con aporte: precio + aporte contra el PV normal", () => {
    expect(incumplePrecio(of({ type: "SMART", price: 189, original_price: 499, meli_percentage: 0.5 }), o)).not.toBeNull();
    expect(incumplePrecio(of({ type: "SMART", price: 215, original_price: 499, meli_percentage: 2 }), o)).toBeNull();
  });
  it("no toca Buen Fin, propuestas, ni modelos sin precio", () => {
    expect(incumplePrecio(of({ type: "DEAL", price: 100 }), o)).toBeNull();
    expect(incumplePrecio(of({ type: "DOD", price: 100, status: "candidate" }), o)).toBeNull();
    expect(incumplePrecio(of({ type: "DOD", price: 100, ref_id: "CANDIDATE-MLM1-1" }), o)).toBeNull();
    expect(incumplePrecio(of({ type: "DOD", price: 100 }), { relampago: null, normal: null })).toBeNull();
  });
});

it("lee el máximo de pares del rechazo de MELI y reconoce Descuentos Navideños", async () => {
  const m = await import("./promociones");
  expect(m.maximoDePares("Stock must be between 5 and 53 (inclusive)")).toBe(53);
  expect(m.maximoDePares("otra cosa")).toBeNull();
  expect(m.esSinCandidatas("No candidates found for item")).toBe(true);
  expect(m.clasificarPromo({ type: "DEAL", name: "Descuentos Navideños" })).toBe("todos_los_dias");
  expect(m.clasificarPromo({ type: "SMART", name: "Descuentos Navideños" })).toBeNull();
});
