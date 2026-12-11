/**
 * El orden del despacho: PRIMERO lo de un solo modelo, luego lo revuelto, y
 * dentro de cada bloque por modelo, luego color, luego talla.
 *
 * El bloque de UN MODELO es todo lo que se empaca sin pensar: un paquete de
 * una pieza, o de varias del mismo modelo (dos GT114 en el mismo envío
 * siguen siendo un modelo). Lo REVUELTO —dos modelos distintos en la misma
 * caja— se deja para el final, junto, porque es lo que hay que armar con
 * cuidado (decisión del dueño, 14-sep-2026: así se prepara más rápido).
 *
 * Dentro de cada bloque es el orden en que se camina la bodega: todos los
 * GT135 juntos, dentro de ellos por color, y dentro del color de la talla
 * chica a la grande. La lista de empaque y el PDF de etiquetas van en ESTE
 * orden y con LOS MISMOS números, para que la etiqueta #12 sea el renglón
 * #12 sin buscar.
 *
 * Y por eso mismo el orden NO se le cambia a un corte ya hecho: sus hojas
 * están impresas y a medio preparar, y renumerarlas dejaría el papel de la
 * mesa sin cuadrar. Cada corte guarda con qué orden nació
 * (`tiktok_cortes.orden_paquetes`) y se vuelve a armar siempre con ese; los
 * de antes del 14-sep-2026 se quedan con el suyo ("bodega").
 */
import { efectoDeEstado } from "./kardex";
import { codigosDeProducto } from "./codigos";


export interface ParDespacho {
  /** SKU del ERP (MODELO-COLOR-TALLA); si no se amarró, el de TikTok */
  sku: string;
  pares: number;
  /** el código de barras que trae la caja del zapato (FNSKU de Amazon); null si no se conoce */
  fnsku?: string | null;
  /**
   * Otros códigos que también son de ESTE producto y por lo tanto también
   * lo dan por bueno en la estación: el código Full de MELI de la cuenta de
   * calzado y el de la de fundas. La caja puede traer pegada cualquiera de
   * las tres etiquetas.
   */
  codigos?: string[] | null;
}

/**
 * Identificador del paquete dentro del corte (`TT7-12`). La lista y la
 * etiqueta llevan como código de barras el FNSKU del producto —decisión del
 * dueño: hoja, guía y caja con el mismo código—; este se usa solo cuando el
 * producto no tiene FNSKU, y la estación lo acepta siempre.
 */
export function codigoDeHoja(corte: number, numero: number): string {
  return `TT${corte}-${numero}`;
}

export function parsearCodigoDeHoja(codigo: string): { corte: number; numero: number } | null {
  const m = /^TT(\d+)-(\d+)$/i.exec(String(codigo ?? "").trim());
  if (!m) return null;
  return { corte: Number(m[1]), numero: Number(m[2]) };
}

/**
 * Con qué orden se numeró el corte: "bodega" es el de siempre (modelo →
 * color → talla), "un-modelo" el siguiente (primero lo de un solo modelo, al
 * final lo revuelto), "un-color" el del 5-oct-2026 (dentro del modelo,
 * primero los de un color) y "lotes-juntos" el del 7-dic-2026: dentro de
 * cada modelo van primero TODOS los paquetes de un par (por color y talla,
 * lote tras lote) y hasta el final los de dos o más pares (dueño, al ver los
 * cortes #187 y #188: «¿por qué algunos no entran con su lote, si sí podrían
 * ir adentro?», «el chiste es que me des primero todos los de lote sin
 * partir y los que están a la mitad los pongas al final»: un paquete de 2
 * pares en medio partía el lote de GT148-BLK-24 en seis y dejaba sueltos los
 * de 1 par que quedaban entre dos de ellos). Lo guarda el corte al nacer.
 */
export type OrdenPaquetes = "bodega" | "un-modelo" | "un-color" | "lotes-juntos";

/** El orden con el que nacen los cortes nuevos. */
export const ORDEN_ACTUAL: OrdenPaquetes = "lotes-juntos";

/** Lee el orden guardado en el corte; lo que no se reconoce es el de bodega. */
export function ordenDeCorte(valor: unknown): OrdenPaquetes {
  return valor === "lotes-juntos" || valor === "un-color" || valor === "un-modelo" ? valor : "bodega";
}

/** Pares totales de un paquete (para que los de un par vayan antes que los de dos o más). */
function paresDePaquete(p: { pares: ParDespacho[] }): number {
  return p.pares.reduce((a, x) => a + x.pares, 0);
}

/**
 * TikTok 21011027 «Arrange shipment failed, If multiple retry have failed,
 * please contact the platform for assistance»: la petición de envío de un
 * paquete que TikTok acaba de REARMAR. El 6-oct-2026 (corte #54) la defensa
 * canceló el renglón GT148-CREAM de 8 pedidos grandes (TikTok aceptó la
 * cancelación parcial), TikTok partió el paquete y le dio un id nuevo, y el
 * `/ship` inmediato a ese paquete contestó esto en los 8; seis quedaron
 * AWAITING_COLLECTION de todos modos y dos pendientes. Se reintenta UNA vez
 * tras unos segundos, releyendo los paquetes del pedido.
 */
export function esFalloDeArmado(err: unknown): boolean {
  const m = err instanceof Error ? err.message : String(err ?? "");
  return /21011027|Arrange shipment failed/i.test(m);
}

export interface PaqueteDespacho {
  orderId: string;
  packageId: string;
  destinatario: string | null;
  /** la paquetería que TikTok le asignó (J&T MX, Cainiao MX L2L…); null si aún no se sabe */
  paqueteria?: string | null;
  pares: ParDespacho[];
  /**
   * true si el pedido se canceló DESPUÉS del corte (en TikTok o desde el
   * ERP): conserva su número en la hoja, pero ya no falta por preparar. El
   * 18-sep-2026 el 586038646418343934 del corte #20, cancelado el 15,
   * seguía saliendo como faltante.
   */
  cancelado?: boolean;
  /**
   * true si TikTok ya lo tiene EN CAMINO o ENTREGADO (el repartidor lo
   * recogió) aunque nadie lo haya escaneado en la estación: salió, ya no
   * falta. Con solo la guía creada (AWAITING_COLLECTION) NO: eso lo hace el
   * propio corte y no prueba que se empacó.
   */
  enviado?: boolean;
}

/** Estados en los que el paquete ya se fue con el repartidor. */
const ESTADOS_YA_ENVIADO = new Set(["IN_TRANSIT", "DELIVERED", "COMPLETED"]);

export function yaSeEnvio(estado: string | null | undefined): boolean {
  return ESTADOS_YA_ENVIADO.has(String(estado ?? "").trim().toUpperCase());
}

/** Cancelado o devuelto: el pedido ya no existe para el despacho (misma lista que el kardex). */
export function seCancelo(estado: string | null | undefined): boolean {
  return efectoDeEstado(estado) === "reversa";
}

/**
 * Qué pedidos dejaron de faltar entre una lectura de TikTok y la siguiente:
 * los que antes seguían pendientes y ahora ya se fueron con el repartidor
 * (`enviados`) o se cancelaron (`cancelados`). Es lo que el botón
 * «Actualizar» de Despacho le contesta a quien lo aprieta; sin esto solo
 * diría «se releyeron 40» y nadie sabría si sirvió de algo.
 */
export function cambiosDeRelectura(
  antes: { orderId: string; estado: string | null | undefined }[],
  despues: Map<string, string | null | undefined>,
): { enviados: string[]; cancelados: string[] } {
  const enviados: string[] = [];
  const cancelados: string[] = [];
  for (const a of antes) {
    if (yaSeEnvio(a.estado) || seCancelo(a.estado)) continue;
    const ahora = despues.get(a.orderId);
    if (ahora === undefined) continue;
    if (seCancelo(ahora)) cancelados.push(a.orderId);
    else if (yaSeEnvio(ahora)) enviados.push(a.orderId);
  }
  return { enviados, cancelados };
}

/**
 * Paqueterías cuya guía deja ESPACIO EN BLANCO abajo, donde cabe nuestro
 * "#n · SKU" con el código del pedido sin encimarse con nada. Verificado
 * con J&T MX (la de siempre). Cualquier otra —Cainiao llena la hoja hasta
 * abajo con el teléfono y el correo de contacto— o una que aún no se sabe
 * recibe una FRANJA extra abajo (`necesitaFranja`): encimarse cuesta un
 * escaneo, la franja solo cuesta un poco de tamaño.
 */
const PAQUETERIAS_CON_ESPACIO = [/j\s*&\s*t/i, /\bjt\b/i];

export function necesitaFranja(paqueteria: string | null | undefined): boolean {
  const nombre = String(paqueteria ?? "").trim();
  if (!nombre) return true;
  return !PAQUETERIAS_CON_ESPACIO.some((re) => re.test(nombre));
}

/**
 * La HOJA de cada etiqueta: 4 × 6 pulgadas en puntos (288 × 432), el tamaño
 * de la térmica (dueño, 11-dic-2026: «revisa que las etiquetas sí salen en
 * formato PDF 4 × 6 pulgadas»). TikTok solo entrega la guía en A6
 * (105 × 148 mm = 297.6 × 419.5 pt): se encaja en esta hoja.
 */
export const ETIQUETA_4X6: readonly [number, number] = [288, 432];

/**
 * Dónde cae la guía dentro de la hoja de 4 × 6: a escala uniforme para que
 * quepa en el ancho y en el alto que deja la `franja` de abajo (la del
 * estampado en las guías que llenan la hoja), centrada a lo ancho y pegada
 * ARRIBA. Lo que sobra abajo queda libre para el estampado.
 */
export function encajarEnEtiqueta(ancho: number, alto: number, franja = 0, hoja: readonly [number, number] = ETIQUETA_4X6): { x: number; y: number; ancho: number; alto: number; escala: number } {
  const libre = Math.max(1, hoja[1] - Math.max(0, franja));
  const escala = ancho > 0 && alto > 0 ? Math.min(hoja[0] / ancho, libre / alto) : 1;
  const w = ancho * escala;
  const h = alto * escala;
  return { x: (hoja[0] - w) / 2, y: hoja[1] - h, ancho: w, alto: h, escala };
}

export interface PaqueteNumerado extends PaqueteDespacho {
  /** el número que se imprime en la etiqueta y en la lista */
  numero: number;
  modelo: string;
  color: string;
  talla: string;
  /** true si el paquete lleva DOS modelos distintos o más */
  revuelto: boolean;
  /** true si el paquete es de un solo modelo pero lleva DOS colores o más (va al final de su modelo con el orden "un-color") */
  variosColores: boolean;
}

/**
 * La identidad del paquete: el pedido y su paquete de TikTok. Es lo que
 * guarda la constancia de preparado (`tiktok_preparaciones`), y por eso lo
 * que se compara: el "#n" es solo el lugar que le tocó en la hoja de HOY y
 * cambia si cambia el orden.
 */
export function clavePaquete(p: { orderId: string; packageId?: string | null }): string {
  return `${p.orderId}|${p.packageId ?? ""}`;
}

/** Los modelos distintos que lleva el paquete. */
export function modelosDePaquete(p: { pares: ParDespacho[] }): string[] {
  const modelos = new Set<string>();
  for (const x of p.pares) modelos.add(partirSku(x.sku).modelo);
  return [...modelos];
}

/**
 * ¿El paquete es de UN SOLO modelo? Una pieza sola, dos pares del mismo
 * zapato o dos tallas del mismo modelo cuentan como uno; dos modelos
 * distintos, no.
 */
export function esDeUnModelo(p: { pares: ParDespacho[] }): boolean {
  return modelosDePaquete(p).length <= 1;
}

/** Los modelo + color distintos que lleva el paquete. */
export function coloresDePaquete(p: { pares: ParDespacho[] }): string[] {
  const colores = new Set<string>();
  for (const x of p.pares) {
    const { modelo, color } = partirSku(x.sku);
    colores.add(`${modelo}|${color}`);
  }
  return [...colores];
}

/**
 * ¿El paquete es de UN SOLO color (y por tanto de un solo modelo)? Dos
 * tallas del mismo color cuentan como uno; dos colores del mismo modelo, no.
 */
export function esDeUnColor(p: { pares: ParDespacho[] }): boolean {
  return coloresDePaquete(p).length <= 1;
}

/** MODELO-COLOR-TALLA → sus tres pedazos; lo que no cuadre se va al final. */
export function partirSku(sku: string): { modelo: string; color: string; talla: string } {
  const partes = String(sku ?? "").trim().split("-").filter(Boolean);
  // Sufijo de país al final (GT135-DK BROWN-26-MX): fuera.
  if (partes.length >= 4 && /^(MX|MLM|US)$/i.test(partes[partes.length - 1])) partes.pop();
  if (partes.length < 3) {
    return { modelo: partes[0] ?? "", color: partes.slice(1).join("-"), talla: "" };
  }
  return {
    modelo: partes[0],
    color: partes.slice(1, -1).join("-"),
    talla: partes[partes.length - 1],
  };
}

function tallaNumerica(t: string): number {
  const n = Number(String(t).replace(",", "."));
  return Number.isFinite(n) ? n : 999;
}

/** Orden de bodega: modelo, color, talla numérica. */
export function compararSku(a: string, b: string): number {
  const x = partirSku(a);
  const y = partirSku(b);
  return (
    x.modelo.localeCompare(y.modelo, "es") ||
    x.color.localeCompare(y.color, "es") ||
    tallaNumerica(x.talla) - tallaNumerica(y.talla) ||
    a.localeCompare(b, "es")
  );
}

/**
 * Ordena y numera los paquetes. Con el orden "un-modelo": PRIMERO los de un
 * solo modelo y luego los revueltos, y dentro de cada bloque por su PRIMER
 * par (ya ordenado); un paquete con dos tallas cae donde cae la menor. Con
 * "un-color" (los cortes desde el 5-oct-2026; pedido del dueño: «primero
 * todo el color completo y al final los que son revueltos de un color u
 * otro») además, DENTRO de cada modelo, van primero los paquetes de un solo
 * color (por color y talla) y al final los que mezclan colores del mismo
 * modelo; los revueltos de varios modelos siguen al final de todo. Con
 * "lotes-juntos" (desde el 7-dic-2026) además, dentro de cada modelo, van
 * primero TODOS los paquetes de un par (por color y talla: los lotes, uno
 * tras otro) y hasta el final los de dos o más pares, para que ningún lote
 * se parta. Con "bodega" (el de los cortes de antes) va todo en un solo
 * bloque, para que sus números sigan siendo los que ya se imprimieron.
 */
export function numerarPaquetes(
  paquetes: PaqueteDespacho[],
  orden: OrdenPaquetes = "bodega",
): PaqueteNumerado[] {
  const conOrden = paquetes.map((p) => ({
    ...p,
    pares: [...p.pares].sort((a, b) => compararSku(a.sku, b.sku)),
  }));
  const bloque = (p: PaqueteDespacho) => (orden !== "bodega" && !esDeUnModelo(p) ? 1 : 0);
  const primerSku = (p: PaqueteDespacho) => p.pares[0]?.sku ?? "";
  // Con "lotes-juntos": los de UN par antes que todos los de más pares (dentro del modelo y de su bloque de un color).
  const porPares = orden === "lotes-juntos" ? (a: PaqueteDespacho, b: PaqueteDespacho) => Number(paresDePaquete(a) > 1) - Number(paresDePaquete(b) > 1) : () => 0;
  const comparar =
    orden === "un-color" || orden === "lotes-juntos"
      ? (a: PaqueteDespacho, b: PaqueteDespacho) => {
          const ba = bloque(a);
          const bb = bloque(b);
          if (ba !== bb) return ba - bb;
          if (ba === 1) return compararSku(primerSku(a), primerSku(b)) || a.orderId.localeCompare(b.orderId);
          // Un solo modelo: por modelo, luego los de UN color antes que los
          // de varios, y dentro por color y talla del primer par.
          return (
            partirSku(primerSku(a)).modelo.localeCompare(partirSku(primerSku(b)).modelo, "es") ||
            Number(!esDeUnColor(a)) - Number(!esDeUnColor(b)) ||
            porPares(a, b) ||
            compararSku(primerSku(a), primerSku(b)) ||
            a.orderId.localeCompare(b.orderId)
          );
        }
      : (a: PaqueteDespacho, b: PaqueteDespacho) =>
          bloque(a) - bloque(b) || compararSku(primerSku(a), primerSku(b)) || a.orderId.localeCompare(b.orderId);
  conOrden.sort(comparar);
  return conOrden.map((p, i) => {
    const primero = partirSku(p.pares[0]?.sku ?? "");
    return { ...p, numero: i + 1, ...primero, revuelto: !esDeUnModelo(p), variosColores: esDeUnModelo(p) && !esDeUnColor(p) };
  });
}

/** La numeración con que se imprimió un corte: pedido|paquete → "#n". */
export type NumeracionGuardada = Record<string, number>;

export function numeracionDe(paquetes: PaqueteNumerado[]): NumeracionGuardada {
  const n: NumeracionGuardada = {};
  for (const p of paquetes) n[clavePaquete(p)] = p.numero;
  return n;
}

/**
 * Numera los paquetes RESPETANDO la numeración con que el corte ya se
 * imprimió (`tiktok_cortes.numeracion`). Sin numeración guardada, numera
 * como siempre y la devuelve en `nueva` para que se guarde: desde ahí los
 * "#n" ya no se mueven aunque un pedido se cancele, pierda un renglón o le
 * cambien el paquete.
 *
 * El 26-oct-2026 (corte #93, 620 paquetes) el pedido 586797048459724373
 * (GT135-BLK-28) se canceló en TikTok a las 14:41, cuando las guías y las
 * hojas ya estaban impresas: `cargarCorte` lo dejaba sin renglones, el
 * paquete sin SKU se iba al FRENTE del orden (sin modelo ordena antes que
 * todo) y los 180 paquetes anteriores a su lugar corrieron un número: la
 * estación decía «#186» a dos paquetes distintos y lo escaneado no cuadraba
 * con el papel (dueño: «ya imprimí las etiquetas y todo, solo corrígelo en
 * sistema»). Un paquete que no esté en lo guardado (se unió una ronda sin
 * reiniciar, o cambió de id y el pedido tiene varios) toma el siguiente
 * número libre después del último, en el orden de hoy, y se guarda.
 */
export function numerarConGuardada(
  paquetes: PaqueteDespacho[],
  orden: OrdenPaquetes,
  guardada: NumeracionGuardada | null | undefined,
): { paquetes: PaqueteNumerado[]; nueva: NumeracionGuardada | null } {
  const frescos = numerarPaquetes(paquetes, orden);
  const claves = Object.keys(guardada ?? {});
  if (!guardada || !claves.length) return { paquetes: frescos, nueva: numeracionDe(frescos) };

  // Un pedido de un solo paquete se reconoce también por el pedido a secas:
  // TikTok a veces cambia el id del paquete (o no lo había dado al imprimir).
  const porOrden = new Map<string, number[]>();
  for (const clave of claves) {
    const orderId = clave.split("|")[0];
    const l = porOrden.get(orderId) ?? [];
    l.push(guardada[clave]);
    porOrden.set(orderId, l);
  }
  const usados = new Set<number>();
  const sinNumero: PaqueteNumerado[] = [];
  const conNumero: PaqueteNumerado[] = [];
  for (const p of frescos) {
    let n: number | undefined = guardada[clavePaquete(p)];
    if (n === undefined) {
      const delPedido = porOrden.get(p.orderId);
      if (delPedido && delPedido.length === 1) n = delPedido[0];
    }
    if (n === undefined || usados.has(n)) {
      sinNumero.push(p);
      continue;
    }
    usados.add(n);
    conNumero.push({ ...p, numero: n });
  }
  let siguiente = Math.max(0, ...claves.map((c) => guardada[c]), ...usados);
  const nuevos = sinNumero.map((p) => ({ ...p, numero: ++siguiente }));
  const todos = [...conNumero, ...nuevos].sort((a, b) => a.numero - b.numero);
  return { paquetes: todos, nueva: nuevos.length ? { ...guardada, ...numeracionDe(nuevos) } : null };
}

/**
 * Los números que les tocan HOY a los paquetes que ya se prepararon. La
 * constancia se guarda por pedido + paquete, así que cambiar el orden no la
 * pierde: aquí se traduce a los "#n" de esta hoja.
 *
 * Un pedido de un solo paquete se reconoce también por el pedido a secas:
 * cuando se preparó, TikTok podía no haber dado todavía el id del paquete
 * (se guardó vacío) y hoy sí darlo, o al revés.
 */
export function numerosPreparados(paquetes: PaqueteNumerado[], claves: Iterable<string>): number[] {
  const porClave = new Map<string, PaqueteNumerado>();
  const porOrden = new Map<string, PaqueteNumerado[]>();
  for (const p of paquetes) {
    porClave.set(clavePaquete(p), p);
    const l = porOrden.get(p.orderId) ?? [];
    l.push(p);
    porOrden.set(p.orderId, l);
  }
  const numeros = new Set<number>();
  for (const clave of claves) {
    const exacto = porClave.get(clave);
    if (exacto) {
      numeros.add(exacto.numero);
      continue;
    }
    const orderId = String(clave).split("|")[0];
    const unicos = porOrden.get(orderId);
    if (unicos && unicos.length === 1) numeros.add(unicos[0].numero);
  }
  return [...numeros].sort((a, b) => a - b);
}

/** El texto que va abajo a la derecha de la etiqueta: "#12 · GT135-DK BROWN-26 ×2". */
export function textoDeEtiqueta(p: PaqueteNumerado): string {
  const skus = p.pares.map((x) => (x.pares > 1 ? `${x.sku} ×${x.pares}` : x.sku)).join(" · ");
  return `#${p.numero} · ${skus}`;
}

/**
 * El código de barras de la etiqueta: el FNSKU del producto, que es el
 * mismo que trae la caja del zapato. Si el producto no tiene FNSKU
 * conocido, va el código Full de MELI (la otra etiqueta que puede traer
 * pegada) y, si tampoco, el código de hoja, que al menos identifica el
 * paquete.
 */
export function codigoDeEtiqueta(p: PaqueteNumerado, corte: number): string {
  for (const x of p.pares) {
    const c = codigosDeProducto(x)[0];
    if (c) return c;
  }
  return codigoDeHoja(corte, p.numero);
}

export interface RenglonDeEtiqueta {
  sku: string;
  pares: number;
  /** "#7 · GT134-NAVY-24-MX ×2" */
  texto: string;
  /** FNSKU del producto o, si Amazon no lo tiene, el código de hoja */
  codigo: string;
  /** true si el código es el de hoja (el producto no tiene FNSKU) */
  esHoja: boolean;
}

/** El número de pedido de TikTok como código de barras: sus dígitos tal cual. */
export function codigoDeOrden(orderId: string): string {
  return String(orderId ?? "").replace(/\D/g, "");
}

/** ¿Este escaneo es un número de pedido de TikTok? (15 dígitos o más, puros números) */
export function parsearCodigoDeOrden(codigo: string): string | null {
  const t = String(codigo ?? "").trim();
  return /^\d{15,}$/.test(t) ? t : null;
}

/**
 * Un renglón POR SKU del paquete, cada uno con su propio código: un pedido
 * con dos productos lleva dos códigos en la guía y dos renglones en la
 * hoja. El primero lleva el "#n"; los demás lo repiten en gris en la hoja
 * y lo omiten en la guía para no repetir.
 *
 * El código de producto es SIEMPRE el FNSKU (decisión del dueño: la caja
 * lleva la etiqueta de Amazon). Si un color se llama distinto en Amazon,
 * la equivalencia por modelo (`tiktok_alias_amazon`) lo resuelve antes de
 * llegar aquí. Sin FNSKU va el código de hoja, que al menos identifica el
 * paquete.
 */
export function renglonesDeEtiqueta(p: PaqueteNumerado, corte: number): RenglonDeEtiqueta[] {
  return p.pares.map((x, i) => {
    const propio = codigosDeProducto(x)[0] ?? null;
    return {
      sku: x.sku,
      pares: x.pares,
      texto: `${i === 0 ? `#${p.numero} · ` : ""}${x.sku}${x.pares > 1 ? ` ×${x.pares}` : ""}`,
      codigo: propio ?? codigoDeHoja(corte, p.numero),
      esHoja: !propio,
    };
  });
}

export interface GrupoModelo {
  modelo: string;
  pares: number;
  paquetes: PaqueteNumerado[];
  /** true si es la sección de los paquetes con varios modelos */
  revuelto: boolean;
}

/** El título de la sección de los paquetes con varios modelos. */
export const GRUPO_REVUELTOS = "Revueltos";

/**
 * La lista de empaque: por modelo, en el mismo orden y con los mismos
 * números. Con el orden "un-modelo" los paquetes revueltos (dos modelos o
 * más) van todos juntos al final, en UNA sección: no se mezclan con la del
 * modelo de su primer par, que se empaca de corrido. Un corte viejo se
 * agrupa como siempre, para que su lista salga igual que la impresa.
 */
export function agruparPorModelo(
  numerados: PaqueteNumerado[],
  orden: OrdenPaquetes = "bodega",
): GrupoModelo[] {
  const grupos: GrupoModelo[] = [];
  const separar = orden !== "bodega";
  for (const p of numerados) {
    const ultimo = grupos[grupos.length - 1];
    const pares = p.pares.reduce((a, x) => a + x.pares, 0);
    const modelo = separar && p.revuelto ? GRUPO_REVUELTOS : p.modelo;
    const revuelto = separar && p.revuelto;
    if (ultimo && ultimo.modelo === modelo && ultimo.revuelto === revuelto) {
      ultimo.paquetes.push(p);
      ultimo.pares += pares;
    } else {
      grupos.push({ modelo, pares, paquetes: [p], revuelto });
    }
  }
  return grupos;
}

/**
 * Qué paquetes del corte faltan por preparar: los que no tienen constancia,
 * NO están cancelados y NO se fueron ya con el repartidor. Un paquete
 * cancelado conserva su número (la hoja ya se imprimió) pero no se cuenta
 * ni como faltante ni en el total; uno que ya salió sin escanearse cuenta
 * en el total y como resuelto (`enviados`), no como faltante.
 */
export function faltantesDePaquetes<T extends PaqueteNumerado>(
  paquetes: T[],
  yaNumerados: Set<number>,
): { faltantes: T[]; cancelados: number; enviados: number; total: number } {
  const cancelados = paquetes.filter((p) => p.cancelado).length;
  const enviados = paquetes.filter((p) => !p.cancelado && p.enviado && !yaNumerados.has(p.numero)).length;
  const faltantes = paquetes.filter((p) => !p.cancelado && !p.enviado && !yaNumerados.has(p.numero));
  return { faltantes, cancelados, enviados, total: paquetes.length - cancelados };
}

export interface ErrorDeCorte {
  orderId: string;
  error: string;
}

export interface GrupoDeErrores {
  /** el mensaje, con los números de pedido y de paquete quitados */
  mensaje: string;
  /** los pedidos con ese mensaje; vacío si es un aviso del corte entero */
  pedidos: string[];
  /** un ejemplo tal cual, con sus números, por si hace falta buscarlo */
  ejemplo: string;
}

/**
 * Los errores de un corte agrupados por mensaje. El 15-sep-2026 un corte
 * dejó 255 renglones rojos —203 «se acabó el tiempo» y 52 del mismo error
 * de TikTok, cada uno con su número de paquete distinto— y la pantalla se
 * volvió una pared. Lo mismo dicho una vez: «203 pedidos: se acabó el
 * tiempo». Los números largos (pedido, paquete: 18 dígitos o más) se quitan para
 * comparar; los códigos de error de TikTok (8 dígitos) se quedan.
 */
export function agruparErrores(errores: ErrorDeCorte[]): GrupoDeErrores[] {
  const grupos = new Map<string, GrupoDeErrores>();
  for (const e of errores ?? []) {
    const texto = String(e?.error ?? "").trim();
    if (!texto) continue;
    const clave = texto.replace(/\d{12,}/g, "N").replace(/\s+/g, " ");
    const g = grupos.get(clave) ?? { mensaje: clave, pedidos: [], ejemplo: texto };
    if (e.orderId) g.pedidos.push(String(e.orderId));
    grupos.set(clave, g);
  }
  return [...grupos.values()].sort((a, b) => b.pedidos.length - a.pedidos.length);
}

// ---------------------------------------------------------------------------
// Las etiquetas de un corte grande salen por TOMOS
// ---------------------------------------------------------------------------

/**
 * Cuántos paquetes caben en un PDF de etiquetas. Cada guía de TikTok pesa
 * ~105 KB: el corte #36 (22-sep-2026, 916 paquetes) era un solo PDF de
 * ~96 MB que Vercel no alcanzaba a armar ni a servir (se moría sin dejar
 * bitácora). 200 guías son ~21 MB, el tamaño de los cortes que siempre
 * salieron bien.
 */
export const PAQUETES_POR_TOMO = 200;

/**
 * En cuántos tomos sale el corte. Se decide por los PEDIDOS del corte
 * (`tiktok_cortes.pedidos`), que la pantalla ya tiene, y no por los
 * paquetes, que solo se conocen al armar; así la pantalla y el servidor
 * cuentan igual. Un pedido con dos paquetes (raro) cae en el último tomo.
 */
export function tomosDeCorte(pedidos: number): number {
  return Math.max(1, Math.ceil(Math.max(0, pedidos) / PAQUETES_POR_TOMO));
}

/**
 * Qué paquetes (índices 0-based, `hasta` exclusivo) van en el tomo `tomo`
 * (1-based) de un corte con `pedidos` pedidos y `paquetes` paquetes ya
 * numerados. El último tomo llega hasta el final, pase lo que pase.
 * Devuelve null si el tomo no existe.
 */
export function rangoDeTomo(tomo: number, pedidos: number, paquetes: number): { desde: number; hasta: number } | null {
  const total = tomosDeCorte(pedidos);
  if (!Number.isInteger(tomo) || tomo < 1 || tomo > total) return null;
  const desde = (tomo - 1) * PAQUETES_POR_TOMO;
  const hasta = tomo === total ? paquetes : Math.min(paquetes, tomo * PAQUETES_POR_TOMO);
  return { desde, hasta: Math.max(desde, hasta) };
}

/**
 * El texto de avance mientras la pantalla junta los tomos en un solo PDF
 * (decisión del dueño, 22-sep-2026: «por atrás se hagan 200 guías cada
 * vez y el PDF sí me lo presentes junto para imprimirlo más fácil»).
 */
export function avanceDeTomos(tomo: number, total: number, fase: "armando" | "bajando" | "uniendo"): string {
  if (fase === "uniendo") return `Uniendo los ${total} tomos en un solo PDF…`;
  if (fase === "bajando") {
    // Los tomos ya están armados y guardados: solo se bajan del almacén.
    return total === 1 ? "Bajando las etiquetas ya armadas…" : `Bajando las etiquetas ya armadas: ${tomo} de ${total} tomos (${PAQUETES_POR_TOMO} guías cada uno)…`;
  }
  return total === 1 ? "Armando las etiquetas…" : `Armando etiquetas: tomo ${tomo} de ${total} (${PAQUETES_POR_TOMO} guías cada uno)…`;
}

/** Un paquete de TikTok con los renglones (line items) que dice llevar; vacío = TikTok no lo dijo. */
export interface PaqueteConRenglones {
  id: string;
  lineIds: string[];
}

/**
 * De los paquetes de un pedido, los que VIAJAN: los que llevan algún renglón
 * vivo, o de los que TikTok no dice qué llevan. Cuando la defensa cancela
 * un renglón de un pedido grande, TikTok deja el pedido con DOS paquetes:
 * el del renglón cancelado (nunca se envía ni tiene guía) y el rearmado con
 * lo que sí va. Hasta el 7-oct-2026 los dos entraban al corte: el #57
 * enseñaba 882 etiquetas de 875 pedidos (7 pedidos de GT148 con CREAM
 * cancelado salían con dos números, uno «SIN GUÍA» para siempre, y los
 * tomos con esos paquetes nunca se daban por completos). Un pedido de un
 * solo paquete no se toca, y si la regla dejara el pedido sin ningún
 * paquete se quedan todos: nunca se deja un pedido sin etiqueta.
 */
export function paquetesQueViajan<T extends PaqueteConRenglones>(paquetes: T[], renglonesVivos: Iterable<string>): T[] {
  if (paquetes.length <= 1) return paquetes;
  const vivos = new Set([...renglonesVivos].map(String));
  const viajan = paquetes.filter((p) => !p.lineIds.length || p.lineIds.some((id) => vivos.has(String(id))));
  return viajan.length ? viajan : paquetes;
}

/** El avance de un corte en la lista de Despacho y de la estación. */
export interface AvanceCorte {
  /** renglones con constancia de preparado */
  preparados: number;
  /** pedidos cancelados DESPUÉS de entrar al corte (conservan su número) */
  cancelados: number;
  /** pedidos que TikTok ya tiene en camino o entregados SIN constancia: salieron sin escanearse */
  enviados: number;
}

const ESTADOS_CANCELADO_AVANCE = new Set(["CANCELLED", "CANCEL"]);

/**
 * Cuenta el avance por corte desde las constancias de preparado y los
 * pedidos cortados que ya no faltan (cancelados, en camino, entregados).
 * Es la misma cuenta que hace el RPC `tiktok_avance_cortes` (migración
 * 0120); esta queda de respaldo si el RPC no contesta. Con solo la guía
 * creada (AWAITING_COLLECTION) un pedido no cuenta: los pedidos que se le
 * pasen deben venir ya filtrados a los estados que resuelven.
 */
export function contarAvanceDeCortes(
  preparaciones: readonly { corte_id: number; order_id: string }[],
  ordenes: readonly { corte_id: number; order_id: string; estado: string }[],
): Map<number, AvanceCorte> {
  const avance = new Map<number, AvanceCorte>();
  const de = (corte: number) => {
    let a = avance.get(corte);
    if (!a) avance.set(corte, (a = { preparados: 0, cancelados: 0, enviados: 0 }));
    return a;
  };
  for (const r of preparaciones) de(r.corte_id).preparados++;
  const conConstancia = new Set(preparaciones.map((r) => `${r.corte_id}|${r.order_id}`));
  for (const r of ordenes) {
    if (ESTADOS_CANCELADO_AVANCE.has(r.estado)) de(r.corte_id).cancelados++;
    // Ya salió sin escanearse: resuelto, pero no se cuenta dos veces.
    else if (!conConstancia.has(`${r.corte_id}|${r.order_id}`)) de(r.corte_id).enviados++;
  }
  return avance;
}

/**
 * Lo que TikTok ya contestó de cada paquete (sus renglones), tal como quedó
 * guardado en `tiktok_ordenes.paquetes` (`lineIds`). Solo cuenta una
 * respuesta con renglones: un paquete sin dato se le vuelve a preguntar.
 */
export function renglonesGuardados(paquetes: readonly unknown[]): PaqueteConRenglones[] {
  const salida: PaqueteConRenglones[] = [];
  for (const p of paquetes ?? []) {
    if (!p || typeof p !== "object") continue;
    const { id, lineIds } = p as { id?: unknown; lineIds?: unknown };
    if (id == null || !Array.isArray(lineIds) || !lineIds.length) continue;
    salida.push({ id: String(id), lineIds: lineIds.map(String) });
  }
  return salida;
}

/**
 * Los paquetes guardados del pedido con los renglones que TikTok contestó
 * pegados a cada uno (`lineIds`), sin tocar lo demás que ya traían (estado).
 * Un paquete sin respuesta se queda como estaba.
 */
export function conRenglonesGuardados(
  paquetes: readonly unknown[],
  respuestas: readonly PaqueteConRenglones[],
): Record<string, unknown>[] {
  const porId = new Map(respuestas.filter((r) => r.lineIds.length).map((r) => [String(r.id), r.lineIds]));
  return (paquetes ?? [])
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
    .map((p) => {
      const lineIds = porId.get(String(p.id));
      return lineIds ? { ...p, lineIds } : { ...p };
    });
}

// ---------------------------------------------------------------------------
// Preparados HOY (arriba de Despacho; dueño, 11-dic-2026: «que salga
// paquetes preparados hoy y cuántos paquetes deberían, los que estaban
// disponibles»)
// ---------------------------------------------------------------------------

/** El inicio de HOY en México (UTC−6 fijo, como `diaMx`), en ISO. */
export function inicioDeHoyMx(ahora: Date = new Date()): string {
  const mx = new Date(ahora.getTime() - 6 * 3_600_000);
  return new Date(Date.UTC(mx.getUTCFullYear(), mx.getUTCMonth(), mx.getUTCDate()) + 6 * 3_600_000).toISOString();
}

export interface AvanceDeCorteParaHoy {
  pedidos: number;
  /** null = el avance no se pudo leer */
  preparados: number | null;
  cancelados?: number;
  enviados?: number;
}

export interface PreparadosHoy {
  /** paquetes con constancia de preparado desde el inicio de hoy (México) */
  preparados: number;
  /** lo que había para preparar: lo preparado hoy más lo que SIGUE pendiente en los cortes vivos */
  disponibles: number;
  /** lo que sigue pendiente (sin preparar, sin cancelar, sin salir) en esos cortes */
  pendientes: number;
}

/**
 * Lo que se preparó hoy contra lo que había disponible: los paquetes que
 * siguen pendientes en los cortes de la lista (pedidos − cancelados después
 * del corte − los que salieron sin escanear − ya preparados) MÁS los que ya
 * se prepararon hoy. Así «412 de 1,061» dice cuánto se avanzó de lo que
 * estaba en la mesa; mañana los que queden vuelven a estar disponibles.
 */
export function resumirPreparadosHoy(cortes: AvanceDeCorteParaHoy[], preparadosHoy: number): PreparadosHoy {
  let pendientes = 0;
  for (const c of cortes) {
    pendientes += Math.max(0, c.pedidos - (c.cancelados ?? 0) - (c.enviados ?? 0) - (c.preparados ?? 0));
  }
  return { preparados: preparadosHoy, disponibles: preparadosHoy + pendientes, pendientes };
}
