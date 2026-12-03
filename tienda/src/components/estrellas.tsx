/** Estrellas de calificación (de 0 a 5, con medias) y cuántas opiniones. */
export function Estrellas({ valor, total, chico = false }: { valor: number; total?: number; chico?: boolean }) {
  const pct = Math.max(0, Math.min(100, (valor / 5) * 100));
  return (
    <span className={`estrellas ${chico ? "estrellas-chico" : ""}`}>
      <span className="estrellas-fondo" aria-hidden="true">
        ★★★★★
        <span className="estrellas-llenas" style={{ width: `${pct}%` }}>
          ★★★★★
        </span>
      </span>
      <span className="sr">{valor.toFixed(1)} de 5 estrellas</span>
      <span className="estrellas-num" aria-hidden="true">
        {valor.toFixed(1)}
      </span>
      {total != null && <span className="estrellas-total">({total.toLocaleString("es-MX")})</span>}
    </span>
  );
}
