-- Solicitud de factura de Industher por contenedor (2-dic-2026; dueño: «este
-- es el formato en el que solicito las facturas de Industher […] que pueda
-- elegir proveedores y a un lado en el sistema para añadir proveedores»).
-- Las empresas de la hoja «FORMATO PARA SOLICITUD DE FACTURA 3.3»: los
-- PROVEEDORES que facturan (EMPRESA, forma y método de pago, uso de CFDI) y
-- el RECEPTOR («FACTURAR A», hoy Industher) con su domicilio fiscal.

create table if not exists empresas_factura (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references meli_accounts(id) on delete cascade,
  rol text not null check (rol in ('proveedor', 'receptor')),
  nombre text not null,
  rfc text,
  calle text,
  numero text,
  colonia text,
  poblacion text,
  codigo_postal text,
  forma_pago text,
  metodo_pago text,
  uso_cfdi text,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);

create index if not exists empresas_factura_cuenta_idx
  on empresas_factura (account_id, rol, nombre);

alter table empresas_factura enable row level security;

create policy empresas_factura_propias on empresas_factura
  for all
  using (account_id in (select mis_cuentas_meli()))
  with check (account_id in (select mis_cuentas_meli()));
