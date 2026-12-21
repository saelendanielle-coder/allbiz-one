/* Bring imported physical drafts into the same pricing workflow as manual products. */
window.openAlbizPrices = function (account, section) {
  const ui = window.AlbizPricing;
  const $ = id => section.querySelector('#'+id);
  const choice=$('price-product'), price=$('price-sale'), editor=$('price-edit');
  const message=$('price-feedback'), save=$('price-save'), refresh=$('price-load');
  const comparison=$('price-comparison'), overview=$('price-overview');
  const form=ui.mount($('catalog-costs'), price, 'catalog');
  let rows=[], owner=null, current=null, saving=false;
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
  function show() {
    current=rows.find(p=>p.id===choice.value);
    editor.hidden=!current;
    message.textContent='';
    if(!current)return;
    $('price-info').textContent=current.name+' · '+(current.is_listed?'Zichtbaar':'Privéconcept')+
      ' · Huidige prijs '+ui.eur(current.price_cents);
    form.load(current.pricing,current.price_cents);
    save.disabled=!form.valid();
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
        .select('id,name,price_cents,is_listed,pricing,updated_at')
        .eq('seller_id',user.id).eq('kind','physical').order('created_at',{ascending:false}).limit(1000);
      if(error)throw Error('Producten ophalen is niet gelukt.');
      owner=user.id;rows=data||[];
      const linked=location.hash.split('/')[1];
      // Do not silently substitute another product, even in a catalog of one.
      if (linked && /^[a-f0-9-]{36}$/.test(linked) && !rows.some(p=>p.id===linked) && rows.length>=1000) {
        const found=await client.from('allbiz_catalog_products')
          .select('id,name,price_cents,is_listed,pricing,updated_at')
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
  price.addEventListener('ab-price-status',()=>{
    compare();
    save.disabled=saving||!current||!form.valid();
    message.textContent='';
  });
  save.onclick=async()=>{
    if(!current||saving||!form.valid())return;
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
    finally {saving=false;editor.disabled=false;choice.disabled=false;refresh.disabled=false;save.disabled=!form.valid();}
  };
  return load;
};
