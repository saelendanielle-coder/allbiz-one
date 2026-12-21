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
    variants: [{ stock: 7, price: "450", sku: "test", currency: "EUR" }] },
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
let calls, state, response, pending;
beforeEach(() => {
  calls = [];
  state = "created";
  pending = null;
  response = 200;
  globalThis.fetch = async (target, options) => {
    const url = new URL(target);
    calls.push({url, options});
    assert.equal(options.redirect, "error");
    if (url.hostname === "project.invalid") {
      assert.equal(options.headers.apikey, env.SUPABASE_SERVICE_ROLE_KEY);
      if (url.pathname === "/rest/v1/allbiz_dsers_private_bindings")
        return Response.json([{ seller_id: "private-test", dsers_store_id: "456" }]);
      if (url.pathname === "/rest/v1/rpc/allbiz_dsers_accept_private_product") {
        pending = JSON.parse(options.body);
        return Response.json({state, id: draft});
      }
      if (url.pathname === "/rest/v1/rpc/allbiz_dsers_claim_confirmation") {
        if (!pending) return Response.json(null);
        return Response.json({id:draft, title:pending.p_title, description:pending.p_description,
          cents:pending.p_cents, stock:pending.p_stock, event:pending.p_event,
          sku:pending.p_sku, detail:pending.p_detail});
      }
      if (url.pathname === "/auth/v1/user") return Response.json({id:env.DSERS_PRIVATE_CATALOG_OWNER});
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
  assert.equal(calls.length, 5);
  const a = JSON.parse(calls[0].options.body);
  assert.equal(a.p_seller, env.DSERS_PRIVATE_STORE_ID);
  assert.equal(a.p_incoming, item.sellerId);
  assert.equal(a.p_owner, env.DSERS_PRIVATE_CATALOG_OWNER);
  assert.equal(a.p_event, item.eventId);
  assert.match(a.p_hash, /^[a-f0-9]{64}$/);
  assert.equal(a.p_cents,450);
  assert.equal(a.p_description,"Example");
  const b = JSON.parse(calls[3].options.body);
  assert.equal(b.eventId, item.eventId);
  assert.equal(b.product.productId, draft);
  assert.equal(b.product.status, "Draft");
  assert.equal(b.product.variants[0].price, "450");
  assert.equal(b.product.variants[0].stock, 7);
  assert.equal(calls[4].url.searchParams.get("draft_id"), "eq."+draft);
});
test("keeps an optional supplier amount private and independent from the selling price",async()=>{
  for(const cost of ["350","3.50","1.9","341"]){
    const data=structuredClone(item);
    Object.assign(data.product.variants[0],{cost,price:"342",compareAtPrice:"1210"});
    assert.equal((await push(data)).status,200);
    const payload=JSON.parse(calls.findLast(x=>x.url.pathname.endsWith("/allbiz_dsers_accept_private_product")).options.body);
    assert.equal(payload.p_detail.supplierCost,cost);
    assert.equal(payload.p_cents,342);
    assert.equal(confirmation().product.variants[0].price,"342");
    assert.doesNotMatch(JSON.stringify(confirmation().product),/supplierCost|"cost"|pricing|target/);
  }
});
test("missing costs never become free shipping or a copy of the sale price",async()=>{
  for(const cost of [undefined,null,"",false,0,350,"0","0.00","-3","1,5","1.234","3e2","333 USD","123456789",{}]){
    const data=structuredClone(item);
    Object.assign(data.product.variants[0],{cost,compareAtPrice:"1210"});
    assert.equal((await push(data)).status,200);
    const payload=JSON.parse(calls.findLast(x=>x.url.pathname.endsWith("/allbiz_dsers_accept_private_product")).options.body);
    assert.equal(Object.hasOwn(payload.p_detail,"supplierCost"),false);
    assert.equal(Object.hasOwn(payload.p_detail,"ship"),false);
    assert.equal(payload.p_cents,450);
  }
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
  for (const patch of [{price:"0.001"}, {price:"0"}, {price:"10000001"}, {stock:-1}, {price:"0.00"}, {currency:"USD"},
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
  assert.equal(calls.length,4);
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
  assert.equal((await handle(new Request(base+"orders"))).status,401);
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

const sampleId = crypto.randomUUID();
const row = {item:{productId:draft, title:"paper clips", status:"Draft", currency:"EUR", variants:[{price:"450",variantId:draft}]},
  priceReady:true, priceCents:450, baseCents:300, targetCents:150, orderPrice:"450",
  created:"2026-12-19T13:00:00Z",orderId:sampleId,requested:null};
const signedRead = (route,query="sellerId=private-test",client="123")=>handle(
  new Request(base+route+"?"+query+"&sign="+sign(query),{headers:{"X-Open-App-Id":client}}));
function fakePrivate(rows=[row]) {
  globalThis.fetch=async (target,options)=>{
    const u=new URL(target);
    calls.push({url:u,options});
    assert.equal(options.redirect,"error");
    if (u.pathname==="/api/v1/oauth2/token") {
      assert.equal(u.origin,"https://open-dsers-seller-api-gw.dsers.com");
      return Response.json({access_token:"test-only"});
    }
    assert.equal(u.origin,env.SUPABASE_URL);
    if(u.pathname==="/auth/v1/user") return Response.json({id:env.DSERS_PRIVATE_CATALOG_OWNER});
    if(u.pathname==="/rest/v1/rpc/allbiz_dsers_private_order_at_price") {
      const o=JSON.parse(options.body);
      assert.equal(o.p_owner,env.DSERS_PRIVATE_CATALOG_OWNER);
      assert.equal(o.p_seller,env.DSERS_PRIVATE_STORE_ID);
      const candidate=rows.find(r=>r.item.productId===o.p_create);
      if(candidate?.priceCents!==o.p_expected) return Response.json({state:"price_changed"});
      if(candidate?.priceReady!==true) return Response.json({state:"pricing_required"});
      return Response.json({state:"ok",items:rows});
    }
    if(u.pathname==="/rest/v1/rpc/allbiz_dsers_private_items") {
      const o=JSON.parse(options.body);
      if(o.p_incoming!=="private-test") return Response.json({state:"unbound"});
      assert.equal(o.p_owner,env.DSERS_PRIVATE_CATALOG_OWNER);
      return Response.json({state:"ok",items:rows});
    }
    assert.equal(u.pathname,"/rest/v1/allbiz_dsers_private_orders");
    assert.equal(options.method,"PATCH");
    return new Response(null,{status:204});
  };
}
test("signed list and count are empty before a private test is made",async()=>{
  fakePrivate([]);
  assert.deepEqual(await (await signedRead("orders")).json(),{data:[],searchAfter:""});
  assert.deepEqual(await (await signedRead("orders/count/all")).json(),{data:{total:"0"}});
  assert.equal(calls.length,2);
});
test("private order is unpaid, on hold, with no shipping destination",async()=>{
  fakePrivate();
  const r=await signedRead("orders","limit=5&sellerId=private-test");
  const [o]=(await r.json()).data;
  assert.equal(o.price,"450");
  assert.equal(o.address.address1,undefined);
  assert.equal(o.lineItems[0].fulfillableQuantity,0);
  assert.deepEqual(o.lineItems[0].status,["ORDER_ITEM_STATUS_UNPAID","ORDER_ITEM_STATUS_ON_HOLD"]);
  assert.match(o.orderNo,/^TEST-/);
  assert.equal(calls.length,2);
  assert.equal(JSON.parse(calls[0].options.body).p_create,null);
  assert.equal(calls[1].url.searchParams.get("order_id"),"in.("+sampleId+")");
  assert.deepEqual(await (await signedRead("orders/count/all")).json(),{data:{total:"1"}});
});
test("private product and currency resolve to the confirmed draft only",async()=>{
  fakePrivate();
  const data = (await (await signedRead("products/"+draft)).json()).data;
  assert.equal(data.productId,draft);
  assert.equal(data.options[0].name,"default");
  assert.equal(data.variants[0].options[0].valueName,"default");
  assert.deepEqual((await (await signedRead("products","publishedStatus=PUBLISHED&sellerId=private-test")).json()).data,[]);
  assert.equal((await signedRead("products/"+crypto.randomUUID())).status,404);
  assert.deepEqual(await (await signedRead("stores/currency")).json(),{currency:"EUR"});
  assert.deepEqual(await (await signedRead("products/count/all")).json(),{data:{total:"1"}});
});
test("blocked mismatched app, bad signature, unknown seller, duplicate field and out-of-range order",async()=>{
  fakePrivate();
  assert.equal((await signedRead("orders","sellerId=private-test","wrong")).status,403);
  assert.equal((await handle(new Request(base+"orders?sellerId=private-test&sign="+sign("")))).status,401);
  assert.equal((await signedRead("orders","sellerId=private-test&sellerId=other")).status,401);
  assert.equal(calls.length,0);
  assert.equal((await signedRead("orders","sellerId=other")).status,403);
  assert.equal((await signedRead("orders","sellerId=private-test&updatedAtMin=2000000000")).status,200);
  assert.equal((await (await signedRead("orders","sellerId=private-test&updatedAtMin=2000000000")).json()).data.length,0);
  assert.ok(calls.every(c=>c.options.method!=="PATCH"));
});
const ownerCall=(route,auth=true)=>handle(new Request(windowUrl.replace("private-import",route),{
  method:"POST",headers:{Origin:origin,...(auth?{Authorization:"Bearer user"}:{})}}));
test("only owner can create a test against an explicit private draft",async()=>{
  fakePrivate();
  assert.equal((await ownerCall("private-order?draft="+draft,false)).status,401);
  assert.equal((await ownerCall("private-order")).status,400);
  assert.equal((await ownerCall("private-order?draft="+draft)).status,400);
  const r=await ownerCall("private-order?draft="+draft+"&price=450");
  assert.equal((await r.json()).draft,draft);
  assert.equal(JSON.parse(calls.at(-1).options.body).p_create,draft);
  assert.equal(JSON.parse(calls.at(-1).options.body).p_expected,450);
  assert.ok(calls.every(c=>c.url.origin===env.SUPABASE_URL));
});
test("owner app check returns a boolean only, never an access token",async()=>{
  fakePrivate();
  assert.equal((await ownerCall("private-check",false)).status,401);
  assert.deepEqual(await (await ownerCall("private-check")).json(),{connected:true});
});

function clips() {
  const d = structuredClone(item);
  d.product.options = [{name:"Color",optionId:"14",values:[{name:"300pcs",valueId:"29"}]}];
  Object.assign(d.product.variants[0],{price:"342", options:[{optionId:"14",valueId:"29"}]});
  return d;
}
function paired(product,name,value) {
  const [spec] = product.options;
  const [link] = product.variants[0].options;
  assert.equal(spec.name,name);
  assert.equal(spec.values[0].name,value);
  assert.ok(spec.optionId && spec.values[0].valueId);
  assert.equal(link.optionName,spec.name);
  assert.equal(link.valueName,value);
  assert.equal(link.optionId,spec.optionId);
  assert.equal(link.valueId,spec.values[0].valueId);
}
const confirmation = () => JSON.parse(calls.findLast(x=>x.url.pathname.endsWith("/push-back")).options.body);
test("optionless products use default for both sides on push-back",async()=>{
  assert.equal((await push()).status,200);
  paired(confirmation().product,"default","default");
});
test("product-only options, variant-only names and linked IDs resolve the same selection",async()=>{
  const a=clips(), b=clips(), c=clips();
  delete a.product.variants[0].options;
  delete b.product.options;
  b.product.variants[0].options=[{optionName:"Color",valueName:"300pcs",imgUrl:"https://other.invalid/img.png"}];
  for (const body of [a,b,c]) {
    assert.equal((await push(body)).status,200);
    const p=confirmation().product;
    paired(p,"Color","300pcs");
    assert.equal(p.variants[0].options[0].imgUrl,undefined);
    assert.equal(p.variants[0].price,"342");
    const save=JSON.parse(calls.at(-1).options.body);
    assert.deepEqual(save.channel_item,p);
    assert.equal(save.pending_detail,null);
  }
});
test("no silent selection when multiple choices are ambiguous or inconsistent",async()=>{
  const a=clips(), b=clips();
  a.product.options[0].values.push({name:"100pcs",valueId:"52"});
  a.product.variants[0].options=[];
  b.product.variants[0].options[0].valueName="100pcs";
  assert.equal((await push(a)).status,400);
  assert.equal((await push(b)).status,400);
  assert.equal(calls.length,0);
});
test("failed callback and owner retry reuse one draft, event, SKU, price, media and options",async()=>{
  const body=clips();
  body.product.mainImgUrl="https://ae01.alicdn.com/kf/S98765432.jpg";
  response=400;
  assert.equal((await push(body)).status,503);
  const original=confirmation();
  paired(original.product,"Color","300pcs");
  response=200;
  assert.equal((await ownerCall("private-retry",false)).status,401);
  assert.equal((await ownerCall("private-retry")).status,200);
  assert.deepEqual(confirmation(),original);
  assert.equal(calls.filter(x=>x.url.pathname.endsWith("/allbiz_dsers_accept_private_product")).length,1);
});
test("push-back, single product and product list return identical channel options",async()=>{
  assert.equal((await push(clips())).status,200);
  const product=confirmation().product;
  fakePrivate([{item:product}]);
  const detail=(await (await signedRead("products/"+draft)).json()).data;
  const list=(await (await signedRead("products")).json()).data;
  paired(detail,"Color","300pcs");
  assert.deepEqual(detail,product);
  assert.deepEqual(list,[product]);
});
test("owner sync uses only the existing draft and verifies both echoed option sets",async()=>{
  const sync="private-sync-product?draft="+draft+"&price=450";
  fakePrivate([{...row,item:{...row.item,options:clips().product.options}}]);
  const local=globalThis.fetch;
  let sent;
  let mode="ok";
  globalThis.fetch=async (target,options)=>{
    if (new URL(target).pathname!=="/api/2023-07-01/products") return local(target,options);
    assert.equal(options.method,"PUT");
    const body=JSON.parse(options.body);
    assert.equal(body.sellerId,env.DSERS_PRIVATE_STORE_ID);
    sent=body.product;
    if (mode==="incomplete") return Response.json({data:{...sent,options:[]}});
    if (mode==="bad-price") sent.variants[0].price="342";
    if (mode==="foreign") sent.variants[0].currency="USD";
    if (mode==="missing-price") delete sent.variants[0].price;
    if (mode==="no-echo") return new Response(null,{status:200});
    return Response.json({data:sent});
  };
  assert.equal((await ownerCall(sync,false)).status,401);
  assert.equal((await ownerCall("private-sync-product?draft="+crypto.randomUUID()+"&price=450")).status,409);
  assert.equal(sent,undefined);
  assert.deepEqual(await (await ownerCall(sync)).json(),{updated:true,optionsVerified:true,priceVerified:true,priceCents:450});
  paired(sent,"Color","300pcs");
  assert.equal(sent.productId,draft);
  assert.equal(sent.variants[0].variantId,draft);
  assert.equal(sent.variants[0].price,"450");
  assert.equal(sent.baseCents,undefined);
  assert.equal(sent.targetCents,undefined);
  assert.equal(sent.status,"Draft");
  for (mode of ["incomplete","bad-price","foreign"]) assert.equal((await ownerCall(sync)).status,503);
  mode="missing-price";
  assert.deepEqual(await (await ownerCall(sync)).json(),{updated:true,optionsVerified:true,priceVerified:false,priceCents:450});
  mode="no-echo";
  assert.deepEqual(await (await ownerCall(sync)).json(),{updated:true,optionsVerified:false,priceVerified:false,priceCents:450});
});

test("owner sees the real cost warning without leaking the seller's costs or target to DSers",async()=>{
  fakePrivate([{...row,priceReady:false,priceCents:342,baseCents:536,targetCents:null,orderPrice:"342",
    item:{...row.item,variants:[{variantId:draft,price:"342"}]}}]);
  const owner=await handle(new Request(windowUrl.replace("private-import","private-order"),{
    headers:{Origin:origin,Authorization:"Bearer user"}}));
  const data=await owner.json();
  assert.equal(data.priceReady,false);
  assert.equal(data.orderCents,342);
  assert.equal(data.baseCents-data.priceCents,194);
  for(const path of ["products","products/"+draft,"orders"]){
    const response=await signedRead(path);
    assert.equal(response.status,200);
    assert.doesNotMatch(await response.text(),/baseCents|priceCents|priceReady|targetCents|pricing|orderCents/);
  }
});

test("missing, stale and incomplete pricing cannot start orders or send a manual update",async()=>{
  for(const route of ["private-order","private-sync-product"]){
    const query=route+"?draft="+draft;
    fakePrivate();
    for (const extra of ["","&price=0","&price=450&price=451","&price=4.5","&price=-1","&price=10000001"])
      assert.equal((await ownerCall(query+extra)).status,400);
    assert.equal((await ownerCall(query+"&price=342")).status,409);
    fakePrivate([{...row,priceReady:false,targetCents:null}]);
    assert.equal((await ownerCall(query+"&price=450")).status,409);
  }
  assert.ok(calls.every(c=>c.url.origin===env.SUPABASE_URL));
});

test("sync fails closed for an inconsistent draft even when marked ready",async()=>{
  for (const choice of [{baseCents:500},{priceCents:451},{targetCents:0},{priceReady:undefined},
    {item:{...row.item,variants:[{variantId:draft,price:"342"}]}}]){
    fakePrivate([{...row,...choice}]);
    assert.equal((await ownerCall("private-sync-product?draft="+draft+"&price=450")).status,409);
  }
  assert.ok(calls.every(c=>c.url.origin===env.SUPABASE_URL));
});

test("recalculation changes the product price but preserves the original trial",async()=>{
  fakePrivate([{...row,orderPrice:"342",item:{...row.item,variants:[{variantId:draft,price:"1036"}]}}]);
  const result=await (await signedRead("orders")).json();
  assert.equal(result.data[0].price,"342");
  assert.equal(result.data[0].lineItems[0].price,"342");
  const detail=await (await signedRead("products/"+draft)).json();
  assert.equal(detail.data.variants[0].price,"1036");
  assert.equal(detail.data.pricing,undefined);
});
