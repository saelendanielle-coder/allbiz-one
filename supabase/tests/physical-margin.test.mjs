import {test} from 'node:test';
import assert from 'node:assert/strict';
import pricing from '../../allbiz-pricing.js';
const {quote,parse,meets,breakdown}=pricing;
const c={buy:350,ship:186,extra:0,fee:0,vat:0,target:500};

test('a positive seller amount is required and can differ on every product',()=>{
  assert.equal(quote(c).price,1036);
  assert.equal(quote({...c,target:1}).price,537);
  assert.equal(quote({...c,target:1300}).price,1836);
  assert.equal(breakdown(c,342).profit,-194);
  assert.equal(meets(536,c),false);
  assert.equal(meets(1035,c),false);
  assert.equal(meets(1036,c),true);
  assert.equal(meets(1036,{...c,ship:187}),false);
});
test('unknowns are distinct from an explicit zero',()=>{
  for(const key of Object.keys(c)){
    for(const v of [null,undefined,'0',-1,0.2,NaN,Infinity]){
      assert.equal(quote({...c,[key]:v}),null);
      assert.equal(meets(9999,{...c,[key]:v}),false);
    }
  }
  for(const overrides of [{target:0},{fee:10000},{vat:10001},{fee:9300,vat:2100},{target:10000000}]){
    assert.equal(quote({...c,...overrides}),null);
  }
  assert.equal(quote({...c,ship:0}).price,850);
});
test('parses Belgian decimals without rounding invalid fractions',()=>{
  for(const v of ['3.50','3,5',3.5])assert.equal(parse(v),350);
  for(const v of ['NaN','',null,'-1','1,301','1e2','100000.01'])assert.equal(parse(v),null);
  assert.equal(parse('0'),0);
  assert.equal(parse('0,01'),1);
});
test('gross price covers VAT, percentage fees and fixed costs including cent rounding',()=>{
  for(const vat of [0,600,900,2100,2300,2500])for(const fee of [0,29,150,290,500,1300]){
    for (const target of [1,37,500,817,1000]) {
      const row={...c,vat,fee,target,extra:39};
      const price=quote(row).price;
      const gain=n=>n-Math.ceil(n*vat/(10000+vat))-Math.ceil(n*fee/10000)-575;
      assert.ok(gain(price)>=target);
      for(let n=1;n<price;n++)assert.ok(gain(n)<target);
      assert.equal(meets(price,row),true);
    }
  }
});
test('no historical amount is used as a retail floor',()=>{
  const cost={...c,extra:39,fee:290,vat:2100};
  const result=quote(cost);
  assert.equal(result.price,result.profit+result.vat+result.fee+575);
  assert.ok(result.profit>=500);
  assert.equal(meets(1036,cost),false);
});
