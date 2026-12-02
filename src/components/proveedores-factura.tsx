"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  FORMA_PAGO_OMISION,
  METODO_PAGO_OMISION,
  USO_CFDI_OMISION,
  type EmpresaFactura,
} from "@/lib/finanzas/solicitud-factura";

const estiloEntrada = { borderColor: "var(--borde)", background: "var(--surface-2)" };

type Borrador = Partial<EmpresaFactura>;

const vacioProveedor = (): Borrador => ({
  rol: "proveedor",
  nombre: "",
  rfc: "",
  formaPago: FORMA_PAGO_OMISION,
  metodoPago: METODO_PAGO_OMISION,
  usoCfdi: USO_CFDI_OMISION,
});

/**
 * Los proveedores que facturan a Industher y los datos de «Facturar a» de la
 * solicitud de factura (dueño, 2-dic-2026: «a un lado en el sistema para
 * añadir proveedores»).
 */
export function ProveedoresFactura({ proveedores, receptor }: { proveedores: EmpresaFactura[]; receptor: EmpresaFactura | null }) {
  const router = useRouter();
  const [editando, setEditando] = useState<Borrador | null>(null);
  const [rec, setRec] = useState<Borrador>(receptor ?? { rol: "receptor", nombre: "INDUSTHER SA DECV" });
  const [estado, setEstado] = useState<{ texto: string; error: boolean } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function enviar(cuerpo: Record<string, unknown>, listo: string) {
    setOcupado(true);
    setEstado(null);
    try {
      const r = await fetch("/api/finanzas/calculadora/empresas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? "No se pudo guardar.");
      setEstado({ texto: listo, error: false });
      setEditando(null);
      router.refresh();
    } catch (err) {
      setEstado({ texto: (err as Error).message, error: true });
    } finally {
      setOcupado(false);
    }
  }

  const campo = (b: Borrador, set: (b: Borrador) => void, clave: keyof EmpresaFactura, etiqueta: string, ancho = "w-44") => (
    <label className="texto-2 flex flex-col gap-1 text-[12px]">
      {etiqueta}
      <input
        className={`${ancho} rounded border px-2 py-1 text-[13px]`}
        style={estiloEntrada}
        value={(b[clave] as string | null | undefined) ?? ""}
        onChange={(e) => set({ ...b, [clave]: e.target.value })}
      />
    </label>
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <h3 className="text-[14px] font-semibold">Proveedores</h3>
          <button className="boton-secundario boton-chico" onClick={() => setEditando(vacioProveedor())} disabled={ocupado}>
            Agregar proveedor
          </button>
        </div>
        <div className="tabla-caja">
          <table className="datos">
            <thead>
              <tr>
                <th>Empresa</th>
                <th>RFC</th>
                <th>Forma de pago</th>
                <th>Método</th>
                <th>Uso de CFDI</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {proveedores.map((p) => (
                <tr key={p.id}>
                  <td className="font-medium">{p.nombre}</td>
                  <td>{p.rfc ?? "—"}</td>
                  <td>{p.formaPago ?? FORMA_PAGO_OMISION}</td>
                  <td>{p.metodoPago ?? METODO_PAGO_OMISION}</td>
                  <td>{p.usoCfdi ?? USO_CFDI_OMISION}</td>
                  <td className="whitespace-nowrap text-right">
                    <button className="enlace text-[12px]" onClick={() => setEditando({ ...p })} disabled={ocupado}>
                      Editar
                    </button>{" "}
                    <button
                      className="enlace text-[12px]"
                      disabled={ocupado}
                      onClick={() => {
                        if (window.confirm(`¿Quitar a ${p.nombre}?`)) enviar({ accion: "quitar", id: p.id }, `${p.nombre} quitado.`);
                      }}
                    >
                      Quitar
                    </button>
                  </td>
                </tr>
              ))}
              {proveedores.length ? null : (
                <tr>
                  <td colSpan={6} className="texto-tenue">
                    Todavía no hay proveedores.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {editando ? (
          <div className="flex flex-wrap items-end gap-3 rounded-lg border p-3" style={{ borderColor: "var(--borde)" }}>
            {campo(editando, setEditando, "nombre", "Empresa (razón social)", "w-80")}
            {campo(editando, setEditando, "rfc", "RFC", "w-36")}
            {campo(editando, setEditando, "formaPago", "Forma de pago", "w-24")}
            {campo(editando, setEditando, "metodoPago", "Método de pago", "w-24")}
            {campo(editando, setEditando, "usoCfdi", "Uso de CFDI", "w-24")}
            <button
              className="boton-primario boton-chico"
              disabled={ocupado || !editando.nombre?.trim()}
              onClick={() => enviar({ accion: "guardar", ...editando, rol: "proveedor" }, "Proveedor guardado.")}
            >
              Guardar
            </button>
            <button className="boton-secundario boton-chico" onClick={() => setEditando(null)} disabled={ocupado}>
              Cancelar
            </button>
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-[14px] font-semibold">Facturar a</h3>
        <div className="flex flex-wrap items-end gap-3">
          {campo(rec, setRec, "nombre", "Nombre", "w-64")}
          {campo(rec, setRec, "rfc", "R.F.C.", "w-36")}
          {campo(rec, setRec, "calle", "Calle", "w-56")}
          {campo(rec, setRec, "numero", "Número ext./int.", "w-28")}
          {campo(rec, setRec, "colonia", "Colonia / delegación", "w-56")}
          {campo(rec, setRec, "poblacion", "Población / estado", "w-48")}
          {campo(rec, setRec, "codigoPostal", "Código postal", "w-24")}
          <button
            className="boton-primario boton-chico"
            disabled={ocupado || !rec.nombre?.trim()}
            onClick={() => enviar({ accion: "guardar", ...rec, rol: "receptor" }, "Datos de «Facturar a» guardados.")}
          >
            Guardar
          </button>
        </div>
      </div>

      {estado ? (
        <span className="text-[12px]" style={{ color: estado.error ? "var(--estado-critico)" : "var(--exito-texto)" }}>
          {estado.texto}
        </span>
      ) : null}
    </div>
  );
}
