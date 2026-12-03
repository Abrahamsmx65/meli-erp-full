/**
 * Cómo se navega la tienda: tres FAMILIAS (sandalias, botas, pantuflas) que
 * juntan las categorías de Productos y costos del ERP, cada una con su foto
 * de la tienda de marca de GETAC en Amazon (`public/marca`). Puro, sin base.
 */
import type { ProductoVista } from "./tienda";
import { compararTallas } from "./tienda";

export interface Familia {
  slug: string;
  nombre: string;
  /** frase corta para la tarjeta y el encabezado */
  frase: string;
  /** foto del producto sobre blanco (tarjeta de familia) */
  tarjeta: string;
  /** foto de estilo de vida (encabezado de la familia) */
  escena: string;
  escenaAlt: string;
  /** palabras de la categoría del ERP que caen aquí */
  claves: RegExp;
}

export const FAMILIAS: Familia[] = [
  {
    slug: "pantuflas",
    nombre: "Pantuflas",
    frase: "Forro de borrego y suela que aguanta salir al patio.",
    tarjeta: "/marca/familia-pantuflas",
    escena: "/marca/coleccion-pantuflas",
    escenaAlt: "Tu momento más cómodo · colección pantuflas GETAC",
    claves: /PANTUF/i,
  },
  {
    slug: "botas",
    nombre: "Botas",
    frase: "Botas y botines calientitos para lo que viene.",
    tarjeta: "/marca/familia-botas",
    escena: "/marca/coleccion-botas",
    escenaAlt: "Colección botas GETAC: listas para lo que viene",
    claves: /BOTA|BOTIN/i,
  },
  {
    slug: "sandalias",
    nombre: "Sandalias",
    frase: "Corcho, EVA y de moda, para todos los días.",
    tarjeta: "/marca/familia-sandalias",
    escena: "/marca/vacaciones-sandalias",
    escenaAlt: "Vacaciones perfectas · colección sandalias GETAC",
    claves: /CORCHO|EVA|JELLY|SANDAL|CHANCL|MODA/i,
  },
];

/** Nombre para el cliente de cada categoría del ERP. */
const NOMBRES: Record<string, string> = {
  CORCHO: "De corcho",
  "CORCHO FRIO": "Corcho con borrego",
  EVA: "EVA",
  JELLY: "Jelly",
  "MUJER MODA": "De moda",
  "UGG BOTAS": "Botas de borrego",
  "BOTAS MUJER": "Botas y botines",
  "UGG PANTUFLAS": "Pantuflas de borrego",
  "PANTUFLAS HOMBRE": "Pantuflas hombre",
};

const claveCategoria = (c: string | null | undefined) =>
  String(c ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();

export function nombreCategoria(c: string | null | undefined): string | null {
  const k = claveCategoria(c);
  if (!k) return null;
  if (NOMBRES[k]) return NOMBRES[k];
  const suave = k.toLocaleLowerCase("es-MX");
  return suave.charAt(0).toLocaleUpperCase("es-MX") + suave.slice(1);
}

/** La familia de una categoría del ERP; null si no cae en ninguna. */
export function familiaDe(categoria: string | null | undefined): Familia | null {
  const k = claveCategoria(categoria);
  if (!k) return null;
  return FAMILIAS.find((f) => f.claves.test(k)) ?? null;
}

export function familiaPorSlug(slug: string | null | undefined): Familia | null {
  return FAMILIAS.find((f) => f.slug === slug) ?? null;
}

export type Orden = "destacados" | "precio-menor" | "precio-mayor";

export interface Filtro {
  familia?: string | null;
  /** nombre visible de la subcategoría («De corcho») */
  tipo?: string | null;
  talla?: string | null;
  orden?: Orden | null;
}

/** ¿El producto tiene ESA talla con existencia en algún color? */
export function tieneTalla(p: ProductoVista, talla: string): boolean {
  return p.colores.some((c) => c.tallas.some((t) => t.talla === talla && t.disponible > 0));
}

/** Las tallas con existencia de una lista de productos, en orden. */
export function tallasDisponibles(productos: ProductoVista[]): string[] {
  const s = new Set<string>();
  for (const p of productos) for (const c of p.colores) for (const t of c.tallas) if (t.disponible > 0) s.add(t.talla);
  return [...s].sort(compararTallas);
}

/** Los tipos (subcategorías) de una lista, en orden alfabético. */
export function tiposDe(productos: ProductoVista[]): string[] {
  return [...new Set(productos.map((p) => nombreCategoria(p.categoria)).filter(Boolean) as string[])].sort((a, b) =>
    a.localeCompare(b, "es"),
  );
}

/**
 * Filtra y ordena. Lo agotado siempre va al final (se enseña, pero no
 * estorba); «destacados» = lo que más existencia tiene primero.
 */
export function filtrarProductos(productos: ProductoVista[], f: Filtro): ProductoVista[] {
  const fam = familiaPorSlug(f.familia);
  const lista = productos.filter(
    (p) =>
      (!fam || familiaDe(p.categoria)?.slug === fam.slug) &&
      (!f.tipo || nombreCategoria(p.categoria) === f.tipo) &&
      (!f.talla || tieneTalla(p, f.talla)),
  );
  const precio = (p: ProductoVista) => p.precioDesde ?? Number.POSITIVE_INFINITY;
  return lista.sort((a, b) => {
    const agotado = Number(a.disponible <= 0) - Number(b.disponible <= 0);
    if (agotado) return agotado;
    if (f.orden === "precio-menor") return precio(a) - precio(b);
    if (f.orden === "precio-mayor") return precio(b) - precio(a);
    return b.disponible - a.disponible;
  });
}

/**
 * Las fotos de un producto para su tarjeta: la principal del primer color con
 * existencia y, para el cambio al pasar el mouse, la segunda de ese color.
 */
export function fotosDeTarjeta(p: ProductoVista): { principal: string | null; segunda: string | null } {
  const color = p.colores.find((c) => c.disponible > 0) ?? p.colores[0];
  const fotos = color?.fotos.length ? color.fotos : p.imagenes;
  return { principal: fotos[0] ?? null, segunda: fotos[1] ?? null };
}

/** Quita de la descripción lo que ya dicen los puntos clave (Amazon los repite). */
export function descripcionSinRepetir(descripcion: string | null | undefined, puntos: string[] | undefined): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/[^\p{L}\p{N} ]/gu, "").trim();
  const vistos = new Set((puntos ?? []).map(norm).filter(Boolean));
  return String(descripcion ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !vistos.has(norm(l)) && !/^garant[ií]a del vendedor/i.test(l));
}

/** «Garantía del vendedor: 30 días» si la descripción la trae. */
export function garantiaDe(descripcion: string | null | undefined): string | null {
  const m = String(descripcion ?? "").match(/garant[ií]a del vendedor:?\s*([^\n]+)/i);
  return m ? m[1].trim() : null;
}
