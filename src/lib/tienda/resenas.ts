/**
 * Reseñas de Mercado Libre para la tienda en línea (dueño, 3-dic-2026: «en
 * la página de detalle […] reseñas de otros lados»). Motor puro: lee la
 * respuesta de `GET /reviews/item/{id}` y junta las de las publicaciones de
 * un modelo. Nada se inventa: la calificación es la que MELI enseña en la
 * publicación con más opiniones del modelo y las reseñas son las de MELI tal
 * cual (solo las que traen texto).
 */

export interface ResenaTienda {
  id: string;
  estrellas: number;
  titulo: string | null;
  texto: string;
  fecha: string | null;
}

export interface ResenasModelo {
  fuente: "Mercado Libre";
  promedio: number | null;
  total: number;
  /** cuántas opiniones de 5, 4, 3, 2 y 1 estrellas (de la misma publicación que el promedio) */
  niveles: Record<"5" | "4" | "3" | "2" | "1", number>;
  resenas: ResenaTienda[];
  leidoEn: string;
}

export interface LecturaItem {
  promedio: number | null;
  total: number;
  niveles: ResenasModelo["niveles"];
  resenas: ResenaTienda[];
}

const NIVELES_VACIOS = (): ResenasModelo["niveles"] => ({ "5": 0, "4": 0, "3": 0, "2": 0, "1": 0 });

const NOMBRES_NIVEL: Record<string, keyof ResenasModelo["niveles"]> = {
  five_star: "5",
  four_star: "4",
  three_star: "3",
  two_star: "2",
  one_star: "1",
};

/** Lo que contestó MELI para UNA publicación. */
export function interpretarResenasItem(crudo: unknown): LecturaItem {
  const r = (crudo ?? {}) as Record<string, any>;
  const niveles = NIVELES_VACIOS();
  for (const [k, v] of Object.entries(r.rating_levels ?? {})) {
    const n = NOMBRES_NIVEL[k];
    if (n) niveles[n] = Math.max(0, Number(v) || 0);
  }
  const totalNiveles = Object.values(niveles).reduce((s, n) => s + n, 0);
  const total = Math.max(Number(r.paging?.total) || 0, totalNiveles);
  const promedio = Number(r.rating_average);
  const resenas: ResenaTienda[] = [];
  for (const x of Array.isArray(r.reviews) ? r.reviews : []) {
    const texto = String(x?.content ?? "").trim();
    const estrellas = Number(x?.rate);
    if (!texto || !(estrellas >= 1 && estrellas <= 5)) continue;
    if (x?.status && String(x.status).toLowerCase() !== "published") continue;
    resenas.push({
      id: String(x.id ?? `${texto.slice(0, 20)}-${x.date_created ?? ""}`),
      estrellas: Math.round(estrellas),
      titulo: String(x?.title ?? "").trim() || null,
      texto: texto.slice(0, 600),
      fecha: x?.date_created ? String(x.date_created) : null,
    });
  }
  return { promedio: Number.isFinite(promedio) && promedio > 0 ? Math.round(promedio * 10) / 10 : null, total, niveles, resenas };
}

/**
 * Junta las lecturas de las publicaciones de un modelo. MELI puede repetir
 * las mismas opiniones en las publicaciones de una familia, así que el
 * promedio y el total NO se suman: se toman de la publicación con más
 * opiniones. Las reseñas se juntan sin repetir (por id y por texto), las más
 * nuevas primero.
 */
export function juntarResenas(lecturas: LecturaItem[], ahora: string, maximo = 12): ResenasModelo {
  const mejor = lecturas.reduce<LecturaItem | null>((m, l) => (!m || l.total > m.total ? l : m), null);
  const vistos = new Set<string>();
  const todas: ResenaTienda[] = [];
  for (const l of lecturas) {
    for (const r of l.resenas) {
      const k = r.texto.toLowerCase().replace(/\s+/g, " ");
      if (vistos.has(r.id) || vistos.has(k)) continue;
      vistos.add(r.id);
      vistos.add(k);
      todas.push(r);
    }
  }
  todas.sort((a, b) => (b.fecha ?? "").localeCompare(a.fecha ?? ""));
  return {
    fuente: "Mercado Libre",
    promedio: mejor?.total ? mejor.promedio : null,
    total: mejor?.total ?? 0,
    niveles: mejor?.total ? mejor.niveles : NIVELES_VACIOS(),
    resenas: todas.slice(0, maximo),
    leidoEn: ahora,
  };
}

/** ¿Toca volver a leer este modelo? Una vez al día basta. */
export function tocaLeer(previa: { leidoEn?: string } | undefined, ahoraMs: number, horas = 24): boolean {
  const t = Date.parse(previa?.leidoEn ?? "");
  return !Number.isFinite(t) || ahoraMs - t >= horas * 3_600_000;
}
