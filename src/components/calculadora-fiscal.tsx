"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { precioSinIva } from "@/lib/finanzas/calculadora-precios";
import type { CalculadoraCargada, ContenedorFactura } from "@/lib/servicios/calculadora-precios";
import type { EmpresaFactura } from "@/lib/finanzas/solicitud-factura";
import { ConFoto } from "@/components/ui/foto-modelo";

const din = (x: number | null | undefined) =>
  x == null || !Number.isFinite(x) ? "—" : "$" + x.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const din3 = (x: number) => "$" + x.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const estiloEntrada = { borderColor: "var(--borde)", background: "var(--surface-2)" };

const FUENTE: Record<string, { texto: string; color: string; ayuda: string }> = {
  real: { texto: "real", color: "var(--exito-texto)", ayuda: "Promedio real de MELI en los meses base" },
  relampago: { texto: "nuevo · relámpago", color: "var(--alerta-texto)", ayuda: "Producto nuevo: depósito al precio relámpago de Números" },
  sin_dato: { texto: "sin dato", color: "var(--ink-3)", ayuda: "Sin ventas en MELI ni precio relámpago en Números" },
};

export function CalculadoraFiscal({
  calc,
  contenedores,
  destinatarios,
  proveedores,
  hayReceptor,
}: {
  calc: CalculadoraCargada;
  contenedores: ContenedorFactura[];
  destinatarios: string[];
  proveedores: EmpresaFactura[];
  hayReceptor: boolean;
}) {
  const router = useRouter();
  const p = calc.parametros;
  const [meses, setMeses] = useState(String(p.meses));
  const [gasto, setGasto] = useState(String(p.gastoMensualIndusther));
  const [unidades, setUnidades] = useState(p.unidadesMes == null ? "" : String(p.unidadesMes));
  const [ganancia, setGanancia] = useState(String(Math.round(p.gananciaIndusther * 1000) / 10));
  const [margen, setMargen] = useState(String(Math.round(p.margenKomerline * 1000) / 10));
  const [estado, setEstado] = useState<string | null>(null);
  const [busca, setBusca] = useState("");
  const [soloConPrecio, setSoloConPrecio] = useState(true);
  const [contenedor, setContenedor] = useState(contenedores[0]?.numero ?? "");
  const [para, setPara] = useState(destinatarios.join(", "));
  const [proveedor, setProveedor] = useState(proveedores[0]?.id ?? "");
  const proveedorVigente = proveedores.some((x) => x.id === proveedor) ? proveedor : (proveedores[0]?.id ?? "");
  const [correo, setCorreo] = useState<{ texto: string; error: boolean } | null>(null);
  const [mandando, setMandando] = useState(false);

  async function mandar() {
    setMandando(true);
    setCorreo({ texto: "Mandando…", error: false });
    try {
      const r = await fetch("/api/finanzas/calculadora/contenedor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ numero: contenedor, para }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? "No se pudo mandar el correo.");
      setCorreo({ texto: `Solicitud de ${contenedor} enviada a ${(j.para as string[]).join(", ")}.`, error: false });
    } catch (err) {
      setCorreo({ texto: (err as Error).message, error: true });
    } finally {
      setMandando(false);
    }
  }

  async function guardar() {
    setEstado("Guardando…");
    try {
      const r = await fetch("/api/finanzas/calculadora", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          meses: Number(meses),
          gastoMensualIndusther: Number(gasto.replace(/[$,\s]/g, "")),
          unidadesMes: unidades.trim() === "" ? null : Number(unidades.replace(/[,\s]/g, "")),
          gananciaIndusther: Number(ganancia) / 100,
          margenKomerline: Number(margen) / 100,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? "No se pudo guardar.");
      setEstado(null);
      router.refresh();
    } catch (err) {
      setEstado((err as Error).message);
    }
  }

  const visibles = useMemo(() => {
    const q = busca.trim().toUpperCase().replace(/\s/g, "");
    return calc.renglones.filter(
      (r) => (!q || r.modelo.toUpperCase().includes(q) || (r.categoria ?? "").toUpperCase().includes(q)) && (!soloConPrecio || r.precioKomerline != null),
    );
  }, [calc.renglones, busca, soloConPrecio]);

  const campo = (etiqueta: string, valor: string, set: (v: string) => void, opts: { placeholder?: string; ancho?: string } = {}) => (
    <label className="texto-2 flex flex-col gap-1 text-[12px]">
      {etiqueta}
      <input
        className={`${opts.ancho ?? "w-28"} rounded border px-2 py-1 text-right text-[13px]`}
        style={estiloEntrada}
        inputMode="decimal"
        placeholder={opts.placeholder}
        value={valor}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="texto-2 flex flex-col gap-1 text-[12px]">
          Meses base
          <select className="rounded border px-2 py-1 text-[13px]" style={estiloEntrada} value={meses} onChange={(e) => setMeses(e.target.value)}>
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? "mes cerrado" : "meses cerrados"}
              </option>
            ))}
          </select>
        </label>
        {campo("Gasto Industher al mes", gasto, setGasto, { ancho: "w-32" })}
        {campo("Unidades al mes", unidades, setUnidades, { placeholder: calc.unidadesMesUsadas?.toLocaleString("es-MX") ?? "real" })}
        {campo("Ganancia Industher %", ganancia, setGanancia, { ancho: "w-20" })}
        {campo("Margen Komerline %", margen, setMargen, { ancho: "w-20" })}
        <button className="boton-primario boton-chico" onClick={guardar}>
          Calcular
        </button>
        {estado ? <span className="texto-2 text-[12px]">{estado}</span> : null}
      </div>

      <div className="texto-2 flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
        <span>
          Gasto operativo por pieza: <b>{din(calc.gastoOperativoPar)}</b>
          <span className="texto-tenue"> ({calc.unidadesMesUsadas?.toLocaleString("es-MX") ?? "—"} unidades al mes{p.unidadesMes == null ? ", promedio real" : ""})</span>
        </span>
        <span>
          Full por par: <b>{din(calc.fullPar)}</b>
        </span>
        <span>
          Publicidad promedio por par: <b>{din(calc.publicidadPromedioPar)}</b>
        </span>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border p-3" style={{ borderColor: "var(--borde)" }}>
        <label className="texto-2 flex flex-col gap-1 text-[12px]">
          Contenedor
          <select className="rounded border px-2 py-1 text-[13px]" style={estiloEntrada} value={contenedor} onChange={(e) => setContenedor(e.target.value)}>
            {contenedores.map((c) => (
              <option key={c.numero} value={c.numero}>
                {c.numero}
                {c.fuente === "costeo" ? " · del Excel de costeo" : c.estado ? ` · ${c.estado.replace("_", " ")}` : ""}
              </option>
            ))}
          </select>
        </label>
        <a
          className="boton-secundario boton-chico"
          aria-disabled={!contenedor}
          href={contenedor ? `/api/finanzas/calculadora/contenedor?numero=${encodeURIComponent(contenedor)}` : undefined}
        >
          Excel para la factura
        </a>
        <label className="texto-2 flex flex-col gap-1 text-[12px]">
          Mandar a
          <input
            className="w-72 rounded border px-2 py-1 text-[13px]"
            style={estiloEntrada}
            type="text"
            inputMode="email"
            placeholder="correo@ejemplo.com, otro@ejemplo.com"
            value={para}
            onChange={(e) => setPara(e.target.value)}
          />
        </label>
        <button className="boton-primario boton-chico" disabled={!contenedor || !para.trim() || mandando} onClick={mandar}>
          Mandar por correo
        </button>
        {correo ? (
          <span className="text-[12px]" style={{ color: correo.error ? "var(--estado-critico)" : "var(--exito-texto)" }}>
            {correo.texto}
          </span>
        ) : (
          <span className="texto-tenue text-[12px]">Resumen con los dos precios (con y sin IVA) y una hoja de factura para cada compra.</span>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border p-3" style={{ borderColor: "var(--borde)" }}>
        <label className="texto-2 flex flex-col gap-1 text-[12px]">
          Proveedor que factura a Industher
          <select
            className="w-80 rounded border px-2 py-1 text-[13px]"
            style={estiloEntrada}
            value={proveedorVigente}
            onChange={(e) => setProveedor(e.target.value)}
            disabled={!proveedores.length}
          >
            {proveedores.length ? null : <option value="">Agrega un proveedor abajo</option>}
            {proveedores.map((x) => (
              <option key={x.id} value={x.id}>
                {x.nombre}
              </option>
            ))}
          </select>
        </label>
        <a
          className="boton-primario boton-chico"
          aria-disabled={!contenedor || !proveedorVigente || !hayReceptor}
          href={
            contenedor && proveedorVigente && hayReceptor
              ? `/api/finanzas/calculadora/solicitud?numero=${encodeURIComponent(contenedor)}&proveedor=${encodeURIComponent(proveedorVigente)}`
              : undefined
          }
        >
          Solicitud de factura {contenedor}
        </a>
        <span className="texto-tenue text-[12px]">
          {hayReceptor ? "En tu formato «Solicitud de factura 3.3», al precio de Industher sin IVA." : "Faltan los datos de «Facturar a» abajo."}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <input className="rounded-lg border px-2 py-1.5 text-sm" style={estiloEntrada} placeholder="Buscar modelo o categoría" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <label className="texto-2 flex items-center gap-1.5 text-[13px]">
          <input type="checkbox" checked={soloConPrecio} onChange={(e) => setSoloConPrecio(e.target.checked)} />
          Solo con precio
        </label>
        <span className="texto-tenue text-[13px]">{visibles.length} modelos</span>
      </div>

      <div className="tabla-caja alta">
        <table className="datos">
          <thead>
            <tr>
              <th colSpan={3} />
              <th colSpan={5} className="text-center">
                Komerline compra a Industher
              </th>
              <th colSpan={4} className="text-center">
                Industher compra
              </th>
              <th colSpan={2} />
            </tr>
            <tr>
              <th>Modelo</th>
              <th>Fuente</th>
              <th className="num">Pares MELI</th>
              <th className="num">Recibe por par</th>
              <th className="num">− Full</th>
              <th className="num">− Publicidad</th>
              <th className="num">Precio con IVA</th>
              <th className="num">Sin IVA</th>
              <th className="num">− Gasto op.</th>
              <th className="num">− Ganancia</th>
              <th className="num">Precio con IVA</th>
              <th className="num">Sin IVA</th>
              <th className="num">Costo</th>
              <th className="num" title="Precio Industher − costo del par">Al proveedor</th>
            </tr>
          </thead>
          <tbody>
            {visibles.map((r) => {
              const f = FUENTE[r.fuente];
              return (
                <tr key={r.modelo}>
                  <td className="font-medium">
                    <ConFoto modelo={r.modelo}>
                      {r.modelo}
                      <div className="texto-tenue text-[11px]">{r.categoria ?? ""}</div>
                    </ConFoto>
                  </td>
                  <td className="text-[12px]" style={{ color: f.color }} title={f.ayuda}>
                    {f.texto}
                    {r.fuente === "relampago" && r.precioRelampago != null ? <div className="texto-tenue text-[11px]">a {din(r.precioRelampago)}</div> : null}
                  </td>
                  <td className="num cifra">{r.unidades.toLocaleString("es-MX")}</td>
                  <td className="num cifra">{din(r.recibidoPar)}</td>
                  <td className="num cifra texto-2">{r.precioKomerline != null ? din(r.fullPar) : "—"}</td>
                  <td className="num cifra texto-2">{r.precioKomerline != null ? din(r.publicidadPar) : "—"}</td>
                  <td className="num cifra font-medium">
                    {din(r.precioKomerline)}
                    {r.precioKomerline != null && r.recibidoPar != null ? (
                      <div className="texto-tenue text-[11px]">
                        {din(r.recibidoPar)} − {din(r.fullPar)} − {din(r.publicidadPar)}
                      </div>
                    ) : null}
                  </td>
                  <td className="num cifra texto-2">{r.precioKomerline != null ? din3(precioSinIva(r.precioKomerline)) : "—"}</td>
                  <td className="num cifra texto-2">{r.precioIndusther != null ? din(r.gastoOperativoPar) : "—"}</td>
                  <td className="num cifra texto-2">{din(r.gananciaIndustherPar)}</td>
                  <td className="num cifra font-medium">
                    {din(r.precioIndusther)}
                    {r.precioIndusther != null && r.precioKomerline != null ? (
                      <div className="texto-tenue text-[11px]">
                        {din(r.precioKomerline)} − {din(r.gastoOperativoPar)} − {din(r.gananciaIndustherPar)}
                      </div>
                    ) : null}
                  </td>
                  <td className="num cifra texto-2">{r.precioIndusther != null ? din3(precioSinIva(r.precioIndusther)) : "—"}</td>
                  <td className="num cifra texto-2">{din(r.costo)}</td>
                  <td className="num cifra" style={{ color: r.margenProveedor != null && r.margenProveedor < 0 ? "var(--estado-critico)" : undefined }}>
                    {din(r.margenProveedor)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
