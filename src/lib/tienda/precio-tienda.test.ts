import { describe, expect, it } from "vitest";
import { aNoventaYNueve, netoDeTienda, precioTienda } from "./precio-tienda";

describe("precioTienda", () => {
  it("deja al menos el neto del relámpago después de guía, publicidad y Mercado Pago", () => {
    const precio = precioTienda(126.87)!;
    expect(precio).toBe(251.99);
    expect(netoDeTienda(precio)).toBeGreaterThanOrEqual(126.87);
    // y a lo más un peso arriba (el redondeo a .99)
    expect(netoDeTienda(precio)).toBeLessThan(126.87 + 1);
  });
  it("sin neto no inventa precio", () => {
    expect(precioTienda(null)).toBeNull();
    expect(precioTienda(0)).toBeNull();
  });
});

describe("aNoventaYNueve", () => {
  it("sube a .99", () => {
    expect(aNoventaYNueve(263.2)).toBe(263.99);
    expect(aNoventaYNueve(263.99)).toBe(263.99);
    expect(aNoventaYNueve(264)).toBe(264.99);
  });
});
