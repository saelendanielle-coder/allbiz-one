-- Verify option recovery using a disposable binding, then roll everything back.
begin;
select set_config('dsers_test.owner', (
  select id::text from auth.users where raw_app_meta_data ->> 'allbiz_role' = 'owner' limit 1
), true);
insert into public.allbiz_dsers_private_bindings(seller_id,dsers_store_id)
  values ('unit-test-only-dsers-options','9898999');
set local role service_role;
do $$
declare
  owner_id uuid := current_setting('dsers_test.owner')::uuid;
  s text := 'unit-test-only-dsers-options';
  eid text := gen_random_uuid()::text;
  rec jsonb;
  saved uuid;
  detail jsonb := '{"options":[{"optionId":"opt-1","name":"Color","values":[{"name":"300pcs","valueId":"val-1"}]}],"links":[{"optionName":"Color","optionId":"opt-1","valueName":"300pcs","valueId":"val-1"}],"title":"300pcs"}';
begin
  if public.allbiz_dsers_private_window(s,'start')->>'state' is distinct from 'open' then raise exception 'window'; end if;
  rec:=public.allbiz_dsers_accept_private_product(s,'9898999',eid,repeat('b',64),owner_id,'Rollback clips','',342,7,'test-sku',detail||'{"supplierCost":"350"}');
  if rec->>'state' is distinct from 'created' then raise exception 'save'; end if;
  saved:=(rec->>'id')::uuid;
  if not exists(select 1 from public.allbiz_dsers_costs c join public.allbiz_catalog_products p on p.id=c.product_id
    where c.product_id=saved and c.variant_label='300pcs' and c.raw_cost='350' and c.country_code is null
      and c.buy_cents is null and c.ship_cents is null and p.pricing is null and p.price_cents=342 and not p.is_listed)
    then raise exception 'supplier and retail price not separated'; end if;
  rec:=public.allbiz_dsers_claim_confirmation(s,owner_id,saved,null);
  if rec->'detail' is distinct from detail or rec->>'sku' is distinct from 'test-sku' then raise exception 'first confirmation'; end if;
  if public.allbiz_dsers_claim_confirmation(s,owner_id,null,null) is not null then raise exception 'repeat too soon'; end if;
  update public.allbiz_dsers_private_imports set last_confirmation_attempt=now()-interval '31 seconds' where draft_id=saved;
  rec:=public.allbiz_dsers_claim_confirmation(s,owner_id,null,null);
  if rec->'detail' is distinct from detail or rec->>'sku' is distinct from 'test-sku'
     or rec->>'cents' is distinct from '342' or rec->>'stock' is distinct from '7'
     or rec->>'event' is distinct from eid or rec->>'id' is distinct from saved::text then raise exception 'retry data'; end if;
  update public.allbiz_dsers_private_imports set confirmed_at=now(),pending_detail=null,pending_sku=null,
    channel_item=jsonb_build_object('productId',saved,'status','Draft','currency','EUR','options',detail->'options',
      'variants',jsonb_build_array(jsonb_build_object('variantId',saved,'price','342','options',detail->'links')))
    where draft_id=saved;
  rec:=public.allbiz_dsers_private_items(s,s,owner_id,null);
  if rec#>'{items,0,item,options}' is distinct from detail->'options' or
     rec#>'{items,0,item,variants,0,options}' is distinct from detail->'links' then raise exception 'readback'; end if;
  rec:=public.allbiz_dsers_accept_private_product(s,s,eid,repeat('b',64),owner_id,'Rollback clips','',342,7,'test-sku',detail);
  if rec->>'state' is distinct from 'done' then raise exception 'duplicate'; end if;
  if (select raw_cost from public.allbiz_dsers_costs where product_id=saved) is distinct from '350'
     then raise exception 'duplicate changed supplier cost'; end if;
end $$;
select count(*) as drafts, bool_and(not p.is_listed) as hidden,
       bool_and(i.pending_detail is null) as pending_cleared, count(o.order_id) as orders
from public.allbiz_dsers_private_imports i join public.allbiz_catalog_products p on i.draft_id=p.id
left join public.allbiz_dsers_private_orders o on o.draft_id=i.draft_id
where i.seller_id='unit-test-only-dsers-options';
rollback;
