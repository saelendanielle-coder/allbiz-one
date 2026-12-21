import { ownerOrder, privateItems, expectedPrice, readyToTest } from "./orders.mjs";
import { dsersToken, completePrivateDraft, syncPrivateProduct } from "./product.mjs";

const site = "https://saelendanielle-coder.github.io";

export async function privateWindow(request, config) {
  const { base, serviceKey, owner, seller, secret, clientId } = config;
  const headers = {
    "Access-Control-Allow-Origin": site,
    "Access-Control-Allow-Headers": "authorization, apikey",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
  const error = (status) => new Response(null, { status, headers });
  if (request.headers.get("Origin") !== site) return error(403);
  if (request.method === "OPTIONS") return error(204);
  const action = { GET: "status", POST: "start", DELETE: "close" }[request.method];
  if (!action) return error(405);
  if (!base || !serviceKey || !owner || !seller || !secret || !clientId) return error(503);
  const auth = request.headers.get("Authorization");
  if (!auth?.startsWith("Bearer ") || auth === "Bearer " + serviceKey) return error(401);
  try {
    const user = await fetch(new URL("/auth/v1/user", base), {
      headers: { apikey: serviceKey, Authorization: auth },
      signal: AbortSignal.timeout(5000), redirect: "error",
    });
    if (!user.ok) return error(user.status >= 500 ? 503 : 401);
    if ((await user.json())?.id !== owner) return error(403);
    const path = new URL(request.url).pathname;
    if (path.endsWith("/private-sync-product")) {
      if (request.method !== "POST") return error(405);
      const url = new URL(request.url);
      const draft = url.searchParams.get("draft");
      const expected = expectedPrice(url);
      if (!expected || !draft || url.searchParams.getAll("draft").length !== 1 ||
          !/^[0-9a-f-]{36}$/.test(draft)) return error(400);
      // The private RPC checks owner, store, binding, confirmation and listing.
      const data = await privateItems(config,seller);
      const row = data?.state === "ok" && data.items.find(r=>r.item?.productId === draft);
      if (!readyToTest(row) || row.priceCents !== expected) return error(409);
      const confirmation = await syncPrivateProduct(config, row.item);
      return Response.json({updated:true, ...confirmation, priceCents:row.priceCents},{headers});
    }
    if (path.endsWith("/private-retry")) {
      if (request.method !== "POST") return error(405);
      const status = await completePrivateDraft({
        base, serviceKey, clientId, secret, catalogOwner:owner, testSeller:seller
      });
      return Response.json({confirmed:status===200}, {status,headers});
    }
    if (path.endsWith("/private-check")) {
      if (request.method !== "POST") return error(405);
      const data = await privateItems(config,seller);
      if (data?.state !== "ok") return error(409);
      await dsersToken(config);
      return Response.json({ connected:true }, {headers});
    }
    if (path.endsWith("/private-order")) {
      if (request.method !== "GET" && request.method !== "POST") return error(405);
      return await ownerOrder(request,config,headers);
    }
    const db = await fetch(new URL("/rest/v1/rpc/allbiz_dsers_private_window", base), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json" },
      body: JSON.stringify({ p_seller: seller, p_action: action }),
    });
    if (!db.ok) return error(503);
    const result = await db.json();
    if (!["open","closed","unbound","pending","confirmed"].includes(result?.state)) return error(503);
    return Response.json({state: result.state, expiresAt: result.expiresAt,
      receivedAt: result.receivedAt, confirmedAt: result.confirmedAt}, {headers});
  } catch {
    return error(503);
  }
}
