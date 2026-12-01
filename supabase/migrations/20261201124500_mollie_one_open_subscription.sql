-- Reserve the checkout slot before a payment is created at Mollie.
create unique index allbiz_mollie_one_open_subscription_per_user
  on public.allbiz_mollie_subscriptions (user_id)
  where status in ('active', 'pending', 'awaiting_first_payment');
