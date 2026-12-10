/**
 * Pedidos pendientes desde el Google Sheets "PENDING ORDERS SHOES INTERNET".
 *
 * La operación lleva en un sheet la lista de pedidos vivos con la fábrica:
 * una sección por fábrica ("Chaozhou / Jieyang", "Jinjiang"…), y en cada
 * renglón el número de pedido en la columna A, los modelos en la B, los
 * pares en la C y la fecha planeada de embarque en la G. Aquí se lee esa
 * pestaña y se cruza contra los pedidos ya cargados en el ERP, para gritar
 * arriba cuáles faltan.
 *
 * Los que empiezan con "AR" NO son de este negocio: se ignoran por decisión
 * del dueño.
 *
 * Se descarga como CSV de la pestaña exacta (el `gid` de la URL), sin
 * llaves ni OAuth: basta que el sheet esté compartido como "cualquiera con
 * el enlace puede ver". La URL vive en PEDIDOS_SHEET_URL; si no está, se
 * usa la del sheet del negocio.
 */
import { canonizar } from "../importar/sku";
import type { Filas } from "../importar/leer-hoja";
import type { DB } from "../datos/repos";

export const URL_SHEET_PEDIDOS_OMISION =
  "https://docs.google.com/spreadsheets/d/18Pr9b6q2hDqZIWkX0uBX4g-ihfdi6tSpx6KKmYby7C8/edit?gid=0#gid=0";

/** Prefijos de pedido que no son de este negocio. */
const PREFIJOS_AJENOS = ["AR"];

export interface PedidoDelSheet {
  pedido: string;
  fabrica: string | null;
  modelos: string | null;
  pares: number | null;
  /** texto tal cual del sheet ("Sep 25", "Goods Ready") */
  embarque: string | null;
  /**
   * Lo que el agente anotó en la columna "Confirm" ("Oct 21"): la fecha en
   * que la fábrica confirmó el pedido. Puede venir vacía aunque el pedido ya
   * esté en el sheet.
   */
  confirmado: string | null;
  /**
   * Columna "CBM": los m³ que la FÁBRICA declaró para el pedido completo
   * (los pares de la columna Qtys). Vacía en los pedidos que aún no la tienen.
   */
  cbm?: number | null;
  fila: number;
}

/**
 * Un pedido del ERP contra el sheet: China lo CONFIRMA subiéndolo al sheet
 * (dueño, 21-oct-2026: «para saber que en China me confirmaron el pedido hay
 * que revisar que lo subieron al sheets»). Solo se juzgan los pedidos SIN
 * BARCO: uno ya embarcado se confirmó hace mucho.
 */
/**
 * Un pedido sin barco con más de estos días que ya NO está en el sheet no
 * «falta confirmar»: China lo quitó de pendientes (se embarcó sin que el ERP
 * lo amarre a un contenedor, o se canceló). Se enseña aparte, sin gritar.
 */
export const DIAS_PEDIDO_NUEVO = 30;

export interface ConfirmacionPedido {
  pedido: string;
  /** `fuera` = pedido viejo que ya no aparece en el sheet */
  estado: "confirmado" | "falta" | "fuera";
  /** columna "Confirm" del sheet, si la llenaron */
  fechaConfirm: string | null;
  embarque: string | null;
  fabrica: string | null;
  paresSheet: number | null;
  paresErp: number;
  modelos: string[];
  creadoEn: string;
}

export interface FaltantesSheet {
  /** pedidos del sheet que NO están cargados en el ERP */
  faltan: PedidoDelSheet[];
  /** pedidos del sheet que sí están cargados */
  cargados: PedidoDelSheet[];
  /** pedidos AR* y demás que se dejaron fuera */
  ignorados: string[];
  leidoEn: string;
}

export function configuracionSheetPedidos(): { url: string; csv: string } {
  const cruda =
    (process.env.PEDIDOS_SHEET_URL ?? "").trim().replace(/^["']+|["']+$/g, "") ||
    URL_SHEET_PEDIDOS_OMISION;
  return { url: cruda, csv: urlCsvSheets(cruda) };
}

/**
 * De la URL del navegador a la URL que baja UNA pestaña como CSV. El gid
 * viaja en la URL (`?gid=0` o `#gid=0`); si no viene, es la primera.
 */
export function urlCsvSheets(url: string): string {
  const m = url.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (!m) {
    throw new Error(
      "PEDIDOS_SHEET_URL no parece una URL de Google Sheets (docs.google.com/spreadsheets/d/…).",
    );
  }
  const gid = url.match(/[?#&]gid=(\d+)/)?.[1] ?? "0";
  return `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv&gid=${gid}`;
}

/** CSV según RFC 4180: comillas, comas dentro de comillas y saltos de línea. */
export function leerCsv(texto: string): Filas {
  const filas: Filas = [];
  let fila: string[] = [];
  let celda = "";
  let entreComillas = false;
  const limpio = texto.replace(/^﻿/, "");

  for (let i = 0; i < limpio.length; i++) {
    const c = limpio[i];
    if (entreComillas) {
      if (c === '"') {
        if (limpio[i + 1] === '"') {
          celda += '"';
          i++;
        } else {
          entreComillas = false;
        }
      } else {
        celda += c;
      }
      continue;
    }
    if (c === '"') {
      entreComillas = true;
    } else if (c === ",") {
      fila.push(celda.trim());
      celda = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && limpio[i + 1] === "\n") i++;
      fila.push(celda.trim());
      filas.push(fila);
      fila = [];
      celda = "";
    } else {
      celda += c;
    }
  }
  if (celda.length || fila.length) {
    fila.push(celda.trim());
    filas.push(fila);
  }
  return filas;
}

/** "IN10127" sí; "GT268-GT271", "June 24" y "SENT" no. */
export function esNumeroDePedido(s: string): boolean {
  return /^[A-Z]{2,4}\d{4,}$/.test(s.trim().toUpperCase());
}

export function esPedidoAjeno(pedido: string): boolean {
  const p = pedido.toUpperCase();
  return PREFIJOS_AJENOS.some((pre) => p.startsWith(pre));
}

/**
 * Saca los pedidos de las filas ya leídas (del CSV o de un xlsx).
 *
 * Un renglón cuya primera celda es un número de pedido es un pedido; un
 * renglón cuya primera celda es texto sin número (y sin nada más de valor)
 * es el encabezado de una fábrica, que se le pega a los pedidos de abajo.
 */
export function pedidosDeFilas(filas: Filas): { pedidos: PedidoDelSheet[]; ignorados: string[] } {
  const pedidos: PedidoDelSheet[] = [];
  const ignorados: string[] = [];
  const vistos = new Set<string>();
  let fabrica: string | null = null;
  // La columna de CBM se busca por su título; si no hay, es la quinta.
  let colCbm = 4;
  for (const f of filas) {
    const i = f.findIndex((c) => /^cbm$/i.test(String(c ?? "").trim()));
    if (i >= 0) {
      colCbm = i;
      break;
    }
  }

  filas.forEach((f, i) => {
    const primera = (f[0] ?? "").trim();
    if (!primera) return;

    if (esNumeroDePedido(primera)) {
      const pedido = primera.toUpperCase();
      if (esPedidoAjeno(pedido)) {
        ignorados.push(pedido);
        return;
      }
      if (vistos.has(pedido)) return;
      vistos.add(pedido);
      const pares = Number(String(f[2] ?? "").replace(/[, ]/g, ""));
      const cbm = Number(String(f[colCbm] ?? "").replace(/[, ]/g, ""));
      pedidos.push({
        pedido,
        fabrica,
        modelos: (f[1] ?? "").trim() || null,
        pares: Number.isFinite(pares) && pares > 0 ? pares : null,
        embarque: (f[6] ?? "").trim() || null,
        confirmado: String(f[3] ?? "").trim() || null,
        cbm: Number.isFinite(cbm) && cbm > 0 ? cbm : null,
        fila: i + 1,
      });
      return;
    }

    // Encabezado de fábrica: texto en la A sin número de pedido ("Chaozhou /
    // Jieyang", "Jinjiang"…). En la primera fila la fábrica comparte renglón
    // con los títulos de columna ("Qtys", "Confirm"…) y sigue siendo la
    // fábrica. Un "Total" o un título de columna suelto no lo es.
    if (!/\d{3,}/.test(primera) && !/^(total|pedido|order|po|no\.?)$/i.test(primera)) {
      fabrica = primera;
    }
  });

  return { pedidos, ignorados };
}

/** Descarga la pestaña como CSV. Nunca requiere credenciales. */
export async function descargarSheetPedidos(esperaMs = 20_000): Promise<string> {
  const { csv } = configuracionSheetPedidos();

  let respuesta: Response;
  try {
    respuesta = await fetch(csv, { cache: "no-store", signal: AbortSignal.timeout(esperaMs) });
  } catch (err) {
    const e = err as Error;
    if (e.name === "TimeoutError" || e.name === "AbortError") {
      throw new Error(`Google Sheets no contestó en ${Math.round(esperaMs / 1000)} segundos.`);
    }
    throw new Error(`No se pudo alcanzar Google Sheets: ${e.message}`);
  }

  if (!respuesta.ok) {
    throw new Error(
      `Google Sheets contestó ${respuesta.status}. Revisa que el sheet de pedidos esté compartido como "cualquiera con el enlace puede ver".`,
    );
  }

  const texto = await respuesta.text();
  // Si llega HTML es la pantalla de inicio de sesión de Google.
  if (/^\s*<(!doctype|html)/i.test(texto)) {
    throw new Error(
      'Google regresó una página de inicio de sesión en vez del archivo: el sheet de pedidos no es público. Compártelo como "cualquiera con el enlace puede ver" (solo lectura).',
    );
  }
  return texto;
}

/**
 * Qué pedidos del ERP ya están en el sheet (confirmados por China) y cuáles
 * faltan. Van primero los que faltan y luego los confirmados, los más nuevos
 * arriba. Puro: la pantalla y el cron de las 8:00 lo usan igual.
 */
export function confirmacionDePedidos(
  pedidosErp: { pedido: string; estado: string; pares: number; modelosLista: string[]; creadoEn: string }[],
  sheet: PedidoDelSheet[],
  ahora: number = Date.now(),
): ConfirmacionPedido[] {
  const porClave = new Map(sheet.map((p) => [canonizar(p.pedido), p]));
  const limiteNuevo = ahora - DIAS_PEDIDO_NUEVO * 86_400_000;
  const out: ConfirmacionPedido[] = [];
  for (const p of pedidosErp) {
    if (p.estado !== "creado") continue;
    const s = porClave.get(canonizar(p.pedido));
    const esNuevo = !(Date.parse(p.creadoEn) < limiteNuevo);
    out.push({
      pedido: p.pedido,
      estado: s ? "confirmado" : esNuevo ? "falta" : "fuera",
      fechaConfirm: s?.confirmado ?? null,
      embarque: s?.embarque ?? null,
      fabrica: s?.fabrica ?? null,
      paresSheet: s?.pares ?? null,
      paresErp: p.pares,
      modelos: p.modelosLista,
      creadoEn: p.creadoEn,
    });
  }
  const orden = { falta: 0, confirmado: 1, fuera: 2 } as const;
  return out.sort((a, b) => {
    if (a.estado !== b.estado) return orden[a.estado] - orden[b.estado];
    return b.creadoEn.localeCompare(a.creadoEn);
  });
}

/** Los pedidos que hay que cargar según el sheet, contra los del ERP. */
export async function faltantesDelSheet(db: DB, accountId: string): Promise<FaltantesSheet> {
  const texto = await descargarSheetPedidos();
  const { pedidos, ignorados } = pedidosDeFilas(leerCsv(texto));

  const { data } = await db.from("pedidos").select("pedido").eq("account_id", accountId);
  const cargados = new Set((data ?? []).map((p: { pedido: string }) => canonizar(p.pedido)));

  return {
    faltan: pedidos.filter((p) => !cargados.has(canonizar(p.pedido))),
    cargados: pedidos.filter((p) => cargados.has(canonizar(p.pedido))),
    ignorados,
    leidoEn: new Date().toISOString(),
  };
}
