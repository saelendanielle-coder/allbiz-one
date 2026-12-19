-- A DSers signature on async-push doesn't cover the JSON or expire.
-- One short-lived, seller-specific permit is consumed in the same transaction
-- as the private draft. Only a trusted operator can open a permit.
create table public.allbiz_dsers_private_imports (
  draft_id uuid primary key default gen_random_uuid(),
  seller_id text not null references public.allbiz_dsers_private_bindings(seller_id),
  dsers_store_id text not null,
  bound_at timestamptz not null,
  opened_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '15 minutes'),
  expected_title text,
  event_id text,
  payload_hash text,
  received_at timestamptz,
  confirmed_at timestamptz,
  check (expires_at > opened_at and expires_at <= opened_at + interval '30 minutes'),
  check (expected_title is null or char_length(expected_title) between 2 and 160),
  check (event_id is null or char_length(event_id) between 1 and 200),
  check (payload_hash is null or payload_hash ~ '^[0-9a-f]{64}$'),
  check ((event_id is null) = (received_at is null) and (event_id is null) = (payload_hash is null)),
  check (confirmed_at is null or received_at is not null),
  unique (seller_id, event_id)
);
alter table public.allbiz_dsers_private_imports enable row level security;
revoke all on public.allbiz_dsers_private_imports from public, anon, authenticated, service_role;
grant select, update on public.allbiz_dsers_private_imports to service_role;

-- Row-lock the binding so a duplicate can never consume a second permit.
create function public.allbiz_dsers_accept_private_push(
  p_seller text, p_incoming text, p_event text, p_hash text, p_owner uuid,
  p_title text, p_description text, p_cents integer, p_stock integer
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  binding public.allbiz_dsers_private_bindings%rowtype;
  slot public.allbiz_dsers_private_imports%rowtype;
begin
  select * into binding from public.allbiz_dsers_private_bindings
    where seller_id = p_seller and p_incoming in (seller_id, dsers_store_id)
      and dsers_store_id <> '' for update;
  if not found then return '{"state":"unbound"}'::jsonb; end if;

  select * into slot from public.allbiz_dsers_private_imports
    where seller_id = p_seller and event_id = p_event;
  if found then
    if slot.payload_hash is distinct from p_hash or slot.bound_at <> binding.bound_at
       or slot.dsers_store_id <> binding.dsers_store_id then
      return '{"state":"conflict"}'::jsonb;
    end if;
    if slot.confirmed_at is not null then return '{"state":"done"}'::jsonb; end if;
    return '{"state":"pending"}'::jsonb;
  end if;

  select * into slot from public.allbiz_dsers_private_imports
    where seller_id = p_seller and dsers_store_id = binding.dsers_store_id
      and bound_at = binding.bound_at and event_id is null
      and opened_at <= now() and expires_at > now()
      and (expected_title is null or expected_title = p_title)
    order by opened_at desc limit 1 for update;
  if not found then return '{"state":"closed"}'::jsonb; end if;

  update public.allbiz_dsers_private_imports
    set event_id = p_event, payload_hash = p_hash, received_at = now()
    where draft_id = slot.draft_id;
  insert into public.allbiz_catalog_products
    (id,seller_id,name,description,kind,price_cents,stock,is_listed)
    values (slot.draft_id,p_owner,p_title,p_description,'physical',p_cents,p_stock,false);
  return jsonb_build_object('state','created','id',slot.draft_id);
end;
$$;
revoke all on function public.allbiz_dsers_accept_private_push(text,text,text,text,uuid,text,text,integer,integer)
  from public, anon, authenticated;
grant execute on function public.allbiz_dsers_accept_private_push(text,text,text,text,uuid,text,text,integer,integer)
  to service_role;
