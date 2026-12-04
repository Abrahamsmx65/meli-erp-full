-- `room_id`: el LIVE del que salió cada renglón del pedido (dueño, 4-dic-2026:
-- «TikTok sí dice cuáles pedidos son de nuestro live, revísalo bien»).
-- Desde el 22-oct-2026 TikTok manda `orders[].line_items[].room_id` en Get
-- Order List / Get Order Detail (202309 y 202507) para LATAM: el id de la
-- sesión de LIVE donde se creó el renglón, cadena vacía si no salió de un
-- live. Se guarda tal cual por renglón; null = todavía no se ha leído.
alter table public.tiktok_orden_items add column if not exists room_id text;

-- Para encontrar lo que falta por leer (el fondo lo relee por id).
create index if not exists tiktok_orden_items_sin_room_idx
  on public.tiktok_orden_items (account_id, order_id)
  where room_id is null;

-- Los pedidos (no cancelados, desde `p_desde`) con algún renglón sin leer su
-- `room_id`, los más nuevos primero.
create or replace function public.tiktok_pedidos_sin_room_id(p_account uuid, p_desde timestamptz, p_limite int)
returns setof text
language sql
stable security definer
set search_path = public
as $$
  select o.order_id
  from tiktok_ordenes o
  where o.account_id = p_account
    and o.fecha_creacion >= p_desde
    and coalesce(o.estado, '') <> 'CANCELLED'
    and (select coalesce(auth.jwt() ->> 'role', '') = 'service_role' or session_user = 'postgres' or es_mi_cuenta(p_account) or es_miembro_tiktok(p_account))
    and exists (
      select 1 from tiktok_orden_items i
      where i.account_id = o.account_id and i.order_id = o.order_id and i.room_id is null
    )
  order by o.fecha_creacion desc
  limit p_limite
$$;

revoke execute on function public.tiktok_pedidos_sin_room_id(uuid, timestamptz, int) from public, anon;
grant execute on function public.tiktok_pedidos_sin_room_id(uuid, timestamptz, int) to authenticated, service_role;

-- `tiktok_ventas_pedidos` entrega `roomId` por renglón (misma función de la
-- 0154 más ese campo).
create or replace function public.tiktok_ventas_pedidos(p_account uuid, p_desde timestamp with time zone, p_hasta timestamp with time zone)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v jsonb;
begin
  if not (
    es_mi_cuenta(p_account)
    or es_miembro_tiktok(p_account)
    or coalesce(auth.jwt() ->> 'role', '') = 'service_role'
    or session_user = 'postgres'
  ) then
    raise exception 'tiktok_ventas_pedidos: la cuenta % no es tuya', p_account
      using errcode = '42501';
  end if;

  with t as (
    select o.order_id
    from tiktok_ordenes o
    where o.account_id = p_account
      and (
        (o.fecha_creacion >= p_desde and o.fecha_creacion < p_hasta)
        or o.estado in ('UNPAID', 'ON_HOLD', 'AWAITING_SHIPMENT', 'PARTIALLY_SHIPPING')
      )
  ),
  ords as (
    select jsonb_agg(jsonb_build_object(
      'orderId', o.order_id,
      'estado', o.estado,
      'creadoEn', o.fecha_creacion,
      'actualizadoEn', o.fecha_actualizacion,
      'esMuestra', coalesce(o.es_muestra, false),
      'netoRecibido', o.neto_recibido,
      'pagoEsperado', o.pago_esperado,
      'afiliado', o.pago_afiliado,
      'ingreso', o.pago_desglose -> 'ingreso',
      'anuncios', o.pago_desglose -> 'anuncios',
      'destinatario', o.detalle ->> 'destinatario',
      'creador', o.creador,
      'afiliadoLeido', o.afiliado_leido_en is not null,
      'contenido', case when o.creador is null then null else (
        select s ->> 'tipoContenido'
        from jsonb_array_elements(coalesce(o.creador_detalle, '[]'::jsonb)) s
        where s ->> 'creador' = o.creador
        order by coalesce((s ->> 'cantidad')::numeric, 0) desc
        limit 1
      ) end
    )) as j
    from tiktok_ordenes o
    join t on t.order_id = o.order_id
    where o.account_id = p_account
  ),
  rens as (
    select jsonb_agg(jsonb_build_object(
      'orderId', i.order_id,
      'skuInterno', i.sku_interno,
      'sellerSku', i.seller_sku,
      'cantidad', coalesce(i.cantidad, 0),
      'precio', i.precio,
      'estado', i.estado,
      'roomId', i.room_id
    )) as j
    from tiktok_orden_items i
    join t on t.order_id = i.order_id
    where i.account_id = p_account
  )
  select jsonb_build_object(
    'ordenes', coalesce((select j from ords), '[]'::jsonb),
    'renglones', coalesce((select j from rens), '[]'::jsonb)
  ) into v;
  return v;
end;
$function$;
