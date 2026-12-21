import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=name=>readFileSync(new URL('../../'+name,import.meta.url),'utf8');

class Field extends EventTarget {
  constructor(text='',value='') {
    super();
    Object.assign(this,{textContent:text,value,hidden:false,disabled:false,dataset:{},children:[],
      classList:{add(){}}});
  }
  append(el){this.children.push(el)}
  add(el){this.append(el)}
  replaceChildren(...list){this.children=list}
  setAttribute(k,v){this[k]=v}
  get selectedOptions(){return this.children.filter(x=>x.value===this.value)}
  enter(v){this.value=v;this.dispatchEvent(new Event('input'))}
}
const controls=html=>Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Field()]));
const rows={
  low:{id:'low',name:'Clips',is_listed:false,price_cents:342,pricing:{buy:350,ship:186}},
  high:{id:'high',name:'Cases',is_listed:false,price_cents:1500,pricing:{buy:350,ship:186,extra:0,fee:0,vat:0,target:500}},
};
async function catalog(hash='#prijzen',examples=[rows.low,rows.high]){
  const el=controls(source('webshop-bouwen.html'));
  const made=[];
  const root={location:{hash},CustomEvent,Option:Field,document:{createElement(){const node=new Field();made.push(node);return node}}};
  root.window=root;
  const summary=new Field();
  el['catalog-costs'].querySelector=s=>s==='.ab-summary'?summary:new Field();
  runInNewContext(source('allbiz-pricing.js'),root);
  runInNewContext(source('allbiz-price-catalog.js'),root);
  const state={writes:[]};
  const query={
    select(){return this},eq(){return this},order(){return this},
    limit(){return {data:structuredClone(examples)}},
    update(row){state.writes.push(row);return this},
    maybeSingle(){return {data:{...rows.low,...state.writes.at(-1)}}}
  };
  const load=root.openAlbizPrices(async()=>({client:{from:()=>query},user:{id:'test'}}),{querySelector:s=>el[s.slice(1)]});
  await load();
  const fill=(k,v)=>made.find(n=>n.id==='catalog-'+k).enter(v);
  return {el,fill,state,summary};
}
test('missing link never substitutes another product',async()=>{
  const {el}=await catalog('#prijzen/missing',[rows.high]);
  assert.equal(el['price-edit'].hidden,true);
  assert.match(el['price-feedback'].textContent,/niet gevonden/);
});
test('unpriced imports show the old loss separately, only a valid choice saves a hidden price',async()=>{
  const {el,fill,state}=await catalog('#prijzen/low');
  assert.equal(el['price-save'].disabled,true);
  assert.match(el['price-overview'].textContent,/1 product/);
  for(const key of ['extra','vat','fee','target'])fill(key,'0');
  assert.equal(el['price-save'].disabled,true);
  fill('target','5,00');
  assert.equal(el['price-sale'].value,'10.36');
  assert.match(el['price-comparison'].textContent,/1,94 verlies/);
  assert.match(el['price-comparison'].textContent,/6,94 onder/);
  el['price-sale'].enter('10.35');
  assert.equal(el['price-save'].disabled,true);
  await el['price-save'].onclick();
  assert.equal(state.writes.length,0);
  el['price-sale'].enter('10.36');
  await el['price-save'].onclick();
  assert.equal(state.writes[0].price_cents,1036);
  assert.equal(state.writes[0].is_listed,undefined);
  assert.equal(state.writes[0].pricing.target,500);
  assert.equal(el['price-comparison'].hidden,true);
  assert.match(el['price-feedback'].textContent,/blijft privé/);
});
test('higher price survives cheaper shipping, increased costs restore the floor',async()=>{
  const {el,fill}=await catalog('#prijzen/high');
  fill('ship','1,50');
  assert.equal(el['price-sale'].value,'15.00');
  el['price-sale'].enter('19.99');
  fill('ship','2,30');
  assert.equal(el['price-sale'].value,'19.99');
  fill('ship','12,00');
  assert.equal(el['price-sale'].value,'20.50');
  assert.match(el['price-comparison'].textContent,/0,50 verlies/);
  fill('ship','1,86');
  assert.equal(el['price-sale'].value,'19.99');
});
const observed={variant_label:'300pcs',country_code:'BE',shipping_method:'Premium',captured_at:'2026-12-21T11:00:00Z',buy_cents:350,ship_cents:186};
test('a Belgian supplier observation is a comparison, never a second shipping charge',async()=>{
  const {el,fill,state,summary}=await catalog('#prijzen/low',[{...rows.low,supplier:observed}]);
  assert.match(el['supplier-title'].textContent,/300pcs · België/);
  assert.match(el['supplier-detail'].textContent,/Premium/);
  assert.match(el['supplier-reference'].textContent,/3,50.*1,86.*5,36/);
  for(const key of ['extra','vat','fee'])fill(key,'0');
  fill('target','5');
  el['supplier-total'].enter('5,36');
  assert.equal(el['price-sale'].value,'10.36');
  assert.equal(el['price-save'].disabled,false);
  el['supplier-total'].enter('6,00');
  assert.equal(el['price-save'].disabled,true);
  assert.equal(summary.hidden,true);
  assert.equal(el['price-comparison'].hidden,true);
  assert.match(el['supplier-check'].textContent,/0,64 hoger.*11,00/);
  await el['price-save'].onclick();
  assert.equal(state.writes.length,0);
  el['supplier-split'].onclick();
  assert.equal(summary.hidden,false);
  assert.equal(el['price-comparison'].hidden,false);
  assert.equal(el['price-sale'].value,'11.00');
  assert.equal(el['price-save'].disabled,false);
  await el['price-save'].onclick();
  assert.equal(state.writes[0].pricing.ship,250);
  assert.equal(state.writes[0].pricing.buy,350);
  assert.equal(state.writes[0].pricing.target,500);
  assert.equal(state.writes[0].price_cents,1100);
  assert.equal(state.writes[0].supplier,undefined);
});
test('lower cost needs a fresh matching total and cannot create negative shipping',async()=>{
  const {el,fill}=await catalog('#prijzen/low',[{...rows.low,supplier:[observed]}]);
  for(const key of ['extra','vat','fee','ship'])fill(key,'0');
  fill('target','5');
  assert.equal(el['price-save'].disabled,true);
  assert.equal(el['supplier-total'].required,true);
  for(const v of ['0','5,321','-1','1e2','3,49']){
    el['supplier-total'].enter(v);
    assert.equal(el['supplier-split'].hidden,true);
    assert.equal(el['price-save'].disabled,true);
  }
  el['supplier-total'].enter('3,50');
  assert.equal(el['price-save'].disabled,false);
  el['supplier-total'].enter('');
  assert.equal(el['price-save'].disabled,true);
  el['supplier-use'].onclick();
  assert.equal(el['price-sale'].value,'10.36');
  assert.equal(el['price-save'].disabled,false);
});
test('raw cost can be reviewed but never silently chooses shipping, price or profit',async()=>{
  for(const raw_cost of ['350','3.50']){
    const {el,fill}=await catalog('#prijzen/low',[{...rows.low,pricing:null,supplier:{raw_cost,variant_label:'Blue'}}]);
    assert.equal(el['price-sale'].value,'3.42');
    assert.match(el['supplier-use'].textContent,/3,50/);
    el['supplier-use'].onclick();
    assert.equal(el['supplier-total'].required,true);
    for (const key of ['extra','vat','fee'])fill(key,'0');
    fill('target','5');
    assert.equal(el['price-save'].disabled,true);
    el['supplier-total'].enter('5,36');
    el['supplier-split'].onclick();
    assert.equal(el['price-sale'].value,'10.36');
    assert.equal(el['price-save'].disabled,false);
    el['supplier-total'].enter('');
    assert.equal(el['price-save'].disabled,true);
  }
});
test('no valid cost means no price suggestion and switching products clears the supplier check',async()=>{
  const {el}=await catalog('#prijzen/low',[{...rows.low,supplier:{raw_cost:null}},rows.high]);
  assert.equal(el['supplier-use'].hidden,true);
  assert.match(el['supplier-reference'].textContent,/geen bruikbare/);
  el['supplier-total'].enter('12');
  el['price-product'].value='high';
  el['price-product'].onchange();
  assert.equal(el['supplier-total'].value,'');
  assert.equal(el['supplier-card'].hidden,true);
  assert.equal(el['price-save'].disabled,false);
});
async function dsers(row) {
  const page=source('dsers-privetest.html');
  const js=page.split('<script type="module">')[1].split('</script>')[0].replace(/^\s*import .+?;/,'');
  const el=controls(page);
  const calls=[];
  const ctx={document:{getElementById:id=>el[id]},window:new Field(),AbortSignal,URL,
    createClient:()=>({auth:{getSession:async()=>({data:{session:{access_token:'test'}}})}}),
    fetch:async(url,params)=>{
      calls.push([new URL(url),params.method]);
      const value=url.endsWith('private-import')?{state:'confirmed',confirmedAt:'2026-12-21T10:00:00Z'}:
        url.includes('sync-product')?{updated:true,optionsVerified:true,priceVerified:false,priceCents:1036}:row;
      return Response.json(value);
    }};
  runInNewContext(js,ctx);
  await new Promise(resolve=>setImmediate(resolve));
  return {el,calls};
}
test('DSers shows original order, blocks unpriced action and links the correct draft',async()=>{
  const {el,calls}=await dsers({draft:'chosen',title:'Clips',priceReady:false,priceCents:342,
    baseCents:536,created:'2026-12-21T10:00:00Z',orderCents:342,orderNo:'TEST-01'});
  assert.equal(el.order.hidden,true);
  assert.equal(el.syncProduct.hidden,true);
  assert.match(el.priceState.textContent,/1,94/);
  assert.match(el.trialStatus.textContent,/3,42/);
  assert.match(el.priceLink.href,/#prijzen\/chosen$/);
  el.order.dispatchEvent(new Event('click'));
  el.syncProduct.dispatchEvent(new Event('click'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,2);
});
test('DSers actions use the displayed price and no echo is never a confirmation',async()=>{
  const {el,calls}=await dsers({draft:'chosen',title:'Clips',priceReady:true,priceCents:1036,baseCents:536,targetCents:500});
  assert.equal(el.order.hidden,false);
  assert.equal(el.syncProduct.hidden,false);
  el.syncProduct.dispatchEvent(new Event('click'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.at(-1)[0].searchParams.get('price'),'1036');
  assert.equal(calls.at(-1)[0].searchParams.get('draft'),'chosen');
  assert.match(el.syncResult.textContent,/niet bevestigd/);
});
