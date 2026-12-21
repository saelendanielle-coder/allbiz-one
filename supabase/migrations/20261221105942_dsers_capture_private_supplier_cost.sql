-- Keep provider input outside catalog pricing and the channel product.
-- An import does not certify the destination, whether shipping is included, or the unit.
create table public.allbiz_dsers_costs (
  product_id uuid primary key references public.allbiz_catalog_products(id) on delete cascade,
  variant_label text check (char_length(variant_label)<=160),
  raw_cost text check (raw_cost ~ '^[0-9]{1,8}([.][0-9]{1,2})?$' and raw_cost ~ '[1-9]'),
  captured_at timestamptz not null default now(),
  country_code text check (country_code ~ '^[A-Z]{2}$'),
  shipping_method text check (char_length(shipping_method) between 1 and 150),
  buy_cents integer check (buy_cents between 1 and 10000000),
  ship_cents integer check (ship_cents between 0 and 10000000),
  constraint allbiz_dsers_reference_complete check (
    num_nonnulls(country_code,shipping_method,buy_cents,ship_cents) in (0,4)
  )
);
alter table public.allbiz_dsers_costs enable row level security;
revoke all on public.allbiz_dsers_costs from public, anon, authenticated, service_role;
grant select on public.allbiz_dsers_costs to authenticated, service_role;
grant insert (product_id,variant_label,raw_cost) on public.allbiz_dsers_costs to service_role;
create policy allbiz_dsers_costs_read_own on public.allbiz_dsers_costs
for select to authenticated using (exists (
  select 1 from public.allbiz_catalog_products p
  where p.id=product_id and p.kind='physical' and p.seller_id=(select auth.uid())
));
CREATE OR REPLACE FUNCTION public.allbiz_dsers_accept_private_product(p_seller text, p_incoming text, p_event text, p_hash text, p_owner uuid, p_title text, p_description text, p_cents integer, p_stock integer, p_sku text, p_detail jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  receipt jsonb;
begin
  if p_detail is null or jsonb_typeof(p_detail->'options') is distinct from 'array'
     or jsonb_typeof(p_detail->'links') is distinct from 'array'
     or jsonb_array_length(p_detail->'options')=0
     or jsonb_array_length(p_detail->'options')<>jsonb_array_length(p_detail->'links') then
    raise exception 'Missing private option data';
  end if;
  receipt := public.allbiz_dsers_accept_private_push(
    p_seller,p_incoming,p_event,p_hash,p_owner,p_title,p_description,p_cents,p_stock);
  if receipt->>'state'='created' then
    update public.allbiz_dsers_private_imports
      set pending_sku=left(p_sku,128), pending_detail=p_detail-'supplierCost'
      where draft_id=(receipt->>'id')::uuid and seller_id=p_seller and event_id=p_event
        and confirmed_at is null and channel_item is null;
    if not found then raise exception 'Missing private draft'; end if;
    -- Only a new import can write a supplier observation. Retries reuse it.
    insert into public.allbiz_dsers_costs(product_id,variant_label,raw_cost)
      values ((receipt->>'id')::uuid, left(p_detail->>'title',160),
        case when jsonb_typeof(p_detail->'supplierCost')='string'
          and p_detail->>'supplierCost' ~ '^[0-9]{1,8}([.][0-9]{1,2})?$'
          and p_detail->>'supplierCost' ~ '[1-9]' then p_detail->>'supplierCost' end);
  end if;
  return receipt;
end;
$function$;
