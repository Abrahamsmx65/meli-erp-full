-- Corte por COLOR dentro de un modelo (dueño, 7-dic-2026: «quiero hacer un
-- corte de solo el GT148 pero en varios cortes separados, uno de cada color
-- y luego otro de lo que viene revuelto de diferentes SKU; lo que viene de
-- la misma talla dos piezas eso no se llama revuelto»). Un corte por modelo
-- puede nacer además con un color: entran los pedidos de UN solo SKU de ese
-- modelo + color (dos pares del mismo SKU también); con el valor especial
-- «(revueltos)» entran los pedidos de ese modelo con DOS o más SKU distintos
-- (otra talla u otro color). null = el corte por modelo o general de siempre.
alter table public.tiktok_cortes add column if not exists color text;
comment on column public.tiktok_cortes.color is
  'Corte por color dentro del modelo de `modelos`: código del color (BLK) o «(revueltos)» = pedidos del modelo con varios SKU; null = sin filtro de color.';
