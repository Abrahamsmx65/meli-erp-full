/**
 * Roles de acceso. Sin dependencias del servidor: lo importa el middleware
 * (que corre en el borde) y las pantallas.
 *
 * Hasta el 16-sep-2026 el ERP era de una persona. Ese día el dueño pidió
 * un usuario para quien empaca TikTok que vea TODO lo de TikTok y NADA
 * más. El rol viaja en el JWT de Supabase (`app_metadata.rol`, que solo
 * se escribe desde la base): sin él, es el dueño.
 */

export type Rol = "dueño" | "tiktok";

export function rolDeSesion(user: { app_metadata?: Record<string, unknown> | null } | null | undefined): Rol {
  return user?.app_metadata?.rol === "tiktok" ? "tiktok" : "dueño";
}

/** A dónde cae cada rol al entrar o al pedir algo que no es suyo. */
export function destinoPorOmision(rol: Rol): string {
  return rol === "tiktok" ? "/tiktok/despacho" : "/";
}

/**
 * Lo único que alcanza el rol de TikTok: la sección de TikTok, la
 * estación de preparar (que es de TikTok), los videos de producto, el
 * login y salir. Los videos se le dieron el 17-sep-2026, se le quitaron el
 * 18-sep-2026 (migración 0093) y el dueño se los VOLVIÓ a dar el
 * 24-sep-2026 (migración 0095 regresa sus políticas). Los avisos y
 * callbacks de máquinas ya son públicos por su cuenta.
 */
const PREFIJOS_TIKTOK = [
  "/tiktok",
  "/api/tiktok",
  "/preparar",
  "/api/preparar-publico",
  "/videos",
  "/api/videos",
  "/login",
  "/auth",
  "/api/salir",
  // Las fotos de producto se enseñan en sus pantallas también (3-dic-2026).
  "/api/fotos",
];

/**
 * Lo que vive bajo /tiktok pero es SOLO del dueño. Precios para TikTok lo
 * fue del 1 al 2-oct-2026 (lleva lo que deja MELI por par y los costos);
 * ese día el dueño pidió «acceso al usuario david a todas las secciones
 * adentro de TikTok», así que hoy no hay ninguna: el rol de TikTok abre
 * todo lo que cuelga de /tiktok, incluidos Precios y Productos nuevos.
 */
const SOLO_DUENO: string[] = [];

export function rutaPermitida(rol: Rol, ruta: string): boolean {
  if (rol !== "tiktok") return true;
  const limpia = ruta.replace(/\/{2,}/g, "/");
  if (SOLO_DUENO.some((p) => limpia === p || limpia.startsWith(p + "/") || limpia.startsWith(p + "?"))) return false;
  return PREFIJOS_TIKTOK.some((p) => limpia === p || limpia.startsWith(p + "/") || limpia.startsWith(p + "?"));
}

/**
 * Lo que el DUEÑO no quiere ver en su menú aunque pueda abrirlo: Productos
 * de David es la pantalla del vendedor externo (dueño, 15-oct-2026: «quita
 * los productos de David, no me interesa verlos»). La ruta sigue viva para
 * el rol de TikTok, que es quien la usa. Saldos (`/tiktok/saldos`) SÍ va en
 * el menú del dueño: es su propia mercancía (17-nov-2026).
 */
const FUERA_DEL_MENU_DEL_DUENO = ["/tiktok/externos"];

/** Las entradas del menú que ve cada rol: las que puede abrir y le interesan. */
export function entradaVisible(rol: Rol, href: string): boolean {
  if (rol === "dueño" && FUERA_DEL_MENU_DEL_DUENO.includes(href)) return false;
  return rutaPermitida(rol, href);
}
