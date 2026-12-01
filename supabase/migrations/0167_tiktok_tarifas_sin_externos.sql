-- Números (dueño, 30-nov-2026: «que use siempre el 5.3 % de afiliados y lo
-- demás lo tome según comisión, envío y retenciones; checa que no haya
-- errores»). Al revisar: lo que TikTok se queda SIN afiliados es parejo
-- (23.1–23.3 % en todos los modelos propios), pero el RPC también traía los
-- pedidos de los vendedores externos (David y saldos: 4,725 pares en 30 días,
-- con nombres como GT083 o «D»), que entraban a lo «general» de la cuenta y
-- como si fueran modelos del dueño. Ahora un pedido con algún par de una
-- publicación ligada a un vendedor externo no cuenta (la misma regla que
-- `skusExternos`).
create or replace function public.tiktok_tarifas_por_modelo(p_account uuid, p_desde date)
 returns table(modelo text, pares numeric, precio_par numeric, pago_par numeric, afiliado_pct numeric)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with ext as (
    select distinct coalesce(s.sku_interno, s.seller_sku) as sku
    from tiktok_skus s
    join tiktok_productos_externos e on e.account_id = s.account_id and e.product_id = s.product_id
    where s.account_id = p_account
  ),
  i as (
    select it.order_id,
           min(upper(split_part(coalesce(it.sku_interno, it.seller_sku), '-', 1))) as modelo,
           count(distinct upper(split_part(coalesce(it.sku_interno, it.seller_sku), '-', 1))) as modelos,
           sum(it.cantidad) as pares,
           sum(it.precio * it.cantidad) as bruto,
           bool_or(x.sku is not null) as externo
    from tiktok_orden_items it
    join tiktok_ordenes o on o.account_id = it.account_id and o.order_id = it.order_id
    left join ext x on x.sku = coalesce(it.sku_interno, it.seller_sku)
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
    where i.modelos = 1 and i.pares > 0 and not i.externo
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
