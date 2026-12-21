-- Transactional smoke test on an instance with a configured catalog owner.
begin;
select set_config('dsers_test.owner', (
  select id::text from auth.users where raw_app_meta_data ->> 'allbiz_role' = 'owner' limit 1
), true);
insert into public.allbiz_dsers_private_bindings (seller_id,dsers_store_id)
  values ('unit-test-only-dsers', '123456');

insert into public.allbiz_dsers_private_imports(seller_id,dsers_store_id,bound_at,expected_title)
select seller_id,dsers_store_id,bound_at,'Test paperclips rollback'
from public.allbiz_dsers_private_bindings where seller_id='unit-test-only-dsers' and dsers_store_id='123456';
set local role service_role;
do $$
declare
  owner_id uuid := current_setting('dsers_test.owner')::uuid;
  sel text := 'unit-test-only-dsers';
  testname text := 'Test paperclips rollback';
  eid text := gen_random_uuid()::text;
  rec jsonb;
  saved uuid;
  test_id uuid;
begin
  rec := public.allbiz_dsers_accept_private_push(sel,'wrong',eid,repeat('a',64),owner_id,testname,'',450,3);
  if rec->>'state' is distinct from 'unbound' then raise exception 'unbound'; end if;
  rec := public.allbiz_dsers_accept_private_push(sel,sel,eid,repeat('a',64),owner_id,'Other','',450,3);
  if rec->>'state' is distinct from 'closed' then raise exception 'wrong name'; end if;
  rec := public.allbiz_dsers_accept_private_push(sel,sel,eid,repeat('a',64),owner_id,testname,'',450,3);
  if rec->>'state' is distinct from 'created' then raise exception 'create'; end if;
  saved := (rec->>'id')::uuid;
  if not exists (select from public.allbiz_catalog_products where id=saved and seller_id=owner_id and not is_listed and price_cents=450 and stock=3 and kind='physical') then raise exception 'draft'; end if;
  rec := public.allbiz_dsers_accept_private_push(sel,sel,eid,repeat('a',64),owner_id,testname,'',450,3);
  if rec->>'state' is distinct from 'pending' then raise exception 'in flight'; end if;
  rec := public.allbiz_dsers_private_items(sel,sel,owner_id,saved);
  if rec->>'state' is distinct from 'unavailable' then raise exception 'unconfirmed'; end if;
  update public.allbiz_dsers_private_imports set confirmed_at=now(),
    channel_item=jsonb_build_object('productId',saved,'title',testname,'status','Draft','currency','EUR',
      'variants',jsonb_build_array(jsonb_build_object('variantId',saved,'price','450')))
    where draft_id=saved;
  rec := public.allbiz_dsers_private_items(sel,'other',owner_id,saved);
  if rec->>'state' is distinct from 'unbound' then raise exception 'unbound order'; end if;
  rec := public.allbiz_dsers_private_items(sel,sel,gen_random_uuid(),saved);
  if rec->>'state' is distinct from 'unavailable' then raise exception 'owner mismatch'; end if;
  if public.allbiz_dsers_private_items(sel,sel,owner_id,saved)->>'state' is distinct from 'pricing_required'
    then raise exception 'order without costs'; end if;
  update public.allbiz_catalog_products set pricing='{"buy":350,"ship":186}' where id=saved;
  rec := public.allbiz_dsers_private_items(sel,sel,owner_id,null);
  if rec#>>'{items,0,priceReady}' is distinct from 'false' or rec#>>'{items,0,baseCents}' is distinct from '536'
    or rec#>>'{items,0,priceCents}' is distinct from '450' then raise exception 'bad cost status'; end if;
  if public.allbiz_dsers_private_order_at_price(sel,owner_id,saved,450)->>'state' is distinct from 'pricing_required'
    then raise exception 'order without target'; end if;
  if exists(select from public.allbiz_dsers_private_orders where draft_id=saved) then raise exception 'premature order'; end if;
  update public.allbiz_catalog_products set pricing='{"buy":350,"ship":186,"extra":0,"vat":0,"fee":0,"target":500}',price_cents=1036 where id=saved;
  if public.allbiz_dsers_private_order_at_price(sel,owner_id,saved,450)->>'state' is distinct from 'price_changed'
    then raise exception 'stale old quote'; end if;
  if exists(select from public.allbiz_dsers_private_orders where draft_id=saved) then raise exception 'stale insertion'; end if;
  rec := public.allbiz_dsers_private_order_at_price(sel,owner_id,saved,1036);
  if rec#>>'{items,0,orderPrice}' is distinct from '1036' or rec#>>'{items,0,priceReady}' is distinct from 'true'
    or rec#>>'{items,0,targetCents}' is distinct from '500' or rec#>>'{items,0,item,variants,0,price}' is distinct from '1036'
    then raise exception 'wrong price'; end if;
  test_id := (rec#>>'{items,0,orderId}')::uuid;
  if test_id is null then raise exception 'missing order'; end if;
  rec := public.allbiz_dsers_private_items(sel,'123456',owner_id,saved);
  if (rec#>>'{items,0,orderId}')::uuid is distinct from test_id then raise exception 'duplicate'; end if;
  update public.allbiz_catalog_products set price_cents=1220 where id=saved;
  rec := public.allbiz_dsers_private_items(sel,sel,owner_id,null);
  if rec#>>'{items,0,orderPrice}' is distinct from '1036' or rec#>>'{items,0,item,variants,0,price}' is distinct from '1220'
    or (rec#>'{items,0,item}') ?| array['priceReady','pricing','baseCents','targetCents'] then raise exception 'order change or cost leak'; end if;
  update public.allbiz_dsers_private_orders set first_requested_at=now() where order_id=test_id;
  rec := public.allbiz_dsers_private_items(sel,sel,owner_id,null);
  if jsonb_array_length(rec->'items') <> 1 or rec#>>'{items,0,requested}' is null then raise exception 'order not served'; end if;
  update public.allbiz_catalog_products set is_listed=true where id=saved;
  if public.allbiz_dsers_private_items(sel,sel,owner_id,null)->'items' is distinct from '[]'::jsonb then raise exception 'listing leak'; end if;
  update public.allbiz_catalog_products set is_listed=false where id=saved;
  rec := public.allbiz_dsers_accept_private_push(sel,sel,eid,repeat('a',64),owner_id,testname,'',450,3);
  if rec->>'state' is distinct from 'done' then raise exception 'replay'; end if;
  rec := public.allbiz_dsers_accept_private_push(sel,sel,eid,repeat('b',64),owner_id,testname,'',450,3);
  if rec->>'state' is distinct from 'conflict' then raise exception 'mixed event'; end if;
  rec := public.allbiz_dsers_accept_private_push(sel,sel,'different-event',repeat('c',64),owner_id,testname,'',450,3);
  if rec->>'state' is distinct from 'closed' then raise exception 'consumed'; end if;
end $$;
select (select count(*) from public.allbiz_dsers_private_orders o join public.allbiz_catalog_products d on d.id=o.draft_id where d.name='Test paperclips rollback') as test_orders, count(*) as drafts_created, bool_and(not is_listed) as hidden from public.allbiz_catalog_products where name='Test paperclips rollback';
rollback;
begin;
insert into public.allbiz_dsers_private_bindings (seller_id,dsers_store_id)
  values ('unit-test-dsers-window', '123456');
set local role service_role;
do $$
declare
  s text := 'unit-test-dsers-window';
  r jsonb;
begin
  if public.allbiz_dsers_private_window('unknown-test','start')->>'state' is distinct from 'unbound' then raise exception 'unbound'; end if;
  if public.allbiz_dsers_private_window(s,'status')->>'state' is distinct from 'closed' then raise exception 'initial'; end if;
  r := public.allbiz_dsers_private_window(s,'start');
  if r->>'state' is distinct from 'open' or (r->>'expiresAt')::timestamptz <> now()+interval '15 minutes' then raise exception 'not open'; end if;
  if public.allbiz_dsers_private_window(s,'start') is distinct from r then raise exception 'duplicate'; end if;
  if (select count(*) from public.allbiz_dsers_private_imports where seller_id=s) <> 1 then raise exception 'slots'; end if;
  if public.allbiz_dsers_private_window(s,'close')->>'state' is distinct from 'closed' then raise exception 'close'; end if;
end $$;
select count(*) as windows, bool_and(expires_at <= clock_timestamp()) as closed from public.allbiz_dsers_private_imports where seller_id='unit-test-dsers-window';
rollback;
