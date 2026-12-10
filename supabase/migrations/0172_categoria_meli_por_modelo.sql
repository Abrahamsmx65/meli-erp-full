-- La categoría de MELI de cada modelo (la que más publicaciones tiene), de
-- un jalón. La usa Pendientes por enviar para estimar los CBM de un modelo
-- NUEVO que nunca ha viajado con las cajas de los modelos de su misma
-- categoría (dueño, 10-dic-2026: «¿por qué no sabes calcular las 6,584
-- cajas sin medida?»). Sin SECURITY DEFINER: corre con la RLS de quien llama.
create or replace function categoria_meli_por_modelo(p_account uuid)
returns table (modelo text, categoria text)
language sql
stable
set search_path = public
as $$
  select distinct on (s.modelo) s.modelo, c.nombre
  from (
    select modelo, categoria_id, count(*) n
    from skus
    where account_id = p_account and modelo is not null and categoria_id is not null
    group by 1, 2
  ) s
  join categorias_meli c on c.id = s.categoria_id
  order by s.modelo, s.n desc, c.nombre;
$$;

revoke execute on function categoria_meli_por_modelo(uuid) from public, anon;
grant execute on function categoria_meli_por_modelo(uuid) to authenticated, service_role;
