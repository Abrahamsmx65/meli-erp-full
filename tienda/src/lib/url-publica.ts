import "server-only";

/** La URL pública de la tienda (TIENDA_URL), o la de producción si no está puesta. */
export function urlPublica(): string {
  return (process.env.TIENDA_URL ?? "https://tienda.getac.app").trim().replace(/\/+$/, "");
}
