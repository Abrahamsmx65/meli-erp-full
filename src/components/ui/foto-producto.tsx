/**
 * Miniaturas de producto. La pieza de dibujo vive en `foto-miniatura.tsx`;
 * `FotoModelo` (cliente) resuelve la foto de cualquier modelo o SKU.
 */
import { FotoProducto } from "./foto-miniatura";
import { FotoModelo } from "./foto-modelo";

export { FotoProducto };

/**
 * Un modelo con su miniatura al frente, para las tablas por modelo (Ventas,
 * Estado de resultados, Inicio). Desde el 3-dic-2026 las fundas también
 * llevan foto (la de MELI); `conFoto` se queda por compatibilidad.
 */
export function ModeloConFoto({
  modelo,
  url,
  conFoto = true,
  tamano = 32,
}: {
  modelo: string;
  url: string | null | undefined;
  conFoto?: boolean;
  tamano?: number;
}) {
  return (
    <span className="flex items-center gap-2.5">
      {url ? (
        <FotoProducto url={url} alt={modelo} tamano={tamano} sinLetrero />
      ) : (
        // Sin foto del servidor (o funda): el navegador la busca en el mapa
        // completo, con MELI incluido (3-dic-2026).
        <FotoModelo modelo={modelo} tamano={tamano} />
      )}
      <span className="whitespace-nowrap">{modelo}</span>
    </span>
  );
}

/** Un «modelo» que empieza con número es un diseño de funda (499, 662…). */
export function esDisenoDeFunda(modelo: string): boolean {
  return /^\d/.test(modelo.trim());
}
