import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const env = {
  DSERS_CHANNEL_CLIENT_SECRET: "fixture-only", DSERS_CHANNEL_CLIENT_ID: "123",
  DSERS_PRIVATE_STORE_ID: "private-test", DSERS_PRIVATE_CATALOG_OWNER: crypto.randomUUID(),
  SUPABASE_URL: "https://project.invalid", SUPABASE_SERVICE_ROLE_KEY: "local-only",
};
let handle;
globalThis.Deno = { env: { get: (name) => env[name] }, serve: (fn) => { handle = fn; } };
await import("../functions/allbiz-dsers-channel/index.mjs");
const base = "https://project.invalid/functions/v1/allbiz-dsers-channel/api/2023-07-01/";
const sign = (message) => createHmac("sha256", env.DSERS_CHANNEL_CLIENT_SECRET).update(message).digest("hex");
const item = {
  eventId: "event1", sellerId: "private-test",
  product: { title: "300 paper clips", description: "<p>Example</p>", currency: "EUR", status: "OnSelling",
    variants: [{ stock: 7, price: "4.50", sku: "test", currency: "EUR" }] },
};
const push = (body = item, query = "sign=" + sign(""), app = "123", type = "application/json; charset=utf-8") =>
  handle(new Request(base + "products/async-push?" + query, {
    method: "POST", headers: { "content-type": type, "X-Open-App-Id": app, "X-Request-Id": crypto.randomUUID() },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
const status = (seller, ts = "") => {
  const query = "sellerId=" + seller + ts;
  return handle(new Request(base + "stores/status?" + query + "&sign=" + sign(query)));
};
const draft = crypto.randomUUID();
let calls, state, response;
beforeEach(() => {
  calls = [];
  state = "created";
  response = 200;
  globalThis.fetch = async (target, options) => {
    const url = new URL(target);
    calls.push({url, options});
    assert.equal(options.redirect, "error");
    if (url.hostname === "project.invalid") {
      assert.equal(options.headers.apikey, env.SUPABASE_SERVICE_ROLE_KEY);
      if (url.pathname === "/rest/v1/allbiz_dsers_private_bindings")
        return Response.json([{ seller_id: "private-test", dsers_store_id: "456" }]);
      if (url.pathname === "/rest/v1/rpc/allbiz_dsers_accept_private_push")
        return Response.json({state, id: draft});
      if (url.pathname === "/rest/v1/allbiz_dsers_private_imports" && options.method === "PATCH")
        return Response.json([{draft_id:draft}]);
    }
    assert.equal(url.origin, "https://open-dsers-seller-api-gw.dsers.com");
    assert.equal(options.headers.apikey, undefined);
    if (url.pathname === "/api/v1/oauth2/token") return Response.json({ access_token: "mock-access" });
    assert.equal(url.pathname, "/api/2023-07-01/products/push-back");
    assert.equal(options.headers.Authorization, "Bearer mock-access");
    return new Response(null, {status: response});
  };
});

test("accepts the sign-only private push, saves to configured owner and confirms a draft", async () => {
  const r = await push({...item, owner: "ignore", destination: "https://other.invalid", is_listed: true});
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "");
  assert.equal(calls.length, 4);
  const a = JSON.parse(calls[0].options.body);
  assert.equal(a.p_seller, env.DSERS_PRIVATE_STORE_ID);
  assert.equal(a.p_incoming, item.sellerId);
  assert.equal(a.p_owner, env.DSERS_PRIVATE_CATALOG_OWNER);
  assert.equal(a.p_event, item.eventId);
  assert.match(a.p_hash, /^[a-f0-9]{64}$/);
  assert.equal(a.p_cents,450);
  assert.equal(a.p_description,"Example");
  const b = JSON.parse(calls[2].options.body);
  assert.equal(b.eventId, item.eventId);
  assert.equal(b.product.productId, draft);
  assert.equal(b.product.status, "Draft");
  assert.equal(b.product.variants[0].price, "4.50");
  assert.equal(b.product.variants[0].stock, 7);
  assert.equal(calls[3].url.searchParams.get("draft_id"), "eq."+draft);
});
test("rejects missing, invalid, duplicated, status and non-contract query signatures", async () => {
  for (const q of ["", "sign="+"a".repeat(64), "sign="+sign("")+"&sign="+sign(""),
      "sellerId=private-test&sign="+sign("sellerId=private-test"), "timestamp=0&sign="+sign("timestamp=0")]) {
    assert.equal((await push(item,q)).status,401);
  }
  assert.equal((await push(item, undefined, "wrong")).status,403);
  assert.equal(calls.length,0);
});
test("refuses malformed, oversized or non-JSON product bodies", async () => {
  assert.equal((await push("broken")).status,400);
  assert.equal((await push("x".repeat(262145))).status,413);
  assert.equal((await push(item, undefined, undefined, "text/plain")).status,415);
  for (const patch of [{sellerId:""}, {eventId:null}, {product:null}, {eventId:"x\nx"}])
    assert.equal((await push({...item,...patch})).status,400);
  assert.equal(calls.length,0);
});
test("refuses ambiguous variants, unsafe stock, currencies and prices", async () => {
  for (const patch of [{price:"0.001"}, {stock:-1}, {price:"0.00"}, {currency:"USD"},
      {stock:1000001}, {stock:1.5}, {price:"100000.01"}]) {
    const d = structuredClone(item);
    Object.assign(d.product.variants[0],patch);
    assert.equal((await push(d)).status,400);
  }
  const d = structuredClone(item);
  d.product.variants.push(d.product.variants[0]);
  assert.equal((await push(d)).status,400);
  assert.equal(calls.length,0);
});
test("limits the title and description to catalog column sizes", async () => {
  const d = structuredClone(item);
  d.product.title = "📎".repeat(170);
  d.product.description = "a".repeat(4000);
  assert.equal((await push(d)).status,200);
  const a = JSON.parse(calls[0].options.body);
  assert.equal(Array.from(a.p_title).length,160);
  assert.equal(a.p_description.length,2000);
});
test("rejects unbound, closed, conflicting or unfinished receipts and skips complete replays", async () => {
  for (const [result, code] of [["closed",403],["unbound",403],["pending",503],["conflict",409],["done",200]]) {
    state = result;
    assert.equal((await push()).status,code);
  }
  assert.equal(calls.length,5);
});
test("does not report success when the provider fails or the database is unavailable",async () => {
  response=400;
  assert.equal((await push()).status,503);
  assert.equal(calls.length,3);
  globalThis.fetch=async()=>{throw new Error("offline");};
  assert.equal((await push()).status,503);
});
test("store status still binds both identifiers, rejects old timestamps and wrong sellers", async () => {
  for (const id of ["456","private-test"])
    assert.deepEqual(await (await status(id)).json(),{status:"STORE_STATUS_AVAILABLE",message:""});
  assert.equal((await status("different")).status,401);
  assert.equal((await status("private-test","&timestamp=1000000000")).status,401);
  assert.equal((await status("private-test","&timestamp="+Math.floor(Date.now()/1000))).status,200);
  assert.equal((await handle(new Request(base+"products/async-push"))).status,405);
  assert.equal((await handle(new Request(base+"orders"))).status,404);
});

const windowUrl = "https://project.invalid/functions/v1/allbiz-dsers-channel/private-import";
const origin = "https://saelendanielle-coder.github.io";
const privateRequest = (method, headers = {}) => handle(new Request(windowUrl,{method,headers:{Origin:origin,...headers}}));
test("only owner can start, close or read an import window", async () => {
  assert.equal((await privateRequest("OPTIONS")).status,204);
  assert.equal((await privateRequest("POST",{Origin:"https://another.invalid"})).status,403);
  assert.equal((await privateRequest("POST")).status,401);
  assert.equal(calls.length,0);
  let queries=0;
  globalThis.fetch=async (target,options) => {
    assert.equal(target.origin,env.SUPABASE_URL);
    if(target.pathname==="/auth/v1/user") return Response.json({id:"not-owner"});
    queries++;
    return Response.json({});
  };
  for (const method of ["GET","POST","DELETE"])
    assert.equal((await privateRequest(method,{Authorization:"Bearer someone"})).status,403);
  assert.equal(queries,0);
});
test("owner window uses verified owner and server seller for every action", async () => {
  const ops=[];
  globalThis.fetch=async (target,options) => {
    assert.equal(options.redirect,"error");
    if (target.pathname==="/auth/v1/user") {
      assert.equal(options.headers.Authorization,"Bearer signedin");
      return Response.json({id:env.DSERS_PRIVATE_CATALOG_OWNER});
    }
    assert.equal(target.pathname,"/rest/v1/rpc/allbiz_dsers_private_window");
    const a=JSON.parse(options.body);
    assert.equal(a.p_seller,env.DSERS_PRIVATE_STORE_ID);
    ops.push(a.p_action);
    return Response.json({state:"open", event_id:"do-not-expose"});
  };
  for (const method of ["GET","POST","DELETE"]) {
    const res=await privateRequest(method,{Authorization:"Bearer signedin"});
    assert.equal(res.headers.get("Access-Control-Allow-Origin"),origin);
    assert.equal(res.headers.get("Cache-Control"),"no-store");
    assert.deepEqual(await res.json(),{state:"open"});
  }
  assert.deepEqual(ops,["status","start","close"]);
});
