"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Clock, Eye, FileText, PackageX, PauseCircle, Printer, RefreshCw, ScanLine, Scissors, ShieldCheck } from "lucide-react";
import { agruparErrores } from "@/lib/tiktok/despacho";
import { contarSinTiempo, hayQueSeguir } from "@/lib/tiktok/lunes";
import { avanceDeTomos, tomosDeCorte } from "@/lib/tiktok/despacho";
import { COLOR_REVUELTOS, etiquetaDeModelos, normalizarModelos, type PendientesPorModelo, type ResumenRetenidos } from "@/lib/tiktok/corte-modelos";
import { textoTiempoPreparacion } from "@/lib/tiktok/tiempo-preparacion";
import { partesDePlazoEnvio, type PlazoEnvioDeCorte, type ResumenPlazos } from "@/lib/tiktok/plazos";
import { cierresDeRondas, revisarSimulacion, type CierreDeCorte, type ModoCorte } from "@/lib/tiktok/revision-corte";
import { Aviso, Seccion } from "@/components/ui/pagina";
import { confirmar } from "@/components/ui/confirmar";
import { ConFoto, FotoModelo } from "@/components/ui/foto-modelo";

/** Los pares de un paquete, cada SKU con su foto chica. */
function ParesConFoto({ pares }: { pares: { sku: string; pares: number }[] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      {pares.map((x, i) => (
        <ConFoto key={`${x.sku}-${i}`} sku={x.sku} tamano={20}>
          {x.pares > 1 ? `${x.sku} ×${x.pares}` : x.sku}
        </ConFoto>
      ))}
    </span>
  );
}

/** Cuántos tomos de etiquetas se bajan a la vez al imprimir (cada uno ~21 MB). */
const TOMOS_A_LA_VEZ = 3;

/** Los cortes de las últimas 48 h se ven; los demás, tras «Ver cortes anteriores» (dueño, 9-oct-2026). */
const VENTANA_CORTES_MS = 48 * 3_600_000;

export interface CorteResumen {
  id: number;
  numero: number;
  creadoEn: string;
  pedidos: number;
  pares: number;
  handover: string;
  errores: { orderId: string; error: string }[];
  /** paquetes que ya pasaron los tres escaneos; null = no se pudo leer */
  preparados: number | null;
  /** pedidos cancelados después del corte: conservan su número, ya no faltan */
  cancelados?: number;
  /** pedidos que ya se fueron con el repartidor sin escanearse: resueltos, ya no faltan */
  enviados?: number;
  /** filtro de modelos con el que nació (corte por modelo); null = corte general */
  modelos?: string[] | null;
  /** filtro de color dentro del modelo (corte por color); «(revueltos)» = varios SKU del modelo; null = sin color */
  color?: string | null;
  /** true = corte de MUESTRAS (solo muestras gratis) */
  muestras?: boolean;
  /** true = corte de lo que VENCE HOY (plazo de confirmación de hoy o ya vencido) */
  venceHoy?: boolean;
  /** primera y última constancia de preparado (tiempo de preparación); null = nada preparado */
  primeraPrep?: string | null;
  ultimaPrep?: string | null;
  /** fecha máxima de envío: cuántos pedidos vivos vencen cada día (recolección de TikTok); null = no se pudo leer */
  plazosEnvio?: PlazoEnvioDeCorte[] | null;
}

/** Cómo se nombra el filtro de un corte: «solo GT148», «solo GT148 · BLK», «solo muestras», «solo muestras de GT148», «solo lo que vence hoy». */
function etiquetaDeCorte(modelos: string[] | null | undefined, muestras?: boolean | null, color?: string | null, venceHoy?: boolean | null): string | null {
  const m = etiquetaDeModelos(modelos, color ?? null);
  const base = !muestras ? m : m ? `solo muestras de ${m.replace(/^solo /, "")}` : "solo muestras";
  if (!venceHoy) return base;
  return base ? `${base} · vence hoy` : "solo lo que vence hoy";
}

/** Los pedidos del corte que siguen vivos: los que entraron menos los cancelados después. */
function vivosDe(c: CorteResumen): number {
  return Math.max(0, c.pedidos - (c.cancelados ?? 0));
}

/** Lo que ya no falta: escaneado en la estación, o ya en camino sin escanear. */
function listosDe(c: CorteResumen): number | null {
  return c.preparados == null ? null : c.preparados + (c.enviados ?? 0);
}

/**
 * Los tres cortes, como modo de UN botón «Hacer corte» que corta al primer
 * clic (dueño, 19-oct-2026: revisar primero tomaba más tiempo). «Todo» es
 * el «Hacer corte» de siempre (sin `modo` en el cuerpo).
 */
const MODOS_CORTE: { id: ModoCorte; texto: string; corto: string; ayuda: string }[] = [
  {
    id: "ayer",
    texto: "Ayer",
    corto: "Hasta ayer a las 23:59; lo de hoy se queda",
    ayuda:
      "Un corte con todo lo pendiente hasta ayer a las 23:59 (hora de México) y lo más viejo; lo de hoy se queda pendiente para ir adelantando un día. Si se acaba el tiempo, se relanza solo hasta terminar",
  },
  {
    id: "lunes",
    texto: "Lunes",
    corto: "Dos cortes: hasta el domingo y luego lo de hoy",
    ayuda:
      "Dos cortes: primero TODO lo pendiente hasta el domingo a las 23:59 (viernes, sábado, domingo y lo más viejo) y luego solo lo del lunes",
  },
  { id: "todo", texto: "Todo", corto: "Todo lo pendiente", ayuda: "Un corte con todo lo pendiente. Si se acaba el tiempo, se relanza solo hasta terminar" },
];

function cuando(iso: string): string {
  return new Date(iso).toLocaleString("es-MX", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * La rutina de la mañana en un botón. "Hacer corte" confirma en TikTok todo
 * lo pendiente y lo deja guardado; de cada corte salen las etiquetas y la
 * lista de empaque, en el mismo orden y con los mismos números, y se
 * reimprimen cuantas veces haga falta.
 */
/** Una fecha ISO como «mié 2 dic, 18:00» en hora de México. */
function fechaMx(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString("es-MX", { timeZone: "America/Mexico_City", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Las pastillas de un resumen de plazos: vencidos, hoy, mañana, después, sin plazo y el siguiente. */
function PildorasDePlazos({ plazos, primero = false }: { plazos: ResumenPlazos; primero?: boolean }) {
  return (
    <>
      {plazos.vencidos ? (
        <span className="rounded-full px-2 py-0.5 font-semibold" style={{ background: "var(--critico-suave)", color: "var(--critico-texto)" }}>
          {plazos.vencidos} ya vencidos
        </span>
      ) : null}
      {plazos.vencenHoy ? (
        <span className="rounded-full px-2 py-0.5 font-semibold" style={{ background: "var(--alerta-suave)", color: "var(--alerta-texto)" }}>
          {plazos.vencenHoy} vencen hoy
        </span>
      ) : null}
      {plazos.vencenManana ? <span className="texto-2">{plazos.vencenManana} vencen mañana</span> : null}
      {plazos.despues ? <span className="texto-2">{plazos.despues} después</span> : null}
      {plazos.sinPlazo ? (
        <span className="texto-tenue" title="TikTok todavía no dio el plazo o el ERP no lo ha releído; se completa en la siguiente sincronización">
          {plazos.sinPlazo} sin plazo leído
        </span>
      ) : null}
      {plazos.proximo ? (
        <span className="texto-2">
          · {primero ? "el primero" : "el siguiente"} vence {fechaMx(plazos.proximo)}
        </span>
      ) : null}
    </>
  );
}

export function DespachoTikTok({
  pendientes,
  muestrasPendientes = 0,
  vencenHoyPendientes = 0,
  plazos = null,
  plazosRetenidos = null,
  cortes,
  porModelo,
  vendedor = null,
  retenidos = null,
  puedeRetener = false,
  hoyMx = null,
}: {
  pendientes: number;
  /** cuántos pendientes son muestras gratis (el botón «Corte muestras» lo enseña) */
  muestrasPendientes?: number;
  /** cuántos pendientes vencen hoy o ya vencieron (el botón «Corte vence hoy» lo enseña) */
  vencenHoyPendientes?: number;
  /** los PLAZOS de TikTok para confirmar el envío de los pendientes (vencidos, hoy, mañana…) */
  plazos?: ResumenPlazos | null;
  /** los plazos de los pedidos RETENIDOS (preventa): no entran a ningún corte, pero TikTok los cancela si no se confirman a tiempo */
  plazosRetenidos?: ResumenPlazos | null;
  cortes: CorteResumen[];
  porModelo: PendientesPorModelo;
  /** de quién es este despacho: null = el dueño; 'david' = el vendedor externo (viaja en cada corte y simulación) */
  vendedor?: string | null;
  /** modelos RETENIDOS de los cortes (preventa) y cuántos pedidos se quedan fuera por eso */
  retenidos?: ResumenRetenidos | null;
  /** solo el dueño cambia la lista de retenidos */
  puedeRetener?: boolean;
  /** el día de HOY en México (YYYY-MM-DD) para decir «hoy» / «mañana» en la fecha máxima de envío de cada corte */
  hoyMx?: string | null;
}) {
  const router = useRouter();
  const [handover, setHandover] = useState<"PICKUP" | "DROP_OFF">("PICKUP");
  // Corte por MODELO (dueño, 5-oct-2026): marcar uno o varios modelos y el
  // corte toma solo los paquetes que son únicamente de esos modelos; los
  // revueltos se quedan para el corte general. Se apaga solo al terminar.
  const [soloModelos, setSoloModelos] = useState<string[]>([]);
  // Corte por COLOR dentro del modelo (dueño, 7-dic-2026: «un corte de solo el
  // GT148 pero en varios cortes separados, uno de cada color y luego otro de lo
  // que viene revuelto de diferentes SKU; dos piezas de la misma talla no es
  // revuelto»): con UN modelo marcado se elige un color (pedidos de un solo SKU
  // de ese color) o «revueltos» (pedidos del modelo con varios SKU).
  const [soloColor, setSoloColor] = useState<string | null>(null);
  // Corte de MUESTRAS (dueño, 22-oct-2026): solo las muestras gratis, para
  // darles prioridad cuando hay muchos pedidos. Apagado, van revueltas con
  // todo, como siempre. Se apaga solo al terminar.
  const [soloMuestras, setSoloMuestras] = useState(false);
  // Corte de lo que VENCE HOY (dueño, 10-dic-2026: «hacer corte solamente de
  // lo que vence hoy»): solo los pedidos cuyo plazo de TikTok para confirmar
  // cae hoy en México o ya pasó. Se combina con el modelo y las muestras y
  // se apaga solo al terminar.
  const [soloVencenHoy, setSoloVencenHoy] = useState(false);
  // Modelos RETENIDOS (preventa; dueño, 23-nov-2026: «estoy haciendo en TikTok
  // una preventa del GT148 […] que no me lo metas a los cortes por ninguna
  // manera»): la lista vive en el servidor; aquí solo se captura y se quita.
  const [retenerTexto, setRetenerTexto] = useState("");
  const [guardandoRetenidos, setGuardandoRetenidos] = useState(false);
  const [errorRetenidos, setErrorRetenidos] = useState<string | null>(null);
  const [preparandoTodo, setPreparandoTodo] = useState<number | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ronda, setRonda] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [simulacion, setSimulacion] = useState<any>(null);
  const [simulando, setSimulando] = useState(false);
  // Se elige el modo y «Hacer corte» corta al primer clic; «Simular» es
  // opcional y solo enseña lo que entraría.
  const [modo, setModo] = useState<ModoCorte>("todo");
  const [errorRevision, setErrorRevision] = useState<string | null>(null);
  // La línea de cierre del último corte hecho desde esta pantalla.
  const [cierres, setCierres] = useState<CierreDeCorte[]>([]);
  // Candado del clic: el estado `ocupado` tarda un render en deshabilitar el botón.
  const lanzando = useRef(false);
  // Los faltantes de cada corte, según se piden: el renglón del corte los
  // enseña abiertos abajo, sin cambiar de pantalla.
  const [faltantes, setFaltantes] = useState<Record<number, any>>({});
  const [pidiendoFaltantes, setPidiendoFaltantes] = useState<number | null>(null);
  const [actualizando, setActualizando] = useState(false);
  // Los cortes de más de dos días se esconden hasta que se piden.
  const [verAnteriores, setVerAnteriores] = useState(false);
  const [ahora] = useState(() => Date.now());
  const recientes = cortes.filter((c) => ahora - new Date(c.creadoEn).getTime() < VENTANA_CORTES_MS);
  const anteriores = cortes.length - recientes.length;
  const visibles = verAnteriores ? cortes : recientes;
  // Las etiquetas de un corte grande: el servidor arma tomos de 200 guías y
  // aquí se juntan en UN PDF antes de abrirlo. Texto de avance por corte.
  const [armandoEtiquetas, setArmandoEtiquetas] = useState<Record<number, string>>({});
  // Qué tomos ya están guardados por corte (el servidor los arma por atrás
  // en cuanto termina el corte; ver `calentarEtiquetas`).
  const [etiquetas, setEtiquetas] = useState<Record<number, { tomos: number; listos: number; completo: boolean; ocupado?: boolean; guiasSinBajar?: number }>>({});
  const calentando = useRef<Set<number>>(new Set());
  /** el color solo aplica con UN modelo marcado */
  const colorActivo = soloModelos.length === 1 ? soloColor : null;
  /** los colores (pedidos de un solo SKU) y los revueltos del modelo marcado, para el selector de color */
  const coloresDelModelo = soloModelos.length === 1 ? (porModelo.colores ?? []).filter((c) => c.modelo === soloModelos[0]) : [];
  const revueltosDelModelo = soloModelos.length === 1 ? (porModelo.revueltosDeModelo ?? []).find((r) => r.modelo === soloModelos[0]) ?? null : null;
  /** cuántos pendientes entrarían con el filtro de modelo (y color) marcado */
  const pendientesFiltrados = colorActivo
    ? colorActivo === COLOR_REVUELTOS
      ? (revueltosDelModelo?.pedidos ?? 0)
      : (coloresDelModelo.find((c) => c.color === colorActivo)?.pedidos ?? 0)
    : porModelo.modelos.filter((m) => soloModelos.includes(m.modelo)).reduce((a, m) => a + m.pedidos, 0);

  /**
   * UN solo PDF con todas las etiquetas del corte. El servidor arma (y
   * guarda) cada tomo de `PAQUETES_POR_TOMO` guías por separado —entero no
   * cabe en la función de Vercel: el #36 del 22-sep-2026 eran 916 guías,
   * ~96 MB— y el navegador los junta con pdf-lib y lo abre para imprimir
   * (decisión del dueño: «por atrás se hagan 200 guías cada vez y el PDF
   * sí me lo presentes junto»). Los tomos ya guardados se bajan DIRECTO del
   * bucket con un enlace firmado, varios a la vez (por la función de Vercel
   * cada uno tardaba ~10 s: 28-sep-2026, «me metí y me sale otra vez eso»).
   * La pestaña se abre en el clic (si no, el navegador la bloquea) y recibe
   * el PDF cuando está listo.
   */
  async function imprimirEtiquetas(c: CorteResumen) {
    const total = tomosDeCorte(c.pedidos);
    const ventana = window.open("", "_blank");
    if (ventana) {
      ventana.document.write(`<p style="font-family:sans-serif;padding:24px">Bajando las etiquetas del corte #${c.numero}… no cierres esta pestaña.</p>`);
    }
    const avance = (t: string) => {
      setArmandoEtiquetas((a) => ({ ...a, [c.id]: t }));
      if (ventana && !ventana.closed) {
        const p = ventana.document.querySelector("p");
        if (p) p.textContent = `Corte #${c.numero}: ${t}`;
      }
    };
    // Un tomo: si ya está guardado, el servidor contesta un ENLACE al bucket
    // y se baja directo de ahí (por la función de Vercel un tomo de 21 MB
    // tardaba ~10 s); si no, el servidor lo arma y manda el PDF.
    const bajarTomo = async (tomo: number): Promise<ArrayBuffer> => {
      const r = await fetch(`/api/tiktok/cortes/${c.id}/etiquetas?tomo=${tomo}&formato=enlace`);
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error ?? `No se pudo armar el tomo ${tomo} de ${total}.`);
      }
      const tipo = r.headers.get("content-type") ?? "";
      if (tipo.includes("application/json")) {
        const { url } = (await r.json()) as { url?: string };
        if (!url) throw new Error(`El servidor no dio el enlace del tomo ${tomo} de ${total}.`);
        const d = await fetch(url);
        if (!d.ok) throw new Error(`No se pudo bajar el tomo ${tomo} de ${total} del almacén (${d.status}).`);
        return d.arrayBuffer();
      }
      return r.arrayBuffer();
    };
    try {
      // Varios tomos a la vez (cada uno es una descarga independiente) y se
      // unen en orden cuando están todos.
      const partes: (ArrayBuffer | null)[] = Array.from({ length: total }, () => null);
      let siguiente = 0;
      let bajados = 0;
      avance(avanceDeTomos(0, total, "bajando"));
      const trabajador = async () => {
        for (;;) {
          const i = siguiente++;
          if (i >= total) return;
          partes[i] = await bajarTomo(i + 1);
          bajados++;
          avance(avanceDeTomos(bajados, total, "bajando"));
        }
      };
      await Promise.all(Array.from({ length: Math.min(TOMOS_A_LA_VEZ, total) }, trabajador));

      const { PDFDocument } = await import("pdf-lib");
      const junto = await PDFDocument.create();
      junto.setTitle(`Corte ${c.numero} · etiquetas TikTok`);
      for (let tomo = 1; tomo <= total; tomo++) {
        const bytes = partes[tomo - 1];
        if (!bytes) throw new Error(`Faltó el tomo ${tomo} de ${total}.`);
        if (total > 1) avance(avanceDeTomos(tomo, total, "uniendo"));
        const parte = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const paginas = await junto.copyPages(parte, parte.getPageIndices());
        for (const pagina of paginas) junto.addPage(pagina);
      }
      const bytes = await junto.save();
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
      if (ventana && !ventana.closed) ventana.location.href = url;
      else {
        const a = document.createElement("a");
        a.href = url;
        a.download = `corte-${c.numero}-etiquetas.pdf`;
        a.click();
      }
      setArmandoEtiquetas((a) => {
        const { [c.id]: _quitado, ...resto } = a;
        return resto;
      });
    } catch (e) {
      if (ventana && !ventana.closed) ventana.close();
      setArmandoEtiquetas((a) => ({ ...a, [c.id]: `No se pudieron armar las etiquetas: ${(e as Error).message}` }));
    }
  }

  /**
   * Deja las etiquetas del corte armadas y guardadas en el servidor sin
   * abrir nada, y enseña el avance en el renglón del corte: el servidor
   * trabaja un rato por llamada (baja guías, arma tomos) y contesta qué
   * tomos ya están; se le vuelve a llamar hasta que estén todos. Se lanza
   * al terminar un corte y al abrir la pantalla si un corte reciente no
   * tiene sus etiquetas completas. El corte también lo arranca solo del
   * lado del servidor y el cron lo termina si esta pestaña se cierra.
   */
  function calentarEtiquetas(corteId: number) {
    if (calentando.current.has(corteId)) return;
    calentando.current.add(corteId);
    void (async () => {
      try {
        for (let intento = 0; intento < 60; intento++) {
          const r = await fetch(`/api/tiktok/cortes/${corteId}/calentar`, { method: "POST" }).catch(() => null);
          const j = r && r.ok ? await r.json().catch(() => null) : null;
          if (j && typeof j.tomos === "number") {
            setEtiquetas((e) => ({ ...e, [corteId]: { tomos: j.tomos, listos: (j.listos ?? []).length, completo: Boolean(j.completo), ocupado: Boolean(j.ocupado), guiasSinBajar: j.guiasSinBajar } }));
            if (j.completo) return;
          }
          // Ocupado (el servidor o el cron ya lo están armando) o sin
          // respuesta: se espera y se vuelve a preguntar.
          await new Promise((res) => setTimeout(res, j?.ocupado || !j ? 15_000 : 2_000));
        }
      } finally {
        calentando.current.delete(corteId);
      }
    })();
  }

  /**
   * Tira los tomos guardados del corte y los vuelve a armar por atrás: para
   * cuando una hoja salió mal («SIN GUÍA») y el tomo ya estaba guardado.
   * Las guías de cada paquete se quedan; solo se vuelven a juntar.
   */
  async function rearmarEtiquetas(c: CorteResumen) {
    if (
      !(await confirmar({
        titulo: `¿Rearmar las etiquetas del corte #${c.numero}?`,
        mensaje: "Se tiran los tomos guardados y se vuelven a armar por atrás.",
        confirmar: "Rearmar",
        peligro: true,
      }))
    )
      return;
    const r = await fetch(`/api/tiktok/cortes/${c.id}/calentar`, { method: "DELETE" }).catch(() => null);
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    if (!j || typeof j.tomos !== "number") {
      const e = r && !r.ok ? await r.json().catch(() => ({})) : {};
      setArmandoEtiquetas((a) => ({ ...a, [c.id]: `No se pudieron armar las etiquetas: ${e.error ?? "no se pudieron tirar los tomos"}` }));
      return;
    }
    setEtiquetas((e) => ({ ...e, [c.id]: { tomos: j.tomos, listos: (j.listos ?? []).length, completo: Boolean(j.completo) } }));
    calentarEtiquetas(c.id);
  }

  // Al abrir la pantalla Y cada vez que aparece un corte nuevo en la lista:
  // los cortes de las últimas 24 h que no tengan sus etiquetas completas se
  // terminan de armar por atrás. Antes solo al montar: si el navegador
  // soltaba la conexión a medio corte (Safari, «Load failed»), la ronda que
  // reintentaba volvía con `corteId: null` y nadie calentaba el corte que
  // sí se había guardado (el #45 del 1-oct-2026 se quedó así 64 minutos).
  const revisados = useRef<Set<number>>(new Set());
  const idsCortes = cortes.map((c) => c.id).join(",");
  useEffect(() => {
    const recientes = cortes.filter((c) => Date.now() - new Date(c.creadoEn).getTime() < 24 * 3_600_000);
    for (const c of recientes) {
      if (revisados.current.has(c.id)) continue;
      revisados.current.add(c.id);
      void fetch(`/api/tiktok/cortes/${c.id}/calentar`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!j || typeof j.tomos !== "number") return;
          setEtiquetas((e) => ({ ...e, [c.id]: { tomos: j.tomos, listos: (j.listos ?? []).length, completo: Boolean(j.completo) } }));
          if (!j.completo) calentarEtiquetas(c.id);
        })
        .catch(() => undefined);
    }
    // Se vuelve a correr cuando cambia la lista de cortes (router.refresh
    // al terminar el corte); lo ya revisado no se vuelve a preguntar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsCortes]);

  /** Pide (o cierra) la lista de lo que quedó sin preparar en un corte. */
  async function verFaltantes(corteId: number) {
    if (faltantes[corteId]) {
      setFaltantes((f) => {
        const { [corteId]: _fuera, ...resto } = f;
        return resto;
      });
      return;
    }
    setPidiendoFaltantes(corteId);
    setError(null);
    try {
      const r = await fetch(`/api/tiktok/cortes/${corteId}/faltantes`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "No se pudieron leer los faltantes.");
      setFaltantes((f) => ({ ...f, [corteId]: j }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPidiendoFaltantes(null);
    }
  }

  async function simular() {
    setSimulando(true);
    setError(null);
    setErrorRevision(null);
    setSimulacion(null);
    setCierres([]);
    try {
      const parametros = new URLSearchParams();
      if (soloModelos.length) parametros.set("modelos", soloModelos.join(","));
      if (colorActivo) parametros.set("color", colorActivo);
      if (soloMuestras) parametros.set("muestras", "1");
      if (soloVencenHoy) parametros.set("venceHoy", "1");
      if (vendedor) parametros.set("vendedor", vendedor);
      const r = await fetch(`/api/tiktok/cortes/simular${parametros.size ? `?${parametros}` : ""}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "No se pudo simular.");
      setSimulacion(j);
    } catch (e) {
      // Se dice en el panel de la simulación; el corte no depende de ella.
      setErrorRevision((e as Error).message);
    } finally {
      setSimulando(false);
    }
  }

  /** Cambia el filtro de modelos: la simulación hecha con el filtro anterior ya no vale. */
  /** Guarda la lista completa de modelos retenidos y recarga los pendientes. */
  async function guardarRetenidos(modelos: string[]) {
    setGuardandoRetenidos(true);
    setErrorRetenidos(null);
    try {
      const r = await fetch("/api/tiktok/retenidos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelos }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? "No se pudo guardar.");
      setRetenerTexto("");
      setSimulacion(null);
      router.refresh();
    } catch (err) {
      setErrorRetenidos((err as Error).message);
    } finally {
      setGuardandoRetenidos(false);
    }
  }

  async function retenerModelo() {
    const nuevos = normalizarModelos(retenerTexto.split(/[\s,]+/));
    if (!nuevos.length) {
      setErrorRetenidos("Escribe el modelo, por ejemplo GT148.");
      return;
    }
    await guardarRetenidos([...(retenidos?.modelos ?? []), ...nuevos]);
  }

  async function liberarModelo(modelo: string) {
    const quedan = (retenidos?.modelos ?? []).filter((m) => m !== modelo);
    const pedidos = retenidos?.porModelo.find((m) => m.modelo === modelo)?.pedidos ?? 0;
    const ok = await confirmar({
      titulo: `¿Liberar ${modelo} de la preventa?`,
      mensaje: pedidos
        ? `Los ${pedidos} pedidos retenidos con ${modelo} entran al siguiente corte que se haga.`
        : `${modelo} vuelve a entrar a los cortes con normalidad.`,
      confirmar: "Liberar",
    });
    if (!ok) return;
    await guardarRetenidos(quedan);
  }

  function cambiarModelos(cambio: (s: string[]) => string[]) {
    setSoloModelos(cambio);
    // El color es de UN modelo: al cambiar la lista se vuelve a elegir.
    setSoloColor(null);
    setSimulacion(null);
    setErrorRevision(null);
  }

  function cambiarColor(color: string | null) {
    setSoloColor((c) => (c === color ? null : color));
    setSimulacion(null);
    setErrorRevision(null);
  }

  /** Cierra la simulación sin cortar nada. */
  function volverDeRevision() {
    setSimulacion(null);
    setErrorRevision(null);
  }

  /** Confirma el corte revisado con el modo elegido: el mismo `hacerCorte` de siempre. */
  async function confirmarCorte() {
    if (lanzando.current) return;
    lanzando.current = true;
    try {
      await hacerCorte(modo === "todo" ? undefined : modo);
    } finally {
      lanzando.current = false;
    }
  }

  /** Lo que se dice de un corte ya hecho. */
  function resumenDeCorte(j: any): string {
    // Sin corte guardado (nadie entró): el porqué va aquí mismo, agrupado,
    // porque no hay renglón en la lista que lo enseñe.
    if (j.corteId == null) {
      const grupos = agruparErrores(j.errores ?? []);
      const motivos = grupos.filter((g) => g.pedidos.length).map((g) => `${g.pedidos.length} ${g.pedidos.length === 1 ? "pedido" : "pedidos"}: ${g.ejemplo}`);
      return ["Ningún pedido entró al corte; no se guardó ninguno.", ...motivos].join(" ");
    }
    const partes = [
      j.unido
        ? `Se unió al corte #${j.numero} (continuaba lo que se quedó por tiempo): ${j.pedidos} pedidos y ${j.pares} pares más, confirmados en TikTok.`
        : `Corte #${j.numero}${etiquetaDeCorte(j.modelos, j.muestras, j.color, j.venceHoy) ? ` (${etiquetaDeCorte(j.modelos, j.muestras, j.color, j.venceHoy)})` : ""}: ${j.pedidos} pedidos, ${j.pares} pares confirmados en TikTok.`,
    ];
    if (j.publicados) partes.push(`${j.publicados} SKU republicados.`);
    if (j.dropOff) partes.push(`${j.dropOff} salieron como entrega en paquetería.`);
    if (j.cancelados?.length) {
      const completos = j.cancelados.filter((c: any) => c.completo).length;
      partes.push(`Defensa: ${j.cancelados.length} renglones cancelados en TikTok (${j.cancelados.map((c: any) => `${c.sku} ×${c.pares}`).join(", ")})${completos ? `, ${completos} pedidos completos` : ""}.`);
    }
    const fuera = (j.errores ?? []).filter((e: any) => e.orderId).length;
    if (fuera) partes.push(`${fuera} pedidos no entraron (abajo el motivo).`);
    if (j.al3pl?.sinEndpoint) partes.push("Salidas al 3PL: Industher todavía no tiene el endpoint; se reintentan solas.");
    else if (j.al3pl?.error) partes.push(`Salidas al 3PL: ${j.al3pl.error}`);
    else if (j.al3pl?.confirmadas) {
      // Se dicen PARES, que es lo que se descuenta del estante: el #38
      // (24-sep-2026) decía «683 salidas» contra 696 pares confirmados y
      // parecía que faltaban 13, cuando eran 13 renglones de dos pares.
      const pares = j.al3pl.paresConfirmados ?? j.al3pl.confirmadas;
      partes.push(`${pares} pares descontados en Industher (${j.al3pl.confirmadas} renglones pedido + SKU).`);
    }
    return partes.join(" ");
  }

  /**
   * «Actualizar»: vuelve a leer en TikTok lo que sigue sin preparar en los
   * cortes que se ven y dice qué dejó de faltar. Los faltantes abiertos se
   * vuelven a pedir para que la lista de abajo también cambie.
   */
  async function actualizar() {
    setActualizando(true);
    setAviso(null);
    setError(null);
    try {
      const r = await fetch("/api/tiktok/cortes/releer", { method: "POST" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "No se pudo actualizar.");
      const partes: string[] = [];
      if (!j.releidos) partes.push("No había pedidos sin preparar que releer.");
      else {
        partes.push(`Se releyeron ${j.releidos} pedidos de ${j.cortes} cortes.`);
        if (j.enviados?.length) partes.push(`${j.enviados.length} ya salieron sin escanearse: ${j.enviados.join(", ")}.`);
        if (j.cancelados?.length) partes.push(`${j.cancelados.length} se cancelaron: ${j.cancelados.join(", ")}.`);
        if (!j.enviados?.length && !j.cancelados?.length) partes.push("Nada cambió: lo que falta sigue faltando.");
      }
      for (const a of j.avisos ?? []) partes.push(String(a));
      setAviso(partes.join(" "));
      const abiertos = Object.keys(faltantes).map(Number);
      setFaltantes({});
      router.refresh();
      for (const id of abiertos) {
        const rf = await fetch(`/api/tiktok/cortes/${id}/faltantes`);
        if (rf.ok) {
          const jf = await rf.json();
          setFaltantes((f) => ({ ...f, [id]: jf }));
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setActualizando(false);
    }
  }

  /**
   * Un clic, todas las rondas. Cada llamada confirma ~300 pedidos en los 5
   * minutos de Vercel; si dejó pedidos por tiempo, la pantalla vuelve a
   * lanzar el corte sola, sin tope de rondas (decisión del dueño,
   * 22-sep-2026: «que no tenga que picarle otra vez», «no quiero que
   * pongas máximos»), y el servidor une cada ronda al mismo corte.
   * Hay que dejar la pestaña abierta: la pantalla es la que encadena.
   */
  async function hacerCorte(modo?: "lunes" | "ayer") {
    setOcupado(true);
    setAviso(null);
    setError(null);
    setRonda(null);
    setCierres([]);
    const resumenes: string[] = [];
    const rondas: any[] = [];
    try {
      // Sin tope de rondas (decisión del dueño): se sigue hasta que no quede
      // nada por tiempo, o hasta que una ronda no avance.
      for (let n = 1; ; n++) {
        const cuerpo = JSON.stringify({
          handover,
          ...(modo ? { modo } : {}),
          ...(soloModelos.length ? { soloModelos } : {}),
          ...(colorActivo ? { soloColor: colorActivo } : {}),
          ...(soloMuestras ? { soloMuestras: true } : {}),
          ...(soloVencenHoy ? { soloVencenHoy: true } : {}),
          ...(vendedor ? { vendedor } : {}),
        });
        // El corte tarda hasta 5 min y el navegador (Safari en el iPhone,
        // sobre todo) suelta la conexión a medias con «Load failed» aunque
        // el servidor siga trabajando y guarde el corte. Si eso pasa, se
        // espera y se vuelve a pedir: mientras el corte anterior siga en
        // curso el servidor contesta 409 y se sigue esperando; cuando
        // termine, la siguiente ronda toma lo que quedó (y se une al mismo
        // corte). Hasta 20 min de espera (la función del corte vive hasta 800 s); después sí es error.
        // La función del corte vive hasta 800 s: la espera por un 409 o una
        // conexión perdida tiene que aguantar más que eso.
        const limiteEspera = Date.now() + 20 * 60_000;
        let j: any;
        let r: Response | null = null;
        // Si la conexión se perdió, el servidor pudo terminar el corte sin
        // que la pantalla se enterara (corte #79, 19-oct-2026: Safari soltó
        // la conexión, el corte de 1,457 pedidos se guardó completo y el
        // reintento contestó «No hay pedidos…» en rojo).
        let seReintento = false;
        for (;;) {
          try {
            r = await fetch("/api/tiktok/cortes", { method: "POST", headers: { "Content-Type": "application/json" }, body: cuerpo });
            j = await r.json();
          } catch (e) {
            if (Date.now() > limiteEspera) throw new Error(`Se perdió la conexión con el servidor (${(e as Error).message}). Revisa la lista de cortes: el corte pudo haberse guardado; vuelve a darle al botón para seguir con lo que falte.`);
            seReintento = true;
            setRonda(`Se perdió la conexión con el servidor; el corte sigue trabajando por atrás. Reintentando en 15 s… no cierres esta pestaña.`);
            await new Promise((res) => setTimeout(res, 15_000));
            continue;
          }
          if (r.status === 409) {
            if (Date.now() > limiteEspera) throw new Error(j.error ?? "Hay un corte en curso.");
            seReintento = true;
            setRonda(`Hay un corte en curso en el servidor; se espera a que termine para seguir con lo que falte… no cierres esta pestaña.`);
            await new Promise((res) => setTimeout(res, 15_000));
            continue;
          }
          break;
        }
        // Tras perder la conexión (o en una ronda que sigue a otra), «no hay
        // pedidos» quiere decir que el corte ya se hizo, no que falló.
        if (r && !r.ok && (seReintento || n > 1) && /^No hay pedidos/.test(String(j?.error ?? ""))) {
          resumenes.push(
            seReintento
              ? "El corte se terminó en el servidor mientras se recuperaba la conexión: ya está en la lista de cortes."
              : "Ya no quedaron pedidos por cortar.",
          );
          break;
        }
        if (!r || !r.ok) throw new Error(j?.error ?? "No se pudo hacer el corte.");
        const cortesRonda: any[] = j.modo === "lunes" || j.modo === "ayer" ? (j.cortes ?? []) : [j];
        resumenes.push(...cortesRonda.map((c: any) => resumenDeCorte(c)));
        rondas.push(...cortesRonda);
        // La lista de cortes se refresca UNA vez, al terminar la cadena (o al
        // fallar): refrescar en cada ronda volvía a armar la pantalla entera
        // mientras el servidor seguía cortando. Lo de cada ronda se dice
        // arriba en el aviso.
        // Los tomos de etiquetas se arman por atrás desde ya (el servidor
        // guarda cada uno); al darle a «Etiquetas PDF» solo se juntan.
        for (const c of cortesRonda) if (c.corteId != null && !hayQueSeguir([c])) calentarEtiquetas(c.corteId);
        if (!hayQueSeguir(cortesRonda)) {
          if (j.aviso) resumenes.push(j.aviso);
          break;
        }
        const faltan = cortesRonda.reduce((a: number, c: any) => a + contarSinTiempo(c.errores ?? []), 0);
        setRonda(`Ronda ${n} lista; quedaron ${faltan} pedidos por tiempo. Se vuelve a lanzar el corte solo (ronda ${n + 1})… no cierres esta pestaña.`);
        setAviso(resumenes.join(" · "));
      }
      setAviso(resumenes.join(" · "));
      setCierres(cierresDeRondas(rondas));
      setSimulacion(null);
      setErrorRevision(null);
      setSoloModelos([]);
      setSoloColor(null);
      setSoloMuestras(false);
      setSoloVencenHoy(false);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
      if (resumenes.length) {
        setAviso(resumenes.join(" · "));
        // Alguna ronda sí guardó su corte: que aparezca en la lista.
        router.refresh();
      }
    } finally {
      setRonda(null);
      setOcupado(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Seccion
        titulo={pendientes ? `${pendientes} pedidos por despachar` : "Nada por despachar"}
        acciones={
          <>
            <select
              value={handover}
              onChange={(e) => setHandover(e.target.value as "PICKUP" | "DROP_OFF")}
              className="rounded-lg border px-2 py-1.5 text-sm"
              aria-label="Cómo se entregan los paquetes"
            >
              <option value="PICKUP">Pasa el repartidor</option>
              <option value="DROP_OFF">Los llevo a la paquetería</option>
            </select>
            <button
              onClick={actualizar}
              disabled={actualizando}
              className="boton boton-borde boton-chico"
              title="Vuelve a leer en TikTok lo que sigue sin preparar en los cortes recientes: lo que ya se envió o se canceló deja de faltar"
            >
              <RefreshCw size={14} className={actualizando ? "animate-spin" : undefined} />
              {actualizando ? "Leyendo TikTok…" : "Actualizar"}
            </button>
          </>
        }
      >
        {/* Barra del corte: el modo, «Hacer corte» (corta al primer clic),
            «Simular» opcional y el filtro por modelo juntos. */}
        <div className="rounded-lg border" style={{ borderColor: "var(--grid)" }}>
          <div className="flex flex-wrap items-center gap-2 p-3">
            <span className="texto-2 mr-1 text-xs font-semibold" id="modo-corte">
              Corte
            </span>
            <div role="group" aria-labelledby="modo-corte" className="inline-flex rounded-full border p-0.5" style={{ borderColor: "var(--borde)" }}>
              {MODOS_CORTE.map((m) => {
                const activo = m.id === modo;
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={activo}
                    disabled={ocupado}
                    onClick={() => setModo(m.id)}
                    title={m.ayuda}
                    className="rounded-full px-3 py-1 text-xs font-medium disabled:opacity-60"
                    style={activo ? { background: "var(--acento)", color: "#fff" } : { color: "var(--ink-2)" }}
                  >
                    {m.texto}
                  </button>
                );
              })}
            </div>
            <button onClick={confirmarCorte} disabled={ocupado || !pendientes} className="boton boton-primario" aria-busy={ocupado || undefined}>
              <Scissors size={14} />
              {ocupado ? "Confirmando en TikTok…" : "Hacer corte"}
            </button>
            <button onClick={simular} disabled={ocupado || simulando || !pendientes} className="boton boton-borde boton-chico" aria-busy={simulando || undefined}>
              <Eye size={14} />
              {simulando ? "Simulando…" : "Simular"}
            </button>
            <span className="texto-2 text-xs">{MODOS_CORTE.find((m) => m.id === modo)?.corto}</span>
            <button
              type="button"
              aria-pressed={soloMuestras}
              disabled={ocupado || simulando || (!soloMuestras && !muestrasPendientes)}
              onClick={() => {
                setSoloMuestras((v) => !v);
                setSimulacion(null);
                setErrorRevision(null);
              }}
              title={
                muestrasPendientes
                  ? "Corte solo con las muestras gratis pendientes, para darles prioridad. Apagado, las muestras van revueltas con todo."
                  : "No hay muestras gratis pendientes"
              }
              className="ml-auto rounded-full border px-3 py-1 text-xs disabled:opacity-60"
              style={{
                borderColor: soloMuestras ? "var(--acento)" : "var(--grid)",
                background: soloMuestras ? "var(--acento-suave)" : "transparent",
                color: soloMuestras ? "var(--acento)" : "var(--ink-1)",
                fontWeight: soloMuestras ? 600 : 400,
              }}
            >
              Corte muestras · {muestrasPendientes}
            </button>
            <button
              type="button"
              aria-pressed={soloVencenHoy}
              disabled={ocupado || simulando || (!soloVencenHoy && !vencenHoyPendientes)}
              onClick={() => {
                setSoloVencenHoy((v) => !v);
                setSimulacion(null);
                setErrorRevision(null);
              }}
              title={
                vencenHoyPendientes
                  ? "Corte solo con los pedidos cuyo plazo de TikTok para confirmar cae hoy o ya venció. Lo que no tiene plazo leído no entra. Se combina con el modelo y las muestras."
                  : "No hay pedidos que venzan hoy"
              }
              className="rounded-full border px-3 py-1 text-xs disabled:opacity-60"
              style={{
                borderColor: soloVencenHoy ? "var(--critico-borde)" : "var(--grid)",
                background: soloVencenHoy ? "var(--critico-suave)" : "transparent",
                color: soloVencenHoy ? "var(--critico-texto)" : "var(--ink-1)",
                fontWeight: soloVencenHoy ? 600 : 400,
              }}
            >
              Corte vence hoy · {vencenHoyPendientes}
            </button>
          </div>

          {simulacion || errorRevision ? (
            <div className="hairline border-t p-3 text-sm">
              {simulacion
                ? (() => {
                    const rev = revisarSimulacion(simulacion, modo);
                    const filtro = etiquetaDeCorte(simulacion.modelos, simulacion.muestras, simulacion.color, simulacion.venceHoy);
                    const deTodo = rev.defensaDeTodoLoPendiente ? " (de todo lo pendiente)" : "";
                    const chips: { texto: string; tono: "critico" | "alerta" | "neutro" }[] = [];
                    if (rev.seCancelan) chips.push({ texto: `${rev.seCancelan} ${rev.seCancelan === 1 ? "se cancela" : "se cancelan"} por stock${deTodo}`, tono: "critico" });
                    if (rev.seCancelanEnParte) chips.push({ texto: `${rev.seCancelanEnParte} sin un renglón por stock${deTodo}`, tono: "critico" });
                    if (rev.enDuda) chips.push({ texto: `${rev.enDuda} en duda: se quedan fuera sin cancelar${deTodo}`, tono: "alerta" });
                    if (rev.revueltos)
                      chips.push({
                        texto: filtro ? `${rev.revueltos} revueltos se quedan para el corte general` : `${rev.revueltos} revueltos (varios modelos) van al final`,
                        tono: "neutro",
                      });
                    return (
                      <>
                        <p className="font-semibold">
                          Entran {rev.entran} {rev.entran === 1 ? "pedido" : "pedidos"}
                          {rev.pares != null ? ` · ${rev.pares} pares` : ""}
                          {filtro ? ` · solo ${filtro}` : ""}
                        </p>
                        {modo === "ayer" && rev.diaCorte ? (
                          <p className="mt-1 text-xs texto-2">
                            Hasta el {rev.diaCorte} a las 23:59 (hora de México) y lo más viejo
                            {rev.seQuedanHoy ? `; los ${rev.seQuedanHoy} de hoy se quedan pendientes` : ""}.
                          </p>
                        ) : null}
                        {modo === "lunes" && rev.diaCorte ? (
                          <p className="mt-1 text-xs texto-2">
                            Primer corte: {rev.primerCorte} hasta el {rev.diaCorte} a las 23:59 (hora de México).{" "}
                            {rev.segundoCorte ? `Segundo corte: los ${rev.segundoCorte} de hoy.` : "No hay pedidos de hoy para el segundo."}
                          </p>
                        ) : null}
                        {chips.length ? (
                          <div className="mt-2 flex flex-wrap gap-2">
                            {chips.map((c) => (
                              <span
                                key={c.texto}
                                className="chip"
                                style={
                                  c.tono === "critico"
                                    ? { background: "var(--critico-suave)", color: "var(--critico-texto)" }
                                    : c.tono === "alerta"
                                      ? { background: "var(--alerta-suave)", color: "var(--alerta-texto)" }
                                      : { background: "var(--grid)", color: "var(--ink-2)" }
                                }
                              >
                                {c.texto}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        {simulacion.pedidos.length ? (
                          <details className="mt-2">
                            <summary className="enlace cursor-pointer text-xs">Ver los {simulacion.pedidos.length} pedidos</summary>
                            <ul className="mt-2 flex flex-col gap-1">
                              {simulacion.pedidos.map((p: any) => (
                                <li key={p.orderId} className="flex flex-wrap items-center gap-2">
                                  <span className="cifra text-xs texto-2">{p.orderId}</span>
                                  <ParesConFoto pares={p.pares} />
                                  {p.bloqueados?.length ? (
                                    <span className="chip" style={{ background: "var(--critico-suave)", color: "var(--critico-texto)" }}>
                                      se cancela: {p.bloqueados.map((x: any) => (x.pares > 1 ? `${x.sku} ×${x.pares}` : x.sku)).join(", ")}
                                    </span>
                                  ) : null}
                                  <span
                                    className="chip"
                                    style={{
                                      background: p.recoleccion === true ? "var(--bien-suave)" : p.recoleccion === false ? "var(--alerta-suave)" : "var(--grid)",
                                      color: p.recoleccion === true ? "var(--exito-texto)" : p.recoleccion === false ? "var(--alerta-texto)" : "var(--ink-2)",
                                    }}
                                  >
                                    {p.recoleccion === true ? "recolección disponible" : p.recoleccion === false ? "solo drop-off" : "sin dato"}
                                  </span>
                                  {p.aviso ? <span className="text-xs texto-2">{p.aviso}</span> : null}
                                </li>
                              ))}
                            </ul>
                            <div className="mt-3 text-xs texto-2">
                              Al 3PL se mandarían: {simulacion.salidasAl3pl.map((x: any) => `${x.sku} ×${x.pares}`).join(", ") || "nada"}
                              {" · "}endpoint: {simulacion.endpoint3pl ?? "sin configurar"}
                            </div>
                          </details>
                        ) : null}
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <button onClick={volverDeRevision} disabled={ocupado} className="boton boton-fantasma boton-chico">
                            Cerrar
                          </button>
                          {rev.entran === 0 ? <span className="text-xs texto-2">Con este modo no entra ningún pedido.</span> : null}
                        </div>
                      </>
                    );
                  })()
                : (
                  <>
                    <Aviso tono="critico">No se pudo simular el corte: {errorRevision}</Aviso>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button onClick={simular} disabled={ocupado || simulando} className="boton boton-borde boton-chico">
                        <RefreshCw size={14} className={simulando ? "animate-spin" : undefined} />
                        {simulando ? "Simulando…" : "Simular otra vez"}
                      </button>
                      <button onClick={volverDeRevision} disabled={ocupado} className="boton boton-fantasma boton-chico">
                        Cerrar
                      </button>
                    </div>
                  </>
                )}
            </div>
          ) : null}
          {plazos ? (
            <div className="hairline border-t p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Clock size={14} className="texto-2" />
                <span className="font-semibold">Plazo de TikTok para confirmar</span>
                {pendientes ? <PildorasDePlazos plazos={plazos} /> : <span className="texto-tenue">sin pedidos pendientes de este despacho</span>}
              </div>
              {plazosRetenidos ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-2 pl-5 text-xs">
                  <span className="texto-2 font-semibold">Retenidos (preventa):</span>
                  <PildorasDePlazos plazos={plazosRetenidos} primero />
                </div>
              ) : null}
            </div>
          ) : null}
          {puedeRetener || retenidos?.modelos.length ? (
            <div className="hairline border-t p-3">
              <div className="flex flex-wrap items-center gap-2">
                <PauseCircle size={14} className="texto-2" />
                <span className="text-xs font-semibold">Retenidos (preventa)</span>
                {retenidos?.modelos.length ? (
                  <span className="text-xs texto-2">
                    {retenidos.pedidos} pedidos ({retenidos.pares} pares) fuera de todos los cortes
                  </span>
                ) : (
                  <span className="text-xs texto-tenue">Ningún modelo retenido: todo entra a los cortes.</span>
                )}
              </div>
              {retenidos?.modelos.length ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {retenidos.porModelo.map((m) => (
                    <span
                      key={m.modelo}
                      className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs"
                      style={{ borderColor: "var(--acento)", background: "var(--acento-suave)", color: "var(--acento)", fontWeight: 600 }}
                      title={`${m.pedidos} pedidos traen ${m.modelo} (${m.pares} pares del modelo); no entran a ningún corte`}
                    >
                      <FotoModelo modelo={m.modelo} tamano={20} />
                      {m.modelo} · {m.pedidos} pedidos
                      {puedeRetener ? (
                        <button
                          type="button"
                          onClick={() => liberarModelo(m.modelo)}
                          disabled={guardandoRetenidos || ocupado || simulando}
                          className="font-normal underline disabled:opacity-60"
                          title={`Liberar ${m.modelo}: vuelve a entrar a los cortes`}
                        >
                          liberar
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : null}
              {puedeRetener ? (
                <form
                  className="mt-2 flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void retenerModelo();
                  }}
                >
                  <input
                    value={retenerTexto}
                    onChange={(e) => setRetenerTexto(e.target.value)}
                    placeholder="Modelo a retener (GT148)"
                    className="w-48 rounded-lg border px-2 py-1 text-xs"
                    style={{ borderColor: "var(--grid)", color: "var(--ink-1)" }}
                    disabled={guardandoRetenidos}
                  />
                  <button type="submit" disabled={guardandoRetenidos || !retenerTexto.trim()} className="boton boton-fantasma boton-chico">
                    Retener
                  </button>
                  <span className="text-xs texto-tenue">Un pedido con algún par del modelo retenido no entra a ningún corte hasta que lo liberes.</span>
                </form>
              ) : null}
              {errorRetenidos ? <p className="mt-1 text-xs" style={{ color: "var(--peligro, #b91c1c)" }}>{errorRetenidos}</p> : null}
            </div>
          ) : null}
          {porModelo.modelos.length ? (
            <div className="hairline border-t p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold">
                  Solo estos modelos
                  {soloModelos.length ? (
                    <span className="ml-2 font-normal texto-2">
                      {etiquetaDeModelos(soloModelos, colorActivo)} · {pendientesFiltrados} pedidos
                    </span>
                  ) : null}
                </span>
                {soloModelos.length ? (
                  <button onClick={() => cambiarModelos(() => [])} disabled={ocupado || simulando} className="boton boton-fantasma boton-chico">
                    Quitar filtro
                  </button>
                ) : null}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {porModelo.modelos.map((m) => {
                  const marcado = soloModelos.includes(m.modelo);
                  return (
                    <button
                      key={m.modelo}
                      type="button"
                      disabled={ocupado || simulando}
                      onClick={() =>
                        cambiarModelos((s) => (s.includes(m.modelo) ? s.filter((x) => x !== m.modelo) : [...s, m.modelo]))
                      }
                      className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs disabled:opacity-60"
                      style={{
                        borderColor: marcado ? "var(--acento)" : "var(--grid)",
                        background: marcado ? "var(--acento-suave)" : "transparent",
                        color: marcado ? "var(--acento)" : "var(--ink-1)",
                        fontWeight: marcado ? 600 : 400,
                      }}
                      aria-pressed={marcado}
                      title={`${m.pedidos} pedidos de solo ${m.modelo} (${m.pares} pares)`}
                    >
                      <FotoModelo modelo={m.modelo} tamano={20} />
                      {m.modelo} · {m.pedidos}
                    </button>
                  );
                })}
                {porModelo.revueltos.pedidos ? (
                  <span className="texto-2 rounded-full border px-3 py-1 text-xs" style={{ borderColor: "var(--grid)" }} title="Paquetes con más de un modelo: siempre van con el corte general">
                    revueltos · {porModelo.revueltos.pedidos}
                  </span>
                ) : null}
              </div>
              {soloModelos.length === 1 && (coloresDelModelo.length || revueltosDelModelo) ? (
                <div className="mt-3">
                  <span className="text-xs font-semibold">
                    Por color de {soloModelos[0]}
                    <span className="ml-2 font-normal texto-2">
                      {colorActivo ? "un corte solo de ese color" : "elige un color para cortarlo aparte, o deja todo el modelo junto"}
                    </span>
                  </span>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {coloresDelModelo.map((c) => {
                      const marcado = colorActivo === c.color;
                      return (
                        <button
                          key={c.color}
                          type="button"
                          disabled={ocupado || simulando}
                          onClick={() => cambiarColor(c.color)}
                          className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs disabled:opacity-60"
                          style={{
                            borderColor: marcado ? "var(--acento)" : "var(--grid)",
                            background: marcado ? "var(--acento-suave)" : "transparent",
                            color: marcado ? "var(--acento)" : "var(--ink-1)",
                            fontWeight: marcado ? 600 : 400,
                          }}
                          aria-pressed={marcado}
                          title={`${c.pedidos} pedidos de un solo SKU de ${c.modelo} ${c.color} (${c.pares} pares; dos pares del mismo SKU también entran)`}
                        >
                          <FotoModelo modelo={c.modelo} color={c.color} tamano={20} />
                          {c.color} · {c.pedidos}
                        </button>
                      );
                    })}
                    {revueltosDelModelo ? (
                      <button
                        type="button"
                        disabled={ocupado || simulando}
                        onClick={() => cambiarColor(COLOR_REVUELTOS)}
                        className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs disabled:opacity-60"
                        style={{
                          borderColor: colorActivo === COLOR_REVUELTOS ? "var(--acento)" : "var(--grid)",
                          background: colorActivo === COLOR_REVUELTOS ? "var(--acento-suave)" : "transparent",
                          color: colorActivo === COLOR_REVUELTOS ? "var(--acento)" : "var(--ink-1)",
                          fontWeight: colorActivo === COLOR_REVUELTOS ? 600 : 400,
                        }}
                        aria-pressed={colorActivo === COLOR_REVUELTOS}
                        title={`${revueltosDelModelo.pedidos} pedidos de ${soloModelos[0]} con dos o más SKU distintos (otra talla u otro color; ${revueltosDelModelo.pares} pares)`}
                      >
                        revueltos (varios SKU) · {revueltosDelModelo.pedidos}
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {ronda ? <p className="mt-3 text-xs font-semibold texto-2" role="status">{ronda}</p> : null}
        {cierres.length ? (
          <div className="mt-3 flex flex-col gap-1" role="status">
            {cierres.map((c) => (
              <p key={c.corteId} className="text-sm font-semibold">
                Corte #{c.numero} listo · {c.pedidos} {c.pedidos === 1 ? "pedido" : "pedidos"} ·{" "}
                {etiquetas[c.corteId]?.completo ? "etiquetas listas" : "etiquetas armándose"}
              </p>
            ))}
          </div>
        ) : null}
        {aviso ? <Aviso tono="bien" className="mt-3">{aviso}</Aviso> : null}
        {error ? <Aviso tono="critico" className="mt-3">{error}</Aviso> : null}
      </Seccion>

      <Seccion titulo="Cortes" sinRelleno>
        <ul className="divide-y" style={{ borderColor: "var(--grid)" }}>
          {visibles.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hairline">
              <div>
                <div className="text-sm font-semibold">
                  Corte #{c.numero}
                  {etiquetaDeCorte(c.modelos, c.muestras, c.color, c.venceHoy) ? (
                    <span className="chip ml-2" style={{ background: "var(--acento-suave)", color: "var(--acento)" }}>
                      {etiquetaDeCorte(c.modelos, c.muestras, c.color, c.venceHoy)}
                    </span>
                  ) : null}
                  <span className="ml-2 text-xs font-normal texto-2">
                    {cuando(c.creadoEn)} · {c.pedidos} pedidos · {c.pares} pares ·{" "}
                    {c.handover === "DROP_OFF" ? "a la paquetería" : "pasa el repartidor"}
                  </span>
                  <span
                    className="chip ml-2"
                    style={{
                      background: listosDe(c) != null && (listosDe(c) as number) >= vivosDe(c) && vivosDe(c) > 0 ? "var(--bien-suave)" : "var(--grid)",
                      color: listosDe(c) != null && (listosDe(c) as number) >= vivosDe(c) && vivosDe(c) > 0 ? "var(--exito-texto)" : "var(--ink-2)",
                    }}
                  >
                    {listosDe(c) ?? "—"} / {vivosDe(c)} preparados
                    {c.enviados ? ` · ${c.enviados} ${c.enviados === 1 ? "ya enviado sin escanear" : "ya enviados sin escanear"}` : ""}
                    {c.cancelados ? ` · ${c.cancelados} ${c.cancelados === 1 ? "cancelado" : "cancelados"}` : ""}
                  </span>
                  {(() => {
                    const listos = listosDe(c);
                    const completo = listos != null && listos >= vivosDe(c);
                    const tiempo = textoTiempoPreparacion(c.primeraPrep, c.ultimaPrep, completo);
                    return tiempo ? <span className="ml-2 text-xs font-normal texto-2">{tiempo}</span> : null;
                  })()}
                  {(() => {
                    // Fecha máxima de envío (plazo de recolección de TikTok), por
                    // fecha si el corte trae varias (dueño, 11-dic-2026).
                    if (!hoyMx || !c.plazosEnvio?.length) return null;
                    const partes = partesDePlazoEnvio(c.plazosEnvio, hoyMx);
                    if (!partes.length) return null;
                    return (
                      <span className="ml-2 inline-flex flex-wrap items-center gap-1 text-xs font-normal" title="Hasta cuándo tiene que recolectar la paquetería según TikTok (fecha de México)">
                        <Clock size={12} aria-hidden style={{ color: "var(--ink-muted)" }} />
                        {partes.map((p, i) => (
                          <span
                            key={p.texto}
                            className="font-semibold"
                            style={{ color: p.vencido ? "var(--estado-critico)" : p.hoy ? "var(--critico-texto)" : "var(--ink-2)" }}
                          >
                            {i > 0 ? "· " : ""}
                            {p.texto}
                          </span>
                        ))}
                      </span>
                    );
                  })()}
                </div>
                {armandoEtiquetas[c.id] ? (
                  <p className="mt-1 text-xs font-semibold" style={{ color: armandoEtiquetas[c.id].startsWith("No se pudieron") ? "var(--estado-critico)" : "var(--ink-2)" }}>
                    {armandoEtiquetas[c.id]}
                  </p>
                ) : etiquetas[c.id] ? (
                  <p className="mt-1 text-xs" style={{ color: etiquetas[c.id].completo ? "var(--exito-texto)" : "var(--ink-2)" }}>
                    {etiquetas[c.id].completo
                      ? "Etiquetas listas para imprimir."
                      : `Armando las etiquetas por atrás: ${etiquetas[c.id].listos} de ${etiquetas[c.id].tomos} ${etiquetas[c.id].tomos === 1 ? "tomo" : "tomos"} guardados${
                          etiquetas[c.id].guiasSinBajar ? ` · ${etiquetas[c.id].guiasSinBajar} guías que TikTok aún no da (se reintentan)` : ""
                        }${etiquetas[c.id].ocupado ? " · el servidor las está armando" : ""}…`}
                    {etiquetas[c.id].completo ? (
                      <button
                        type="button"
                        onClick={() => rearmarEtiquetas(c)}
                        title="Tira los tomos guardados y los vuelve a armar por atrás (si alguna hoja salió SIN GUÍA)"
                        className="boton boton-borde boton-chico ml-2"
                      >
                        Rearmar etiquetas
                      </button>
                    ) : null}
                  </p>
                ) : null}
                {c.errores?.filter((e) => !e.error.includes("solo drop-off")).length ? (
                  <ul className="mt-1 text-xs" style={{ color: "var(--estado-critico)" }}>
                    {agruparErrores(c.errores.filter((e) => !e.error.includes("solo drop-off"))).map((g) => (
                      <li
                        key={g.mensaje}
                        title={g.pedidos.length > 1 ? g.ejemplo : undefined}
                        // Un renglón sin pedido es una nota del corte entero (por
                        // ejemplo, que salió como recolección sin horario): no es rojo.
                        style={g.pedidos.length ? undefined : { color: "var(--ink-2)" }}
                      >
                        {g.pedidos.length > 1
                          ? `${g.pedidos.length} pedidos: ${g.mensaje}`
                          : g.pedidos.length === 1
                            ? `Pedido ${g.pedidos[0]}: ${g.ejemplo}`
                            : g.ejemplo}
                        {g.pedidos.length > 1 ? (
                          <details className="inline">
                            <summary className="enlace ml-1 inline cursor-pointer">
                              ver cuáles
                            </summary>
                            <span className="cifra ml-1 texto-2">{g.pedidos.join(", ")}</span>
                          </details>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <Link
                  href={`/tiktok/despacho/${c.id}/preparar`}
                  className="boton boton-secundario boton-chico"
                >
                  <ScanLine size={14} /> Preparar pedidos
                </Link>
                {vivosDe(c) > 0 && listosDe(c) != null && (listosDe(c) as number) < vivosDe(c) ? (
                  <button
                    type="button"
                    disabled={pidiendoFaltantes === c.id}
                    onClick={() => verFaltantes(c.id)}
                    title="Los pedidos de este corte que todavía no se preparan, con sus productos"
                    className="boton boton-borde boton-chico"
                    style={{ borderColor: "var(--estado-alerta)" }}
                  >
                    <PackageX size={14} />
                    {pidiendoFaltantes === c.id
                      ? "Buscando…"
                      : faltantes[c.id]
                        ? "Ocultar faltantes"
                        : `Faltantes (${vivosDe(c) - (listosDe(c) ?? 0)})`}
                  </button>
                ) : null}
                {vivosDe(c) > 0 && listosDe(c) != null && (listosDe(c) as number) < vivosDe(c) ? (
                  <button
                    type="button"
                    disabled={preparandoTodo === c.id}
                    onClick={async () => {
                      const faltan = vivosDe(c) - (listosDe(c) ?? 0);
                      const pin = window.prompt(
                        `Dar por preparado TODO el corte #${c.numero} sin escanear (faltan ${faltan}). Clave de supervisor:`,
                      );
                      if (pin == null) return;
                      setPreparandoTodo(c.id);
                      try {
                        const r = await fetch(`/api/tiktok/cortes/${c.id}/preparar-todo`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ pin }),
                        });
                        const j = await r.json();
                        if (!r.ok) throw new Error(j.error ?? "No se pudo.");
                        router.refresh();
                      } catch (e) {
                        alert((e as Error).message);
                      } finally {
                        setPreparandoTodo(null);
                      }
                    }}
                    title="Da por preparados todos los paquetes pendientes del corte, con constancia SUPERVISOR"
                    className="boton boton-borde boton-chico"
                  >
                    <ShieldCheck size={14} /> {preparandoTodo === c.id ? "Preparando…" : "Todo con clave"}
                  </button>
                ) : null}
                <a
                  href={`/api/tiktok/cortes/${c.id}/surtido`}
                  target="_blank"
                  rel="noreferrer"
                  className="boton boton-borde boton-chico"
                >
                  Lista de surtido
                </a>
                <button
                  onClick={() => imprimirEtiquetas(c)}
                  disabled={Boolean(armandoEtiquetas[c.id]) && !armandoEtiquetas[c.id].startsWith("No se pudieron")}
                  className="boton boton-secundario boton-chico"
                  title={
                    tomosDeCorte(c.pedidos) > 1
                      ? `El servidor arma ${tomosDeCorte(c.pedidos)} tomos de 200 guías y aquí se juntan en un solo PDF`
                      : "Las guías del corte en orden, con #n y el código del pedido"
                  }
                >
                  <Printer size={14} />{" "}
                  {armandoEtiquetas[c.id] && !armandoEtiquetas[c.id].startsWith("No se pudieron")
                    ? "Armando…"
                    : etiquetas[c.id] && !etiquetas[c.id].completo
                      ? "Etiquetas PDF (armándose…)"
                      : "Etiquetas PDF"}
                </button>
                <a
                  href={`/api/tiktok/cortes/${c.id}/salidas`}
                  className="boton boton-borde boton-chico"
                  title="Las salidas del corte para el 3PL (CSV)"
                >
                  Salidas 3PL
                </a>
                <a
                  href={`/api/tiktok/cortes/${c.id}/lista`}
                  target="_blank"
                  rel="noreferrer"
                  className="boton boton-borde boton-chico"
                >
                  <FileText size={14} /> Lista de empaque
                </a>
              </div>
              {faltantes[c.id] ? (
                <div className="w-full rounded-lg border p-3 text-sm" style={{ borderColor: "var(--grid)" }}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      Faltan {faltantes[c.id].faltantes.length} de {faltantes[c.id].total} paquetes ·{" "}
                      {faltantes[c.id].pares.reduce((a: number, x: any) => a + x.pares, 0)} pares
                      {faltantes[c.id].enviados
                        ? ` · ${faltantes[c.id].enviados} ${faltantes[c.id].enviados === 1 ? "ya enviado sin escanear" : "ya enviados sin escanear"}`
                        : ""}
                      {faltantes[c.id].cancelados
                        ? ` · ${faltantes[c.id].cancelados} ${faltantes[c.id].cancelados === 1 ? "cancelado después del corte" : "cancelados después del corte"}`
                        : ""}
                    </span>
                    <a
                      href={`/api/tiktok/cortes/${c.id}/faltantes?formato=pdf`}
                      target="_blank"
                      rel="noreferrer"
                      className="enlace flex items-center gap-1.5 text-xs"
                    >
                      <Printer size={12} /> Imprimir la hoja
                    </a>
                  </div>
                  {faltantes[c.id].pares.length ? (
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs texto-2">
                      Por surtir: <ParesConFoto pares={faltantes[c.id].pares} />
                    </div>
                  ) : null}
                  <ul className="mt-2 flex flex-col gap-1">
                    {faltantes[c.id].faltantes.map((f: any) => (
                      <li key={`${f.orderId}-${f.packageId}`} className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold">#{f.numero}</span>
                        <span className="cifra text-xs texto-2">
                          {f.orderId}
                        </span>
                        <ParesConFoto pares={f.pares} />
                        {f.revuelto ? (
                          <span className="chip texto-2" style={{ background: "var(--grid)" }}>
                            revuelto
                          </span>
                        ) : null}
                      </li>
                    ))}
                    {!faltantes[c.id].faltantes.length ? (
                      <li className="text-xs texto-2">
                        Nada pendiente: el corte se preparó completo.
                      </li>
                    ) : null}
                  </ul>
                  {faltantes[c.id].rechazados?.length ? (
                    <div className="mt-2 text-xs" style={{ color: "var(--estado-critico)" }}>
                      Además, TikTok no aceptó estos pedidos al hacer el corte (nunca tuvieron guía):{" "}
                      {faltantes[c.id].rechazados.map((r: any) => r.orderId).join(", ")}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
          {!cortes.length ? (
            <li className="px-4 py-6 text-center text-sm texto-2">
              Todavía no hay cortes.
            </li>
          ) : !visibles.length ? (
            <li className="px-4 py-6 text-center text-sm texto-2">
              Sin cortes en los últimos dos días.
            </li>
          ) : null}
        </ul>
        {anteriores > 0 && !verAnteriores ? (
          <div className="hairline border-t px-4 py-3">
            <button type="button" onClick={() => setVerAnteriores(true)} className="boton boton-borde boton-chico">
              Ver cortes anteriores ({anteriores})
            </button>
          </div>
        ) : null}
      </Seccion>
    </div>
  );
}
