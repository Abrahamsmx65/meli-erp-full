import { describe, expect, it } from "vitest";
import {
  asuntoDeCorte,
  cuandoMx,
  cuerpoDeCorte,
  destinatariosDeCortes,
  DESTINATARIO_CORTES,
  LIMITE_ADJUNTOS_BYTES,
  nombreDeEtiquetas,
  partirTomos,
  pesoLegible,
  type DatosCorreoCorte,
} from "./corte-correo";

const datos: DatosCorreoCorte = {
  numero: 190,
  creadoEn: "2026-12-07T18:15:44Z",
  pedidos: 1061,
  pares: 1074,
  paquetes: 1061,
  filtro: "solo GT148 · DK BROWN",
  handover: "PICKUP",
  etiquetas: { nombre: "Corte-190-etiquetas.pdf", desde: 1, hasta: 1061, guias: 1061, bytes: 12_900_000 },
  parte: null,
  adjuntos: ["Corte-190-etiquetas.pdf", "Corte-190-lista-de-empaque.pdf", "Corte-190-surtido.pdf"],
};

describe("correo del corte", () => {
  it("sin variable de entorno va a Daniel; con ella, a la lista separada por coma", () => {
    expect(destinatariosDeCortes(undefined)).toEqual([DESTINATARIO_CORTES]);
    expect(destinatariosDeCortes(" a@x.com, b@y.com ,")).toEqual(["a@x.com", "b@y.com"]);
  });
  it("la hora va en México", () => {
    expect(cuandoMx("2026-12-07T18:15:44Z")).toMatch(/07-dic, 12:15/);
  });
  it("el asunto lleva el número, el filtro y los pedidos; en partes, cuál parte y su rango", () => {
    expect(asuntoDeCorte(datos)).toBe("Corte #190 (solo GT148 · DK BROWN): 1,061 pedidos · etiquetas y lista de empaque");
    expect(asuntoDeCorte({ ...datos, filtro: null })).toBe("Corte #190: 1,061 pedidos · etiquetas y lista de empaque");
    const parte2: DatosCorreoCorte = {
      ...datos,
      parte: { n: 2, de: 3 },
      etiquetas: { nombre: "Corte-190-etiquetas-parte-2-de-3.pdf", desde: 401, hasta: 800, guias: 400, bytes: 9_000_000 },
      adjuntos: ["Corte-190-etiquetas-parte-2-de-3.pdf"],
    };
    expect(asuntoDeCorte(parte2)).toBe("Corte #190 (solo GT148 · DK BROWN): 1,061 pedidos · etiquetas parte 2 de 3 (#401 a #800)");
    expect(asuntoDeCorte({ ...parte2, parte: { n: 1, de: 3 } })).toContain("parte 1 de 3 (#401 a #800) y lista de empaque");
  });
  it("el cuerpo dice qué PDF va adjunto, su rango y su peso", () => {
    const { html, texto } = cuerpoDeCorte(datos);
    expect(html).toContain("Corte-190-etiquetas.pdf");
    expect(html).toContain("#1 a #1,061");
    expect(html).toContain("12.3 MB");
    expect(html).not.toContain("href=\"https://x/");
    expect(html).toContain("Corte-190-lista-de-empaque.pdf");
    expect(html).not.toContain("no caben en un solo correo");
    expect(texto).toContain("Etiquetas (PDF 4 × 6 pulgadas, adjunto): Corte-190-etiquetas.pdf");
    expect(texto).toContain("1,061 pedidos");
  });
  it("en partes el cuerpo lo explica y la parte 2 remite a la 1 por la lista", () => {
    const { html, texto } = cuerpoDeCorte({
      ...datos,
      parte: { n: 2, de: 3 },
      etiquetas: { nombre: "Corte-190-etiquetas-parte-2-de-3.pdf", desde: 401, hasta: 800, guias: 400, bytes: 9_000_000 },
      adjuntos: ["Corte-190-etiquetas-parte-2-de-3.pdf"],
    });
    expect(html).toContain("parte 2 de 3");
    expect(html).toContain("no caben en un solo correo");
    expect(html).toContain("van en el correo de la parte 1");
    expect(texto).toContain("Parte 2 de 3");
  });
  it("sin PDF de etiquetas lo dice en rojo", () => {
    const { html } = cuerpoDeCorte({ ...datos, etiquetas: null, adjuntos: ["Corte-190-lista-de-empaque.pdf"] });
    expect(html).toContain("no se pudo armar");
  });
  it("partirTomos junta tomos seguidos mientras quepan y abre otra parte cuando no", () => {
    const mb = 1024 * 1024;
    expect(partirTomos([{ tomo: 1, bytes: 3 * mb }, { tomo: 2, bytes: 3 * mb }], LIMITE_ADJUNTOS_BYTES)).toEqual([[1, 2]]);
    expect(partirTomos([{ tomo: 1, bytes: 9 * mb }, { tomo: 2, bytes: 9 * mb }, { tomo: 3, bytes: 9 * mb }, { tomo: 4, bytes: 2 * mb }], 17.5 * mb)).toEqual([[1], [2], [3, 4]]);
    // Un tomo más pesado que el límite va solo: no se parte.
    expect(partirTomos([{ tomo: 1, bytes: 20 * mb }, { tomo: 2, bytes: 1 * mb }], 17.5 * mb)).toEqual([[1], [2]]);
    expect(partirTomos([], 1)).toEqual([]);
  });
  it("nombres y pesos", () => {
    expect(nombreDeEtiquetas(190, null)).toBe("Corte-190-etiquetas.pdf");
    expect(nombreDeEtiquetas(190, { n: 1, de: 1 })).toBe("Corte-190-etiquetas.pdf");
    expect(nombreDeEtiquetas(190, { n: 2, de: 3 })).toBe("Corte-190-etiquetas-parte-2-de-3.pdf");
    expect(pesoLegible(12_900_000)).toBe("12.3 MB");
    expect(pesoLegible(850 * 1024)).toBe("850 KB");
    expect(LIMITE_ADJUNTOS_BYTES).toBeLessThan(18 * 1024 * 1024);
  });
});
