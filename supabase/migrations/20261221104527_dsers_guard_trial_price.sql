CREATE OR REPLACE FUNCTION public.allbiz_dsers_private_items(p_seller text, p_incoming text, p_owner uuid, p_create uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  b public.allbiz_dsers_private_bindings%rowtype;
  items jsonb;
  can_order boolean;
begin
  select * into b from public.allbiz_dsers_private_bindings
    where seller_id = p_seller and p_incoming in (seller_id,dsers_store_id)
      and dsers_store_id <> '' for share;
  if not found then return '{"state":"unbound"}'::jsonb; end if;
  if p_create is not null then
    -- Hold the same product and binding until the immutable price is recorded.
    select allbiz_private.meets_profit_target(p.price_cents,p.pricing) into can_order
      from public.allbiz_dsers_private_imports i
      join public.allbiz_catalog_products p on p.id=i.draft_id
      where i.draft_id=p_create and i.seller_id=b.seller_id and i.dsers_store_id=b.dsers_store_id
        and i.bound_at=b.bound_at and i.confirmed_at is not null and i.channel_item is not null
        and i.channel_item->>'currency'='EUR' and i.channel_item->>'status'='Draft'
        and i.channel_item->>'productId'=p.id::text
        and i.channel_item#>>'{variants,0,variantId}'=p.id::text
        and i.channel_item#>'{variants,1}' is null
        and p.seller_id=p_owner and not p.is_listed and p.kind='physical' for share of i,p;
    if not found then return '{"state":"unavailable"}'::jsonb; end if;
    if can_order is not true then return '{"state":"pricing_required"}'::jsonb; end if;
    insert into public.allbiz_dsers_private_orders (draft_id, unit_at_order_cents)
      select p.id,p.price_cents from public.allbiz_catalog_products p where p.id=p_create
      on conflict (draft_id) do nothing;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    -- Owner-only information lives beside the provider item, never inside it.
    'priceReady', checked.ready,
    'priceCents', p.price_cents,
    'targetCents', case when checked.ready then p.pricing->'target' end,
    'baseCents', case when jsonb_typeof(p.pricing->'buy')='number'
          and jsonb_typeof(p.pricing->'ship')='number'
          and p.pricing->>'buy' ~ '^[0-9]{1,8}$' and p.pricing->>'ship' ~ '^[0-9]{1,8}$'
          then (p.pricing->>'buy')::integer + (p.pricing->>'ship')::integer end,
    'item', case when checked.ready
      then jsonb_set(i.channel_item,'{variants,0,price}',to_jsonb(p.price_cents::text))
      else i.channel_item end,
    'orderPrice', coalesce(o.unit_at_order_cents::text,i.channel_item#>>'{variants,0,price}'),
    'confirmed',i.confirmed_at, 'orderId',o.order_id,
    'created',o.created_at, 'requested',o.first_requested_at
  ) order by i.confirmed_at desc, i.draft_id), '[]'::jsonb)
  into items
  from public.allbiz_dsers_private_imports i
  join public.allbiz_catalog_products p on p.id=i.draft_id
  cross join lateral (select allbiz_private.meets_profit_target(p.price_cents,p.pricing) as ready) checked
  left join public.allbiz_dsers_private_orders o on o.draft_id=i.draft_id
  where i.seller_id=b.seller_id and i.bound_at=b.bound_at and i.dsers_store_id=b.dsers_store_id
    and i.confirmed_at is not null and i.channel_item is not null
    and p.seller_id=p_owner and not p.is_listed and p.kind='physical';
  return jsonb_build_object('state','ok','items',items);
end;
$function$;
-- Reject a stale amount displayed in another tab without ever using it as a new price.
create function public.allbiz_dsers_private_order_at_price(
  p_seller text, p_owner uuid, p_create uuid, p_expected integer
) returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.allbiz_catalog_products
   where id=p_create and seller_id=p_owner and price_cents=p_expected
     and kind='physical' and not is_listed for share;
  if not found then return '{"state":"price_changed"}'::jsonb; end if;
  return public.allbiz_dsers_private_items(p_seller,p_seller,p_owner,p_create);
end $$;
revoke all on function public.allbiz_dsers_private_order_at_price(text,uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.allbiz_dsers_private_order_at_price(text,uuid,uuid,integer) to service_role;
