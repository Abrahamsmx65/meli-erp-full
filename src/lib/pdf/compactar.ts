/**
 * COMPACTAR un PDF armado con pdf-lib: quitar los objetos REPETIDOS.
 *
 * Cada guía de TikTok trae sus propias fuentes (y a veces el logo) dentro
 * del archivo; al incrustar 200 guías en un tomo con `embedPdf`, pdf-lib
 * copia esas fuentes 200 veces y un tomo pesa ~9 MB (45 KB por hoja, de los
 * que la guía en sí son unos pocos). Aquí se recorre el documento, se le
 * saca a cada objeto indirecto una huella ESTRUCTURAL (su contenido con las
 * referencias resueltas, al estilo Merkle) y los que tienen la misma huella
 * se dejan en UNO: las referencias de los demás se redirigen a él y los
 * repetidos se borran. Dueño, 11-dic-2026: «no me sirve que no vaya el PDF,
 * hay que encontrar cómo y también tiene que ir todo junto»: con esto el PDF
 * completo de un corte cabe adjunto en el correo.
 *
 * Lo que NUNCA se junta, aunque sea idéntico: páginas, el árbol de páginas,
 * el catálogo, anotaciones y cualquier diccionario con `/Parent`, `/Kids` o
 * `/P` (tienen identidad propia: dos hojas iguales son dos hojas). Lo que sí:
 * flujos (fuentes, imágenes, contenidos), diccionarios de fuente y recursos,
 * arreglos y números sueltos. Compartir un recurso idéntico entre páginas
 * es exactamente lo que el formato espera.
 */
import { createHash } from "node:crypto";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFObject,
  PDFRef,
  PDFStream,
  PDFRawStream,
} from "pdf-lib";

/** Tipos (`/Type`) con identidad propia: no se juntan. */
const TIPOS_CON_IDENTIDAD = new Set(["Page", "Pages", "Catalog", "Annot", "Outlines", "StructTreeRoot", "StructElem", "ObjStm", "XRef", "Metadata"]);
/** Llaves que delatan a un objeto con identidad (hijo de un árbol). */
const LLAVES_CON_IDENTIDAD = ["Parent", "Kids", "P"].map((k) => PDFName.of(k));
/** Hasta dónde se resuelven las referencias al sacar la huella. */
const PROFUNDIDAD_MAX = 12;

export interface ResultadoCompactar {
  /** objetos indirectos antes y después */
  antes: number;
  despues: number;
  /** cuántos se quitaron por repetidos */
  quitados: number;
}

function tipoDe(dict: PDFDict): string | null {
  const t = dict.get(PDFName.of("Type"));
  return t instanceof PDFName ? t.decodeText() : null;
}

/** true si el objeto se puede compartir con otro idéntico. */
function sePuedeJuntar(obj: PDFObject): boolean {
  if (obj instanceof PDFRef) return false;
  const dict = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : null;
  if (!dict) return true; // arreglos, números, cadenas, nombres
  const tipo = tipoDe(dict);
  if (tipo && TIPOS_CON_IDENTIDAD.has(tipo)) return false;
  for (const k of LLAVES_CON_IDENTIDAD) if (dict.has(k)) return false;
  return true;
}

/**
 * Quita los objetos repetidos del documento (ver arriba). Se llama justo
 * antes de `doc.save()`; después de esto no hay que seguir dibujando sobre
 * objetos que pudieron quedar compartidos. Primero se VACÍAN los
 * incrustados pendientes (`flush`): las páginas que `embedPdf` copió viven
 * fuera del contexto hasta ese momento y, si se borraran sus flujos antes,
 * se quedarían apuntando a objetos que ya no existen.
 */
export async function compactarPdf(doc: PDFDocument): Promise<ResultadoCompactar> {
  await doc.flush();
  const ctx = doc.context;
  const objetos = ctx.enumerateIndirectObjects();
  const antes = objetos.length;
  const porRef = new Map<string, PDFObject>();
  for (const [ref, obj] of objetos) porRef.set(ref.toString(), obj);

  // 1. Huella estructural de cada objeto indirecto (memoria por referencia).
  const huellas = new Map<string, string>();
  const enCurso = new Set<string>();
  const huellaDe = (obj: PDFObject, profundidad: number): string => {
    if (obj instanceof PDFRef) {
      const clave = obj.toString();
      const guardada = huellas.get(clave);
      if (guardada) return guardada;
      const destino = porRef.get(clave);
      // Ciclo, demasiado hondo o referencia rota: la referencia misma cuenta
      // como contenido (y así el objeto no se junta con nadie).
      if (!destino || enCurso.has(clave) || profundidad >= PROFUNDIDAD_MAX) return `R${clave}`;
      enCurso.add(clave);
      const h = huellaDe(destino, profundidad + 1);
      enCurso.delete(clave);
      huellas.set(clave, h);
      return h;
    }
    if (obj instanceof PDFStream) {
      const bytes = obj instanceof PDFRawStream ? obj.contents : obj.getContents();
      const cuerpo = createHash("sha1").update(bytes).digest("hex");
      return `S{${huellaDe(obj.dict, profundidad)}}${cuerpo}`;
    }
    if (obj instanceof PDFDict) {
      const partes = obj
        .entries()
        .map(([k, v]) => `${k.toString()}=${huellaDe(v, profundidad)}`)
        .sort();
      return `D{${partes.join(";")}}`;
    }
    if (obj instanceof PDFArray) {
      const partes: string[] = [];
      for (let i = 0; i < obj.size(); i++) partes.push(huellaDe(obj.get(i), profundidad));
      return `A[${partes.join(",")}]`;
    }
    return `P${obj.toString()}`;
  };
  for (const [ref, obj] of objetos) {
    if (huellas.has(ref.toString())) continue;
    enCurso.add(ref.toString());
    huellas.set(ref.toString(), huellaDe(obj, 0));
    enCurso.delete(ref.toString());
  }

  // 2. El primero de cada huella se queda; los demás apuntan a él.
  const canonico = new Map<string, PDFRef>();
  const reemplazo = new Map<string, PDFRef>();
  for (const [ref, obj] of objetos) {
    if (!sePuedeJuntar(obj)) continue;
    const h = huellas.get(ref.toString())!;
    // Una huella que lleva referencias sin resolver no es contenido puro.
    if (/R\d+ \d+ R/.test(h)) continue;
    const primero = canonico.get(h);
    if (!primero) canonico.set(h, ref);
    else reemplazo.set(ref.toString(), primero);
  }
  if (!reemplazo.size) return { antes, despues: antes, quitados: 0 };

  // 3. Redirigir las referencias en todo lo que se queda y borrar los repetidos.
  const redirigir = (obj: PDFObject): void => {
    if (obj instanceof PDFStream) {
      redirigir(obj.dict);
      return;
    }
    if (obj instanceof PDFDict) {
      for (const [k, v] of obj.entries()) {
        if (v instanceof PDFRef) {
          const nuevo = reemplazo.get(v.toString());
          if (nuevo) obj.set(k, nuevo);
        } else redirigir(v);
      }
      return;
    }
    if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) {
        const v = obj.get(i);
        if (v instanceof PDFRef) {
          const nuevo = reemplazo.get(v.toString());
          if (nuevo) obj.set(i, nuevo);
        } else redirigir(v);
      }
    }
  };
  for (const [ref, obj] of objetos) {
    if (reemplazo.has(ref.toString())) continue;
    redirigir(obj);
  }
  for (const [ref] of objetos) if (reemplazo.has(ref.toString())) ctx.delete(ref);
  const despues = ctx.enumerateIndirectObjects().length;
  return { antes, despues, quitados: antes - despues };
}

/** Carga, compacta y vuelve a guardar unos bytes de PDF. */
export async function compactarBytesPdf(bytes: Uint8Array): Promise<{ bytes: Uint8Array; resultado: ResultadoCompactar }> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const resultado = await compactarPdf(doc);
  return { bytes: await doc.save(), resultado };
}
