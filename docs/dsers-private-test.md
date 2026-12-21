# DSers private draft test

The channel accepts one private draft per short-lived authorization. A DSers
product push signs only the query. A store status signature must never
authorize a product push. Never log queries, request bodies, or OAuth data.

1. Check the existing DSers binding and the draft in the DSers import list.
   Use one EUR variant. Disable listing, price updates and stock updates.
2. On the DSers private test page sign in to Albiz One as the catalog
   owner and click **Start privétest**. Only this owner may use the window
   endpoint. A second click reuses the active slot. The status button
   reads the latest result. Close unused slots with **Sluit test**.

   For a title-restricted test an operator can instead use the SQL below.
   Replace both placeholders with the configured seller and the exact plain-text
   title (trimmed and limited to 160 characters). Use parameter binding for input.
   The database expires the slot after 15 minutes. No client can create slots.

```sql
insert into public.allbiz_dsers_private_imports
    (seller_id, dsers_store_id, bound_at, expected_title)
select seller_id, dsers_store_id, bound_at, '<expected title>'
from public.allbiz_dsers_private_bindings b
where seller_id = '<configured seller>'
  and not exists (
    select 1 from public.allbiz_dsers_private_imports i
    where i.seller_id = b.seller_id and i.bound_at = b.bound_at
      and (i.received_at is not null or i.expires_at > now())
      and i.confirmed_at is null
  )
returning draft_id, expires_at;
```

3. Push once to the private test store. Expect HTTP 200 after the hidden draft,
   the DSers push-back response, and the receipt are all confirmed. Check
   My Products in DSers and verify the corresponding database row.

```sql
select i.received_at, i.confirmed_at, p.name, p.price_cents, p.stock, p.is_listed
from public.allbiz_dsers_private_imports i
left join public.allbiz_catalog_products p on p.id = i.draft_id
order by i.opened_at desc limit 1;
```

An unconfirmed receipt with a draft means delivery is uncertain. Check the
DSers event and the draft before any retry. A new push gets a new event ID.
Do not mark an event complete without provider confirmation. A repeat of the
same completed event and payload is acknowledged without a new draft or callback.

Run `node --test supabase/tests/dsers-private.test.mjs` for local checks.
Run `supabase/tests/dsers-private.sql` as a database operator for a rolled-back
smoke test. The tests do not contact DSers or place an order.

## Read-only order synchronization

Use the owner-only connection check to verify the app credential with DSers.
The result is a boolean. Tokens are never returned to the page. A successful
check does not prove that the private store has received a product.

Once DSers has acknowledged a draft, the owner can explicitly create one
unpaid, on-hold test order for it. No payment, stock deduction, customer
address, shipping action or supplier purchase is involved. Signed order and
product queries are restricted to the active binding and confirmed private
drafts. The isolated test order table is the only order source for this API.
A store rebind or publication of the draft removes it from query results.

Check the order sync in DSers. A first_requested_at timestamp shows that a
signed list request included the test order. Confirm that the TEST number is
visible in DSers before declaring the end-to-end test successful.

## Product options and retries

Keep prices in cents throughout the private import, confirmation and test order.
The import transaction stores the selected variant options and SKU on the receipt.
An owner retry reuses this snapshot, and a successful confirmation clears it.
Products without any options use `default` for both the name and value.
Ambiguous choices are rejected before creating a draft.

For an existing confirmed draft, use **Productgegevens bijwerken in DSers** on
the private test page. This sends a PUT for the same draft. Check the returned
`optionsVerified` flag to distinguish an echoed selection from an acknowledgement
without the full product. In DSers, verify the store and supplier variant under
**Basic Mapping** and reopen the saved mapping and unpaid test order. Do not
place a supplier order during this test.

Run `supabase/tests/dsers-options.sql` as a database operator to check a
failed confirmation followed by an owner retry. All test rows roll back.
