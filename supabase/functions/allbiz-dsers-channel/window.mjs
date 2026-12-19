const site = "https://saelendanielle-coder.github.io";

export async function privateWindow(request, { base, serviceKey, owner, seller, ready }) {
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
  if (!base || !serviceKey || !owner || !seller || !ready) return error(503);
  const auth = request.headers.get("Authorization");
  if (!auth?.startsWith("Bearer ") || auth === "Bearer " + serviceKey) return error(401);
  try {
    const user = await fetch(new URL("/auth/v1/user", base), {
      headers: { apikey: serviceKey, Authorization: auth },
      signal: AbortSignal.timeout(5000), redirect: "error",
    });
    if (!user.ok) return error(user.status >= 500 ? 503 : 401);
    if ((await user.json())?.id !== owner) return error(403);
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
