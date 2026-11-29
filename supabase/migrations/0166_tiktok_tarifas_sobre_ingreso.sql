-- Números decía que TikTok se queda ~25 % + $6 y el dueño (29-nov-2026): «me
-- tienen que gastar más: 24 % de envío, comisión y retenciones, más afiliados».
-- El porcentaje se medía contra lo que PAGÓ EL CLIENTE (precio × cantidad, ya
-- con el descuento que TikTok pone de su bolsa), y TikTok cobra sobre su
-- INGRESO (precio del vendedor, antes de ese descuento): en 30 días $188.39
-- contra $197.34 por par. Sobre el ingreso se queda 28.4 % + $6 (8 % servicio,
-- 6 % comisión, 9.1 % IVA e ISR retenidos, 5.3 % afiliados). El precio que se
-- fija en TikTok es el del vendedor, así que la base es el ingreso; sin número
-- de ingreso en el pedido, lo pagado, como antes. Y los pedidos CANCELADOS ya
-- no cuentan (678 en 30 días, $164 mil: entraban como venta con pago cero).
create or replace function public.tiktok_tarifas_por_modelo(p_account uuid, p_desde date)
 returns table(modelo text, pares numeric, precio_par numeric, pago_par numeric, afiliado_pct numeric)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with i as (
    select it.order_id,
           min(upper(split_part(coalesce(it.sku_interno, it.seller_sku), '-', 1))) as modelo,
           count(distinct upper(split_part(coalesce(it.sku_interno, it.seller_sku), '-', 1))) as modelos,
           sum(it.cantidad) as pares,
           sum(it.precio * it.cantidad) as bruto
    from tiktok_orden_items it
    join tiktok_ordenes o on o.account_id = it.account_id and o.order_id = it.order_id
    where o.account_id = p_account
      and (select coalesce(auth.role(), '') = 'service_role' or es_mi_cuenta(p_account))
      and o.fecha_creacion >= p_desde
      and o.pago_estado in ('liquidado', 'por_liquidar')
      and not coalesce(o.es_muestra, false)
      and upper(coalesce(o.estado, '')) not in ('CANCELLED', 'CANCEL', 'UNPAID')
      and it.bloqueo_resultado is distinct from 'cancelado'
    group by it.order_id
  ),
  b as (
    select i.modelo, i.pares, o.pago_esperado, coalesce(o.pago_afiliado, 0) as afiliado,
           coalesce((o.pago_desglose->>'ingreso')::numeric, i.bruto) as venta
    from i
    join tiktok_ordenes o on o.account_id = p_account and o.order_id = i.order_id
    where i.modelos = 1 and i.pares > 0
  )
  select b.modelo,
         sum(b.pares),
         round(sum(b.venta) / nullif(sum(b.pares), 0), 2),
         round(sum(b.pago_esperado) / nullif(sum(b.pares), 0), 2),
         round(sum(b.afiliado) / nullif(sum(b.venta), 0), 6)
  from b
  group by b.modelo
  order by b.modelo;
$function$;
