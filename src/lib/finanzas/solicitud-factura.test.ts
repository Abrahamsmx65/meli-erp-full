import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { hojaSolicitudFactura, nombreSolicitud, totalesSolicitud, type EmpresaFactura } from "./solicitud-factura";

const empresa = (x: Partial<EmpresaFactura>): EmpresaFactura => ({
  id: "1", rol: "proveedor", nombre: "", rfc: null, calle: null, numero: null, colonia: null,
  poblacion: null, codigoPostal: null, formaPago: null, metodoPago: null, usoCfdi: null, ...x,
});

describe("solicitud de factura (formato S252)", () => {
  const renglones = [
    { pares: 7152, codigoSat: "53111800", modelo: "GT117", descripcion: "Chanclas Sandalias Hombre", unitario: 64.74 },
    { pares: 1440, codigoSat: "53111800", modelo: "GT118", descripcion: "Chanclas Sandalias Hombre", unitario: 64.03 },
    { pares: 10, codigoSat: "", modelo: "GT999", descripcion: "", unitario: null },
  ];

  it("suma como las fórmulas de la hoja", () => {
    expect(totalesSolicitud(renglones)).toEqual({ subtotal: 555223.68, iva: 88835.79, total: 644059.47 });
  });

  it("calca el formato: empresa, facturar a, renglones y pie", () => {
    const libro = new ExcelJS.Workbook();
    const h = hojaSolicitudFactura(libro, {
      proveedor: empresa({ nombre: "TEXTILES Y ACABADOS MORITZA SA DE CV", formaPago: "3", metodoPago: "PPD", usoCfdi: "G01" }),
      receptor: empresa({ rol: "receptor", nombre: "INDUSTHER SA DECV", rfc: "IND251017SS8", codigoPostal: "03650" }),
      renglones,
    });
    expect(h.name).toBe("formato");
    expect(h.getCell("A1").value).toBe("FORMATO PARA SOLICITUD DE FACTURA 3.3");
    expect(h.getCell("B3").value).toBe("TEXTILES Y ACABADOS MORITZA SA DE CV");
    expect(h.getCell("F4").value).toBe(3);
    expect(h.getCell("B6").value).toBe("INDUSTHER SA DECV");
    expect(h.getCell("B7").value).toBe("IND251017SS8");
    expect(h.getCell("B12").value).toBe("03650");
    expect(h.getCell("D14").value).toBe("DESCRIPCIÓN / CONCEPTO");
    expect([h.getCell("A15").value, h.getCell("B15").value, h.getCell("C15").value, h.getCell("D15").value, h.getCell("G15").value]).toEqual([
      7152, "H87", "53111800", "GT117", 64.74,
    ]);
    expect(h.getCell("H15").value).toEqual({ formula: "A15*G15", result: 463020.48 });
    expect(h.getCell("G17").value).toBeNull();
    expect(h.getCell("G19").value).toBe("SUBTOTAL");
    expect(h.getCell("H19").value).toEqual({ formula: "SUM(H15:H17)", result: 555223.68 });
    expect(h.getCell("H20").value).toEqual({ formula: "H19*16%", result: 88835.79 });
    expect(h.getCell("H21").value).toEqual({ formula: "H19+H20", result: 644059.47 });
    expect(h.getCell("B20").value).toBe("PPD");
    expect(h.getCell("B21").value).toBe("G01");
  });

  it("nombre del archivo como lo guarda el dueño", () => {
    expect(nombreSolicitud("S252", "INDUSTHER SA DECV")).toBe("S252_SOLICITUD_FACTURA_INDUSTHER.xlsx");
  });
});
