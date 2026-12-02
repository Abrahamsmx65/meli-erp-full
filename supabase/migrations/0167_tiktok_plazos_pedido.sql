-- Plazos de TikTok por pedido (dueño, 2-dic-2026: «para poder tener esa
-- info a la mano; luego te voy a pedir que me hagas cortes acorde a eso»).
-- `vence_confirmar_en` = rts_sla_time (hasta cuándo hay que confirmar el
-- envío); `plazos` guarda los demás (recolección, entrega, corte de
-- recolección, despacho rápido) tal como los manda el detalle del pedido.
alter table public.tiktok_ordenes add column if not exists vence_confirmar_en timestamptz;
alter table public.tiktok_ordenes add column if not exists plazos jsonb;
create index if not exists tiktok_ordenes_pendientes_vencen_idx
  on public.tiktok_ordenes (account_id, vence_confirmar_en)
  where corte_id is null;
