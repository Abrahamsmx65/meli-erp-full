import type { MetadataRoute } from "next";
import { urlPublica } from "@/lib/url-publica";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/", "/carrito", "/pagar", "/cuenta", "/pedido/", "/influencers", "/catalogo"] }],
    sitemap: `${urlPublica()}/sitemap.xml`,
    host: urlPublica(),
  };
}
