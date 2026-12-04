import { describe, expect, it } from "vitest";
import { nombreProducto } from "./catalogo-vista";

describe("nombreProducto", () => {
  it("deja lo que el zapato ES, sin marca, género ni descripción", () => {
    expect(nombreProducto("GETAC Zuecos con Plantilla de Corcho Suela Antiderrapante Empeine cerrado Unisex, Broche")).toBe("Zuecos con plantilla de corcho");
    expect(nombreProducto("Getac Botas Mujer de Invierno Para exteriores, Calientitas")).toBe("Botas de invierno");
    expect(nombreProducto("GETAC Bota para Mujer de Invierno, Calientitas")).toBe("Bota de invierno");
    expect(nombreProducto("GETAC Zuecos TérmicosUnisex de plataforma para exteriores r,")).toBe("Zuecos térmicos de plataforma");
    expect(nombreProducto("GETAC Sandalia Slide Unisex EVA Suave Cómoda Antideslizante")).toBe("Sandalia slide EVA");
    expect(nombreProducto("GETAC Pantuflas Tipo Mule para Hombre, Forro")).toBe("Pantuflas tipo mule");
  });
});
