-- ============================================================================
--  FECHA MÁXIMA DE ENVÍO por corte (dueño, 11-dic-2026: «que diga al lado
--  la fecha máxima de envío que se tiene que mandar; si hay diferentes
--  fechas, 100 paquetes hasta tal fecha y 100 hasta tal»).
--
--  Por cada corte de la lista, cuántos pedidos VIVOS (no cancelados) vencen
--  cada día según el plazo de RECOLECCIÓN de TikTok (`plazos.recoleccion` =
--  tts_sla_time: hasta cuándo tiene que recolectarlo la paquetería; el de
--  confirmar ya se cumplió al hacer el corte). El día va en México con UTC−6
--  fijo, como `diaMx`. Un pedido sin plazo leído sale con `dia` null.
--  security definer con el mismo control que `tiktok_avance_cortes`.
-- ============================================================================

create or replace function public.tiktok_plazos_cortes(p_account uuid, p_cortes bigint[])
returns table (corte_id bigint, dia date, pedidos integer)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and session_user <> 'postgres'
     and not (es_mi_cuenta(p_account) or es_miembro_tiktok(p_account)) then
    raise exception 'tiktok_plazos_cortes: la cuenta % no es tuya', p_account
      using errcode = '42501';
  end if;

  return query
  select
    o.corte_id,
    case
      when nullif(o.plazos->>'recoleccion', '') is null then null
      else ((o.plazos->>'recoleccion')::timestamptz - interval '6 hours')::date
    end as dia,
    count(*)::integer as pedidos
  from tiktok_ordenes o
  where o.account_id = p_account
    and o.corte_id = any (p_cortes)
    and coalesce(o.estado, '') not in ('CANCELLED', 'CANCEL')
  group by 1, 2
  order by 1, 2 nulls last;
end;
$$;

revoke execute on function public.tiktok_plazos_cortes(uuid, bigint[]) from anon, public;
grant execute on function public.tiktok_plazos_cortes(uuid, bigint[]) to authenticated, service_role;
