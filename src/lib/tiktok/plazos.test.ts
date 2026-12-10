import { describe, expect, it } from "vitest";
import { contarVencenHoy, ordenarPorVencimiento, pedidosQueVencenHoy, plazosDePedido, resumirPlazos, tienePlazos } from "./plazos";

/** Miércoles 2 de diciembre de 2026, 10:00 de México (UTC-6). */
const AHORA = new Date("2026-12-02T16:00:00Z");

describe("plazosDePedido lee los plazos del pedido crudo de TikTok", () => {
  it("convierte los segundos UNIX a ISO y deja null lo que no viene", () => {
    const p = plazosDePedido({ rts_sla_time: 1796313600, tts_sla_time: 1796400000, delivery_due_time: "1765000000" });
    expect(p.confirmar).toBe("2026-12-03T16:00:00.000Z");
    expect(p.recoleccion).toBe("2026-12-04T16:00:00.000Z");
    expect(p.entrega).toBe("2025-12-06T05:46:40.000Z");
    expect(p.corteRecoleccion).toBeNull();
    expect(tienePlazos(p)).toBe(true);
  });

  it("un pedido sin plazos no inventa nada", () => {
    const p = plazosDePedido({ id: "1" });
    expect(p.confirmar).toBeNull();
    expect(tienePlazos(p)).toBe(false);
    expect(tienePlazos(plazosDePedido({ rts_sla_time: 0 }))).toBe(false);
  });
});

describe("resumirPlazos cuenta por cuándo vence la confirmación", () => {
  it("vencidos, hoy, mañana, después y sin plazo, con el próximo", () => {
    const r = resumirPlazos(
      [
        { orderId: "vencido", venceConfirmarEn: "2026-12-02T15:00:00Z" }, // hoy 9:00 MX, ya pasó
        { orderId: "hoy", venceConfirmarEn: "2026-12-03T05:30:00Z" }, // hoy 23:30 MX
        { orderId: "manana", venceConfirmarEn: "2026-12-03T18:00:00Z" }, // mañana 12:00 MX
        { orderId: "despues", venceConfirmarEn: "2026-12-05T18:00:00Z" },
        { orderId: "sin", venceConfirmarEn: null },
        { orderId: "sin2" },
      ],
      AHORA,
    );
    expect(r).toEqual({ vencidos: 1, vencenHoy: 1, vencenManana: 1, despues: 1, sinPlazo: 2, proximo: "2026-12-03T05:30:00.000Z", proximoPedido: "hoy" });
  });

  it("sin pendientes todo es cero", () => {
    expect(resumirPlazos([], AHORA).proximo).toBeNull();
  });
});

describe("ordenarPorVencimiento", () => {
  it("el plazo más próximo primero y los sin plazo al final en su orden", () => {
    const orden = ordenarPorVencimiento([
      { orderId: "sin-a" },
      { orderId: "tarde", venceConfirmarEn: "2026-12-05T00:00:00Z" },
      { orderId: "sin-b", venceConfirmarEn: null },
      { orderId: "pronto", venceConfirmarEn: "2026-12-02T00:00:00Z" },
    ]).map((p) => p.orderId);
    expect(orden).toEqual(["pronto", "tarde", "sin-a", "sin-b"]);
  });
});

describe("pedidosQueVencenHoy (corte de lo que vence hoy, 10-dic-2026)", () => {
  const lista = [
    { orderId: "vencido", venceConfirmarEn: "2026-12-02T15:00:00Z" }, // hoy 9:00 MX, ya pasó
    { orderId: "hoy", venceConfirmarEn: "2026-12-03T05:30:00Z" }, // hoy 23:30 MX
    { orderId: "manana", venceConfirmarEn: "2026-12-03T18:00:00Z" }, // mañana 12:00 MX
    { orderId: "sin" },
  ];
  it("entran los que vencen hoy en México y los ya vencidos; mañana y sin plazo no", () => {
    expect(pedidosQueVencenHoy(lista, true, AHORA).map((p) => p.orderId)).toEqual(["vencido", "hoy"]);
    expect(contarVencenHoy(lista, AHORA)).toBe(2);
  });
  it("sin el filtro devuelve todo tal cual", () => {
    expect(pedidosQueVencenHoy(lista, false, AHORA)).toBe(lista);
  });
});
