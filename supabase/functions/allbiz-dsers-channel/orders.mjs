import { channelProduct } from "./options.mjs";
import { verifyDsersRequest } from "../_shared/dsers-signature.mjs";

const noStore = { "Cache-Control":"no-store" };
const ok = (payload) => Response.json(payload, {headers:noStore});
const fail = (status) => new Response(null, {status, headers:noStore});
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const path = /^\/(?:(?:functions\/v1\/)?allbiz-dsers-channel\/)?api\/2023-07-01\/(orders(?:\/count\/all)?|products(?:\/count\/all|\/[a-f0-9-]{36})?|stores\/currency)$/;
export const channelRead = (pathname) => path.exec(pathname)?.[1];

async function rest(config, target, payload, method = "POST") {
  const r = await fetch(new URL("/rest/v1/" + target,config.base), {
    method, redirect:"error", signal:AbortSignal.timeout(5000),
    headers:{apikey:config.serviceKey,Authorization:"Bearer " + config.serviceKey,"Content-Type":"application/json"},
    body:JSON.stringify(payload),
  });
  if (!r.ok) throw new Error("private data unavailable");
  if (method === "POST") return r.json();
}

export function privateItems(config,incoming) {
  return rest(config,"rpc/allbiz_dsers_private_items",{
    p_seller:config.seller,p_incoming:incoming,p_owner:config.owner,p_create:null,
  });
}

// Never use a price supplied by the page for a sale. It only identifies a stale tab.
export function expectedPrice(url) {
  const prices = url.searchParams.getAll("price");
  if (prices.length !== 1 || !/^[1-9][0-9]{0,7}$/.test(prices[0])) return null;
  const n = Number(prices[0]);
  return n <= 10000000 ? n : null;
}

export function readyToTest(row) {
  const variant = row?.item?.variants?.[0];
  return row?.priceReady === true && Number.isSafeInteger(row.priceCents) &&
    row.priceCents > 0 && row.priceCents <= 10000000 &&
    Number.isSafeInteger(row.targetCents) && row.targetCents > 0 &&
    Number.isSafeInteger(row.baseCents) && row.baseCents >= 0 &&
    row.priceCents >= row.targetCents + row.baseCents &&
    row.item?.currency === "EUR" && row.item.status === "Draft" &&
    row.item.variants?.length === 1 && variant?.variantId === row.item.productId &&
    (!variant.currency || variant.currency === "EUR") && String(row.priceCents) === variant.price;
}

export async function ownerOrder(request, config, headers) {
  const create = request.method === "POST";
  const url = new URL(request.url);
  const draft = create ? url.searchParams.get("draft") : null;
  const expected = expectedPrice(url);
  if (create && (!uuid.test(draft) || url.searchParams.getAll("draft").length !== 1 || !expected))
    return new Response(null,{status:400,headers});
  const result = create ? await rest(config,"rpc/allbiz_dsers_private_order_at_price",{
    p_seller:config.seller, p_owner:config.owner, p_create:draft, p_expected:expected,
  }) : await privateItems(config,config.seller);
  if (result?.state !== "ok") return new Response(null,{status:409,headers});
  const row = create ? result.items.find(r=>r.item.productId===draft) : result.items[0];
  if (create && (!row?.orderId || !readyToTest(row) || row.priceCents !== expected))
    return new Response(null,{status:409,headers});
  return Response.json({
    draft:row?.item?.productId, title:row?.item?.title, created:row?.created,
    priceReady:readyToTest(row), priceCents:row?.priceCents, baseCents:row?.baseCents,
    targetCents:row?.targetCents, orderCents:row?.orderId ? Number(row.orderPrice) : undefined,
    requested:row?.requested, orderNo:row?.orderId ? orderNumber(row) : undefined,
  },{headers});
}

const orderNumber = row => "TEST-" + row.orderId.slice(0,8).toUpperCase();
const seconds = t => String(Math.floor(Date.parse(t)/1000));
function trial(row) {
  const {item,orderId,created} = row;
  const variant = item.variants[0];
  // A later catalog price update must never reprice an existing trial order.
  const unit = row.orderPrice ?? variant.price;
  const stamp = seconds(created);
  return {
    orderId, orderNo:orderNumber(row), createdAt:stamp, updatedAt:stamp,
    currency:"EUR", price:unit,
    address:{country:"Belgium",countryCode:"BE",contactName:"PRIVATE TEST - DO NOT SHIP"},
    note:"Albiz One private test. Unpaid. Do not purchase or ship.",
    lineItems:[{
      lineItemId:orderId,productId:item.productId,variantId:variant.variantId,
      title:item.title,variantTitle:variant.title,quantity:1,price:unit,fulfilledQuantity:0,
      fulfillableQuantity:0,refundedQuantity:0,
      status:["ORDER_ITEM_STATUS_UNPAID","ORDER_ITEM_STATUS_ON_HOLD"],
    }],
  };
}

function timestamp(value) {
  if (!value) return null;
  if (/^\d{1,13}$/.test(value)) return Number(value) / (value.length > 10 ? 1000 : 1);
  return Date.parse(value)/1000;
}

export async function servePrivateRead(request, config, route) {
  if (request.method !== "GET") return fail(405);
  const url = new URL(request.url);
  const q = url.searchParams;
  const incoming = q.get("sellerId");
  if (!incoming?.trim() || incoming.length > 200 ||
      new Set(q.keys()).size !== q.size || !await verifyDsersRequest(url,config.secret)) return fail(401);
  if (!config.clientId || request.headers.get("X-Open-App-Id") !== config.clientId) return fail(403);
  if (q.has("timestamp") && (!/^\d{10}$/.test(q.get("timestamp")) ||
      Math.abs(Date.now()-Number(q.get("timestamp"))*1000)>300000)) return fail(401);
  try {
    const data = await privateItems(config,incoming);
    if (data?.state === "unbound") return fail(403);
    if (data?.state !== "ok" || !Array.isArray(data.items)) return fail(503);
    if (route === "stores/currency") return ok({currency:"EUR"});
    const orders = route.startsWith("orders");
    let rows = data.items.filter(r=>!orders || r.orderId);
    if (route.endsWith("/count/all")) return ok({data:{total:String(rows.length)}});
    if (route.startsWith("products/")) {
      const row = rows.find(r=>r.item.productId===route.slice(9));
      return row ? ok({data:channelProduct(row.item)}) : fail(404);
    }
    const key = r=> orders ? r.orderId : r.item.productId;
    if (orders) {
      const min=timestamp(q.get("updatedAtMin")), max=timestamp(q.get("updatedAtMax"));
      if (Number.isNaN(min) || Number.isNaN(max)) return fail(400);
      rows=rows.filter(r=>(min===null || +seconds(r.created)>=min) && (max===null || +seconds(r.created)<=max));
      rows.sort((a,b)=>Date.parse(b.created)-Date.parse(a.created) || key(a).localeCompare(key(b)));
    } else {
      if (q.get("publishedStatus")==="PUBLISHED") rows=[];
      const title=q.get("title")?.toLowerCase(), ids=q.get("productIds")?.split(",");
      if (title) rows=rows.filter(r=>r.item.title.toLowerCase().includes(title));
      if (ids) rows=rows.filter(r=>ids.includes(key(r)));
      if (q.get("sort")==="PRODUCT_SORT_ASC") rows.reverse();
    }
    const cursor=q.get("searchAfter")||q.get("sinceId");
    const limit=Number(q.get("limit")||50);
    if (!Number.isSafeInteger(limit)||limit<0) return fail(400);
    const size=Math.min(limit||50,250);
    if (cursor && cursor !== "0") {
      const index=rows.findIndex(r=>key(r)===cursor);
      rows=index<0?[]:rows.slice(index+1);
    } else if (!orders && q.get("page")) {
      const page=Number(q.get("page"));
      if (!Number.isSafeInteger(page) || page<0) return fail(400);
      rows=rows.slice(Math.max(page-1,0)*size);
    }
    const slice=rows.slice(0,size);
    const result=ok({data:slice.map(r=>orders?trial(r):channelProduct(r.item)),
      searchAfter:rows.length>size?key(slice.at(-1)):""});
    // An observed signed read is separate from success in the DSers UI.
    const ids=orders?slice.filter(r=>!r.requested&&uuid.test(r.orderId)).map(r=>r.orderId):[];
    if (ids.length) {
      await rest(config,"allbiz_dsers_private_orders?first_requested_at=is.null&order_id=in.("+ids.join(",")+")",
        {first_requested_at:new Date().toISOString()},"PATCH").catch(()=>console.warn("Private read receipt unavailable"));
    }
    return result;
  } catch {
    return fail(503);
  }
}
