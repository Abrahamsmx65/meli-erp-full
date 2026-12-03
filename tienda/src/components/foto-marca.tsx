/** Una foto de la marca (public/marca) con su versión de 800 px para celular. */
export function FotoMarca({ base, alt, prioridad = false, className }: { base: string; alt: string; prioridad?: boolean; className?: string }) {
  return (
    <picture>
      <source media="(max-width: 760px)" srcSet={`${base}-800.jpg`} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`${base}.jpg`} alt={alt} className={className} loading={prioridad ? "eager" : "lazy"} fetchPriority={prioridad ? "high" : undefined} decoding="async" />
    </picture>
  );
}
