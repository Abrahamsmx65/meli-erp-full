/**
 * Cómo se ENSEÑA un producto en el catálogo (dueño, 19-oct-2026: «que el
 * catálogo tenga un formato más bonito»). Solo presentación: los datos los
 * arma el ERP.
 */

/** Siglas que se quedan en mayúsculas al suavizar un título GRITADO. */
const SIGLAS = new Set(["EVA", "TPE", "UGG", "PVC", "PU", "TPR", "MX", "USA"]);

/**
 * El título sin la marca al frente y sin palabras GRITADAS: «GETAC CHANCLAS
 * MUJER, SANDALIAS HOMBRE con Plantilla…» → «Chanclas mujer, sandalias
 * hombre con Plantilla…». La primera letra va en mayúscula.
 */
export function tituloCorto(titulo: string): string {
  const sinMarca = String(titulo ?? "")
    .replace(/^\s*GETAC\b[\s,.:-]*/i, "")
    .trim();
  const suave = sinMarca.replace(/\p{L}[\p{L}'’]*/gu, (w) => {
    if (w.length < 2 || w !== w.toLocaleUpperCase("es-MX")) return w;
    return SIGLAS.has(w) ? w : w.toLocaleLowerCase("es-MX");
  });
  return suave.charAt(0).toLocaleUpperCase("es-MX") + suave.slice(1);
}

/** «23 a 28» si las tallas son números seguidos; si no, la lista. */
export function rangoTallas(tallas: string[]): string {
  const limpias = tallas.map((t) => String(t).trim()).filter(Boolean);
  if (limpias.length < 3) return limpias.join(", ");
  const nums = limpias.map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return limpias.join(", ");
  const seguidas = nums.every((n, i) => i === 0 || (n > nums[i - 1] && n - nums[i - 1] <= 1));
  return seguidas ? `${limpias[0]} a ${limpias[limpias.length - 1]}` : limpias.join(", ");
}

/**
 * La categoría como se agrupa y se enseña: en MAYÚSCULAS, un solo espacio
 * («Botas lluvia» y «BOTAS LLUVIA» son la misma). El ERP ya las guarda así;
 * esto cubre lo armado antes.
 */
export function categoriaVisible(c: string | null | undefined): string | null {
  const limpia = String(c ?? "").replace(/\s+/g, " ").trim();
  return limpia ? limpia.toLocaleUpperCase("es-MX") : null;
}

/**
 * La foto de Amazon al TAMAÑO que se enseña (dueño, 19-oct-2026: «se tardan
 * mucho las imágenes en cargar»): el catálogo guarda la original, de 2560 px
 * y ~550 KB, y la tarjeta mide ~300 px. Amazon entrega la misma foto
 * reducida si se le pide en el nombre (`ID._AC_SL600_.jpg`, el lado más
 * largo): 600 px ≈ 90 KB, 100 px ≈ 4 KB. Lo que no es de Amazon se queda igual.
 */
export function fotoAmazon(url: string, lado: number): string {
  const m = /^(https:\/\/m\.media-amazon\.com\/images\/I\/[^./]+)(?:\.[^/]*)?\.(jpe?g|png|webp)$/i.exec(String(url ?? ""));
  return m ? `${m[1]}._AC_SL${Math.round(lado)}_.${m[2]}` : url;
}

/** `srcset` de la foto principal: el navegador elige según el ancho de la tarjeta y la pantalla. */
export function srcSetAmazon(url: string, lados: number[] = [400, 700, 1000]): string | undefined {
  if (fotoAmazon(url, lados[0]) === url) return undefined;
  return lados.map((l) => `${fotoAmazon(url, l)} ${l}w`).join(", ");
}

/** Palabras que en un título de Amazon ya no son el NOMBRE del zapato, sino su descripción. */
const CORTE_NOMBRE =
  /^(para|suela|antidesl\w*|antiderr\w*|c[oó]mod\w*|casual\w*|broche|correa\w*|hebilla\w*|forro|interior\w*|exterior\w*|punta|ligera?s?|suaves?|calientit\w*|impermeable\w*|soporte|ideal\w*|ajustable\w*|resistente\w*|alta|y|e)$/i;
const GENERO = /(\b(para|de)\s+)?(mujer(es)?|hombre(s)?|unisex|dama(s)?|caballero(s)?|niñ[oa]s?)\b/gi;
const CONECTORES_FINALES = /^(de|del|con|y|e|tipo|para|en|a|la|el|los|las)$/i;

/**
 * El NOMBRE del producto para la tienda: lo que el zapato ES, sin la
 * descripción de Amazon (dueño, 3-dic-2026: la ficha y la portada se veían
 * mal con los títulos larguísimos). «GETAC Zuecos con Plantilla de Corcho
 * Suela Antiderrapante…» → «Zuecos con plantilla de corcho»; «Getac Botas
 * Mujer de Invierno Para exteriores…» → «Botas de invierno». Sin el género,
 * hasta la primera coma o la primera palabra que ya describe, a lo más cinco
 * palabras. El título completo se sigue enseñando en los detalles.
 */
export function nombreProducto(titulo: string): string {
  const base = tituloCorto(titulo)
    .replace(/^[-–·:\s]+/, "")
    .split(/[,.;(]/)[0]
    .replace(/([a-záéíóúñ])(Unisex|Mujer|Hombre)/g, "$1 $2")
    .replace(GENERO, " ")
    .replace(/\s+/g, " ")
    .trim();
  const nombre: string[] = [];
  for (const p of base.split(" ").filter(Boolean)) {
    if (nombre.length >= 2 && CORTE_NOMBRE.test(p)) break;
    if (nombre.length === 0 && /^(y|e)$/i.test(p)) continue;
    nombre.push(p);
    if (nombre.length >= 5) break;
  }
  while (nombre.length > 1 && CONECTORES_FINALES.test(nombre[nombre.length - 1])) nombre.pop();
  const suave = nombre
    .join(" ")
    .toLocaleLowerCase("es-MX")
    .replace(/\b(eva|tpe|ugg|pvc)\b/g, (w) => w.toUpperCase());
  const final = suave.charAt(0).toLocaleUpperCase("es-MX") + suave.slice(1);
  return final || tituloCorto(titulo);
}
