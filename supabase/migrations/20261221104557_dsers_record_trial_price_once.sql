-- Match the existing per-column insert grant on draft_id. No UPDATE grant on the price.
grant insert (unit_at_order_cents) on public.allbiz_dsers_private_orders to service_role;
