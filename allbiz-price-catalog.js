/* Bring imported physical drafts into the same pricing workflow as manual products. */
window.openAlbizPrices = function (account, section) {
  const ui = window.AlbizPricing;
  const $ = id => section.querySelector('#'+id);
  const choice=$('price-product'), price=$('price-sale'), editor=$('price-edit');
  const message=$('price-feedback'), save=$('price-save'), refresh=$('price-load');
  const form=ui.mount($('catalog-costs'), price, 'catalog');
  let rows=[], owner=null, current=null, saving=false;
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
    refresh.disabled=true;editor.hidden=true;choice.disabled=true;current=null;owner=null;rows=[];
    choice.replaceChildren(new Option('Kies een product',''));
    message.textContent='Producten ophalen…';
    try {
      const {client,user}=await account();
      const {data,error}=await client.from('allbiz_catalog_products')
        .select('id,name,price_cents,is_listed,pricing,updated_at')
        .eq('seller_id',user.id).eq('kind','physical').order('created_at',{ascending:false}).limit(1000);
      if(error)throw Error('Producten ophalen is niet gelukt.');
      owner=user.id;rows=data||[];
      for(const row of rows) {
        const ready=ui.meets(row.price_cents,row.pricing);
        choice.add(new Option((ready?'✓ ':'')+row.name+' · '+ui.eur(row.price_cents),row.id));
      }
      choice.disabled=!rows.length;
      const wanted=location.hash.split('/')[1]||previous;
      choice.value=rows.some(p=>p.id===wanted)?wanted:rows.length===1?rows[0].id:'';
      show();
      if(!current)message.textContent=rows.length?'Kies een artikel om je winst in te stellen.':'Nog geen fysieke producten in je online catalogus.';
    }catch(error){message.textContent=error.message||'Log eerst in bij Albiz One.';}
    finally{refresh.disabled=false;}
  }
  choice.onchange=show;refresh.onclick=load;
  price.addEventListener('ab-price-status',()=>{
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
      choice.selectedOptions[0].textContent='✓ '+row.name+' · '+ui.eur(next);
      show();
      message.textContent='Prijs opgeslagen in de online catalogus. '+(row.is_listed?'':'Je concept blijft privé. ')+
        'Bestaande bestellingen zijn ongewijzigd.';
    } catch (e) { message.textContent=e.message; }
    finally {saving=false;editor.disabled=false;choice.disabled=false;refresh.disabled=false;save.disabled=!form.valid();}
  };
  return load;
};
