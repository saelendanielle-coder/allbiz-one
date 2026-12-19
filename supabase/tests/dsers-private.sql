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
  update public.allbiz_dsers_private_imports set confirmed_at=now() where draft_id=saved;
  rec := public.allbiz_dsers_accept_private_push(sel,sel,eid,repeat('a',64),owner_id,testname,'',450,3);
  if rec->>'state' is distinct from 'done' then raise exception 'replay'; end if;
  rec := public.allbiz_dsers_accept_private_push(sel,sel,eid,repeat('b',64),owner_id,testname,'',450,3);
  if rec->>'state' is distinct from 'conflict' then raise exception 'mixed event'; end if;
  rec := public.allbiz_dsers_accept_private_push(sel,sel,'different-event',repeat('c',64),owner_id,testname,'',450,3);
  if rec->>'state' is distinct from 'closed' then raise exception 'consumed'; end if;
end $$;
select count(*) as drafts_created, bool_and(not is_listed) as hidden from public.allbiz_catalog_products where name='Test paperclips rollback';
rollback;
