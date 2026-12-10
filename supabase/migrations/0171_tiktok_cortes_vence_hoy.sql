-- Corte de lo que VENCE HOY (dueño, 10-dic-2026: «aumentar una opción en
-- despacho para hacer corte solamente de lo que vence hoy»): un corte puede
-- nacer solo con los pedidos cuyo plazo de TikTok para confirmar
-- (`tiktok_ordenes.vence_confirmar_en`) cae hoy en México o ya pasó.
-- `vence_hoy` false = corte normal.
alter table tiktok_cortes
  add column if not exists vence_hoy boolean not null default false;

comment on column tiktok_cortes.vence_hoy is
  'Corte de lo que VENCE HOY: nació solo con los pedidos cuyo plazo de confirmación de TikTok cae hoy (México) o ya venció (dueño, 10-dic-2026). false = corte normal.';
