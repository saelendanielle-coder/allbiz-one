import { handlePrivateInstallation } from "./install.mjs";
import { verifyDsersRequest } from "../_shared/dsers-signature.mjs";

const respond = (status) => new Response(null, { status });
const testSeller = Deno.env.get("DSERS_PRIVATE_STORE_ID");
const catalogOwner = Deno.env.get("DSERS_PRIVATE_CATALOG_OWNER");
const secret = Deno.env.get("DSERS_CHANNEL_CLIENT_SECRET");

Deno.serve(async (request) => {
  const url = new URL(request.url);
  if (url.pathname.endsWith("/install") || url.pathname.endsWith("/callback")) {
    return handlePrivateInstallation(request, {
      sellerId: testSeller, owner: catalogOwner, secret, env: (key) => Deno.env.get(key),
    });
  }
  const isStoreStatus = url.pathname.endsWith("/api/2023-07-01/stores/status");
  const isProductPush = url.pathname.endsWith("/api/2023-07-01/products/async-push");
  if (!isStoreStatus && !isProductPush) return respond(404);
  if (request.method !== (isStoreStatus ? "GET" : "POST")) return respond(405);
  if (!testSeller || !catalogOwner || !secret) return respond(503);

  const signedSellers = url.searchParams.getAll("sellerId");
  const timestamps = url.searchParams.getAll("timestamp");
  const timestamp = timestamps[0] ?? "";
  if (signedSellers.length !== 1 || signedSellers[0] !== testSeller || timestamps.length !== 1 ||
      !/^\d{10}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp) * 1000) > 300_000 ||
      !await verifyDsersRequest(url, secret)) return respond(401);

  const base = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!base || !serviceKey) return respond(503);

  if (isStoreStatus) return readStoreStatus(base, serviceKey);

  const reader = request.body?.getReader();
  if (!reader) return respond(400);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "";
  let bytes = 0;
  let payload;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 262_144) {
        await reader.cancel();
        return respond(413);
      }
      body += decoder.decode(value, { stream: true });
    }
    payload = JSON.parse(body + decoder.decode());
  } catch {
    return respond(400);
  }

  const product = payload?.product;
  const eventId = payload?.eventId;
  if (payload?.sellerId !== testSeller || typeof eventId !== "string" ||
      !eventId.trim() || eventId.length > 200 ||
      typeof product?.title !== "string" || !product.title.trim() ||
      product.currency !== "EUR" || !Array.isArray(product.variants) ||
      product.variants.length !== 1) return respond(400);

  const variant = product.variants[0];
  const price = variant?.price;
  const stock = variant?.stock;
  if (typeof price !== "string" || !/^\d{1,7}(\.\d{1,2})?$/.test(price) ||
      !Number.isInteger(stock) || stock < 0 || stock > 2_147_483_647 ||
      (variant.currency && variant.currency !== "EUR")) return respond(400);

  const priceCents = Math.round(Number(price) * 100);
  if (priceCents < 1) return respond(400);
  const id = await draftId(testSeller, eventId);
  try {
    const saved = await fetch(`${base}/rest/v1/allbiz_catalog_products?on_conflict=id`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "resolution=ignore-duplicates,return=minimal",
      },
      body: JSON.stringify({
        id,
        seller_id: catalogOwner,
        name: product.title.trim().slice(0, 200),
        description: typeof product.description === "string" ? product.description.slice(0, 4000) : "",
        kind: "physical",
        price_cents: priceCents,
        stock,
        is_listed: false,
      }),
    });
    return respond(saved.ok ? 200 : 503);
  } catch {
    return respond(503);
  }
});

async function readStoreStatus(base, serviceKey) {
  const url = new URL("/rest/v1/allbiz_dsers_private_bindings", base);
  url.searchParams.set("seller_id", `eq.${testSeller}`);
  url.searchParams.set("select", "seller_id");
  url.searchParams.set("limit", "1");
  try {
    const response = await fetch(url, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    });
    if (!response.ok) return respond(503);
    const bindings = await response.json();
    if (!Array.isArray(bindings)) return respond(503);
    return Response.json({
      status: bindings.length ? "STORE_STATUS_AVAILABLE" : "STORE_STATUS_UNBIND",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return respond(503);
  }
}

async function draftId(seller, eventId) {
  const input = new TextEncoder().encode(JSON.stringify(["dsers-private-product", seller, eventId]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  hash[6] = (hash[6] & 0x0f) | 0x80;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = Array.from(hash.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
