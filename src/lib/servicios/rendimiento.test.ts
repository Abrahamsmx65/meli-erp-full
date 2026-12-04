import { describe, expect, it } from "vitest";
import type { Consolidado } from "./consolidado";
import type { InversionEnBodega } from "./inventario";
import { armarRendimiento, tallaDeSku } from "./rendimiento";
import { compararRendimiento, filtrarRendimiento, modeloParaLista } from "./rendimiento-vista";

const fila = (modelo: string, categoria: string, unidades: number, importe: number, neto: number, costo: number | null, ads: number, cargoGeneral: number) => ({
  modelo,
  categoria,
  canales: [],
  unidades,
  importe,
  comision: 0,
  envio: 0,
  isr: 0,
  iva: 0,
  otros: 0,
  ajusteLiquidacion: 0,
  neto,
  costo,
  ads,
  cargoGeneral,
  ganancia: costo == null ? null : neto - costo - ads - cargoGeneral,
});

function consolidado(canales: { canal: string; calculable?: boolean; porModelo: ReturnType<typeof fila>[] }[]): Consolidado {
  return {
    canales: canales.map((c) => ({
      canal: c.canal,
      calculable: c.calculable ?? true,
      unidades: c.porModelo.reduce((a, f) => a + f.unidades, 0),
      ventaBruta: c.porModelo.reduce((a, f) => a + f.importe, 0),
      publicidad: c.porModelo.reduce((a, f) => a + f.ads, 0),
      utilidadNeta: c.porModelo.reduce((a, f) => a + (f.ganancia ?? 0), 0),
      porModelo: c.porModelo,
    })),
  } as unknown as Consolidado;
}

const inversion = (modelo: string, categoria: string, costo: number, enBodega: number, enFull: number): InversionEnBodega =>
  ({
    categorias: [
      {
        categoria,
        porModelo: [
          {
            modelo,
            costo,
            pares: { enBodega, enCamino: 0, enFull, enFba: 0, enTikTok: 0 },
            valor: { enBodega: enBodega * costo, enCamino: 0, enFull: enFull * costo, enFba: 0, enTikTok: 0, total: (enBodega + enFull) * costo },
          },
        ],
      },
    ],
  }) as unknown as InversionEnBodega;

describe("tallaDeSku", () => {
  it("lee la talla al final, antes del color (Amazon) o la del catálogo", () => {
    expect(tallaDeSku("GT114-BLK-25-MX")).toBe("25");
    expect(tallaDeSku("GT128-23-BLK-MX")).toBe("23");
    expect(tallaDeSku("GT114-DK BROWN", "27")).toBe("27");
    expect(tallaDeSku("GT114-BLK")).toBeNull();
  });
});

describe("armarRendimiento", () => {
  const base = () =>
    armarRendimiento({
      desde: "2026-11-04",
      hasta: "2026-12-03",
      consolidados: [
        consolidado([
          { canal: "meli_calzado", porModelo: [fila("GT114", "PANTUFLAS", 60, 12000, 8000, 3000, 600, 400)] },
          { canal: "amazon", porModelo: [fila("GT114", "PANTUFLAS", 10, 2500, 1500, 500, 900, 200)] },
        ]),
        consolidado([
          { canal: "meli_calzado", porModelo: [fila("GT114", "PANTUFLAS", 30, 6000, 4000, 1500, 300, 200), fila("GT200", "BOTAS", 5, 2000, 1400, null, 0, 50)] },
          { canal: "tiktok", calculable: false, porModelo: [fila("GT114", "PANTUFLAS", 99, 9999, 0, 0, 0, 0)] },
        ]),
      ],
      inversionCalzado: inversion("GT114", "PANTUFLAS", 50, 100, 80),
      skus: [
        { sku: "GT114-BLK-24-MX", modelo: "GT114", color: "BLK", enBodega: 60, enFull: 0 },
        { sku: "GT114-BLK-25-MX", modelo: "GT114", color: "BLK", enBodega: 40, enFull: 50 },
        { sku: "GT114-BEIGE-25-MX", modelo: "GT114", color: "BEIGE", enFull: 30, enFabrica: 500 },
      ],
      ventas: [
        ["meli_calzado", "GT114-BLK-24-MX", 20, 4000],
        ["meli_calzado", "GT114-BLK-25-MX", 50, 10000],
        ["amazon", "GT114-25-BEIGE-MX", 10, 2500],
        ["tiktok", "GT114-BEIGE-25-MX", 20, 4000],
      ],
      lineasPlan: [
        { sku: "GT114-BLK-24-MX", talla: "24", diasSinStock: 40, disponible: 0, demandaDiaria: 1.2 },
        { sku: "GT114-BLK-25-MX", talla: "25", diasSinStock: 2, disponible: 50, demandaDiaria: 2 },
        { sku: "GT114-BEIGE-25-MX", talla: "25", diasSinStock: 0, disponible: 30, demandaDiaria: 1 },
      ],
      diasPlan: 60,
      generadoEn: "2026-12-04T00:00:00Z",
    });

  it("suma los tramos por canal y saca la ganancia de cada marketplace", () => {
    const r = base();
    expect(r.dias).toBe(30);
    const m = r.modelos.find((x) => x.modelo === "GT114")!;
    expect(m.canales.meli_calzado).toMatchObject({ unidades: 90, importe: 18000, neto: 12000, costo: 4500, ads: 900, cargoGeneral: 600, ganancia: 6000 });
    expect(m.canales.amazon?.ganancia).toBe(-100);
    // TikTok no fue calculable: no entra y se avisa.
    expect(m.canales.tiktok).toBeUndefined();
    expect(r.avisos.some((a) => a.includes("TikTok"))).toBe(true);
    expect(m.total.ganancia).toBe(5900);
    expect(m.total.unidades).toBe(100);
    expect(m.gananciaPorUnidad).toBe(59);
    expect(m.tacos).toBeCloseTo(1800 / 20500, 6);
  });

  it("junta inversión, cobertura y retorno", () => {
    const m = base().modelos.find((x) => x.modelo === "GT114")!;
    expect(m.pares).toMatchObject({ enBodega: 100, enFull: 80, total: 180 });
    expect(m.enFabrica).toBe(500);
    expect(m.inversion?.total).toBe(9000);
    expect(m.alcanza).toBe(54); // 180 pares ÷ (100 ÷ 30 días)
    expect(m.retorno).toBeCloseTo(5900 / 9000, 6);
  });

  it("ordena colores y marca las tallas que faltan", () => {
    const m = base().modelos.find((x) => x.modelo === "GT114")!;
    expect(m.colores.map((c) => [c.color, c.ventas.total])).toEqual([
      ["BLK", 70],
      ["BEIGE", 30],
    ]);
    expect(m.colores[0].parte).toBeCloseTo(0.7, 6);
    const t24 = m.tallas.find((t) => t.talla === "24")!;
    expect(t24.estado).toBe("falta_seguido");
    expect(t24.sinStock).toBeCloseTo(40 / 60, 6);
    expect(t24.enVenta).toBe(0);
    expect(t24.enReserva).toBe(60);
    const t25 = m.tallas.find((t) => t.talla === "25")!;
    expect(t25.estado).toBe("ok");
    expect(t25.ventas).toMatchObject({ meli: 50, amazon: 10, tiktok: 20, total: 80 });
    expect(m.faltantes).toHaveLength(1);
    expect(m.faltantes[0]).toMatchObject({ sku: "GT114-BLK-24-MX", enFull: 0, enReserva: 60 });
    expect(m.senales.some((s) => s.texto.includes("toca mandar"))).toBe(true);
    expect(m.senales.some((s) => s.texto.includes("Amazon pierde"))).toBe(true);
  });

  it("sin costo, la ganancia es null y no cero; la categoría lo declara", () => {
    const r = base();
    const m = r.modelos.find((x) => x.modelo === "GT200")!;
    expect(m.total.ganancia).toBeNull();
    expect(m.parcial).toBe(true);
    const botas = r.categorias.find((c) => c.categoria === "BOTAS")!;
    expect(botas.ganancia).toBeNull();
    expect(botas.parcial).toBe(true);
    const pantuflas = r.categorias.find((c) => c.categoria === "PANTUFLAS")!;
    expect(pantuflas).toMatchObject({ modelos: 1, unidades: 100, ganancia: 5900, inversion: 9000, faltantes: 1 });
    expect(pantuflas.porCanal.amazon?.ganancia).toBe(-100);
    expect(r.total.ganancia).toBe(5900);
  });

  it("la lista se busca y se ordena", () => {
    const lista = base().modelos.map(modeloParaLista);
    expect(filtrarRendimiento(lista, "pantu").map((m) => m.modelo)).toEqual(["GT114"]);
    expect([...lista].sort(compararRendimiento("modelo")).map((m) => m.modelo)).toEqual(["GT114", "GT200"]);
    expect([...lista].sort(compararRendimiento("ganancia"))[0].modelo).toBe("GT114");
    expect(lista.find((m) => m.modelo === "GT114")?.colorTop).toBe("BLK");
  });
});
