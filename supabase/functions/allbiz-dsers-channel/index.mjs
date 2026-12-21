import { channelRead, servePrivateRead } from "./orders.mjs";
import { privateWindow } from "./window.mjs";
import { handlePrivateInstallation } from "./install.mjs";
import { verifyDsersRequest } from "../_shared/dsers-signature.mjs";
import { receivePrivateProduct } from "./product.mjs";

const respond = (status) => new Response(null, { status });
const testSeller = Deno.env.get("DSERS_PRIVATE_STORE_ID");
const catalogOwner = Deno.env.get("DSERS_PRIVATE_CATALOG_OWNER");
const secret = Deno.env.get("DSERS_CHANNEL_CLIENT_SECRET");

Deno.serve(async (request) => {
  const url = new URL(request.url);
  if (["/private-import","/private-order","/private-check","/private-retry","/private-sync-product"].some(s => url.pathname.endsWith(s))) {
    return privateWindow(request, {
      base: Deno.env.get("SUPABASE_URL"), serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
      owner: catalogOwner, seller: testSeller, secret, clientId: Deno.env.get("DSERS_CHANNEL_CLIENT_ID"),
    });
  }
  if (url.pathname.endsWith("/install") || url.pathname.endsWith("/callback")) {
    return handlePrivateInstallation(request, {
      sellerId: testSeller, owner: catalogOwner, secret, env: (key) => Deno.env.get(key),
    });
  }
  const isStoreStatus = url.pathname.endsWith("/api/2023-07-01/stores/status");
  const isProductPush = url.pathname.endsWith("/api/2023-07-01/products/async-push");
  const route = channelRead(url.pathname);
  if (!isStoreStatus && !isProductPush && !route) return respond(404);
  const fail = isStoreStatus ? unavailable : respond;
  if (request.method !== (isProductPush ? "POST" : "GET")) return fail(405, "method not allowed");
  if (!testSeller || !catalogOwner || !secret) return fail(503);

  const base = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!base || !serviceKey) return fail(503);

  if (route) return servePrivateRead(request, {
    seller:testSeller, owner:catalogOwner, base, serviceKey, secret,
    clientId:Deno.env.get("DSERS_CHANNEL_CLIENT_ID"),
  },route);
  if (isProductPush) {
    return receivePrivateProduct(request, {
      testSeller, catalogOwner, secret, base, serviceKey,
      clientId: Deno.env.get("DSERS_CHANNEL_CLIENT_ID"),
    });
  }

  // GetStoresStatus signs the seller in the URL. Keep its checks separate
  // from the sign-only request used for private product imports.
  const sellers = url.searchParams.getAll("sellerId");
  if (!sellers[0]?.trim()) return unavailable(400, "sellerId is required");
  const dates = url.searchParams.getAll("timestamp");
  const statusOnly = dates.length === 0 &&
    [...url.searchParams.keys()].every((key) => key === "sellerId" || key === "sign");
  const fresh = dates.length === 1 && /^\d{10}$/.test(dates[0]) &&
    Math.abs(Date.now() - Number(dates[0]) * 1000) <= 300_000;
  if (sellers.length !== 1 || (!statusOnly && !fresh) || !await verifyDsersRequest(url, secret)) {
    return unavailable(401, "unauthorized");
  }
  return readStoreStatus(base, serviceKey, sellers[0]);
});

// DSers GetStoresStatus always carries both fields, even for an empty message.
function storeStatus(status, message, httpStatus = 200) {
  return Response.json({ status, message }, {
    status: httpStatus, headers: { "Cache-Control": "no-store" },
  });
}

function unavailable(httpStatus, message = "store is unavailable") {
  return storeStatus("STORE_STATUS_UNAVAILABLE", message, httpStatus);
}

async function readStoreStatus(base, serviceKey, incomingSeller) {
  try {
    const url = new URL("/rest/v1/allbiz_dsers_private_bindings", base);
    url.searchParams.set("seller_id", `eq.${testSeller}`);
    url.searchParams.set("select", "seller_id,dsers_store_id");
    url.searchParams.set("limit", "1");
    const response = await fetch(url, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    if (!response.ok) return unavailable(503);
    const bindings = await response.json();
    if (!Array.isArray(bindings)) return unavailable(503);
    if (incomingSeller !== testSeller && bindings[0]?.dsers_store_id !== incomingSeller) {
      return unavailable(401, "unauthorized");
    }
    if (!bindings.length) return storeStatus("STORE_STATUS_UNBIND", "store is unbound");
    const binding = bindings[0];
    if (binding?.seller_id !== testSeller || typeof binding.dsers_store_id !== "string" ||
        !binding.dsers_store_id.trim()) return unavailable(503);
    return storeStatus("STORE_STATUS_AVAILABLE", "");
  } catch {
    return unavailable(503);
  }
}
