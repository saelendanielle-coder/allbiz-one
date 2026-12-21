begin;
do $$
declare
  owner_id uuid := (select id from auth.users where raw_app_meta_data ->> 'allbiz_role' = 'owner' limit 1);
  input jsonb := '{"buy":350,"ship":186,"extra":0,"vat":0,"fee":0,"target":500}';
  bad jsonb;
  draft uuid;
  blocked boolean;
begin
  if owner_id is null then raise exception 'Missing fixture owner'; end if;
  insert into public.allbiz_catalog_products(seller_id, name, kind, price_cents, is_listed)
    values(owner_id, 'Margin check rollback', 'physical', 342, false) returning id into draft;
  foreach bad in array array[null::jsonb,input-'ship',input-'buy',input-'vat',input-'fee',input-'extra',
      input-'target',input||'{"target":0}',input||'{"target":-1}',input||'{"fee":10000}',input||'{"vat":-1}',
      input||'{"ship":"0"}',input||'{"buy":null}',input||'{"extra":-1}',input||'{"target":0.1}'] loop
    blocked := false;
    begin
      update public.allbiz_catalog_products set is_listed=true, price_cents=1036,pricing=bad where id=draft;
    exception when check_violation then blocked := true; end;
    if not blocked then raise exception 'Incomplete costs allowed'; end if;
  end loop;
  if allbiz_private.meets_profit_target(342,input) or allbiz_private.meets_profit_target(536,input)
      or allbiz_private.meets_profit_target(1035,input) then raise exception 'Bad price'; end if;
  update public.allbiz_catalog_products set price_cents=1036,pricing=input,is_listed=true where id=draft;
  blocked:=false;
  begin
    update public.allbiz_catalog_products set price_cents=1035 where id=draft;
  exception when check_violation then blocked:=true; end;
  if not blocked then raise exception 'Price cut allowed'; end if;
  blocked:=false;
  begin
    update public.allbiz_catalog_products set pricing=input||'{"ship":187}' where id=draft;
  exception when check_violation then blocked:=true; end;
  if not blocked then raise exception 'Cost change allowed'; end if;
  if allbiz_private.meets_profit_target(1036, input||'{"vat":2100,"fee":290}')
      then raise exception 'Tax or processing fee ignored'; end if;
end $$;
select count(*) as checked, bool_and(is_listed) as valid_passed from public.allbiz_catalog_products where name='Margin check rollback';
rollback;
