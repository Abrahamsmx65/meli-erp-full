/**
 * Ingesta de la Finances API de Amazon a la base: los eventos financieros
 * uno por uno y crudos, por GRUPO DE LIQUIDACIÓN (settlement).
 *
 * Por qué por grupo y no por fecha: un grupo cerrado ya no cambia y trae su
 * total (`OriginalTotal`). Es el número de control: cuando la suma de los
 * eventos leídos da ese total, el grupo está completo y cuadra; si no,
 * falta o sobra algo y queda declarado en `amazon_finanzas_grupos.cuadra`.
 * Leer por fecha (`PostedAfter`) no tiene ese control.
 *
 * Presupuesto: la cuota es 0.5 llamadas/s (ráfaga 30) y cada página trae
 * 100 eventos, así que una corrida de ~4 minutos avanza ~100 páginas. Un
 * grupo a medio leer guarda su `token_siguiente` y la siguiente corrida
 * sigue donde se quedó; si Amazon rechaza el token viejo, el grupo se
 * reinicia (releer es idempotente: la clave es la huella del evento).
 *
 * El grupo ABIERTO (el de la quincena en curso) se relee completo cada
 * `RELEER_ABIERTO_MS`: sus eventos crecen y no tiene total todavía.
 */
import type { Cliente } from "./spapi";
import { ErrorAmazon } from "./spapi";
import { clasificarEventos, gruposFinancieros, paginaDeEventosDeGrupo, type EventoClasificadoAmazon, type GrupoFinancieroAmazon } from "./finanzas";
import { guardarEnLotes } from "./sync";

/**
 * Desde cuándo se leen grupos. Era abril 2026 y la primera liquidación
 * leída empezó el 29 de marzo: enero a marzo no tenían dinero exacto. El
 * dueño quiere el corte desde el inicio del año (25-sep-2026), así que se
 * piden desde mediados de diciembre (una liquidación dura ~2 semanas).
 */
export const FINANZAS_DESDE = "2025-12-15T00:00:00Z";
/** Si el grupo más viejo guardado empieza después de esto, falta traer el fondo. */
const HOLGURA_FONDO = "2026-01-05";
/** Cada cuánto se relee el grupo abierto. */
export const RELEER_ABIERTO_MS = 60 * 60_000;
/** Cada cuánto se vuelve a pedir la lista de grupos (para ver cerrarse el abierto). */
export const REFRESCAR_GRUPOS_MS = 30 * 60_000;
/** Tolerancia del cuadre contra el total del grupo. */
const TOLERANCIA = 0.011;

export interface ResultadoFinanzas {
  estado: "al_dia" | "avanzando" | "sin_plazo";
  gruposNuevos: number;
  gruposLeidos: string[];
  paginas: number;
  eventos: number;
  /** grupos cerrados que aún no se han leído completos */
  pendientes: number;
  /** grupos cerrados cuya suma NO da su total */
  descuadrados: string[];
  /** meses (YYYY-MM) tocados por los grupos leídos en esta corrida, para invalidar sus cortes */
  periodos: string[];
  aviso?: string;
}

/** Los meses que abarca un grupo (del inicio al fin, o hasta hoy si sigue abierto). */
export function periodosDeGrupo(inicio: string | null, fin: string | null, ahora = new Date()): string[] {
  if (!inicio) return [];
  const desde = new Date(inicio);
  const hasta = fin ? new Date(fin) : ahora;
  const salida: string[] = [];
  const d = new Date(Date.UTC(desde.getUTCFullYear(), desde.getUTCMonth(), 1));
  while (d <= hasta && salida.length < 24) {
    salida.push(d.toISOString().slice(0, 7));
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return salida;
}

interface FilaGrupo {
  grupo_id: string;
  inicio: string | null;
  fin: string | null;
  estado: string | null;
  transferencia: string | null;
  total_original: number | null;
  moneda: string | null;
  paginas: number;
  eventos: number;
  sin_clasificar: number;
  suma_eventos: number | null;
  completo: boolean;
  cuadra: boolean | null;
  token_siguiente: string | null;
  leido_en: string | null;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

function filaDeGrupo(accountId: string, g: GrupoFinancieroAmazon) {
  return {
    account_id: accountId,
    grupo_id: g.FinancialEventGroupId!,
    inicio: g.FinancialEventGroupStart ?? null,
    fin: g.FinancialEventGroupEnd ?? null,
    estado: g.ProcessingStatus ?? null,
    transferencia: g.FundTransferStatus ?? null,
    transferido_en: g.FundTransferDate ?? null,
    total_original: g.OriginalTotal?.CurrencyAmount ?? null,
    moneda: g.OriginalTotal?.CurrencyCode ?? null,
    saldo_inicial: g.BeginningBalance?.CurrencyAmount ?? null,
    crudo: g,
    actualizado_en: new Date().toISOString(),
  };
}

/**
 * Los cargos de servicio (ServiceFeeEventList: transporte a FBA, retiros,
 * almacenaje de largo plazo) llegan SIN fecha de asiento: se fechan al
 * cierre del grupo (o a su inicio mientras siga abierto; al cerrar se
 * releen con la misma clave y toman la fecha de cierre).
 */
function filaDeEvento(accountId: string, grupo: Pick<FilaGrupo, "grupo_id" | "inicio" | "fin">, e: EventoClasificadoAmazon) {
  const c = e.cascada;
  return {
    account_id: accountId,
    clave: e.clave,
    grupo_id: grupo.grupo_id,
    lista: e.lista,
    amazon_order_id: e.amazonOrderId,
    posted_en: e.postedEn ?? grupo.fin ?? grupo.inicio ?? null,
    monto: e.monto,
    base: e.base,
    impuesto: e.impuesto,
    descripcion: e.descripcion,
    principal: c?.principal ?? null,
    impuesto_cobrado: c?.impuestoCobrado ?? null,
    otros_cargos: c?.otrosCargos ?? null,
    comision: c?.comision ?? null,
    fba: c?.fba ?? null,
    otras_tarifas: c?.otrasTarifas ?? null,
    retenido: c?.retenido ?? null,
    promociones: c?.promociones ?? null,
    unidades: c?.unidades ?? null,
    renglones: c?.renglones ?? null,
    clasificado: e.clasificado,
    crudo: e.crudo,
    leido_en: new Date().toISOString(),
  };
}

/**
 * Refresca la lista de grupos si toca y devuelve los grupos guardados de la
 * cuenta (solo los de la moneda del marketplace: los grupos en USD/CAD de
 * otros sitios no son de aquí).
 */
async function gruposDeLaCuenta(admin: any, cliente: Cliente, opts: { forzarLista?: boolean }): Promise<{ grupos: FilaGrupo[]; nuevos: number }> {
  const accountId = cliente.cuenta.accountId;
  const { data: guardados, error } = await admin
    .from("amazon_finanzas_grupos")
    .select("grupo_id, inicio, fin, estado, transferencia, total_original, moneda, paginas, eventos, sin_clasificar, suma_eventos, completo, cuadra, token_siguiente, leido_en, actualizado_en")
    .eq("account_id", accountId)
    .order("inicio", { ascending: false });
  if (error) throw new Error(`amazon_finanzas_grupos: ${error.message}`);
  const lista = (guardados ?? []) as (FilaGrupo & { actualizado_en: string })[];

  // Un grupo CERRADO que se dio por leído sin número de control (cuadra
  // null) se leyó mientras seguía abierto y nunca se releyó tras cerrar: le
  // faltan los eventos de sus últimos minutos. El 29-nov-2026 eran cuatro
  // (9–23 oct, 23–28 oct, 6–20 nov y 20–25 nov), tres con $2,703, $1,256 y
  // $702 de menos, y nadie lo veía porque solo se avisa `cuadra = false`.
  // Se vuelve a leer UNA vez: al cerrarlo ya cerrado, su cuadre es sí o no.
  const sinControl = relecturaPendiente(lista);
  if (sinControl.length) {
    for (const g of sinControl) {
      const { error: e } = await admin
        .from("amazon_finanzas_grupos")
        .update({ completo: false, cuadra: null, token_siguiente: null, paginas: 0 })
        .eq("account_id", accountId)
        .eq("grupo_id", g.grupo_id);
      if (e) throw new Error(`amazon_finanzas_grupos: ${e.message}`);
      g.completo = false;
      g.token_siguiente = null;
      g.paginas = 0;
    }
  }

  const masReciente = lista.reduce((m, g) => Math.max(m, Date.parse(g.actualizado_en) || 0), 0);
  const toca = opts.forzarLista || !lista.length || Date.now() - masReciente > REFRESCAR_GRUPOS_MS;
  let nuevos = 0;
  if (toca) {
    // Los grupos recientes bastan para ver cerrarse el abierto; la primera
    // vez se piden desde el fondo.
    // Si lo guardado aún no llega al fondo (se movió FINANZAS_DESDE hacia
    // atrás), se vuelve a pedir la lista desde ahí para traer los grupos viejos.
    const masViejo = lista.reduce((m, g) => (g.moneda === "MXN" && g.inicio && g.inicio.slice(0, 10) < m ? g.inicio.slice(0, 10) : m), "9999-12-31");
    const faltaFondo = !lista.length || masViejo > HOLGURA_FONDO;
    const reciente = new Date(Date.now() - 45 * 86_400_000).toISOString();
    let remotosCrudos: GrupoFinancieroAmazon[];
    try {
      remotosCrudos = await gruposFinancieros(cliente, faltaFondo ? FINANZAS_DESDE : reciente);
    } catch (err) {
      // Si Amazon no acepta una fecha tan vieja, la ingesta de todos los días
      // no puede caerse por eso: sigue con la ventana reciente.
      if (!faltaFondo || !lista.length) throw err;
      remotosCrudos = await gruposFinancieros(cliente, reciente);
    }
    const remotos = remotosCrudos.filter((g) => g.FinancialEventGroupId);
    if (remotos.length) {
      const conocidos = new Set(lista.map((g) => g.grupo_id));
      nuevos = remotos.filter((g) => !conocidos.has(g.FinancialEventGroupId!)).length;
      // El upsert conserva el avance de lectura: solo se mandan las columnas de Amazon.
      const { error: e2 } = await admin.from("amazon_finanzas_grupos").upsert(remotos.map((g) => filaDeGrupo(accountId, g)), { onConflict: "account_id,grupo_id" });
      if (e2) throw new Error(`amazon_finanzas_grupos: ${e2.message}`);
      // Un grupo que acaba de cerrarse cambia de estado: hay que releerlo
      // completo para tener su cierre (el total ya no cambia).
      for (const g of remotos) {
        const previo = lista.find((x) => x.grupo_id === g.FinancialEventGroupId);
        if (previo && previo.completo && previo.estado === "Open" && g.ProcessingStatus === "Closed") {
          await admin
            .from("amazon_finanzas_grupos")
            .update({ completo: false, cuadra: null, token_siguiente: null, paginas: 0 })
            .eq("account_id", accountId)
            .eq("grupo_id", g.FinancialEventGroupId);
        }
      }
      return gruposDeLaCuenta(admin, cliente, { forzarLista: false });
    }
  }
  return { grupos: lista, nuevos };
}

/** Grupos cerrados (MXN, con total) dados por leídos sin número de control: se leyeron aún abiertos. */
export function relecturaPendiente<T extends FilaGrupo>(grupos: T[]): T[] {
  return grupos.filter(
    (g) => (!g.moneda || g.moneda === "MXN") && g.estado === "Closed" && g.completo && g.cuadra == null && g.total_original != null,
  );
}

/** Qué grupo leer ahora: el abierto si le toca releerse; si no, el cerrado más reciente sin terminar. */
export function elegirGrupo(grupos: FilaGrupo[], ahoraMs: number): FilaGrupo | null {
  const moneda = (g: FilaGrupo) => !g.moneda || g.moneda === "MXN";
  const aMedias = grupos.find((g) => moneda(g) && !g.completo && g.token_siguiente);
  if (aMedias) return aMedias;
  const cerradoPendiente = grupos.filter((g) => moneda(g) && g.estado === "Closed" && !g.completo).sort((a, b) => (b.inicio ?? "").localeCompare(a.inicio ?? ""))[0];
  if (cerradoPendiente) return cerradoPendiente;
  const abierto = grupos.find((g) => moneda(g) && g.estado === "Open" && g.inicio);
  if (abierto && (!abierto.leido_en || ahoraMs - Date.parse(abierto.leido_en) > RELEER_ABIERTO_MS)) return abierto;
  return null;
}

/** Suma y cuadre del grupo desde lo guardado (no desde memoria: una releída puede haber reescrito). */
async function cerrarGrupo(admin: any, accountId: string, g: FilaGrupo): Promise<{ suma: number; eventos: number; sinClasificar: number; cuadra: boolean | null }> {
  const { data, error } = await admin.rpc("amazon_finanzas_suma_grupo", { p_account: accountId, p_grupo: g.grupo_id });
  if (error) throw new Error(`amazon_finanzas_suma_grupo: ${error.message}`);
  const fila = (Array.isArray(data) ? data[0] : data) ?? {};
  const suma = r2(Number(fila.suma ?? 0));
  const eventos = Number(fila.eventos ?? 0);
  const sinClasificar = Number(fila.sin_clasificar ?? 0);
  const cuadra = g.estado === "Closed" && g.total_original != null ? Math.abs(suma - Number(g.total_original)) < TOLERANCIA && sinClasificar === 0 : null;
  const { error: e2 } = await admin
    .from("amazon_finanzas_grupos")
    .update({ suma_eventos: suma, eventos, sin_clasificar: sinClasificar, completo: true, cuadra, token_siguiente: null, leido_en: new Date().toISOString() })
    .eq("account_id", accountId)
    .eq("grupo_id", g.grupo_id);
  if (e2) throw new Error(`amazon_finanzas_grupos: ${e2.message}`);
  return { suma, eventos, sinClasificar, cuadra };
}

/**
 * Avanza la ingesta lo que dé el plazo del cliente. Idempotente: releer un
 * grupo reescribe los mismos eventos (misma clave).
 */
export async function sincronizarFinanzas(admin: any, cliente: Cliente): Promise<ResultadoFinanzas> {
  const accountId = cliente.cuenta.accountId;
  const salida: ResultadoFinanzas = { estado: "al_dia", gruposNuevos: 0, gruposLeidos: [], paginas: 0, eventos: 0, pendientes: 0, descuadrados: [], periodos: [] };
  const periodos = new Set<string>();

  let { grupos, nuevos } = await gruposDeLaCuenta(admin, cliente, {});
  salida.gruposNuevos = nuevos;

  while (cliente.msRestantes() > 25_000) {
    const g = elegirGrupo(grupos, Date.now());
    if (!g) break;

    // Un grupo abierto que se relee desde el principio: sus eventos viejos
    // siguen valiendo (misma clave); el cierre recalcula la suma.
    let token: string | null | undefined = g.token_siguiente;
    let paginasDelGrupo = g.token_siguiente ? g.paginas : 0;
    let terminado = false;
    // Memoria de claves de ESTA lectura del grupo: dos eventos idénticos en
    // páginas distintas se numeran (`#2`) igual que en la misma página.
    const vistas = new Map<string, number>();

    while (cliente.msRestantes() > 25_000) {
      let pagina: Awaited<ReturnType<typeof paginaDeEventosDeGrupo>>;
      try {
        pagina = await paginaDeEventosDeGrupo(cliente, g.grupo_id, token);
      } catch (err) {
        // Un token viejo que Amazon ya no acepta: se reinicia el grupo.
        if (err instanceof ErrorAmazon && err.status === 400 && token) {
          await admin.from("amazon_finanzas_grupos").update({ token_siguiente: null, paginas: 0 }).eq("account_id", accountId).eq("grupo_id", g.grupo_id);
          token = null;
          paginasDelGrupo = 0;
          continue;
        }
        throw err;
      }
      if (!pagina) break; // sin plazo

      // La clave lleva el grupo (`g:`): un cargo mensual idéntico en dos
      // liquidaciones son dos cobros. Al empezar un grupo desde su primera
      // página se retiran sus renglones con la clave vieja (sin grupo), que
      // de otro modo quedarían duplicados junto a los nuevos; mientras el
      // grupo se relee queda incompleto, y así se declara.
      if (paginasDelGrupo === 0) {
        await admin.from("amazon_finanzas_eventos").delete().eq("account_id", accountId).eq("grupo_id", g.grupo_id).not("clave", "like", "g:%");
      }
      const eventos = clasificarEventos(pagina.eventos, g.grupo_id, vistas);
      if (eventos.length) await guardarEnLotes(admin, "amazon_finanzas_eventos", eventos.map((e) => filaDeEvento(accountId, g, e)));
      paginasDelGrupo++;
      salida.paginas++;
      salida.eventos += eventos.length;
      for (const p of periodosDeGrupo(g.inicio, g.fin)) periodos.add(p);
      token = pagina.siguiente ?? null;

      if (!token) {
        terminado = true;
        break;
      }
      // Avance guardado por página: si Vercel corta, se retoma aquí.
      await admin.from("amazon_finanzas_grupos").update({ token_siguiente: token, paginas: paginasDelGrupo, leido_en: new Date().toISOString() }).eq("account_id", accountId).eq("grupo_id", g.grupo_id);
    }

    if (terminado) {
      const cierre = await cerrarGrupo(admin, accountId, g);
      await admin.from("amazon_finanzas_grupos").update({ paginas: paginasDelGrupo }).eq("account_id", accountId).eq("grupo_id", g.grupo_id);
      salida.gruposLeidos.push(g.grupo_id);
      if (cierre.cuadra === false) salida.descuadrados.push(g.grupo_id);
      // Refrescar el estado en memoria para elegir el siguiente.
      g.completo = true;
      g.cuadra = cierre.cuadra;
      g.token_siguiente = null;
      g.leido_en = new Date().toISOString();
    } else {
      salida.estado = "sin_plazo";
      break;
    }
  }

  const relectura = await gruposDeLaCuenta(admin, cliente, { forzarLista: false });
  grupos = relectura.grupos;
  salida.pendientes = grupos.filter((g) => (!g.moneda || g.moneda === "MXN") && g.estado === "Closed" && !g.completo).length;
  // El número de control de cada liquidación se recalcula desde lo que HAY
  // guardado (RPC `amazon_finanzas_recuadrar`, migración 0086). Al cerrar un
  // grupo se congelaban suma/eventos/cuadra, y en 5 de 7 grupos marcados
  // como descuadrados los eventos guardados ya no coincidían con lo contado
  // al cierre: el control decía una cosa y la tabla otra (6-oct-2026).
  try {
    const { data: recuadrados } = await admin.rpc("amazon_finanzas_recuadrar", { p_account: accountId });
    for (const r of (recuadrados ?? []) as { grupo_id: string; suma_eventos: unknown; eventos: unknown; cuadra: boolean | null }[]) {
      const g = grupos.find((x) => x.grupo_id === r.grupo_id);
      if (!g) continue;
      g.cuadra = r.cuadra;
      g.suma_eventos = Number(r.suma_eventos);
      g.eventos = Number(r.eventos);
    }
  } catch {
    // Sin recuadre, los controles tomados al cierre siguen valiendo.
  }
  for (const g of grupos) if (g.cuadra === false && !salida.descuadrados.includes(g.grupo_id)) salida.descuadrados.push(g.grupo_id);
  if (salida.estado !== "sin_plazo") salida.estado = salida.pendientes ? "avanzando" : "al_dia";
  salida.periodos = [...periodos].sort();
  if (salida.descuadrados.length) salida.aviso = `${salida.descuadrados.length} liquidación(es) cuya suma de eventos no da el total de Amazon.`;
  return salida;
}
