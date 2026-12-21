-- Unit amounts are EUR cents. Rates are basis points of the gross price or net VAT base.
-- Null means unknown. A hidden draft may have missing inputs.
create function allbiz_private.meets_profit_target(gross integer, costs jsonb)
returns boolean language plpgsql immutable security invoker set search_path = '' as $$
declare
  k text;
  fixed_cost bigint;
  fee bigint;
  vat bigint;
  goal bigint;
begin
  if gross is null or gross not between 1 and 10000000 or costs is null or
     jsonb_typeof(costs) is distinct from 'object' then return false; end if;
  foreach k in array array['buy','ship','extra','fee','vat','target'] loop
    if jsonb_typeof(costs->k) is distinct from 'number' or (costs->>k) !~ '^[0-9]{1,8}$'
       then return false; end if;
  end loop;
  fixed_cost := (costs->>'buy')::bigint + (costs->>'ship')::bigint + (costs->>'extra')::bigint;
  fee := (costs->>'fee')::bigint;
  vat := (costs->>'vat')::bigint;
  goal := (costs->>'target')::bigint;
  if goal < 1 or fee >= 10000 or vat > 10000 then return false; end if;
  -- Round both deductions up to a cent. No tax rate or processor fee is assumed.
  return gross - (gross*vat + 9999 + vat)/(10000+vat) - (gross*fee+9999)/10000
    >= fixed_cost + goal;
end;
$$;
revoke all on function allbiz_private.meets_profit_target(integer,jsonb) from public, anon;
grant execute on function allbiz_private.meets_profit_target(integer,jsonb) to authenticated, service_role;

alter table public.allbiz_catalog_products add column pricing jsonb,
  add constraint allbiz_pricing_shape check (pricing is null or
    (kind='physical' and jsonb_typeof(pricing)='object' and octet_length(pricing::text) <= 512
      and pricing - array['buy','ship','extra','fee','vat','target']::text[] = '{}'::jsonb)),
  add constraint allbiz_positive_physical_margin check (
    kind <> 'physical' or (not is_listed and pricing->>'target' is null)
    or allbiz_private.meets_profit_target(price_cents, pricing)
  );

-- Private supplier prices may be revised after a trial order. Keep the trial price immutable.
alter table public.allbiz_dsers_private_orders add column unit_at_order_cents integer
  check (unit_at_order_cents between 1 and 10000000);
CREATE OR REPLACE FUNCTION public.allbiz_dsers_private_items(p_seller text, p_incoming text, p_owner uuid, p_create uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
    insert into public.allbiz_dsers_private_orders (draft_id, unit_at_order_cents)
      select p.id,p.price_cents from public.allbiz_catalog_products p where p.id=p_create
      on conflict (draft_id) do nothing;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'item', case when allbiz_private.meets_profit_target(p.price_cents,p.pricing)
      then jsonb_set(i.channel_item,'{variants,0,price}',to_jsonb(p.price_cents::text))
      else i.channel_item end,
    'orderPrice', coalesce(o.unit_at_order_cents::text,i.channel_item#>>'{variants,0,price}'),
    'confirmed',i.confirmed_at, 'orderId',o.order_id,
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
$function$;

-- The public design projection must also exclude unchecked physical prices.
-- It continues to return only the existing public fields, never the seller's cost data.
CREATE OR REPLACE FUNCTION public.allbiz_public_shop(p_slug text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
select jsonb_build_object(
'name', b.design->>'name',
'headline', b.design->>'headline',
'description', b.design->>'description',
'about', b.design->>'about',
'contact', b.design->>'contact',
'shipping', b.design->>'shipping',
'banner', b.design->>'banner',
'bannerPhoto', b.design->>'bannerPhoto',
'products', coalesce((select jsonb_agg(jsonb_build_object('name',p.value->>'name','price',p.value->>'price','description',p.value->>'description','image',p.value->>'image')) from jsonb_array_elements(case when jsonb_typeof(b.design->'products')='array' then b.design->'products' else '[]'::jsonb end) as p(value)
  where case when p.value->>'price' ~ '^[0-9]{1,6}([.][0-9]{1,2})?$'
    then allbiz_private.meets_profit_target(((p.value->>'price')::numeric*100)::integer,p.value->'pricing')
    else false end), '[]'::jsonb))
from public.allbiz_shop_slugs s
join public.allbiz_shop_builder_backups b on b.user_id=s.user_id
where s.slug=p_slug and s.is_published is true
limit 1
$function$;
