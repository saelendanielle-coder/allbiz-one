/* Bring imported physical drafts into the same pricing workflow as manual products. */
window.openAlbizPrices = function (account, section) {
  const ui = window.AlbizPricing;
  const $ = id => section.querySelector('#'+id);
  const choice=$('price-product'), price=$('price-sale'), editor=$('price-edit');
  const message=$('price-feedback'), save=$('price-save'), refresh=$('price-load');
  const comparison=$('price-comparison'), overview=$('price-overview');
  const form=ui.mount($('catalog-costs'), price, 'catalog');
  const reference=$('supplier-card'), use=$('supplier-use'), total=$('supplier-total');
  const check=$('supplier-check'), split=$('supplier-split');
  const columns='id,name,price_cents,is_listed,pricing,updated_at,supplier:allbiz_dsers_costs(variant_label,raw_cost,captured_at,country_code,shipping_method,buy_cents,ship_cents)';
  let rows=[], owner=null, current=null, saving=false;
  let observed=null, confirmImport=false;
  const ready=p=>ui.meets(p.price_cents,p.pricing);
  const optionText=p=>(ready(p)?'✓ ':'Te controleren · ')+p.name+' · '+ui.eur(p.price_cents);
  function countPending() {
    const pending=rows.filter(p=>!ready(p)).length;
    overview.hidden=!rows.length;
    overview.textContent=pending ? (pending===1?'1 product vraagt':'Er zijn '+pending+' producten die')+
      (pending===1?' nog een prijscontrole.':' nog een prijscontrole vragen.') : 'Alle geladen producten dekken hun winstdoel.';
    overview.dataset.mode=pending?'warn':'ok';
  }
  function compare() {
    comparison.hidden=true;
    if(!current)return;
    const costs=form.read(), before=ui.breakdown(costs,current.price_cents);
    if(!before)return;
    const valid=ui.meets(before.price,costs);
    if(valid && ui.parse(price.value)===before.price)return;
    const result=before.profit<0?ui.eur(-before.profit)+' verlies':before.profit===0?'geen winst':ui.eur(before.profit)+' winst';
    const short=typeof costs.target==='number' && costs.target>0 && costs.target>before.profit;
    comparison.textContent='Bij de opgeslagen prijs van '+ui.eur(before.price)+' en deze kosten maak je '+result+
      ' per stuk.'+(short?' Dat is '+ui.eur(costs.target-before.profit)+' onder je doel.':'');
    comparison.dataset.mode=before.profit<=0||short?'warn':'ok';
    comparison.hidden=false;
  }
  function showSource() {
    total.value=''; observed=null; confirmImport=false;
    reference.hidden=use.hidden=true;
    use.onclick=null;
    const data=current.supplier;
    const r=Array.isArray(data)?data[0]:data;
    if(!r)return;
    reference.hidden=false;
    const verified=Number.isSafeInteger(r.buy_cents)&&r.buy_cents>0&&
      Number.isSafeInteger(r.ship_cents)&&r.ship_cents>=0&&r.country_code;
    const parts=['DSers',r.variant_label];
    if (verified) parts.push(r.country_code==='BE'?'België':r.country_code);
    $('supplier-title').textContent=parts.filter(Boolean).join(' · ');
    const when=new Date(r.captured_at);
    const date=Number.isFinite(when.getTime()) ? when.toLocaleDateString('nl-BE',
      {timeZone:'Europe/Brussels',day:'numeric',month:'long',year:'numeric'}) : '';
    const note=$('supplier-reference'), details=$('supplier-detail');
    if(verified) {
      observed=r.buy_cents+r.ship_cents;
      note.textContent=ui.eur(r.buy_cents)+' inkoop + '+ui.eur(r.ship_cents)+' verzending = '+ui.eur(observed)+' per stuk.';
      details.textContent=[r.shipping_method,date?'Gecontroleerd op '+date:'Gecontroleerd bij de proefbestelling'].join(' · ')+
        '. Deze bedragen gelden voor deze bestemming. Controleer wijzigingen bij DSers.';
      use.textContent='Deze inkoop en verzending invullen';
      use.hidden=false;
      use.onclick=()=>form.setSupplierCosts(r.buy_cents,r.ship_cents);
      return;
    }
    // The channel's price field is retail. Only review the separate cost value.
    // Integer values may use cents, so never commit a conversion automatically.
    const raw=typeof r.raw_cost==='string' && /^[0-9]{1,8}(?:[.][0-9]{1,2})?$/.test(r.raw_cost)
      ? r.raw_cost : '';
    const guess=raw.includes('.')?ui.parse(raw):Number(raw);
    note.textContent=raw?'DSers gaf bij de import de kostenwaarde '+raw+' door.':
      'DSers gaf bij deze import geen bruikbare inkoopprijs door.';
    details.textContent=(date?'Import op '+date+'. ':'')+'Controleer bij DSers de variant en de bestemming. '+
      (raw?'Neem het voorstel alleen over als het precies overeenkomt met de inkoop zonder verzending. Bevestig daarna hieronder het actuele totaal.':
        'Vul de werkelijke inkoop en verzending zelf in.');
    if(raw && Number.isSafeInteger(guess) && guess>0 && guess<=10000000) {
      use.hidden=false;
      use.textContent='Mijn inkoop zonder verzending is '+ui.eur(guess);
      use.onclick=()=>{confirmImport=true;form.setSupplierCosts(guess,null)};
    }
  }
  // This is a cross-check, never an additional charge. A confirmed cheaper
  // quote is allowed. A stale or inconsistent total cannot be saved.
  function checkSupplier() {
    const c=form.read(), hasBuy=Number.isSafeInteger(c.buy), hasShip=Number.isSafeInteger(c.ship);
    const subtotal=hasBuy&&hasShip ? c.buy+c.ship : null;
    const saved=current?.pricing;
    const unchanged=!!current&&ready(current)&&saved.buy===c.buy&&saved.ship===c.ship;
    const lower=observed!==null&&subtotal!==null&&subtotal<observed&&!unchanged;
    const typed=total.value.trim();
    const value=ui.parse(typed);
    const need=confirmImport||lower;
    total.required=need;
    split.hidden=check.hidden=true;
    split.onclick=null;
    total.setAttribute('aria-invalid','false');
    if(!need&&!typed)return true;
    check.hidden=false;
    function warn(t){
      check.dataset.mode='warn';check.textContent=t;
      total.setAttribute('aria-invalid','true');return false;
    }
    if(!typed)return warn(lower?'Dit ligt onder de laatst gecontroleerde '+ui.eur(observed)+'. Controleer het nieuwe totaal bij je leverancier en vul het hierboven in.':
      'Controleer de verzending en vul het actuele totaal voor je bestemming in.');
    if(value===null||value<1)return warn('Vul het totaal in euro in met maximaal twee decimalen.');
    if(!hasBuy)return warn('Vul eerst de inkoop per stuk in.');
    if(value<c.buy)return warn('Dit totaal is lager dan de inkoop. Controleer de variant, de valuta en je bedragen.');
    if(subtotal===value) {
      check.dataset.mode='ok';check.textContent='Je inkoop en verzending komen overeen met het opgegeven totaal van '+ui.eur(value)+'.';
      return true;
    }
    const shipping=value-c.buy;
    split.hidden=false;
    split.textContent='Vul '+ui.eur(shipping)+' verzending in bij '+ui.eur(c.buy)+' inkoop';
    split.onclick=()=>form.setSupplierCosts(c.buy,shipping);
    const estimate=ui.quote({...c,ship:shipping});
    const before=subtotal===null?'De verzending ontbreekt.':
      'Het opgegeven totaal is '+ui.eur(Math.abs(value-subtotal))+(value>subtotal?' hoger':' lager')+' dan je ingevulde kosten.';
    return warn(before+' Controleer de inkoop.'+(estimate?' Met dit totaal is je minimumprijs '+ui.eur(estimate.price)+'.':''));
  }
  function update() {
    const aligned=checkSupplier();
    form.setCostMismatch(!aligned);
    if(aligned)compare();
    else comparison.hidden=true;
    save.disabled=saving||!current||!form.valid()||!aligned;
    message.textContent='';
  }
  function show() {
    current=rows.find(p=>p.id===choice.value);
    editor.hidden=!current;
    message.textContent='';
    if(!current)return;
    $('price-info').textContent=current.name+' · '+(current.is_listed?'Zichtbaar':'Privéconcept')+
      ' · Huidige prijs '+ui.eur(current.price_cents);
    showSource();
    form.load(current.pricing,current.price_cents);
  }
  async function load() {
    if(saving||refresh.disabled)return;
    const previous=choice.value;
    refresh.disabled=true;editor.hidden=true;choice.disabled=true;current=null;owner=null;rows=[];overview.hidden=true;
    choice.replaceChildren(new Option('Kies een product',''));
    message.textContent='Producten ophalen…';
    try {
      const {client,user}=await account();
      const {data,error}=await client.from('allbiz_catalog_products')
        .select(columns)
        .eq('seller_id',user.id).eq('kind','physical').order('created_at',{ascending:false}).limit(1000);
      if(error)throw Error('Producten ophalen is niet gelukt.');
      owner=user.id;rows=data||[];
      const linked=location.hash.split('/')[1];
      // Do not silently substitute another product, even in a catalog of one.
      if (linked && /^[a-f0-9-]{36}$/.test(linked) && !rows.some(p=>p.id===linked) && rows.length>=1000) {
        const found=await client.from('allbiz_catalog_products')
          .select(columns)
          .eq('seller_id',user.id).eq('kind','physical').eq('id',linked).maybeSingle();
        if(found.data?.id===linked)rows.push(found.data);
      }
      rows.sort((a,b)=>Number(ready(a))-Number(ready(b)));
      for(const row of rows) choice.add(new Option(optionText(row),row.id));
      countPending();
      choice.disabled=!rows.length;
      const wanted=linked||previous;
      choice.value=rows.some(p=>p.id===wanted)?wanted:!wanted&&rows.length===1?rows[0].id:'';
      show();
      if(!current)message.textContent=wanted?'Dit product is niet gevonden in je account. Controleer je account of kies zelf een product.':
        rows.length?'Kies een artikel om je winst in te stellen.':'Nog geen fysieke producten in je online catalogus.';
    }catch(error){message.textContent=error.message||'Log eerst in bij Albiz One.';}
    finally{refresh.disabled=false;}
  }
  choice.onchange=show;refresh.onclick=load;
  price.addEventListener('ab-price-status',update);
  total.addEventListener('input',update);
  save.onclick=async()=>{
    if(!current||saving||!form.valid()||!checkSupplier())return;
    saving=true;save.disabled=true;choice.disabled=true;refresh.disabled=true;
    const row=current;
    const next=ui.parse(price.value);
    const pricing=form.inputs(true);
    editor.disabled=true;
    try{
      if(row.is_listed&&!confirm('De verkoopprijs van '+row.name+' wordt '+ui.eur(next)+' in je online catalogus. Opslaan?'))return;
      message.textContent='Prijs controleren en bewaren…';
      const {client,user}=await account();
      if(owner!==user.id)throw Error('Je account is veranderd. Haal de producten opnieuw op.');
      const {data,error}=await client.from('allbiz_catalog_products')
        .update({pricing,price_cents:next,updated_at:new Date().toISOString()})
        .eq('id',row.id).eq('seller_id',owner).eq('kind','physical')
        .eq('updated_at',row.updated_at).eq('price_cents',row.price_cents).eq('is_listed',row.is_listed)
        .select('id,name,price_cents,is_listed,pricing,updated_at').maybeSingle();
      if(error || !data || data.id!==row.id || data.price_cents!==next || !ui.meets(next,data.pricing))
        throw Error('Prijs niet bevestigd. Haal de producten opnieuw op en controleer de kosten.');
      Object.assign(row,data);
      choice.selectedOptions[0].textContent=optionText(row);
      countPending();
      show();
      message.textContent='Prijs opgeslagen in de online catalogus. '+(row.is_listed?'':'Je concept blijft privé. ')+
        'Bestaande bestellingen zijn ongewijzigd.';
    } catch (e) { message.textContent=e.message; }
    finally {saving=false;editor.disabled=false;choice.disabled=false;refresh.disabled=false;save.disabled=!form.valid()||!checkSupplier();}
  };
  return load;
};
