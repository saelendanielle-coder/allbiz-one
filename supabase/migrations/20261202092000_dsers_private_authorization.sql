create table public.allbiz_dsers_private_authorizations (
  state uuid primary key,
  seller_id text not null,
  expires_at timestamptz not null default (now() + interval '10 minutes')
);

create table public.allbiz_dsers_private_bindings (
  seller_id text primary key,
  dsers_store_id text not null,
  bound_at timestamptz not null default now()
);

alter table public.allbiz_dsers_private_authorizations enable row level security;
alter table public.allbiz_dsers_private_bindings enable row level security;
revoke all on public.allbiz_dsers_private_authorizations, public.allbiz_dsers_private_bindings
  from anon, authenticated;
grant select, insert, delete on public.allbiz_dsers_private_authorizations to service_role;
grant select, insert, update on public.allbiz_dsers_private_bindings to service_role;
