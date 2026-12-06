import { describe, expect, it } from "vitest";
import { armarComparacion, basesDe, desdeNecesario, unirSeries } from "./comparar-periodos";
import { cambio, minutoMx, restarDias } from "./monitor-hoy";
import type { VentasTiempo } from "./ventas-tiempo";

const HOY = "2026-10-09";
const calzado: VentasTiempo = {
  canal: "meli_calzado",
  dias: [
    { f: "2026-10-02", u: 40, o: 40, i: 8000 },
    { f: "2026-10-08", u: 20, o: 20, i: 4000 },
    { f: HOY, u: 12, o: 12, i: 2400 },
  ],
  // ayer: 10 a las 9 y 10 a las 21; hace una semana: 20 a las 9 y 20 a las 21
  horas: [
    { f: "2026-10-02", h: 9, u: 20, o: 20, i: 4000 },
    { f: "2026-10-02", h: 21, u: 20, o: 20, i: 4000 },
    { f: "2026-10-08", h: 9, u: 10, o: 10, i: 2000 },
    { f: "2026-10-08", h: 21, u: 10, o: 10, i: 2000 },
    { f: HOY, h: 9, u: 12, o: 12, i: 2400 },
  ],
};
const amazon: VentasTiempo = {
  canal: "amazon",
  dias: [
    { f: "2026-10-08", u: 5, o: 5, i: 1000 },
    { f: HOY, u: 2, o: 2, i: 400 },
  ],
  horas: [],
};
const hoyR = { desde: HOY, hasta: HOY };

describe("comparación de periodos: hoy", () => {
  it("fechas y minuto de México", () => {
    expect(restarDias(HOY, 7)).toBe("2026-10-02");
    expect(minutoMx(Date.parse("2026-10-09T16:30:00Z"))).toBe(10 * 60 + 30);
  });

  it("compara contra lo que ayer llevaba A ESTA HORA, no contra el día completo", () => {
    const m = armarComparacion([calzado], hoyR, HOY, 12 * 60);
    const c = m.canales[0];
    expect(c.actual).toEqual({ u: 12, i: 2400 });
    expect(c.bases[0].aLaPar).toEqual({ u: 10, i: 2000 });
    expect(c.bases[0].completo).toEqual({ u: 20, i: 4000 });
    expect(c.bases[1].aLaPar).toEqual({ u: 20, i: 4000 });
    expect(cambio(m.total.actual.i, m.total.bases[0].aLaPar?.i)).toBeCloseTo(0.2);
    expect(m.bases.map((b) => b.titulo)).toEqual(["Ayer a esta hora", "El viernes pasado a esta hora"]);
  });

  it("la hora en curso cuenta en proporción a sus minutos", () => {
    const m = armarComparacion([calzado], hoyR, HOY, 9 * 60 + 30);
    expect(m.canales[0].bases[0].aLaPar?.u).toBeCloseTo(5);
  });

  it("las horas se escalan al total del día cuando no todas las órdenes traen hora", () => {
    const parcial: VentasTiempo = { ...calzado, dias: calzado.dias.map((d) => (d.f === "2026-10-08" ? { ...d, u: 40, i: 8000 } : d)) };
    const m = armarComparacion([parcial], hoyR, HOY, 12 * 60);
    expect(m.canales[0].bases[0].aLaPar).toEqual({ u: 20, i: 4000 });
  });

  it("un canal sin hora sale de la comparación a esta hora y se nombra", () => {
    const m = armarComparacion([calzado, amazon], hoyR, HOY, 12 * 60);
    expect(m.total.actual).toEqual({ u: 14, i: 2800 });
    expect(m.total.bases[0].aLaPar).toEqual({ u: 10, i: 2000 });
    expect(m.total.bases[0].actualComparable).toEqual({ u: 12, i: 2400 });
    expect(m.total.bases[0].fuera).toEqual(["Amazon"]);
    expect(m.total.bases[0].completo).toEqual({ u: 25, i: 5000 });
  });

  it("la curva de hoy llega solo hasta la hora actual", () => {
    const m = armarComparacion([calzado], hoyR, HOY, 12 * 60);
    expect(m.paso).toBe("hora");
    expect(m.curvas.actual).toHaveLength(13);
    expect(m.curvas.bases[0]).toHaveLength(24);
    expect(m.curvas.bases[0][23]).toEqual({ u: 20, i: 4000 });
  });
});

describe("comparación de periodos: otras fechas", () => {
  it("un día pasado se compara completo contra el día anterior y la semana anterior", () => {
    const ayer = { desde: "2026-10-08", hasta: "2026-10-08" };
    const b = basesDe(ayer, HOY);
    expect(b.map((x) => x.desde)).toEqual(["2026-10-07", "2026-10-01"]);
    expect(b[0].titulo).toBe("Un día antes");
    const m = armarComparacion([calzado], ayer, HOY, 12 * 60);
    expect(m.incluyeHoy).toBe(false);
    expect(m.canales[0].actual).toEqual({ u: 20, i: 4000 });
    expect(m.curvas.actual).toHaveLength(24);
  });

  it("varios días: contra los N anteriores y cuatro semanas antes", () => {
    const r = { desde: "2026-10-03", hasta: HOY };
    const b = basesDe(r, HOY);
    expect(b[0]).toMatchObject({ desde: "2026-09-26", hasta: "2026-10-02", corto: "7 días antes" });
    expect(b[1]).toMatchObject({ desde: "2026-09-05", hasta: "2026-09-11" });
    expect(desdeNecesario(r, HOY)).toBe("2026-09-05");
  });

  it("este mes: contra los mismos días del mes pasado, topado en un mes corto", () => {
    const b = basesDe({ desde: "2026-10-01", hasta: HOY }, HOY);
    expect(b[1]).toMatchObject({ desde: "2026-09-01", hasta: "2026-09-09", corto: "Mes pasado" });
    const marzo = basesDe({ desde: "2026-03-01", hasta: "2026-03-31" }, "2026-03-31");
    expect(marzo[1]).toMatchObject({ desde: "2026-02-01", hasta: "2026-02-28" });
  });

  it("30 días solo se compara contra los 30 anteriores", () => {
    expect(basesDe({ desde: restarDias(HOY, 29), hasta: HOY }, HOY)).toHaveLength(1);
  });

  it("si termina hoy, el último día de la base se corta a esta hora", () => {
    const serie: VentasTiempo = {
      canal: "meli_calzado",
      dias: [
        { f: "2026-10-06", u: 10, o: 10, i: 1000 },
        { f: "2026-10-07", u: 20, o: 20, i: 2000 },
        { f: "2026-10-08", u: 30, o: 30, i: 3000 },
        { f: HOY, u: 8, o: 8, i: 800 },
      ],
      horas: [
        { f: "2026-10-07", h: 9, u: 10, o: 10, i: 1000 },
        { f: "2026-10-07", h: 21, u: 10, o: 10, i: 1000 },
      ],
    };
    // 8 y 9 de octubre contra 6 y 7: el 6 completo + la mitad del 7
    const m = armarComparacion([serie], { desde: "2026-10-08", hasta: HOY }, HOY, 12 * 60);
    expect(m.total.actual).toEqual({ u: 38, i: 3800 });
    expect(m.total.bases[0].aLaPar).toEqual({ u: 20, i: 2000 });
    expect(m.total.bases[0].completo).toEqual({ u: 30, i: 3000 });
    expect(m.paso).toBe("dia");
    expect(m.curvas.actual).toEqual([
      { u: 30, i: 3000 },
      { u: 38, i: 3800 },
    ]);
  });

  it("une la serie del periodo con la historia sin contar dos veces", () => {
    const historia: VentasTiempo = { canal: "meli_calzado", dias: [{ f: "2026-10-08", u: 1, o: 1, i: 1 }, { f: HOY, u: 99, o: 99, i: 99 }], horas: [] };
    const actual: VentasTiempo = { canal: "meli_calzado", dias: [{ f: HOY, u: 5, o: 5, i: 5 }], horas: [] };
    expect(unirSeries([actual], [historia], HOY)[0].dias.map((d) => d.u)).toEqual([1, 5]);
  });
});
