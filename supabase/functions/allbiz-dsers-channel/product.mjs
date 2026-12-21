import { verifyDsersRequest } from "../_shared/dsers-signature.mjs";
import { plain, variantDetails, channelProduct, optionsMatch } from "./options.mjs";

const origin = "https://open-dsers-seller-api-gw.dsers.com";
const endpoint = "/api/2023-07-01/products/async-push";
const reply = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const bounded = (s, n) => typeof s === "string" && s.length > 0 &&
  s.length <= n && s === s.trim() && !/[\u0000-\u001f\u007f]/.test(s);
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
      typeof v.price !== "string" || !/^\d{1,8}$/.test(v.price)) return null;
  // DSers sends the EUR amount in cents. Keep that unit for the catalog,
  // the confirmation and the trial order.
  const cents = Number(v.price);
  if (cents < 1 || cents > 10000000) return null;
  const detail = variantDetails(product,v);
  if (!detail || new TextEncoder().encode(JSON.stringify(detail)).length > 49152) return null;
  // The EUR variant may carry a separate cost. Keep the provider's original
  // representation for review: neither the unit nor shipping is established
  // by a price-only notification. Missing or zero is never free shipping.
  if (typeof v.cost === "string" && /^[0-9]{1,8}(?:[.][0-9]{1,2})?$/.test(v.cost) &&
      /[1-9]/.test(v.cost) && (!v.currency || v.currency === "EUR")) {
    detail.supplierCost = v.cost;
  }
  return { title, description: plain(product.description, 2000), cents,
    stock: v.stock, sku: plain(v.sku, 128), detail };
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

export async function syncPrivateProduct(config, item) {
  const product = channelProduct(item);
  const token=await dsersToken(config);
  const result=await fetch(origin+"/api/2023-07-01/products",{
    method:"PUT",redirect:"error",signal:AbortSignal.timeout(6000),
    headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json"},
    body:JSON.stringify({sellerId:config.seller,product}),
  });
  if(result.status!==200) {
    console.warn("DSers private product update HTTP",result.status);
    throw new Error("Update not accepted");
  }
  const raw=(await result.text()).trim();
  let verified = false, priceVerified = false;
  if (raw) {
    const body=JSON.parse(raw);
    if (!body || body.error || body.errMsg || body.reason || body.success===false ||
        (body.code!=null && ![0,"0",200,"200","OK","SUCCESS"].includes(body.code)) ||
        (body.data?.productId && body.data.productId!==product.productId)) throw new Error("Product mismatch");
    verified = optionsMatch(body.data, product);
    if (body.data && (body.data.options != null || body.data.variants != null) && !verified) {
      console.warn("DSers returned different product options");
      throw new Error("Unconfirmed product options");
    }
    const echoed = body.data?.variants?.[0];
    if ((echoed?.price != null && String(echoed.price) !== product.variants[0].price) ||
        (echoed?.currency != null && echoed.currency !== "EUR") ||
        (body.data?.currency != null && body.data.currency !== "EUR")) {
      throw new Error("DSers returned a different price or currency");
    }
    priceVerified = verified && echoed?.price != null &&
      (echoed.currency === "EUR" || body.data?.currency === "EUR");
  }
  console.info("DSers private product update", verified ? "options verified" : "accepted without option echo");
  return {optionsVerified:verified, priceVerified};
}

async function confirmDraft(config, eventId, id, fields, detail) {
  const product = channelProduct({ productId: id, title: fields.title, description: fields.description,
        currency: "EUR", status: "Draft", options:detail.options || [],
        mainImgUrl:detail.main, medias:detail.main ? [detail.main] : undefined,
        variants: [{ variantId: id, sku: fields.sku || id, currency: "EUR",
          price: String(fields.cents), stock: fields.stock, options: detail.links || [],
          title:detail.title || undefined, imgUrl:detail.img }],
      });
  const token = await dsersToken(config);
  const result = await fetch(origin + "/api/2023-07-01/products/push-back", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      sellerId: config.testSeller, eventId, reason: "", errMsg: "",
      product,
    }),
  });
  if (result.status !== 200) {
    // Restrict logs to error categories and field names, never the received payload or credentials.
    const msg = (await result.text()).slice(0,4096);
    const hints = msg.match(/\b(?:[A-Z_]{3,48}|[0-9]{1,6}|error|message|missing|invalid|required|wrong|parse|failed|not|found|expired|exist|cannot|empty|already|exist[s]?|status|option[s]?|value[s]?|variant[s]?|currency|sku|price|title|image|mainImgUrl|productId|product|store|sellerId|stock|eventId|time|description|app|access|denied|decimal|integer|optionId|variantId|token|unmarshal|int64|type|format|length|must|be|less|than|more|greater|unknown|field|order|lineItemId)\b/g) ?? [];
    console.warn("DSers private confirmation HTTP", result.status, hints.slice(0,40).join(" "));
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
    const receipt = await database(config, "rpc/allbiz_dsers_accept_private_product", {
      p_seller: config.testSeller, p_incoming: sellerId, p_event: eventId,
      p_hash: Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join(""),
      p_owner: config.catalogOwner, p_title: fields.title, p_description: fields.description,
      p_cents: fields.cents, p_stock: fields.stock, p_sku: fields.sku, p_detail: fields.detail,
    });
    if (receipt?.state === "done") return reply(200);
    if (receipt?.state === "unbound") return reply(403);
    if (receipt?.state === "closed") return reply(403);
    if (receipt?.state === "conflict") return reply(409);
    if (receipt?.state !== "created" || !/^[0-9a-f-]{36}$/.test(receipt.id)) return reply(503);
    return reply(await completePrivateDraft(config,receipt.id));
  } catch {
    console.warn("DSers private push failed at", step);
    return reply(503);
  }
}

// A retry can only reuse the original event for the current unlisted draft.
// The DB serializes attempts. No product, event or owner is accepted from a browser.
export async function completePrivateDraft(config, draft=null) {
  let step = "claim";
  try {
    const row=await database(config,"rpc/allbiz_dsers_claim_confirmation",{
      p_seller:config.testSeller,p_owner:config.catalogOwner,p_draft:draft,p_sku:null
    });
    if (!row?.id || !bounded(row.event,200) || (draft && row.id!==draft)) return 409;
    if (!Number.isSafeInteger(row.cents) || row.cents<=0 || !Number.isSafeInteger(row.stock) ||
        row.stock < 0 || !bounded(row.title,320) || Array.from(row.title).length > 160) return 422;
    step="confirm";
    const channelItem=await confirmDraft(config,row.event,row.id,row,row.detail ?? {});
    step="record";
    const params=new URLSearchParams({draft_id:"eq."+row.id,confirmed_at:"is.null",select:"draft_id"});
    const saved=await database(config,"allbiz_dsers_private_imports?"+params,{
      confirmed_at:new Date().toISOString(),channel_item:channelItem,pending_sku:null,pending_detail:null,
    },"PATCH");
    if (saved?.length !== 1 || saved[0].draft_id!==row.id) return 503;
    console.info("DSers private draft confirmed");
    return 200;
  } catch {
    console.warn("DSers private confirmation failed at", step);
    return 503;
  }
}
