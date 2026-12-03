import type { MetadataRoute } from "next";
import { listarProductos } from "@/lib/catalogo";
import { FAMILIAS } from "@/lib/familias";
import { urlPublica } from "@/lib/url-publica";

export const dynamic = "force-dynamic";
export const revalidate = 3600;

/** El mapa del sitio para Google: portada, catálogo, cada familia y cada producto que se vende. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = urlPublica();
  const ahora = new Date();
  const productos = await listarProductos().catch(() => []);
  return [
    { url: `${base}/`, lastModified: ahora, changeFrequency: "daily", priority: 1 },
    { url: `${base}/tienda`, lastModified: ahora, changeFrequency: "daily", priority: 0.9 },
    ...FAMILIAS.map((f) => ({ url: `${base}/tienda?familia=${f.slug}`, lastModified: ahora, changeFrequency: "daily" as const, priority: 0.8 })),
    ...productos
      .filter((p) => p.disponible > 0)
      .map((p) => ({
        url: `${base}/p/${p.product_id}`,
        lastModified: ahora,
        changeFrequency: "daily" as const,
        priority: 0.7,
        images: (p.colores[0]?.fotos ?? p.imagenes).slice(0, 3),
      })),
  ];
}
