-- Preserve the option selection in the same transaction as the private receipt.
-- Installations predating retries also need the two retry bookkeeping fields.
alter table public.allbiz_dsers_private_imports
  add column if not exists last_confirmation_attempt timestamptz,
  add column if not exists pending_sku text,
  add column pending_detail jsonb
    check (pending_detail is null or (jsonb_typeof(pending_detail) = 'object'
      and octet_length(pending_detail::text) <= 65536));

create function public.allbiz_dsers_accept_private_product(
  p_seller text, p_incoming text, p_event text, p_hash text, p_owner uuid,
  p_title text, p_description text, p_cents integer, p_stock integer, p_sku text, p_detail jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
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
      set pending_sku=left(p_sku,128), pending_detail=p_detail
      where draft_id=(receipt->>'id')::uuid and seller_id=p_seller and event_id=p_event
        and confirmed_at is null and channel_item is null;
    if not found then raise exception 'Missing private draft'; end if;
  end if;
  return receipt;
end;
$$;
revoke all on function public.allbiz_dsers_accept_private_product(text,text,text,text,uuid,text,text,integer,integer,text,jsonb) from public, anon, authenticated;
grant execute on function public.allbiz_dsers_accept_private_product(text,text,text,text,uuid,text,text,integer,integer,text,jsonb) to service_role;

-- Retry the same hidden draft and return exactly the original normalized selection.
CREATE OR REPLACE FUNCTION public.allbiz_dsers_claim_confirmation(p_seller text, p_owner uuid, p_draft uuid DEFAULT NULL::uuid, p_sku text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql SECURITY INVOKER
 SET search_path TO ''
AS $function$
declare
  item record;
begin
  if p_seller is null or p_owner is null then return null; end if;
  select i.draft_id,i.event_id,i.last_confirmation_attempt,i.pending_sku,i.pending_detail,p.name,p.description,p.price_cents,p.stock
    into item from public.allbiz_dsers_private_imports i
    inner join public.allbiz_dsers_private_bindings b on i.seller_id=b.seller_id and i.dsers_store_id=b.dsers_store_id and i.bound_at=b.bound_at
    inner join public.allbiz_catalog_products p on i.draft_id=p.id
    where i.seller_id=p_seller and i.received_at is not null and i.confirmed_at is null and i.channel_item is null
      and p.kind='physical' and not p.is_listed and p.seller_id=p_owner and p.stock between 0 and 1000000
      and p.price_cents between 1 and 10000000 and i.event_id is not null
      and (p_draft is null or p_draft=i.draft_id)
      and not exists(select 1 from public.allbiz_dsers_private_orders o where o.draft_id=i.draft_id)
      and not exists(select 1 from public.allbiz_dsers_private_imports other where other.seller_id=i.seller_id and other.opened_at>i.opened_at)
    order by i.opened_at desc limit 1 for update of i;
  if not found or item.last_confirmation_attempt > now() - interval '30 seconds' then return null; end if;
  update public.allbiz_dsers_private_imports set last_confirmation_attempt=now(),
    pending_sku=coalesce(pending_sku,case when p_draft is not null then left(p_sku,128) end)
    where draft_id=item.draft_id;
  return jsonb_build_object('id',item.draft_id,'event',item.event_id,'title',item.name,'description',item.description,
    'detail',item.pending_detail,'cents',item.price_cents,'stock',item.stock,'sku',coalesce(item.pending_sku,case when p_draft is not null then left(p_sku,128) end));
end;
$function$;
revoke all on function public.allbiz_dsers_claim_confirmation(text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.allbiz_dsers_claim_confirmation(text,uuid,uuid,text) to service_role;
