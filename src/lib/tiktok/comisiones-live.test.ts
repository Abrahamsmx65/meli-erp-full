import { describe, expect, it } from "vitest";
import { calcularComision, normalizarTramo, rangoDeTramos, tramosDeLives, ventanaDeTramo, type Tramo } from "./comisiones-live";
import type { OrdenDeLive } from "./lives";
import type { RenglonParaVentas } from "./ventas";

const orden = (id: string, creadoEn: string, extra: Partial<OrdenDeLive> = {}): OrdenDeLive => ({
  orderId: id,
  estado: "COMPLETED",
  creadoEn,
  esMuestra: false,
  afiliadoLeido: true,
  creador: null,
  ...extra,
});
const renglon = (id: string, sku: string, cantidad: number, precio: number, estado = "COMPLETED", roomId: string | null = ""): RenglonParaVentas => ({
  orderId: id,
  skuInterno: sku,
  cantidad,
  precio,
  estado,
  roomId,
});

describe("comisión de hosts de los LIVE propios", () => {
  it("el tramo va en hora de México y cruza la medianoche si el fin es menor que el inicio", () => {
    // 18:00 a 21:00 de México del 1-dic = 00:00Z a 03:00Z del 2-dic.
    const v = ventanaDeTramo({ fecha: "2026-12-01", desde: "18:00", hasta: "21:00" })!;
    expect(new Date(v.desdeMs).toISOString()).toBe("2026-12-02T00:00:00.000Z");
    expect(new Date(v.hastaMs).toISOString()).toBe("2026-12-02T03:00:00.000Z");
    // 22:00 a 01:00 termina al día siguiente.
    const c = ventanaDeTramo({ fecha: "2026-12-01", desde: "22:00", hasta: "01:00" })!;
    expect(new Date(c.hastaMs).toISOString()).toBe("2026-12-02T07:00:00.000Z");
    expect(ventanaDeTramo({ fecha: "2026-12-01", desde: "25:00", hasta: "01:00" })).toBeNull();
  });

  it("lee lo que manda el navegador y rechaza lo mal escrito", () => {
    expect(normalizarTramo({ fecha: "2026-12-01", desde: "18:00", hasta: "21:30", liveId: "L1", titulo: "Botas" })).toEqual({
      fecha: "2026-12-01",
      desde: "18:00",
      hasta: "21:30",
      liveId: "L1",
      titulo: "Botas",
    });
    expect(normalizarTramo({ fecha: "2026-13-01", desde: "18:00", hasta: "21:30" })).toBeNull();
    expect(normalizarTramo({ fecha: "2026-12-01", desde: "6pm", hasta: "21:30" })).toBeNull();
    expect(normalizarTramo(null)).toBeNull();
  });

  it("los horarios se precargan con los LIVE propios: inicio a fin + 30 min, en hora de México", () => {
    const tramos = tramosDeLives([
      { liveId: "L2", titulo: "Noche", inicio: "2026-12-02T01:00:00Z", fin: "2026-12-02T03:00:00Z" },
      { liveId: "L1", titulo: "Tarde", inicio: "2026-12-01T18:30:00Z", fin: "2026-12-01T20:00:00Z" },
      { liveId: "L3", titulo: "Sin fin", inicio: "2026-12-01T18:30:00Z", fin: null },
    ]);
    expect(tramos).toEqual([
      { fecha: "2026-12-01", desde: "12:30", hasta: "14:30", liveId: "L1", titulo: "Tarde" },
      { fecha: "2026-12-01", desde: "19:00", hasta: "21:30", liveId: "L2", titulo: "Noche" },
    ]);
    expect(rangoDeTramos(tramos)).toEqual({ desde: "2026-12-01", hasta: "2026-12-01" });
  });

  it("cuenta solo los pedidos de la tienda, pagados, sin cancelar, sin reembolso y sin muestras, por tramo", () => {
    const tramos: Tramo[] = [
      { fecha: "2026-12-01", desde: "18:00", hasta: "20:00" },
      { fecha: "2026-12-02", desde: "10:00", hasta: "11:00" },
    ];
    const ordenes: OrdenDeLive[] = [
      orden("A", "2026-12-02T00:10:00Z", { ingresoTikTok: 210 }), // 18:10 MX, con número de TikTok
      orden("B", "2026-12-02T01:59:00Z"), // 19:59 MX, sin número: precio × cantidad
      orden("C", "2026-12-02T02:00:00Z"), // 20:00 MX: ya fuera (el fin no entra)
      orden("D", "2026-12-02T00:30:00Z", { estado: "CANCELLED" }),
      orden("E", "2026-12-02T00:40:00Z", { creador: "mafer" }), // de creador, no del host
      orden("F", "2026-12-02T00:45:00Z", { afiliadoLeido: false }), // sin revisar
      orden("G", "2026-12-02T00:50:00Z", { esMuestra: true }),
      orden("H", "2026-12-02T00:55:00Z"), // reembolsado
      orden("I", "2026-12-02T01:05:00Z"), // devolución en proceso: cuenta y se avisa
      orden("J", "2026-12-02T16:30:00Z"), // 10:30 MX del día 2
      orden("K", "2026-12-02T01:10:00Z", { estado: "UNPAID" }),
    ];
    const renglones = [
      renglon("A", "GT148-BLK-24-MX", 1, 199),
      renglon("B", "GT148-BLK-25-MX", 2, 150),
      renglon("B", "GT114-BLK-25-MX", 1, 100, "CANCELLED"), // renglón cancelado no suma
      renglon("C", "GT148-BLK-24-MX", 1, 199),
      renglon("D", "GT148-BLK-24-MX", 1, 199),
      renglon("E", "GT148-BLK-24-MX", 1, 199),
      renglon("F", "GT148-BLK-24-MX", 1, 199),
      renglon("G", "GT148-BLK-24-MX", 1, 0),
      renglon("H", "GT148-BLK-24-MX", 1, 250),
      renglon("I", "GT148-BLK-24-MX", 1, 180),
      renglon("J", "GT135-BLK-24-MX", 1, 120),
      renglon("K", "GT148-BLK-24-MX", 1, 199),
    ];
    const devoluciones = [
      { orderId: "H", estado: "RETURN_OR_REFUND_REQUEST_COMPLETE", reembolso: 250 },
      { orderId: "I", estado: "AWAITING_BUYER_SHIP", reembolso: 180 },
      { orderId: "A", estado: "RETURN_OR_REFUND_REQUEST_CANCEL", reembolso: 199 }, // cancelada: no afecta
    ];
    const r = calcularComision(ordenes, renglones, tramos, devoluciones, 10);
    const t1 = r.tramos[0].totales;
    expect(t1.pedidos).toBe(3); // A, B, I
    expect(t1.pares).toBe(4);
    expect(t1.gmv).toBe(210 + 300 + 180);
    expect(t1.pagoCliente).toBe(199 + 300 + 180);
    expect(t1.comision).toBe(69);
    expect(t1.deCreadores).toBe(1);
    expect(t1.sinRevisar).toBe(1);
    expect(t1.reembolsados).toBe(1);
    expect(t1.gmvReembolsado).toBe(250);
    expect(t1.conDevolucionEnProceso).toBe(1);
    expect(r.tramos[0].pedidos.map((p) => `${p.orderId} ${p.hora}`)).toEqual(["A 18:10", "I 19:05", "B 19:59"]);
    expect(r.tramos[1].totales).toMatchObject({ pedidos: 1, pares: 1, gmv: 120, comision: 12 });
    expect(r.total).toMatchObject({ pedidos: 4, pares: 5, gmv: 810, comision: 81, reembolsados: 1 });
    expect(r.porcentaje).toBe(10);
  });

  it("junto al tramo va lo que TikTok atribuye al live, con su propia comisión", () => {
    const tramos: Tramo[] = [
      { fecha: "2026-12-01", desde: "18:00", hasta: "20:00", liveId: "L1", titulo: "Botas" },
      { fecha: "2026-12-02", desde: "18:00", hasta: "20:00", liveId: "L2", titulo: "Sin pesos" },
      { fecha: "2026-12-03", desde: "18:00", hasta: "20:00" },
    ];
    const ordenes = [orden("A", "2026-12-02T01:00:00Z")];
    const atribuido = new Map([
      ["L1", { pedidos: 108, gmv: 25000.5 }],
      ["L2", { pedidos: 6, gmv: null }],
    ]);
    const r = calcularComision(ordenes, [renglon("A", "GT148-BLK-24-MX", 1, 199, "COMPLETED", "L1")], tramos, [], 10, atribuido);
    expect(r.tramos[0].fuente).toBe("live");
    expect(r.tramos[2].fuente).toBe("horario");
    expect(r.tramos[0].tiktok).toEqual({ pedidos: 108, gmv: 25000.5 });
    expect(r.tramos[0].totales).toMatchObject({ gmv: 199, comision: 19.9, gmvTikTok: 25000.5, pedidosTikTok: 108, comisionTikTok: 2500.05, tramosSinTikTok: 0 });
    expect(r.tramos[1].totales).toMatchObject({ gmvTikTok: null, comisionTikTok: null, tramosSinTikTok: 1 });
    expect(r.tramos[2].tiktok).toBeNull();
    expect(r.total).toMatchObject({ gmv: 199, gmvTikTok: 25000.5, pedidosTikTok: 108, comisionTikTok: 2500.05, tramosSinTikTok: 2 });
  });

  it("con el room_id de TikTok, el tramo de un live cuenta los pedidos que salieron de ESE live, a la hora que sea", () => {
    const tramos: Tramo[] = [{ fecha: "2026-12-01", desde: "18:00", hasta: "20:00", liveId: "L1", titulo: "Botas" }];
    const ordenes: OrdenDeLive[] = [
      orden("A", "2026-12-02T00:10:00Z"), // en el horario y del live
      orden("B", "2026-12-02T03:30:00Z"), // fuera del horario pero del live (la compró después): cuenta
      orden("C", "2026-12-02T00:20:00Z"), // en el horario, de ningún live (tarjeta de producto): no cuenta, se explica
      orden("D", "2026-12-02T00:25:00Z"), // en el horario, sin leer su room_id: no cuenta, se avisa
      orden("E", "2026-12-02T00:30:00Z", { creador: "mafer" }), // del live de una creadora: no es nuestro
      orden("F", "2026-12-02T00:40:00Z", { creador: "mafer", afiliadoLeido: false }), // room_id nuestro manda sobre el creador
      orden("G", "2026-12-02T00:50:00Z", { estado: "CANCELLED" }), // del live pero cancelado
      orden("H", "2026-12-02T00:55:00Z"), // del live pero reembolsado
    ];
    const renglones = [
      renglon("A", "GT148-BLK-24-MX", 1, 199, "COMPLETED", "L1"),
      renglon("A", "GT114-BLK-24-MX", 1, 100, "CANCELLED", "L1"), // par cancelado del mismo pedido: no suma
      renglon("B", "GT148-BLK-25-MX", 2, 150, "COMPLETED", "L1"),
      renglon("C", "GT148-BLK-24-MX", 1, 199, "COMPLETED", ""),
      renglon("D", "GT148-BLK-24-MX", 1, 199, "COMPLETED", null),
      renglon("E", "GT148-BLK-24-MX", 1, 199, "COMPLETED", "L-creadora"),
      renglon("F", "GT148-BLK-24-MX", 1, 180, "COMPLETED", "L1"),
      renglon("G", "GT148-BLK-24-MX", 1, 199, "CANCELLED", "L1"),
      renglon("H", "GT148-BLK-24-MX", 1, 250, "COMPLETED", "L1"),
    ];
    const r = calcularComision(ordenes, renglones, tramos, [{ orderId: "H", estado: "RETURN_OR_REFUND_REQUEST_COMPLETE", reembolso: 250 }], 10);
    const tc = r.tramos[0];
    expect(tc.fuente).toBe("live");
    expect(tc.pedidos.map((p) => p.orderId)).toEqual(["A", "F", "B"]);
    expect(tc.totales).toMatchObject({ pedidos: 3, pares: 4, gmv: 199 + 300 + 180, comision: 67.9, reembolsados: 1, gmvReembolsado: 250, enHorarioSinLive: 1, sinLeerLive: 1, deCreadores: 0, sinRevisar: 0 });
    // Antes del 22-oct-2026 TikTok no mandaba el room_id: el tramo de un live va por horario.
    const viejo = calcularComision(ordenes, renglones, [{ ...tramos[0], fecha: "2026-10-01" }], [], 10);
    expect(viejo.tramos[0].fuente).toBe("horario");
    expect(viejo.tramos[0].totales.pedidos).toBe(0);
  });

  it("un pedido en dos tramos encimados cuenta una vez y un tramo mal escrito se declara", () => {
    const tramos: Tramo[] = [
      { fecha: "2026-12-01", desde: "18:00", hasta: "20:00" },
      { fecha: "2026-12-01", desde: "19:00", hasta: "21:00" },
      { fecha: "2026-12-01", desde: "xx", hasta: "21:00" },
    ];
    const ordenes = [orden("A", "2026-12-02T01:30:00Z")];
    const r = calcularComision(ordenes, [renglon("A", "GT148-BLK-24-MX", 1, 100)], tramos, [], 0);
    expect(r.tramos[0].totales.pedidos).toBe(1);
    expect(r.tramos[1].totales.pedidos).toBe(0);
    expect(r.tramos[2].error).toBeTruthy();
    expect(r.total).toMatchObject({ pedidos: 1, gmv: 100, comision: 0, gmvTikTok: null, comisionTikTok: null });
  });
});
