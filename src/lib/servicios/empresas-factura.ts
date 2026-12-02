/**
 * Proveedores que facturan y receptor («FACTURAR A») de la solicitud de
 * factura de Industher (tabla `empresas_factura`, migración 0168; dueño,
 * 2-dic-2026: «que pueda elegir proveedores y a un lado en el sistema para
 * añadir proveedores»). Hay muchos proveedores y UN receptor por cuenta.
 */
import type { DB } from "../datos/repos";
import type { EmpresaFactura } from "../finanzas/solicitud-factura";

const COLUMNAS = "id, rol, nombre, rfc, calle, numero, colonia, poblacion, codigo_postal, forma_pago, metodo_pago, uso_cfdi";

function deRenglon(x: any): EmpresaFactura {
  return {
    id: x.id,
    rol: x.rol,
    nombre: x.nombre,
    rfc: x.rfc,
    calle: x.calle,
    numero: x.numero,
    colonia: x.colonia,
    poblacion: x.poblacion,
    codigoPostal: x.codigo_postal,
    formaPago: x.forma_pago,
    metodoPago: x.metodo_pago,
    usoCfdi: x.uso_cfdi,
  };
}

export interface EmpresasFactura {
  proveedores: EmpresaFactura[];
  receptor: EmpresaFactura | null;
}

export async function leerEmpresasFactura(db: DB, accountId: string): Promise<EmpresasFactura> {
  const { data, error } = await db.from("empresas_factura").select(COLUMNAS).eq("account_id", accountId).order("nombre");
  if (error) throw new Error(`No se pudieron leer los proveedores: ${error.message}`);
  const todas = (data ?? []).map(deRenglon);
  return {
    proveedores: todas.filter((e) => e.rol === "proveedor"),
    receptor: todas.find((e) => e.rol === "receptor") ?? null,
  };
}

const limpio = (x: unknown): string | null => {
  const s = typeof x === "string" ? x.trim() : typeof x === "number" ? String(x) : "";
  return s ? s : null;
};

/** Da de alta o corrige una empresa. El receptor es uno solo: si ya existe se corrige. */
export async function guardarEmpresaFactura(db: DB, accountId: string, x: any): Promise<EmpresaFactura> {
  const rol = x?.rol === "receptor" ? "receptor" : "proveedor";
  const nombre = limpio(x?.nombre);
  if (!nombre) throw new Error("Falta el nombre de la empresa.");
  const renglon = {
    account_id: accountId,
    rol,
    nombre: nombre.toUpperCase(),
    rfc: limpio(x?.rfc)?.toUpperCase() ?? null,
    calle: limpio(x?.calle),
    numero: limpio(x?.numero),
    colonia: limpio(x?.colonia),
    poblacion: limpio(x?.poblacion),
    codigo_postal: limpio(x?.codigoPostal),
    forma_pago: limpio(x?.formaPago),
    metodo_pago: limpio(x?.metodoPago)?.toUpperCase() ?? null,
    uso_cfdi: limpio(x?.usoCfdi)?.toUpperCase() ?? null,
    actualizado_en: new Date().toISOString(),
  };
  let id = limpio(x?.id);
  if (!id && rol === "receptor") id = (await leerEmpresasFactura(db, accountId)).receptor?.id ?? null;
  const consulta = id
    ? db.from("empresas_factura").update(renglon).eq("account_id", accountId).eq("id", id).select(COLUMNAS).single()
    : db.from("empresas_factura").insert(renglon).select(COLUMNAS).single();
  const { data, error } = await consulta;
  if (error) throw new Error(`No se pudo guardar: ${error.message}`);
  return deRenglon(data);
}

export async function quitarEmpresaFactura(db: DB, accountId: string, id: string): Promise<void> {
  const { error } = await db.from("empresas_factura").delete().eq("account_id", accountId).eq("id", id).eq("rol", "proveedor");
  if (error) throw new Error(`No se pudo quitar: ${error.message}`);
}
