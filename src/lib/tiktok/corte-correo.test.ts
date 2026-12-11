import { describe, expect, it } from "vitest";
import { asuntoDeCorte, cuandoMx, cuerpoDeCorte, destinatariosDeCortes, DESTINATARIO_CORTES } from "./corte-correo";

const datos = {
  numero: 190,
  creadoEn: "2026-12-07T18:15:44Z",
  pedidos: 1061,
  pares: 1074,
  paquetes: 1061,
  filtro: "solo GT148 · DK BROWN",
  handover: "PICKUP",
  tomos: [
    { tomo: 1, desde: 1, hasta: 200, url: "https://x/t1" },
    { tomo: 2, desde: 201, hasta: 400, url: null },
  ],
  adjuntos: ["Corte-190-lista-de-empaque.pdf", "Corte-190-surtido.pdf"],
};

describe("correo del corte", () => {
  it("sin variable de entorno va a Daniel; con ella, a la lista separada por coma", () => {
    expect(destinatariosDeCortes(undefined)).toEqual([DESTINATARIO_CORTES]);
    expect(destinatariosDeCortes(" a@x.com, b@y.com ,")).toEqual(["a@x.com", "b@y.com"]);
  });
  it("la hora va en México", () => {
    expect(cuandoMx("2026-12-07T18:15:44Z")).toMatch(/07-dic, 12:15/);
  });
  it("el asunto lleva el número, el filtro y los pedidos", () => {
    expect(asuntoDeCorte(datos)).toBe("Corte #190 (solo GT148 · DK BROWN): 1,061 pedidos · etiquetas y lista de empaque");
    expect(asuntoDeCorte({ ...datos, filtro: null })).toBe("Corte #190: 1,061 pedidos · etiquetas y lista de empaque");
  });
  it("el cuerpo trae cada tomo con su rango, el enlace si hay y los adjuntos", () => {
    const { html, texto } = cuerpoDeCorte(datos);
    expect(html).toContain('href="https://x/t1"');
    expect(html).toContain("tomo 1 de 2 (#1 a #200)");
    expect(html).toContain("tomo 2 de 2 (#201 a #400)");
    expect(html).toContain("no se pudo armar");
    expect(html).toContain("Corte-190-lista-de-empaque.pdf");
    expect(texto).toContain("- Tomo 1 de 2 (#1 a #200): https://x/t1");
    expect(texto).toContain("1,061 pedidos");
  });
});
