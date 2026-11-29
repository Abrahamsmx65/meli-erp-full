-- El correo de publicidad del 26-nov-2026 salió sin el calzado: «publicidad_resumen_items:
-- canceling statement due to statement timeout». La función ordenaba TODA la
-- historia de `publicidad_diaria` (195 mil renglones, 22 MB a disco) para sacar
-- el último estado de cada anuncio, y se pide por páginas (una vez por cada
-- 1,000 anuncios). Ahora suma primero el rango y busca el último renglón de
-- cada anuncio por índice: 640 ms -> 70 ms, mismo resultado renglón por renglón.
create index if not exists publicidad_diaria_cuenta_item_fecha_idx
  on public.publicidad_diaria (account_id, item_id, fecha desc);

create or replace function public.publicidad_resumen_items(p_account uuid, p_desde date, p_hasta date)
 returns table(item_id text, gasto numeric, clicks bigint, impresiones bigint, unidades_ads numeric, venta_ads numeric, estado text, campana_id text, titulo text)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with permitido as (
    select (auth.role() = 'service_role' or es_mi_cuenta(p_account)) as ok
  ),
  d as (
    select p.item_id, sum(p.gasto) as gasto, sum(p.clicks)::bigint as clicks,
           sum(p.impresiones)::bigint as impresiones, sum(p.unidades_ads) as unidades_ads,
           sum(p.venta_ads) as venta_ads
    from publicidad_diaria p, permitido
    where permitido.ok and p.account_id = p_account
      and p.fecha >= p_desde and p.fecha <= p_hasta
    group by p.item_id
  )
  select d.item_id, d.gasto, d.clicks, d.impresiones, d.unidades_ads, d.venta_ads,
         u.estado, u.campana_id, u.titulo
  from d
  cross join lateral (
    select q.estado, q.campana_id, q.titulo
    from publicidad_diaria q
    where q.account_id = p_account and q.item_id = d.item_id
    order by q.fecha desc
    limit 1
  ) u
  order by d.item_id;
$function$;
