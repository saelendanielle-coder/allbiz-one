-- Keep the returned DSers draft snapshot isolated from later merchant edits.
alter table public.allbiz_dsers_private_imports add column channel_item jsonb
  check (channel_item is null or (jsonb_typeof(channel_item) = 'object'
    and confirmed_at is not null and channel_item ->> 'status' = 'Draft'
    and channel_item ->> 'productId' = draft_id::text));

-- No connection to checkout, customer records, payment or fulfilment.
create table public.allbiz_dsers_private_orders (
  draft_id uuid primary key references public.allbiz_dsers_private_imports(draft_id),
  order_id uuid unique not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  first_requested_at timestamptz
);
alter table public.allbiz_dsers_private_orders enable row level security;
revoke all on public.allbiz_dsers_private_orders from public, anon, authenticated, service_role;
grant select, insert(draft_id), update(first_requested_at) on public.allbiz_dsers_private_orders to service_role;

-- The owner supplies a specific confirmed draft for the optional test.
-- All channel reads supply NULL for p_create. Rebinding hides old tests.
create function public.allbiz_dsers_private_items(p_seller text, p_incoming text, p_owner uuid, p_create uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  b public.allbiz_dsers_private_bindings%rowtype;
  items jsonb;
begin
  select * into b from public.allbiz_dsers_private_bindings
    where seller_id = p_seller and p_incoming in (seller_id,dsers_store_id)
      and dsers_store_id <> '' for share;
  if not found then return '{"state":"unbound"}'::jsonb; end if;
  if p_create is not null then
    perform 1 from public.allbiz_dsers_private_imports i
      join public.allbiz_catalog_products p on p.id=i.draft_id
      where i.draft_id=p_create and i.seller_id=b.seller_id and i.dsers_store_id=b.dsers_store_id
        and i.bound_at=b.bound_at and i.confirmed_at is not null and i.channel_item is not null
        and p.seller_id=p_owner and not p.is_listed and p.kind='physical' for share of i,p;
    if not found then return '{"state":"unavailable"}'::jsonb; end if;
    insert into public.allbiz_dsers_private_orders (draft_id) values (p_create)
      on conflict (draft_id) do nothing;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'item',i.channel_item, 'confirmed',i.confirmed_at, 'orderId',o.order_id,
    'created',o.created_at, 'requested',o.first_requested_at
  ) order by i.confirmed_at desc, i.draft_id), '[]'::jsonb)
  into items
  from public.allbiz_dsers_private_imports i
  join public.allbiz_catalog_products p on p.id=i.draft_id
  left join public.allbiz_dsers_private_orders o on o.draft_id=i.draft_id
  where i.seller_id=b.seller_id and i.bound_at=b.bound_at and i.dsers_store_id=b.dsers_store_id
    and i.confirmed_at is not null and i.channel_item is not null
    and p.seller_id=p_owner and not p.is_listed and p.kind='physical';
  return jsonb_build_object('state','ok','items',items);
end;
$$;
revoke all on function public.allbiz_dsers_private_items(text,text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.allbiz_dsers_private_items(text,text,uuid,uuid) to service_role;
