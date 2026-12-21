/* Per-product pricing. Monetary fields are cents, percentage fields are basis points.
   No supplier, VAT or processor rate is inferred from a retail price. */
(function (root) {
  'use strict';
  const limit = 10000000;
  const keys = ['buy','ship','extra','fee','vat','target'];
  const eur = cents => (cents / 100).toLocaleString('nl-BE', {style:'currency',currency:'EUR'});
  const decimal = n => Number.isInteger(n) ? (n/100).toFixed(2) : '';
  function parse(value) {
    const raw = String(value ?? '').trim().replace(',', '.');
    if (!/^(?:\d{1,6}(?:\.\d{1,2})?|\.\d{1,2})$/.test(raw)) return null;
    const [whole,fraction=''] = raw.split('.');
    const n = Number(whole)*100 + Number(fraction.padEnd(2,'0'));
    return n <= limit ? n : null;
  }
  const valid = (key,n) => Number.isSafeInteger(n) && n >= (key==='target' ? 1 : 0)
    && n <= (key==='fee' ? 9999 : key==='vat' ? 10000 : limit);
  function breakdown(c, price) {
    if (!c || !Number.isSafeInteger(price) || price < 1 || price > limit ||
        !keys.slice(0,5).every(k=>valid(k,c[k]))) return null;
    const vat = Math.ceil(price*c.vat/(10000+c.vat));
    const fee = Math.ceil(price*c.fee/10000);
    const total = c.buy+c.ship+c.extra+fee+vat;
    return {price,vat,fee,total,profit:price-total};
  }
  function meets(price,c) {
    const result = breakdown(c, price);
    return !!result && valid('target',c.target) && result.profit >= c.target;
  }
  function quote(c) {
    if (!c || !keys.every(k=>valid(k,c[k]))) return null;
    const required = c.buy+c.ship+c.extra+c.target;
    const denominator = 100000000-c.fee*(10000+c.vat);
    if (required>limit || denominator<=0) return null;
    // The unrounded price is a lower bound. Check the separate upward roundings
    // because VAT and the fee can both increase on the same cent.
    let price = Math.ceil(required*(10000+c.vat)*10000/denominator);
    while (price<=limit) {
      const row = breakdown(c,price);
      if (row.profit>=c.target) return row;
      price += c.target-row.profit;
    }
    return null;
  }
  const labels = {
    buy:'Inkoop per stuk (€)', ship:'Verzending per stuk (€)', extra:'Overige kosten (€)',
    fee:'Betaal- en platformkosten (%)', vat:'Btw op verkoop (%)', target:'Gewenste winst per stuk (€)'
  };
  function mount(container, price, prefix) {
    container.classList.add('ab-price');
    container.innerHTML =
      '<div class="ab-top"><strong>Winst per artikel</strong><span>EUR</span></div>'+
      '<p>Vul je eigen kosten in. Gebruik 0 waar je geen kosten hebt. Reken met de duurste bestemming waarvoor deze prijs geldt.</p>'+
      '<div class="ab-inputs"></div>'+
      '<p class="ab-help">Tel vaste betaalkosten, verpakking, reclame en een reserve voor retouren bij overige kosten. De procentuele kosten gelden op de hele verkoopprijs. Vermijd dubbel tellen van terugvorderbare btw.</p>'+
      '<div class="ab-summary" role="status" aria-live="polite"></div>'+
      '<p>Raming vóór inkomstenbelasting. Controleer je tarieven en verzendkosten opnieuw wanneer ze veranderen.</p>';
    const controls = {}, grid=container.querySelector('.ab-inputs'), summary=container.querySelector('.ab-summary');
    let preferred=null;
    for (const k of keys) {
      const label=document.createElement('label'), input=document.createElement('input');
      label.textContent=labels[k];
      label.htmlFor=input.id=(k==='buy' && prefix==='p' ? 'pcost' : prefix+'-'+k);
      input.type='text'; input.inputMode='decimal'; input.maxLength=9;
      input.autocomplete='off'; input.placeholder=k==='target'?'Kies een bedrag':'0,00';
      if (k==='target') label.className='ab-target';
      label.append(input);grid.append(label);controls[k]=input;
      input.addEventListener('input',()=>render(true));
    }
    const read=()=>Object.fromEntries(keys.map(k=>[k,parse(controls[k].value)]));
    function describe(title,body,mode) {
      summary.dataset.mode=mode;
      const strong=document.createElement('strong');strong.textContent=title;
      const line=document.createElement('span');line.textContent=body;
      summary.replaceChildren(strong,line);
    }
    function render(reprice=false) {
      const c=read(), result=quote(c);
      if (result && reprice) {
        // Respect an explicitly chosen higher price when any cost changes.
        price.value=decimal(meets(preferred,c) ? preferred : result.price);
      }
      const current=parse(price.value), estimate=breakdown(c,current);
      const invalid=keys.find(k=>controls[k].value.trim() && !valid(k,c[k]));
      for (const k of keys) controls[k].setAttribute('aria-invalid',String(k===invalid));
      price.min='0.01';
      if(invalid) {
        describe(invalid==='target'?'Kies een winst van minstens € 0,01':'Controleer '+labels[invalid].toLowerCase(),
          'Gebruik een geldig positief bedrag of percentage met maximaal twee decimalen.','warn');
      } else if (result) {
        price.min=decimal(result.price);
        if (!meets(current,c)) {
          describe('Minimale verkoopprijs '+eur(result.price),'Deze prijs is te laag voor je winstdoel. Verhoog de verkoopprijs of wijzig je doel.','warn');
        } else {
          const minimum=current>result.price ? 'Minimumprijs voor je winstdoel '+eur(result.price)+'. ' : '';
          describe('Verkoopprijs '+eur(current)+' · winst '+eur(estimate.profit),
            minimum+'Kosten '+eur(estimate.total)+' inclusief '+eur(estimate.vat)+' btw en '+eur(estimate.fee)+' procentuele kosten.','ok');
        }
      } else if (keys.every(k=>valid(k,c[k]))) {
        describe('Geen geldige verkoopprijs','Met deze bedragen of tarieven past de prijs niet binnen de limiet van € 100.000.','warn');
      } else if(valid('buy',c.buy) && valid('ship',c.ship)) {
        const base=c.buy+c.ship;
        const loss=current && current<base ? ' Bij deze prijs verlies je al '+eur(base-current)+' per stuk.' : '';
        describe('Inkoop en verzending '+eur(base),loss+' Vul de overige velden in om je verkoopprijs te berekenen.',loss?'warn':'open');
      } else {
        describe('Nog geen verkoopprijs berekend','Neem de inkoop en verzendkosten over van je leverancier. Een importprijs is alleen een voorstel.','open');
      }
      price.dispatchEvent(new CustomEvent('ab-price-status'));
    }
    function load(c={},gross=null) {
      preferred=meets(gross,c) ? gross : null;
      for (const k of keys) controls[k].value=decimal(c?.[k]);
      price.value=decimal(gross);render(false);
    }
    function inputs(listed=false) {
      const costs=read(), gross=parse(price.value);
      if (keys.some(k=>controls[k].value.trim() && !valid(k,costs[k]))) throw Error('Controleer de kosten en kies een winst groter dan nul.');
      if ((listed || costs.target!==null) && !meets(gross,costs)) throw Error('Vul de kosten en een positieve winst in. De verkoopprijs moet je winstdoel dekken.');
      return Object.fromEntries(keys.filter(k=>costs[k]!==null).map(k=>[k,costs[k]]));
    }
    function enable(active) {
      container.hidden=!active;
      for(const field of Object.values(controls)) field.disabled=!active;
      if(active) render(false); else price.min='0.01';
    }
    // Apply only an explicit seller selection. Unknown shipping always stays empty.
    function setSupplierCosts(buy,ship) {
      if (!valid('buy',buy) || (ship!==null && !valid('ship',ship))) return;
      controls.buy.value=decimal(buy);
      controls.ship.value=decimal(ship);
      render(true);
    }
    // The total check has its own live message. Avoid showing a second,
    // contradictory profit estimate until the supplier costs match.
    function setCostMismatch(active) {
      summary.hidden=active;
    }
    price.addEventListener('input',()=>{
      if(!container.hidden) {
        const n=parse(price.value);
        preferred=meets(n,read()) ? n : null;
        render(false);
      }
    });
    render(false);
    return {load,inputs,enable,read,setSupplierCosts,setCostMismatch,valid:()=>meets(parse(price.value),read())};
  }
  const api=Object.freeze({parse,decimal,eur,breakdown,meets,quote,mount});
  if (typeof module!=='undefined' && module.exports) module.exports=api;
  else root.AlbizPricing=api;
})(globalThis);
