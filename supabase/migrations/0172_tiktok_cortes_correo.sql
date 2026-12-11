-- Correo del corte a quien prepara (dueño, 11-dic-2026: «cada vez que haga
-- un corte, por atrás se mande un correo con las etiquetas y demás
-- documentos»): cuándo se mandó el correo con las etiquetas, la lista de
-- empaque y el surtido del corte. null = todavía no (o se rearmó y toca
-- mandarlo de nuevo).
alter table tiktok_cortes
  add column if not exists correo_enviado_en timestamptz;

comment on column tiktok_cortes.correo_enviado_en is
  'Cuándo se mandó el correo del corte (etiquetas, lista de empaque y surtido) a quien prepara; null = pendiente (dueño, 11-dic-2026).';

-- Los cortes que ya existían al desplegar quedan como «ya mandado»: el correo
-- es para los cortes nuevos, no para rebotar los ~240 de la historia.
update tiktok_cortes set correo_enviado_en = now() where correo_enviado_en is null;
