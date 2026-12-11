import { describe, expect, it } from "vitest";
import {
  agruparErrores,
  avanceDeTomos,
  PAQUETES_POR_TOMO,
  rangoDeTomo,
  tomosDeCorte,
  agruparPorModelo,
  clavePaquete,
  codigoDeOrden,
  esDeUnModelo,
  necesitaFranja,
  numerarPaquetes,
  numerarConGuardada,
  numerosPreparados,
  parsearCodigoDeOrden,
  partirSku,
  renglonesDeEtiqueta,
  encajarEnEtiqueta,
  ETIQUETA_4X6,
  textoDeEtiqueta,
  conRenglonesGuardados,
  contarAvanceDeCortes,
  renglonesGuardados,
} from "./despacho";

describe("partirSku", () => {
  it("separa modelo, color y talla, con el color de varias palabras", () => {
    expect(partirSku("GT135-DK BROWN-26")).toEqual({ modelo: "GT135", color: "DK BROWN", talla: "26" });
  });
  it("ignora el sufijo de país", () => {
    expect(partirSku("GT114-BEIGE-23-MX")).toEqual({ modelo: "GT114", color: "BEIGE", talla: "23" });
  });
  it("no truena con un SKU raro", () => {
    expect(partirSku("LOQUESEA")).toEqual({ modelo: "LOQUESEA", color: "", talla: "" });
  });
});

const paq = (orderId: string, sku: string, pares = 1) => ({
  orderId,
  packageId: `pk-${orderId}`,
  destinatario: null,
  pares: [{ sku, pares }],
});

describe("numerarPaquetes", () => {
  it("ordena por modelo, color y talla numérica, y numera desde 1", () => {
    const n = numerarPaquetes([
      paq("a", "GT150-CAMEL-27"),
      paq("b", "GT114-BLK-25-MX"),
      paq("c", "GT114-BEIGE-9"),
      paq("d", "GT114-BEIGE-23"),
    ]);
    expect(n.map((p) => `${p.numero}:${p.pares[0].sku}`)).toEqual([
      "1:GT114-BEIGE-9",
      "2:GT114-BEIGE-23",
      "3:GT114-BLK-25-MX",
      "4:GT150-CAMEL-27",
    ]);
  });

  it("la talla 9 va antes que la 23 (numérica, no alfabética)", () => {
    const n = numerarPaquetes([paq("a", "X-C-23"), paq("b", "X-C-9")]);
    expect(n[0].pares[0].sku).toBe("X-C-9");
  });

  it("dos pedidos iguales quedan en orden estable por id", () => {
    const n = numerarPaquetes([paq("z", "X-C-1"), paq("a", "X-C-1")]);
    expect(n.map((p) => p.orderId)).toEqual(["a", "z"]);
  });
});

describe("textoDeEtiqueta", () => {
  it("lleva el número y el SKU; con dos pares, la cantidad", () => {
    const [p] = numerarPaquetes([
      { orderId: "a", packageId: "pk", destinatario: null, pares: [{ sku: "GT135-DK BROWN-26", pares: 2 }] },
    ]);
    expect(textoDeEtiqueta(p)).toBe("#1 · GT135-DK BROWN-26 ×2");
  });
});

describe("agruparPorModelo", () => {
  it("junta los paquetes consecutivos del mismo modelo y suma pares", () => {
    const g = agruparPorModelo(
      numerarPaquetes([paq("a", "GT114-BEIGE-23"), paq("b", "GT114-BLK-25", 2), paq("c", "GT150-CAMEL-27")]),
    );
    expect(g.map((x) => [x.modelo, x.pares, x.paquetes.length])).toEqual([
      ["GT114", 3, 2],
      ["GT150", 1, 1],
    ]);
  });
});

describe("renglonesDeEtiqueta", () => {
  it("un paquete con dos productos da dos renglones, cada uno con su FNSKU; sin FNSKU va el código de hoja", () => {
    const [p] = numerarPaquetes([
      {
        orderId: "o", packageId: "pk", destinatario: null,
        pares: [
          { sku: "GT134-NAVY-24-MX", pares: 1, fnsku: "X004KYMZZB" },
          { sku: "GT134-NAVY-RED-24-MX", pares: 2, fnsku: null },
        ],
      },
    ]);
    expect(renglonesDeEtiqueta(p, 5)).toEqual([
      { sku: "GT134-NAVY-24-MX", pares: 1, texto: "#1 · GT134-NAVY-24-MX", codigo: "X004KYMZZB", esHoja: false },
      { sku: "GT134-NAVY-RED-24-MX", pares: 2, texto: "GT134-NAVY-RED-24-MX ×2", codigo: "TT5-1", esHoja: true },
    ]);
  });
});

describe("código de orden", () => {
  it("el número de pedido va tal cual y se reconoce por sus 18 dígitos", () => {
    expect(codigoDeOrden("585899174098143165")).toBe("585899174098143165");
    expect(parsearCodigoDeOrden("585899174098143165")).toBe("585899174098143165");
    expect(parsearCodigoDeOrden("X004KYMZZ1")).toBeNull();
    expect(parsearCodigoDeOrden("TT8-12")).toBeNull();
  });
});

const mezcla = (orderId: string, skus: [string, number][]) => ({
  orderId,
  packageId: `pk-${orderId}`,
  destinatario: null,
  pares: skus.map(([sku, pares]) => ({ sku, pares })),
});

describe("esDeUnModelo", () => {
  it("una pieza sola, dos pares del mismo zapato y dos tallas del mismo modelo son UN modelo", () => {
    expect(esDeUnModelo(mezcla("a", [["GT114-BEIGE-23", 1]]))).toBe(true);
    expect(esDeUnModelo(mezcla("b", [["GT114-BEIGE-23", 2]]))).toBe(true);
    expect(esDeUnModelo(mezcla("c", [["GT114-BEIGE-23", 1], ["GT114-BLK-25", 1]]))).toBe(true);
  });
  it("dos modelos distintos son revuelto", () => {
    expect(esDeUnModelo(mezcla("d", [["GT114-BEIGE-23", 1], ["GT135-DK BROWN-26", 1]]))).toBe(false);
  });
});

describe("numerarPaquetes: primero un modelo, luego lo revuelto", () => {
  it("los revueltos se van al final aunque su modelo vaya antes en el alfabeto", () => {
    const n = numerarPaquetes([
      mezcla("revuelto", [["GT114-BEIGE-23", 1], ["GT135-DK BROWN-26", 1]]),
      paq("solo", "GT150-CAMEL-27"),
      paq("dos", "GT114-BLK-25"),
    ], "un-modelo");
    expect(n.map((p) => [p.numero, p.orderId, p.revuelto])).toEqual([
      [1, "dos", false],
      [2, "solo", false],
      [3, "revuelto", true],
    ]);
  });

  it("dentro de cada bloque se sigue caminando la bodega: modelo, color, talla", () => {
    const n = numerarPaquetes([
      mezcla("r2", [["GT150-CAMEL-27", 1], ["GT114-BEIGE-23", 1]]),
      mezcla("r1", [["GT114-BEIGE-23", 1], ["GT229-BLK-25", 1]]),
      paq("s2", "GT150-CAMEL-27"),
      paq("s1", "GT114-BEIGE-9"),
    ], "un-modelo");
    expect(n.map((p) => p.orderId)).toEqual(["s1", "s2", "r1", "r2"]);
  });

  it("un paquete de varios pares del mismo modelo sigue contando como un modelo", () => {
    const n = numerarPaquetes([
      mezcla("revuelto", [["GT114-BEIGE-23", 1], ["GT229-BLK-25", 1]]),
      mezcla("gt114x2", [["GT114-BEIGE-23", 2]]),
    ], "un-modelo");
    expect(n[0].orderId).toBe("gt114x2");
    expect(n[0].revuelto).toBe(false);
  });

  it("un corte VIEJO (orden de bodega) no se renumera: el revuelto se queda donde iba", () => {
    // Sus hojas ya están impresas y a medio preparar; cambiarle los números
    // dejaría el papel de la mesa sin cuadrar.
    const paquetes = [
      mezcla("revuelto", [["GT114-BEIGE-23", 1], ["GT135-DK BROWN-26", 1]]),
      paq("solo", "GT150-CAMEL-27"),
      paq("dos", "GT114-BLK-25"),
    ];
    expect(numerarPaquetes(paquetes).map((p) => p.orderId)).toEqual(["revuelto", "dos", "solo"]);
    expect(numerarPaquetes(paquetes, "bodega").map((p) => p.orderId)).toEqual(["revuelto", "dos", "solo"]);
  });
});

describe("numerarPaquetes con orden un-color: dentro del modelo, primero un solo color", () => {
  it("los paquetes de un solo color van primero (por color y talla) y los de varios colores del mismo modelo al final del modelo", () => {
    const n = numerarPaquetes([
      mezcla("dos-colores", [["GT148-BLK-24", 1], ["GT148-CREAM-25", 1]]),
      paq("cream25", "GT148-CREAM-25"),
      mezcla("blk-dos-tallas", [["GT148-BLK-23", 1], ["GT148-BLK-26", 1]]),
      paq("blk24", "GT148-BLK-24"),
      mezcla("revuelto", [["GT114-BEIGE-23", 1], ["GT148-BLK-24", 1]]),
    ], "un-color");
    expect(n.map((p) => [p.numero, p.orderId, p.variosColores, p.revuelto])).toEqual([
      [1, "blk-dos-tallas", false, false],
      [2, "blk24", false, false],
      [3, "cream25", false, false],
      [4, "dos-colores", true, false],
      [5, "revuelto", false, true],
    ]);
  });

  it("con lotes-juntos (7-dic-2026) van primero TODOS los paquetes de un par del modelo (lote tras lote) y al final los de dos o más", () => {
    const n = numerarPaquetes([
      mezcla("blk24-dos", [["GT148-BLK-24", 2]]),
      paq("blk24-a", "GT148-BLK-24"),
      mezcla("blk24-25", [["GT148-BLK-24", 1], ["GT148-BLK-25", 1]]),
      paq("blk24-b", "GT148-BLK-24"),
      paq("blk25", "GT148-BLK-25"),
      mezcla("blk23-dos", [["GT148-BLK-23", 2]]),
      paq("blk23", "GT148-BLK-23"),
      mezcla("dos-colores", [["GT148-BLK-24", 1], ["GT148-CREAM-25", 1]]),
      paq("gt114", "GT114-BEIGE-24"),
    ], "lotes-juntos");
    expect(n.map((p) => [p.numero, p.orderId])).toEqual([
      [1, "gt114"],
      [2, "blk23"],
      [3, "blk24-a"],
      [4, "blk24-b"],
      [5, "blk25"],
      [6, "blk23-dos"],
      [7, "blk24-25"],
      [8, "blk24-dos"],
      [9, "dos-colores"],
    ]);
    // Con el orden un-color (cortes de antes) el de dos pares sigue cayendo por su pedido, como se imprimió.
    const viejo = numerarPaquetes([mezcla("a", [["GT148-BLK-24", 2]]), paq("b", "GT148-BLK-24")], "un-color");
    expect(viejo.map((p) => p.orderId)).toEqual(["a", "b"]);
  });

  it("con varios modelos, los de varios colores cierran SU modelo, no el corte", () => {
    const n = numerarPaquetes([
      mezcla("gt148-mix", [["GT148-BLK-24", 1], ["GT148-CREAM-25", 1]]),
      paq("gt150", "GT150-CAMEL-27"),
      paq("gt148", "GT148-CREAM-25"),
      mezcla("gt114-mix", [["GT114-BEIGE-23", 1], ["GT114-BLK-25", 1]]),
      paq("gt114", "GT114-BLK-25"),
    ], "un-color");
    expect(n.map((p) => p.orderId)).toEqual(["gt114", "gt114-mix", "gt148", "gt148-mix", "gt150"]);
    // La lista de empaque los deja en la sección de su modelo.
    expect(agruparPorModelo(n, "un-color").map((g) => [g.modelo, g.paquetes.length])).toEqual([["GT114", 2], ["GT148", 2], ["GT150", 1]]);
  });

  it("con el orden un-modelo (cortes de antes) un paquete de dos colores sigue cayendo por su primer par", () => {
    const n = numerarPaquetes([
      paq("cream25", "GT148-CREAM-25"),
      mezcla("dos-colores", [["GT148-BLK-24", 1], ["GT148-CREAM-25", 1]]),
    ], "un-modelo");
    expect(n.map((p) => p.orderId)).toEqual(["dos-colores", "cream25"]);
  });
});

describe("agruparPorModelo con revueltos", () => {
  it("los revueltos van en su propia sección al final, no con el modelo de su primer par", () => {
    const g = agruparPorModelo(
      numerarPaquetes([
        paq("a", "GT114-BEIGE-23"),
        mezcla("r", [["GT114-BLK-25", 1], ["GT150-CAMEL-27", 2]]),
        paq("b", "GT150-CAMEL-27"),
      ], "un-modelo"),
      "un-modelo",
    );
    expect(g.map((x) => [x.modelo, x.pares, x.paquetes.length, x.revuelto])).toEqual([
      ["GT114", 1, 1, false],
      ["GT150", 1, 1, false],
      ["Revueltos", 3, 1, true],
    ]);
  });

  it("en un corte viejo no hay sección de revueltos: la lista sale como se imprimió", () => {
    const paquetes = [
      paq("a", "GT114-BEIGE-23"),
      mezcla("r", [["GT114-BLK-25", 1], ["GT150-CAMEL-27", 2]]),
      paq("b", "GT150-CAMEL-27"),
    ];
    const g = agruparPorModelo(numerarPaquetes(paquetes));
    expect(g.map((x) => [x.modelo, x.paquetes.length, x.revuelto])).toEqual([
      ["GT114", 2, false],
      ["GT150", 1, false],
    ]);
  });
});

describe("numerosPreparados", () => {
  const numerados = numerarPaquetes([
    paq("a", "GT114-BEIGE-23"),
    paq("b", "GT150-CAMEL-27"),
    mezcla("c", [["GT114-BLK-25", 1], ["GT229-BLK-25", 1]]),
  ], "un-modelo");

  it("la constancia se sigue por pedido + paquete, así que cambiar el orden no la pierde", () => {
    expect(numerosPreparados(numerados, [clavePaquete({ orderId: "c", packageId: "pk-c" })])).toEqual([3]);
    expect(numerosPreparados(numerados, ["a|pk-a", "b|pk-b"])).toEqual([1, 2]);
  });

  it("un pedido de un solo paquete se reconoce aunque el id del paquete no cuadre", () => {
    // Se preparó cuando TikTok todavía no daba el id del paquete.
    expect(numerosPreparados(numerados, ["a|"])).toEqual([1]);
  });

  it("lo que no es de este corte no cuenta", () => {
    expect(numerosPreparados(numerados, ["zzz|pk-zzz"])).toEqual([]);
  });
});

describe("agruparErrores", () => {
  it("el mismo error con distinto número de paquete es UN renglón con sus pedidos", () => {
    const g = agruparErrores([
      { orderId: "586046124374394129", error: "Sin horario: TikTok Shop 36009003 en /fulfillment/202309/packages/1211045315452896529/handover_time_slots: Internal error." },
      { orderId: "586055135307793947", error: "Sin horario: TikTok Shop 36009003 en /fulfillment/202309/packages/1211038810720994843/handover_time_slots: Internal error." },
      { orderId: "586039688287127464", error: "Se acabó el tiempo; entra al siguiente corte." },
      { orderId: "586055636979910433", error: "Se acabó el tiempo; entra al siguiente corte." },
      { orderId: "586055774151673724", error: "Se acabó el tiempo; entra al siguiente corte." },
      { orderId: "", error: "TikTok no dio horario de recolección para 52 paquetes: salieron como recolección sin hora fija." },
    ]);
    expect(g.map((x) => [x.pedidos.length, x.mensaje])).toEqual([
      [3, "Se acabó el tiempo; entra al siguiente corte."],
      [2, "Sin horario: TikTok Shop 36009003 en /fulfillment/202309/packages/N/handover_time_slots: Internal error."],
      [0, "TikTok no dio horario de recolección para 52 paquetes: salieron como recolección sin hora fija."],
    ]);
    expect(g[1].ejemplo).toContain("1211045315452896529");
  });
});

describe("necesitaFranja", () => {
  it("J&T deja espacio abajo: sin franja", () => {
    expect(necesitaFranja("J&T MX")).toBe(false);
    expect(necesitaFranja("J&T Express")).toBe(false);
    expect(necesitaFranja("JT MX")).toBe(false);
  });
  it("Cainiao llena la hoja hasta abajo: con franja", () => {
    expect(necesitaFranja("Cainiao MX L2L ")).toBe(true);
  });
  it("una paquetería que no se conoce, o ninguna, lleva franja: encimarse cuesta más", () => {
    expect(necesitaFranja("Estafeta")).toBe(true);
    expect(necesitaFranja(null)).toBe(true);
    expect(necesitaFranja("")).toBe(true);
  });
});

describe("faltantesDePaquetes", () => {
  it("un paquete cancelado después del corte conserva su número pero no falta ni cuenta en el total", async () => {
    const { faltantesDePaquetes } = await import("./despacho");
    const paquetes: any[] = [
      { numero: 1, orderId: "a", cancelado: false },
      { numero: 2, orderId: "b", cancelado: true },
      { numero: 3, orderId: "c" },
    ];
    const r = faltantesDePaquetes(paquetes, new Set([1]));
    expect(r.faltantes.map((p) => p.numero)).toEqual([3]);
    expect(r.cancelados).toBe(1);
    expect(r.total).toBe(2);
  });

  it("uno que ya se fue con el repartidor sin escanearse está resuelto: cuenta en el total, no falta", async () => {
    const { faltantesDePaquetes, yaSeEnvio } = await import("./despacho");
    const paquetes: any[] = [
      { numero: 1, orderId: "a", enviado: true },
      { numero: 2, orderId: "b", enviado: true },
      { numero: 3, orderId: "c" },
    ];
    const r = faltantesDePaquetes(paquetes, new Set([2]));
    expect(r.faltantes.map((p) => p.numero)).toEqual([3]);
    expect(r.enviados).toBe(1);
    expect(r.total).toBe(3);
    expect(yaSeEnvio("IN_TRANSIT")).toBe(true);
    expect(yaSeEnvio("DELIVERED")).toBe(true);
    expect(yaSeEnvio("AWAITING_COLLECTION")).toBe(false);
    expect(yaSeEnvio("CANCELLED")).toBe(false);
  });
});

describe("esFalloDeArmado", () => {
  it("reconoce el 21011027 de TikTok al pedir el envío de un paquete recién rearmado", async () => {
    const { esFalloDeArmado } = await import("./despacho");
    expect(
      esFalloDeArmado(
        new Error("TikTok Shop 21011027 en /fulfillment/202309/packages/1213691803226769297/ship: Arrange shipment failed, If multiple retry have failed, please contact the platform for assistance"),
      ),
    ).toBe(true);
    expect(esFalloDeArmado(new Error("TikTok Shop 21001001 en …/handover_time_slots: get pickup config failed"))).toBe(false);
    expect(esFalloDeArmado(null)).toBe(false);
  });
});

describe("cambiosDeRelectura", () => {
  it("dice qué pedidos dejaron de faltar: los que pasaron a enviados o a cancelados", async () => {
    const { cambiosDeRelectura } = await import("./despacho");
    const antes = [
      { orderId: "a", estado: "AWAITING_COLLECTION" },
      { orderId: "b", estado: "AWAITING_COLLECTION" },
      { orderId: "c", estado: "AWAITING_SHIPMENT" },
      { orderId: "d", estado: "IN_TRANSIT" },
      { orderId: "e", estado: "AWAITING_COLLECTION" },
    ];
    const despues = new Map<string, string | null>([
      ["a", "IN_TRANSIT"],
      ["b", "CANCELLED"],
      ["c", "AWAITING_COLLECTION"],
      ["d", "DELIVERED"],
    ]);
    const r = cambiosDeRelectura(antes, despues);
    expect(r.enviados).toEqual(["a"]);
    expect(r.cancelados).toEqual(["b"]);
  });
});

describe("etiquetas por tomos", () => {
  it("un corte chico es un solo tomo; 916 pedidos son 5", () => {
    expect(tomosDeCorte(0)).toBe(1);
    expect(tomosDeCorte(200)).toBe(1);
    expect(tomosDeCorte(201)).toBe(2);
    expect(tomosDeCorte(916)).toBe(5);
  });
  it("cada tomo son 200 paquetes y el último llega hasta el final aunque haya más paquetes que pedidos", () => {
    expect(rangoDeTomo(1, 916, 916)).toEqual({ desde: 0, hasta: 200 });
    expect(rangoDeTomo(5, 916, 916)).toEqual({ desde: 800, hasta: 916 });
    // un pedido con dos paquetes: 917 paquetes, el último tomo se los lleva
    expect(rangoDeTomo(5, 916, 917)).toEqual({ desde: 800, hasta: 917 });
    expect(rangoDeTomo(1, 150, 150)).toEqual({ desde: 0, hasta: 150 });
  });
  it("un tomo que no existe es null", () => {
    expect(rangoDeTomo(6, 916, 916)).toBeNull();
    expect(rangoDeTomo(0, 916, 916)).toBeNull();
    expect(rangoDeTomo(1.5, 916, 916)).toBeNull();
  });
  it("el tamaño del tomo es el de los cortes que siempre salieron bien", () => {
    expect(PAQUETES_POR_TOMO).toBe(200);
  });
});

describe("avanceDeTomos", () => {
  it("dice en qué tomo va y cuándo está uniendo", () => {
    expect(avanceDeTomos(2, 5, "armando")).toBe("Armando etiquetas: tomo 2 de 5 (200 guías cada uno)…");
    expect(avanceDeTomos(1, 1, "armando")).toBe("Armando las etiquetas…");
    expect(avanceDeTomos(5, 5, "uniendo")).toBe("Uniendo los 5 tomos en un solo PDF…");
    expect(avanceDeTomos(3, 8, "bajando")).toBe("Bajando las etiquetas ya armadas: 3 de 8 tomos (200 guías cada uno)…");
    expect(avanceDeTomos(1, 1, "bajando")).toBe("Bajando las etiquetas ya armadas…");
  });
});

describe("contarAvanceDeCortes", () => {
  it("cuenta preparados, cancelados y enviados sin constancia, sin contar dos veces", () => {
    const avance = contarAvanceDeCortes(
      [
        { corte_id: 1, order_id: "a" },
        { corte_id: 1, order_id: "b" },
        { corte_id: 2, order_id: "c" },
      ],
      [
        { corte_id: 1, order_id: "b", estado: "DELIVERED" }, // ya tiene constancia
        { corte_id: 1, order_id: "d", estado: "IN_TRANSIT" },
        { corte_id: 1, order_id: "e", estado: "CANCELLED" },
        { corte_id: 3, order_id: "f", estado: "CANCEL" },
      ],
    );
    expect(avance.get(1)).toEqual({ preparados: 2, cancelados: 1, enviados: 1 });
    expect(avance.get(2)).toEqual({ preparados: 1, cancelados: 0, enviados: 0 });
    expect(avance.get(3)).toEqual({ preparados: 0, cancelados: 1, enviados: 0 });
  });
});

describe("renglones guardados de los paquetes", () => {
  it("solo toma las respuestas con renglones", () => {
    expect(
      renglonesGuardados([
        { id: "p1", estado: null, lineIds: ["a", 2] },
        { id: "p2", estado: "TO_FULFILL" },
        { id: "p3", lineIds: [] },
        null,
      ]),
    ).toEqual([{ id: "p1", lineIds: ["a", "2"] }]);
  });

  it("pega los renglones sin perder lo que ya traía el paquete", () => {
    expect(
      conRenglonesGuardados(
        [{ id: "p1", estado: "TO_FULFILL" }, { id: "p2", estado: null }],
        [
          { id: "p1", lineIds: ["a"] },
          { id: "p2", lineIds: [] },
        ],
      ),
    ).toEqual([{ id: "p1", estado: "TO_FULFILL", lineIds: ["a"] }, { id: "p2", estado: null }]);
  });
});

describe("numerarConGuardada: la numeración impresa manda", () => {
  const corte = () => [paq("a", "GT114-BEIGE-23"), paq("b", "GT114-BLK-25"), paq("c", "GT135-BLK-28"), paq("d", "GT150-CAMEL-27")];

  it("sin numeración guardada numera como siempre y la devuelve para guardarla", () => {
    const r = numerarConGuardada(corte(), "un-color", null);
    expect(r.paquetes.map((p) => `${p.numero}:${p.orderId}`)).toEqual(["1:a", "2:b", "3:c", "4:d"]);
    expect(r.nueva).toEqual({ "a|pk-a": 1, "b|pk-b": 2, "c|pk-c": 3, "d|pk-d": 4 });
  });

  it("un pedido cancelado después (sin renglones) conserva su número y no corre a los demás", () => {
    const guardada = numerarConGuardada(corte(), "un-color", null).nueva!;
    // El c (GT135) se canceló en TikTok: cargarCorte lo deja sin pares y, sin
    // modelo, el orden de hoy lo pondría al frente (corte #93, 26-oct-2026).
    const hoy = corte().map((p) => (p.orderId === "c" ? { ...p, pares: [], cancelado: true } : p));
    expect(numerarPaquetes(hoy, "un-color").map((p) => p.orderId)).toEqual(["c", "a", "b", "d"]);
    const r = numerarConGuardada(hoy, "un-color", guardada);
    expect(r.paquetes.map((p) => `${p.numero}:${p.orderId}`)).toEqual(["1:a", "2:b", "3:c", "4:d"]);
    expect(r.nueva).toBeNull();
  });

  it("un paquete que cambió de id se reconoce por el pedido si es el único", () => {
    const guardada = numerarConGuardada(corte(), "un-color", null).nueva!;
    const hoy = corte().map((p) => (p.orderId === "b" ? { ...p, packageId: "pk-b-nuevo" } : p));
    const r = numerarConGuardada(hoy, "un-color", guardada);
    expect(r.paquetes.find((p) => p.orderId === "b")?.numero).toBe(2);
    expect(r.nueva).toBeNull();
  });

  it("un paquete nuevo que no está en lo guardado toma el siguiente número libre y se guarda", () => {
    const guardada = numerarConGuardada(corte(), "un-color", null).nueva!;
    const hoy = [...corte(), paq("e", "GT114-BEIGE-9")];
    const r = numerarConGuardada(hoy, "un-color", guardada);
    expect(r.paquetes.map((p) => `${p.numero}:${p.orderId}`)).toEqual(["1:a", "2:b", "3:c", "4:d", "5:e"]);
    expect(r.nueva).toEqual({ ...guardada, "e|pk-e": 5 });
  });

  it("un paquete que desapareció del corte deja su número vacío (no se renumera)", () => {
    const guardada = numerarConGuardada(corte(), "un-color", null).nueva!;
    const hoy = corte().filter((p) => p.orderId !== "b");
    const r = numerarConGuardada(hoy, "un-color", guardada);
    expect(r.paquetes.map((p) => `${p.numero}:${p.orderId}`)).toEqual(["1:a", "3:c", "4:d"]);
  });
});

describe("encajarEnEtiqueta (hoja de 4 × 6 pulgadas, 11-dic-2026)", () => {
  it("una guía A6 de J&T se encoge al ancho de la hoja, centrada y pegada arriba; abajo queda libre", () => {
    const c = encajarEnEtiqueta(297.64, 419.53, 0);
    expect(ETIQUETA_4X6).toEqual([288, 432]);
    expect(c.ancho).toBeCloseTo(288, 5);
    expect(c.alto).toBeCloseTo(405.97, 1);
    expect(c.x).toBeCloseTo(0, 5);
    expect(c.y).toBeCloseTo(432 - 405.97, 1);
  });
  it("con franja (Cainiao) la guía deja los 34 pt de abajo libres", () => {
    const c = encajarEnEtiqueta(297.64, 419.53, 34);
    expect(c.alto).toBeCloseTo(398, 5);
    expect(c.y).toBeCloseTo(34, 5);
    expect(c.ancho).toBeLessThan(288);
    expect(c.x).toBeGreaterThan(0);
  });
  it("una guía chica no se agranda más de lo que cabe", () => {
    const c = encajarEnEtiqueta(100, 400, 0);
    expect(c.alto).toBe(432);
    expect(c.ancho).toBe(108);
  });
});

describe("preparados hoy", () => {
  it("el inicio de hoy es la medianoche de México (UTC−6) aunque en UTC ya sea otro día", async () => {
    const { inicioDeHoyMx } = await import("./despacho");
    // 11-dic 03:00Z = 10-dic 21:00 en México → el día empieza el 10-dic a las 06:00Z.
    expect(inicioDeHoyMx(new Date("2026-12-11T03:00:00Z"))).toBe("2026-12-10T06:00:00.000Z");
    // 11-dic 15:00Z = 09:00 en México → 11-dic 06:00Z.
    expect(inicioDeHoyMx(new Date("2026-12-11T15:00:00Z"))).toBe("2026-12-11T06:00:00.000Z");
  });
  it("disponibles = lo preparado hoy más lo que sigue pendiente en los cortes", async () => {
    const { resumirPreparadosHoy } = await import("./despacho");
    const r = resumirPreparadosHoy(
      [
        { pedidos: 319, preparados: 200, cancelados: 3, enviados: 1 }, // 115 pendientes
        { pedidos: 115, preparados: 115, cancelados: 0, enviados: 0 }, // 0
        { pedidos: 50, preparados: null, cancelados: 0, enviados: 0 }, // sin avance: 50 pendientes
      ],
      412,
    );
    expect(r).toEqual({ preparados: 412, disponibles: 577, pendientes: 165 });
    expect(resumirPreparadosHoy([], 0)).toEqual({ preparados: 0, disponibles: 0, pendientes: 0 });
  });
});
