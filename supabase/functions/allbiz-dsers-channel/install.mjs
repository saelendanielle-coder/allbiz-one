import { bindDsersStore, createDsersAuthorizationUrl, readDsersAuthorizationCallback } from "./authorization.mjs";

const basePath = "/functions/v1/allbiz-dsers-channel";
const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

export async function handlePrivateInstallation(request, { sellerId, owner, secret, env }) {
  const url = new URL(request.url);
  const isStart = url.pathname.endsWith("/install");
  const responseHeaders = { ...headers };
  if (isStart) {
    responseHeaders["Access-Control-Allow-Origin"] = "https://saelendanielle-coder.github.io";
    responseHeaders["Access-Control-Allow-Headers"] = "authorization, apikey";
    responseHeaders["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: responseHeaders });
  }
  if (request.method !== (isStart ? "POST" : "GET")) {
    return new Response(null, { status: 405, headers: responseHeaders });
  }

  const base = env("SUPABASE_URL");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const clientId = env("DSERS_CHANNEL_CLIENT_ID");
  const domain = env("DSERS_PRIVATE_STORE_URL");
  if (!base || !serviceKey || !clientId || !domain || !sellerId || !owner || !secret) {
    return new Response("Private DSers setup is incomplete.", { status: 503, headers: responseHeaders });
  }
  const database = (path, options) => fetch(new URL(`/rest/v1/${path}`, base), {
    ...options,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  try {
    if (isStart) {
      const session = request.headers.get("Authorization");
      if (!session?.startsWith("Bearer ")) return new Response(null, { status: 401, headers: responseHeaders });
      const account = await fetch(new URL("/auth/v1/user", base), {
        headers: { apikey: serviceKey, Authorization: session },
      });
      if (!account.ok) return new Response(null, { status: 401, headers: responseHeaders });
      const user = await account.json();
      if (user.id !== owner || !user.email) return new Response(null, { status: 403, headers: responseHeaders });

      const state = crypto.randomUUID();
      const callbackUrl = new URL(`${basePath}/callback`, base).href;
      const authorizationUrl = await createDsersAuthorizationUrl({
        sellerId, clientId, email: user.email, callbackUrl, state, secret,
      });
      const saved = await database("allbiz_dsers_private_authorizations", {
        method: "POST",
        body: JSON.stringify({ state, seller_id: sellerId }),
      });
      if (!saved.ok) throw new Error("Could not save DSers authorization state");
      return Response.json({ authorizationUrl: authorizationUrl.href }, { headers: responseHeaders });
    }

    const state = url.searchParams.get("state");
    if (!/^[\da-f-]{36}$/.test(state ?? "") || !readDsersAuthorizationCallback(url, {
      state, expiresAt: Number.MAX_SAFE_INTEGER,
    })) return new Response("Invalid DSers confirmation.", { status: 400, headers: responseHeaders });

    const filters = new URLSearchParams({
      state: `eq.${state}`,
      seller_id: `eq.${sellerId}`,
      expires_at: `gt.${new Date().toISOString()}`,
    });
    const consumed = await database(`allbiz_dsers_private_authorizations?${filters}`, {
      method: "DELETE", headers: { Prefer: "return=representation" },
    });
    if (!consumed.ok) throw new Error("Could not verify DSers authorization state");
    const [pending] = await consumed.json();
    const code = readDsersAuthorizationCallback(url, pending && {
      state: pending.state, expiresAt: Date.parse(pending.expires_at),
    });
    if (!code) return new Response("DSers confirmation expired or already used.", { status: 400, headers: responseHeaders });

    const storeId = await bindDsersStore({
      code, clientId, secret,
      store: {
        sellerId, sellerName: "Albiz One privétest", domain,
        country: "BE", currency: "EUR", timezone: "Europe/Brussels",
      },
    });
    const saved = await database("allbiz_dsers_private_bindings?on_conflict=seller_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({ seller_id: sellerId, dsers_store_id: storeId, bound_at: new Date().toISOString() }),
    });
    if (!saved.ok) throw new Error("Could not save DSers store binding");
    return new Response(null, {
      status: 303, headers: { ...headers, Location: "https://www.dsers.com/application" },
    });
  } catch {
    return new Response("DSers could not complete the private store setup.", { status: 502, headers: responseHeaders });
  }
}
