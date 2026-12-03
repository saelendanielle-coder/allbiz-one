import { signDsersAuthorizationQuery } from "../_shared/dsers-signature.mjs";

export async function createDsersAuthorizationUrl({ sellerId, clientId, email, callbackUrl, state, secret, now = Date.now() }) {
  const callback = new URL(callbackUrl);
  if (callback.protocol !== "https:" || callback.username || callback.password || callback.hash) {
    throw new TypeError("DSers requires a secure callback URL");
  }
  if (![sellerId, clientId, email, state, secret].every((value) => typeof value === "string" && value.trim())) {
    throw new TypeError("Missing DSers authorization parameters");
  }

  const url = new URL("https://www.dsers.com/application/auth_check");
  url.searchParams.set("seller_id", sellerId);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("email", email);
  url.searchParams.set("redirect_url", callback.href);
  url.searchParams.set("state", state);
  url.searchParams.set("timestamp", String(Math.floor(now / 1000)));
  const signature = await signDsersAuthorizationQuery(url.searchParams, secret);
  url.searchParams.set("sign", signature);
  return url;
}

export function readDsersAuthorizationCallback(callbackUrl, pendingAuthorization, now = Date.now()) {
  if (!pendingAuthorization?.state || !Number.isFinite(pendingAuthorization.expiresAt) ||
      pendingAuthorization.expiresAt <= now) return null;

  const query = new URL(callbackUrl).searchParams;
  if (query.has("error")) return null;

  const states = query.getAll("state");
  const codes = query.getAll("code");
  if (states.length !== 1 || states[0] !== pendingAuthorization.state ||
      codes.length !== 1 || !codes[0].trim() || codes[0].length > 4096) return null;

  return codes[0];
}

const platformOrigin = "https://open-dsers-seller-api-gw.dsers.com";

export async function bindDsersStore({ code, clientId, secret, store }, request = fetch) {
  async function post(path, headers, body) {
    const response = await request(new URL(path, platformOrigin), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { Accept: "application/json", ...headers },
      body,
    });
    if (!response.ok) throw new Error(`DSers API returned HTTP ${response.status} for ${path}`);
    return response.json();
  }

  const app = await post("/api/v1/oauth2/token", {
    "Content-Type": "application/x-www-form-urlencoded",
  }, new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: secret,
  }));

  if (typeof app.access_token !== "string" || !app.access_token.trim()) {
    throw new Error("DSers returned no application access token");
  }

  const headers = {
    Authorization: `Bearer ${app.access_token}`,
    "Content-Type": "application/json",
  };
  const user = await post("/api/2023-07-01/users/token", headers, JSON.stringify({ code }));
  if (typeof user.accessToken !== "string" || !user.accessToken.trim()) {
    throw new Error("DSers returned no user access token");
  }

  const binding = await post("/api/2023-07-01/users/bind", headers, JSON.stringify({
    ...store,
    accessToken: user.accessToken,
  }));
  if (typeof binding.id !== "string" || !binding.id.trim()) {
    throw new Error("DSers returned no linked store ID");
  }
  return binding.id;
}
