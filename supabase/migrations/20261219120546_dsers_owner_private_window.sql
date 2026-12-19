-- Only the owner-verified Edge Function can create a one-product window.
grant insert (seller_id, dsers_store_id, bound_at) on public.allbiz_dsers_private_imports to service_role;
create function public.allbiz_dsers_private_window(p_seller text, p_action text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  binding public.allbiz_dsers_private_bindings%rowtype;
  slot public.allbiz_dsers_private_imports%rowtype;
begin
  if p_action is null or p_action not in ('status','start','close') then
    raise exception 'Invalid action';
  end if;
  select * into binding from public.allbiz_dsers_private_bindings
    where seller_id = p_seller and dsers_store_id <> '' for update;
  if not found then return '{"state":"unbound"}'::jsonb; end if;
  select * into slot from public.allbiz_dsers_private_imports
    where seller_id = binding.seller_id and dsers_store_id = binding.dsers_store_id
      and bound_at = binding.bound_at
    order by opened_at desc limit 1 for update;
  if slot.received_at is not null and slot.confirmed_at is null then
    return jsonb_build_object('state','pending','receivedAt',slot.received_at);
  end if;
  if slot.received_at is null and slot.expires_at > now() then
    if p_action = 'close' then
      update public.allbiz_dsers_private_imports
      set expires_at = greatest(slot.opened_at + interval '1 microsecond', now())
      where draft_id = slot.draft_id;
      return '{"state":"closed"}'::jsonb;
    end if;
    return jsonb_build_object('state','open','expiresAt',slot.expires_at);
  end if;
  if p_action = 'start' then
    insert into public.allbiz_dsers_private_imports(seller_id,dsers_store_id,bound_at)
      values(binding.seller_id,binding.dsers_store_id,binding.bound_at) returning * into slot;
    return jsonb_build_object('state','open','expiresAt',slot.expires_at);
  end if;
  if slot.confirmed_at is not null then
    return jsonb_build_object('state','confirmed','confirmedAt',slot.confirmed_at);
  end if;
  return '{"state":"closed"}'::jsonb;
end;
$$;
revoke all on function public.allbiz_dsers_private_window(text,text) from public, anon, authenticated;
grant execute on function public.allbiz_dsers_private_window(text,text) to service_role;
