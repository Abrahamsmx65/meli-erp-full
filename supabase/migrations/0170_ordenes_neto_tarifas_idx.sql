-- Números se abría con tres avisos «canceling statement due to statement
-- timeout» (7-dic-2026): `meli_tarifas_por_modelo`, `meli_neto_por_precio_modelo`
-- y `meli_envio_por_modelo_tramo` (0136, 0143, 0155) recorren las órdenes de
-- 30 días de `ordenes_neto` (91 mil ese día) por `ordenes_neto_revision_idx` y
-- leen el RENGLÓN COMPLETO de cada una (con `orden_cruda` y `pago_crudo`,
-- ~550 MB): 6.8 s cada uno, los tres a la vez, y con el disco frío se pasaban
-- de los 8 s. Este índice lleva adentro las once columnas que usan los tres
-- (Index Only Scan): 125 ms. Solo las órdenes de UN renglón, que son las que
-- los tres miran (y son todas: cada orden de MELI es un artículo; `renglones`
-- de un elemento pesa ≤ 189 bytes, cabe en el índice).
--
-- Aplicado en producción con `create index concurrently` (no cabe en una
-- transacción); aquí queda sin CONCURRENTLY para un entorno nuevo.
create index if not exists ordenes_neto_tarifas_idx
  on public.ordenes_neto (account_id, fecha)
  include (estado, tipo_venta, total, total_comprador, neto, comision_mp, envio_vendedor, isr_mp, iva_mp, pack_id, renglones)
  where renglones is not null and jsonb_array_length(renglones) = 1;
