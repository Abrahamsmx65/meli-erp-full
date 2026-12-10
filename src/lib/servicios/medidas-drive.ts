/**
 * LAS MEDIDAS DE CAJA DE TODA LA CARPETA DE DRIVE (dueño, 10-dic-2026:
 * «revisa packing lists históricos y todo lo que hay en el Drive, no solo
 * en el sistema»). El sistema solo tiene los contenedores desde el S250; la
 * carpeta de la fábrica trae packing lists desde el S227 y las proformas de
 * los pedidos, y de ahí sale cuánto mide la caja de cada modelo.
 *
 * Se lee CADA hoja de cálculo de cada subcarpeta, una sola vez (se vuelve a
 * leer si cambia su fecha): primero como packing list (medidas «Means» de
 * cada renglón) y, si no trae medidas, como proforma (CBM por caja). No se
 * amarra con nada ni se guarda inventario: solo modelo + pares por caja + m³.
 * Queda masticado en `app_cache` (`medidas-cajas:v1`) y lo lee Pendientes
 * por enviar (`cargarEstimador`). Corre en el cron diario de packing lists.
 */
import { importarPackingList } from "../importar/packing-list";
import { importarProforma } from "../importar/proforma";
import { vistasUnicas, type MedidaVista } from "../pedidos-china/medidas-cajas";
import type { DB } from "../datos/repos";
import { configDrive, descargarDrive, esHojaDeCalculo, listarCarpetaDrive, type ArchivoDrive } from "./drive";
import { numeroDeEmbarque } from "./drive-packing";

export const CLAVE_MEDIDAS_DRIVE = "medidas-cajas:v1";

export interface ArchivoMedido {
  nombre: string;
  modificadoEn: string | null;
  vistas: MedidaVista[];
  /** de dónde salieron: packing list, proforma o nada */
  fuente: "packing" | "proforma" | "nada";
  error?: string;
}

export interface MedidasDeDrive {
  leidoEn: string;
  archivos: Record<string, ArchivoMedido>;
}

export interface ResultadoMedidasDrive {
  archivos: number;
  leidos: number;
  conMedidas: number;
  pendientes: number;
  errores: string[];
}

/** Las medidas de UN archivo, con los dos lectores. Puro salvo por el lector. */
export async function medidasDeArchivo(buffer: Buffer, nombre: string, embarque: number): Promise<Pick<ArchivoMedido, "vistas" | "fuente">> {
  try {
    const p = await importarPackingList(buffer, { nombre });
    const vistas = vistasUnicas(
      p.lineas
        .filter((l) => l.medidas)
        .map((l) => ({
          modelo: l.modelo,
          paresPorCaja: l.paresPorCaja,
          m3: (l.medidas!.largoCm * l.medidas!.anchoCm * l.medidas!.altoCm) / 1e6,
          orden: embarque,
        })),
    );
    if (vistas.length) return { vistas, fuente: "packing" };
  } catch {
    // no es packing list: se prueba como proforma
  }
  try {
    const p = await importarProforma(buffer, { nombre });
    const vistas = vistasUnicas(
      p.lineas
        .filter((l) => l.cbmCaja && l.cbmCaja > 0)
        .map((l) => ({ modelo: l.modelo, paresPorCaja: l.paresPorCaja, m3: l.cbmCaja!, orden: 0 })),
    );
    if (vistas.length) return { vistas, fuente: "proforma" };
  } catch {
    // tampoco es proforma: factura, pagos, bolsas…
  }
  return { vistas: [], fuente: "nada" };
}

const fechaCorta = (s: string | null | undefined) => (s ? s.slice(0, 10) : null);

function hayQueLeer(a: ArchivoDrive, g: ArchivoMedido | undefined): boolean {
  if (!g) return true;
  if (g.error) return true;
  return fechaCorta(a.modificadoEn) !== fechaCorta(g.modificadoEn);
}

export async function leerMedidasDeDrive(
  admin: DB,
  accountId: string,
  opts: { finMs: number; forzar?: boolean },
): Promise<ResultadoMedidasDrive> {
  const cfg = configDrive();
  const { data } = await admin.from("app_cache").select("datos").eq("account_id", accountId).eq("clave", CLAVE_MEDIDAS_DRIVE).maybeSingle();
  const guardado = ((data?.datos ?? null) as MedidasDeDrive | null) ?? { leidoEn: "", archivos: {} };
  const hojas = (await listarCarpetaDrive(cfg, {})).filter(esHojaDeCalculo);
  const r: ResultadoMedidasDrive = { archivos: hojas.length, leidos: 0, conMedidas: 0, pendientes: 0, errores: [] };

  // Lo que ya no está en la carpeta se olvida.
  const vivos = new Set(hojas.map((a) => a.id));
  const archivos: Record<string, ArchivoMedido> = {};
  for (const [id, a] of Object.entries(guardado.archivos)) if (vivos.has(id)) archivos[id] = a;

  for (const a of hojas) {
    if (!opts.forzar && !hayQueLeer(a, archivos[a.id])) continue;
    if (Date.now() > opts.finMs) {
      r.pendientes++;
      continue;
    }
    const nombre = a.carpeta ? `${a.carpeta}/${a.nombre}` : a.nombre;
    try {
      const buffer = await descargarDrive(cfg, a);
      const embarque = numeroDeEmbarque(a.carpeta) ?? numeroDeEmbarque(a.nombre) ?? 0;
      archivos[a.id] = { nombre, modificadoEn: a.modificadoEn, ...(await medidasDeArchivo(buffer, a.nombre, embarque)) };
    } catch (err) {
      const error = (err as Error).message.slice(0, 160);
      archivos[a.id] = { nombre, modificadoEn: a.modificadoEn, vistas: archivos[a.id]?.vistas ?? [], fuente: archivos[a.id]?.fuente ?? "nada", error };
      r.errores.push(`${nombre}: ${error}`);
    }
    r.leidos++;
  }
  r.conMedidas = Object.values(archivos).filter((a) => a.vistas.length).length;

  if (r.leidos || Object.keys(archivos).length !== Object.keys(guardado.archivos).length) {
    const datos: MedidasDeDrive = { leidoEn: new Date().toISOString(), archivos };
    const { error } = await admin.from("app_cache").upsert(
      { account_id: accountId, clave: CLAVE_MEDIDAS_DRIVE, generado_en: datos.leidoEn, vigente: true, motivo: null, ms_calculo: 0, datos },
      { onConflict: "account_id,clave" },
    );
    if (error) r.errores.push(`guardar: ${error.message}`);
  }
  return r;
}
