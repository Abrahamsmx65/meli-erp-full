/**
 * Solicitud de factura de Industher por contenedor, calcada del formato del
 * dueño (S252_SOLICITUD_FACTURA_INDUSTHER.xlsx, «FORMATO PARA SOLICITUD DE
 * FACTURA 3.3»; dueño, 2-dic-2026): arriba la EMPRESA que factura (el
 * proveedor elegido) con su forma de pago, el bloque «FACTURAR A» con el
 * domicilio fiscal del receptor, un renglón por modelo (cantidad, clave de
 * unidad H87, clave SAT, modelo, descripción, unitario sin IVA y total como
 * fórmula) y al pie subtotal, IVA 16 %, total, método de pago y uso de CFDI.
 */
import type ExcelJS from "exceljs";

export interface EmpresaFactura {
  id: string;
  rol: "proveedor" | "receptor";
  nombre: string;
  rfc: string | null;
  calle: string | null;
  numero: string | null;
  colonia: string | null;
  poblacion: string | null;
  codigoPostal: string | null;
  formaPago: string | null;
  metodoPago: string | null;
  usoCfdi: string | null;
}

export interface RenglonSolicitud {
  pares: number;
  codigoSat: string;
  modelo: string;
  descripcion: string;
  /** precio por par SIN IVA; null = sin precio (va en blanco) */
  unitario: number | null;
}

/** Clave de unidad SAT del par: H87 = pieza, como en el formato del dueño. */
export const CLAVE_UNIDAD = "H87";
export const FORMA_PAGO_OMISION = "3";
export const METODO_PAGO_OMISION = "PPD";
export const USO_CFDI_OMISION = "G01";

const AZUL = "FF7891B0";
const GRIS = "FFA5A5A5";
const CONTABLE = '" ""$"* #,##0.00" ";"-""$"* #,##0.00" ";" ""$"* "-"??" "';
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Nombre del archivo como lo guarda el dueño: S252_SOLICITUD_FACTURA_INDUSTHER.xlsx. */
export function nombreSolicitud(numero: string, receptor: string): string {
  const quien = (receptor.trim().split(/\s+/)[0] ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "") || "FACTURA";
  return `${numero.toUpperCase()}_SOLICITUD_FACTURA_${quien}.xlsx`;
}

/** Subtotal, IVA y total tal como los suman las fórmulas de la hoja. */
export function totalesSolicitud(renglones: RenglonSolicitud[]): { subtotal: number; iva: number; total: number } {
  const subtotal = r2(renglones.reduce((s, r) => s + (r.unitario == null ? 0 : r2(r.pares * r.unitario)), 0));
  const iva = r2(subtotal * 0.16);
  return { subtotal, iva, total: r2(subtotal + iva) };
}

export function hojaSolicitudFactura(
  libro: ExcelJS.Workbook,
  d: { proveedor: EmpresaFactura; receptor: EmpresaFactura; renglones: RenglonSolicitud[] },
): ExcelJS.Worksheet {
  const h = libro.addWorksheet("formato");
  [19.66, 12.16, 12.66, 11, 11, 27.33, 9.16, 11].forEach((w, i) => (h.getColumn(i + 1).width = w));

  const etiqueta = (dir: string, texto: string, color: string) => {
    const c = h.getCell(dir);
    c.value = texto;
    c.numFmt = "@";
    c.font = { bold: true, size: 9 };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: color } };
    c.alignment = { vertical: "middle", wrapText: true };
  };
  const texto = (dir: string, valor: string | null, opts: { negrita?: boolean; tamano?: number } = {}) => {
    const c = h.getCell(dir);
    c.value = valor ?? "";
    c.numFmt = "@";
    c.font = { bold: opts.negrita ?? false, size: opts.tamano ?? 12 };
  };

  etiqueta("A1", "FORMATO PARA SOLICITUD DE FACTURA 3.3", AZUL);
  h.mergeCells("A1:B1");

  etiqueta("A3", "EMPRESA :", AZUL);
  texto("B3", d.proveedor.nombre, { negrita: true });
  h.mergeCells("B3:D3");
  etiqueta("F3", "FORMA DE PAGO", "FFFFFFFF");
  h.mergeCells("F3:G3");
  const forma = d.proveedor.formaPago ?? FORMA_PAGO_OMISION;
  h.getCell("F4").value = /^\d+$/.test(forma) ? Number(forma) : forma;
  h.getCell("F4").font = { bold: true, size: 9 };
  h.getCell("F4").alignment = { horizontal: "center" };
  h.mergeCells("F4:G4");

  etiqueta("A5", "FACTURAR A:", AZUL);
  const r = d.receptor;
  const domicilio: [string, string | null][] = [
    ["NOMBRE", r.nombre],
    ["R.F.C.", r.rfc],
    ["CALLE", r.calle],
    ["NÚMERO EXTERIOR/INTERIOR", r.numero],
    ["COLONIA/DELEGACIÓN", r.colonia],
    ["POBLACIÓN/ESTADO", r.poblacion],
    ["CODIGO POSTAL", r.codigoPostal],
  ];
  domicilio.forEach(([nombre, valor], i) => {
    etiqueta(`A${6 + i}`, nombre, GRIS);
    texto(`B${6 + i}`, valor, { tamano: i === 0 ? 12 : 10 });
  });
  h.getRow(12).height = 35.25;

  const enc = h.getRow(14);
  enc.height = 22.5;
  (
    [
      ["A14", "CANTIDAD "],
      ["B14", "CLAVE UNIDAD SAT"],
      ["C14", "CLAVE PRODUCTO/ SERVICIO"],
      ["D14", "DESCRIPCIÓN / CONCEPTO"],
      ["G14", "UNITARIO"],
      ["H14", "TOTAL"],
    ] as const
  ).forEach(([dir, t]) => etiqueta(dir, t, GRIS));
  h.mergeCells("D14:F14");

  const primera = 15;
  d.renglones.forEach((x, i) => {
    const n = primera + i;
    const fila = h.getRow(n);
    fila.getCell(1).value = x.pares;
    fila.getCell(1).numFmt = "#,##0";
    fila.getCell(2).value = CLAVE_UNIDAD;
    fila.getCell(2).numFmt = "@";
    fila.getCell(3).value = x.codigoSat;
    fila.getCell(3).numFmt = "@";
    fila.getCell(4).value = x.modelo;
    fila.getCell(5).value = x.descripcion;
    if (x.unitario != null) fila.getCell(7).value = x.unitario;
    fila.getCell(7).numFmt = '"$"#,##0.00';
    fila.getCell(8).value = { formula: `A${n}*G${n}`, result: x.unitario == null ? 0 : r2(x.pares * x.unitario) };
    fila.getCell(8).numFmt = '"$"#,##0.00';
    fila.getCell(8).font = { bold: true, size: 9 };
    for (const c of [1, 3, 7]) fila.getCell(c).font = { size: 12 };
  });
  const ultima = primera + Math.max(d.renglones.length, 1) - 1;

  const t = totalesSolicitud(d.renglones);
  const sub = ultima + 2;
  const pie: [number, string, ExcelJS.CellFormulaValue][] = [
    [sub, "SUBTOTAL", { formula: `SUM(H${primera}:H${ultima})`, result: t.subtotal }],
    [sub + 1, "IVA (16%)", { formula: `H${sub}*16%`, result: t.iva }],
    [sub + 2, "TOTAL", { formula: `H${sub}+H${sub + 1}`, result: t.total }],
  ];
  for (const [fila, nombre, valor] of pie) {
    etiqueta(`G${fila}`, nombre, GRIS);
    const c = h.getCell(`H${fila}`);
    c.value = valor;
    c.numFmt = CONTABLE;
    c.font = { bold: true, size: 9 };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GRIS } };
  }
  h.getColumn(8).width = Math.max(14, String(Math.round(t.total)).length + 6);
  etiqueta(`A${sub + 1}`, "METODO DE PAGO", GRIS);
  texto(`B${sub + 1}`, d.proveedor.metodoPago ?? METODO_PAGO_OMISION, { negrita: true, tamano: 9 });
  etiqueta(`A${sub + 2}`, "USO DE CFDI", GRIS);
  texto(`B${sub + 2}`, d.proveedor.usoCfdi ?? USO_CFDI_OMISION, { negrita: true, tamano: 9 });
  return h;
}
