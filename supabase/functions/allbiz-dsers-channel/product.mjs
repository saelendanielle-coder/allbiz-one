import { verifyDsersRequest } from "../_shared/dsers-signature.mjs";

const origin = "https://open-dsers-seller-api-gw.dsers.com";
const endpoint = "/api/2023-07-01/products/async-push";
const reply = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const bounded = (s, n) => typeof s === "string" && s.length > 0 &&
  s.length <= n && s === s.trim() && !/[\u0000-\u001f\u007f]/.test(s);
const plain = (s, n) => typeof s !== "string" ? "" : Array.from(s
  .replace(/<[^<>]{0,4096}>/g, " ").replace(/[<>\u0000-\u001f\u007f]/g, " ")
  .replace(/\s+/g, " ").trim()).slice(0, n).join("");

async function readProduct(request) {
  const reader = request.body?.getReader();
  if (!reader) return reply(400);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let raw = "";
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 262144) {
        await reader.cancel();
        return reply(413);
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
    return { data: JSON.parse(raw), raw };
  } catch {
    return reply(400);
  } finally {
    reader.releaseLock();
  }
}

function normalize(product) {
  if (product?.currency !== "EUR" || !Array.isArray(product.variants) ||
      product.variants.length !== 1) return null;
  const title = plain(product.title, 160);
  const v = product.variants[0];
  if (Array.from(title).length < 2 || !v || (v.currency && v.currency !== "EUR") ||
      !Number.isInteger(v.stock) || v.stock < 0 || v.stock > 1000000 ||
      typeof v.price !== "string" || !/^\d{1,7}(?:\.\d{1,2}0{0,6})?$/.test(v.price)) return null;
  const [whole, fraction = ""] = v.price.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
  if (cents < 1 || cents > 10000000) return null;
  return { title, description: plain(product.description, 2000), cents,
    stock: v.stock, sku: plain(v.sku, 128) };
}

async function database(config, path, body, method = "POST") {
  const response = await fetch(new URL("/rest/v1/" + path, config.base), {
    method, redirect: "error", signal: AbortSignal.timeout(5000),
    headers: {
      apikey: config.serviceKey, Authorization: "Bearer " + config.serviceKey,
      "Content-Type": "application/json",
      ...(method === "PATCH" ? { Prefer: "return=representation" } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("database unavailable");
  return response.json();
}

// Report only the local draft created for this event. Never use a caller's
// destination, owner, listing status, price updates or fulfillment settings.
export async function dsersToken(config) {
  const auth = await fetch(origin + "/api/v1/oauth2/token", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials",
      client_id: config.clientId, client_secret: config.secret }),
  });
  if (!auth.ok) throw new Error("token unavailable");
  const token = (await auth.json())?.access_token;
  if (!bounded(token, 16384)) throw new Error("token unavailable");
  return token;
}

async function confirmDraft(config, eventId, id, fields) {
  const token = await dsersToken(config);
  const product = { productId: id, title: fields.title, description: fields.description,
        currency: "EUR", status: "Draft", options: [],
        variants: [{ variantId: id, sku: fields.sku || id, currency: "EUR",
          price: (fields.cents / 100).toFixed(2), stock: fields.stock, options: [] }],
      };
  const result = await fetch(origin + "/api/2023-07-01/products/push-back", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      sellerId: config.testSeller, eventId, reason: "", errMsg: "",
      product,
    }),
  });
  if (result.status !== 200) {
    console.warn("DSers private confirmation HTTP", result.status);
    throw new Error("confirmation failed");
  }
  const body = (await result.text()).trim();
  if (body) {
    const data = JSON.parse(body);
    if (!data || data.error || data.reason || data.errMsg || data.success === false ||
        (data.code != null && ![0, "0", 200, "200", "OK", "SUCCESS"].includes(data.code))) {
      throw new Error("negative confirmation");
    }
  }
  return product;
}

export async function receivePrivateProduct(request, config) {
  const url = new URL(request.url);
  if (![endpoint, "/allbiz-dsers-channel" + endpoint, "/functions/v1/allbiz-dsers-channel" + endpoint]
      .includes(url.pathname)) return reply(404);
  if (!config.clientId) return reply(503);
  // Only the product API has this request shape. The app ID is a routing
  // check, not a credential. The signature is verified by Web Crypto.
  if (url.searchParams.size !== 1 || !url.searchParams.has("sign") ||
      !await verifyDsersRequest(url, config.secret)) return reply(401);
  if (request.headers.get("X-Open-App-Id") !== config.clientId) {
    console.warn("DSers private push: app mismatch");
    return reply(403);
  }
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return reply(415);
  }
  const input = await readProduct(request);
  if (input instanceof Response) return input;
  const { sellerId, eventId, product } = input.data ?? {};
  if (!bounded(sellerId, 200) || !bounded(eventId, 200)) return reply(400);
  const fields = normalize(product);
  if (!fields) {
    console.warn("DSers private push: invalid draft", JSON.stringify({
      single: product?.variants?.length === 1, euro: product?.currency === "EUR",
      priceType: typeof product?.variants?.[0]?.price, stockType: typeof product?.variants?.[0]?.stock,
    }));
    return reply(400);
  }

  let step = "save";
  try {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.raw)));
    const receipt = await database(config, "rpc/allbiz_dsers_accept_private_push", {
      p_seller: config.testSeller, p_incoming: sellerId, p_event: eventId,
      p_hash: Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join(""),
      p_owner: config.catalogOwner, p_title: fields.title, p_description: fields.description,
      p_cents: fields.cents, p_stock: fields.stock,
    });
    if (receipt?.state === "done") return reply(200);
    if (receipt?.state === "unbound") return reply(403);
    if (receipt?.state === "closed") return reply(403);
    if (receipt?.state === "conflict") return reply(409);
    if (receipt?.state !== "created" || !/^[0-9a-f-]{36}$/.test(receipt.id)) return reply(503);
    step = "confirm";
    const channelItem = await confirmDraft(config, eventId, receipt.id, fields);
    step = "record";
    const saved = await database(config, "allbiz_dsers_private_imports?draft_id=eq." +
      receipt.id + "&confirmed_at=is.null&select=draft_id", {
        confirmed_at: new Date().toISOString(), channel_item: channelItem,
      }, "PATCH");
    if (saved?.length !== 1 || saved[0].draft_id !== receipt.id) return reply(503);
    console.info("DSers private draft confirmed");
    return reply(200);
  } catch {
    console.warn("DSers private push failed at", step);
    return reply(503);
  }
}
