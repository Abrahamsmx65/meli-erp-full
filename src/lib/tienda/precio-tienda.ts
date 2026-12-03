/**
 * El PRECIO de la tienda en línea (dueño, 3-dic-2026: «ganar lo mismo que
 * gano en Mercado Libre en relámpago con la tienda en línea sumando el envío
 * y el costo del cobro en Mercado Pago, y $10 por venta para publicidad»;
 * eligió el envío DENTRO del precio y gratis siempre, con una guía de $100).
 *
 *   precio = (neto MELI del relámpago por par + guía + publicidad + fijo MP)
 *            ÷ (1 − % de Mercado Pago), a .99 hacia arriba
 *
 * El neto del relámpago es el MISMO de Precios para TikTok
 * (`meli_neto_relampago_por_modelo`, con la casilla «quitar 10.5 %»):
 * `RenglonPrecio.netoPorPar`. Un modelo sin relámpago se queda con el precio
 * de TikTok.
 */

export interface ParametrosTienda {
  /** costo de la guía por par (el envío va dentro del precio) */
  guia: number;
  /** publicidad en línea por par */
  publicidad: number;
  /** comisión de Mercado Pago Checkout Pro, YA con IVA (3.49 % × 1.16) */
  mpPct: number;
  /** cargo fijo de Mercado Pago por cobro, ya con IVA ($4 × 1.16) */
  mpFijo: number;
}

export const PARAMETROS_TIENDA: ParametrosTienda = {
  guia: 100,
  publicidad: 10,
  mpPct: 0.0349 * 1.16,
  mpFijo: 4 * 1.16,
};

/** Sube al siguiente precio terminado en .99 (263.20 → 263.99; 263.99 se queda). */
export function aNoventaYNueve(x: number): number {
  return Math.round((Math.ceil(x - 0.99 - 1e-9) + 0.99) * 100) / 100;
}

/** El precio de la tienda para un neto de MELI por par; null sin neto. */
export function precioTienda(netoPorPar: number | null | undefined, p: ParametrosTienda = PARAMETROS_TIENDA): number | null {
  if (netoPorPar == null || !(netoPorPar > 0)) return null;
  const bruto = (netoPorPar + p.guia + p.publicidad + p.mpFijo) / (1 - p.mpPct);
  return aNoventaYNueve(bruto);
}

/** Lo que deja una venta a ese precio, para comprobar la cuenta. */
export function netoDeTienda(precio: number, p: ParametrosTienda = PARAMETROS_TIENDA): number {
  return precio * (1 - p.mpPct) - p.mpFijo - p.guia - p.publicidad;
}
