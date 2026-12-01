/* AllBiz One beveiligde AI-chat, aanvullend op de bestaande gratis hulp. */
(()=>{
 'use strict';
 const panel=document.getElementById('help')||document.getElementById('allbizStandaloneHelp');
 if(!panel)return;
 const card=panel.querySelector('.card');if(!card)return;
 const section=document.createElement('section');
 section.className='card';
 section.id='allbizAiChat';
 section.style.cssText='border:1px solid #d7ccf6;background:#faf8ff;margin:16px 0;padding:18px;border-radius:16px';
 const h=document.createElement('h3');h.textContent='✨ AllBiz AI Assistent';
 const info=document.createElement('p');info.textContent='Stel vragen met een actief Starter-, Pro- of Business-abonnement.';
 info.className='muted';
 const badge=document.createElement('p');badge.textContent='🔒 Nog niet actief · er worden geen betaalde AI-aanvragen verstuurd.';
 badge.setAttribute('role','status');badge.id='allbizAiStatus';
 const messages=document.createElement('div');messages.id='allbizAiMessages';messages.setAttribute('aria-live','polite');
 messages.style.cssText='min-height:52px;max-height:260px;overflow-y:auto;display:grid;gap:8px;padding:12px;background:white;border:1px solid #e4daf7;border-radius:12px;margin:12px 0;white-space:pre-wrap;overflow-wrap:anywhere';
 const form=document.createElement('form');form.id='allbizAiForm';
 const label=document.createElement('label');label.htmlFor='allbizAiQuestion';label.textContent='Vraag aan AI';
 const input=document.createElement('textarea');input.id='allbizAiQuestion';input.maxLength=500;input.rows=2;input.placeholder='Bijvoorbeeld: help me mijn eerste website maken';input.required=true;
 const submit=document.createElement('button');submit.type='submit';submit.textContent='✨ Vraag AI';submit.disabled=true;
 const draftButton=document.createElement('button');
 draftButton.type='submit';draftButton.className='secondary';
 draftButton.textContent='Maak websiteconcept (Business)';
 draftButton.disabled=true;
 const note=document.createElement('p');note.className='muted small';note.textContent='Voer geen wachtwoorden, bankgegevens of vertrouwelijke klantinformatie in.';
 const retry=document.createElement('button');
 retry.type='button';retry.className='secondary';retry.textContent='🔄 Controleer AI-status';
 const free=document.createElement('button');
 free.type='button';free.className='secondary';free.textContent='💬 Vraag gratis hulp';
 free.addEventListener('click',()=>{
   const field=document.getElementById('allbizHelpQuestion')||document.getElementById('question');
   const help=document.getElementById('allbizHelpForm')||document.getElementById('ask');
   if(!field||!help)return;
   if(input.value.trim())field.value=input.value.trim();
   if(field.value.trim())help.requestSubmit();else field.focus();
 });
 form.append(label,input,submit,draftButton,retry,free);section.append(h,info,badge,messages,form,note);card.append(section);
 const add=(text,user)=>{
   const line=document.createElement('div');line.textContent=text;line.style.cssText='padding:10px 12px;border-radius:12px;justify-self:'+(user?'end':'start')+';background:'+(user?'#5940c7':'#f1edff')+';color:'+(user?'white':'#31254b');
   messages.append(line);while(messages.children.length>16)messages.firstChild.remove();
   messages.scrollTop=messages.scrollHeight;
 };
 add('Stel hier een vraag over Albiz One.',false);
 const endpoint='https://woaifabvfqnnunxmhpkc.supabase.co/functions/v1/allbiz-ai-assistant';
 const publicKey='eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndvYWlmYWJ2ZnFubnVueG1ocGtjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI4Njk3MzMsImV4cCI6MjEwODQ0NTczM30.uDYHF8yKt48Fc6nVrgPpgy_TiizUFM6tAsVRc2dCT10';
 let busy=false;
 const history=[];
 const draftKey='allbiz-pending-website-draft';
 const fields=[['brand','brand'],['description','description'],['siteAbout','about'],['siteServices','services']];
 function offerDraft(container,draft,ownerId){
  if(!ownerId||!fields.every(([id,key])=>document.getElementById(id)&&typeof draft?.[key]==='string'))return;
  const apply=document.createElement('button');
  apply.type='button';apply.textContent='Gebruik concept in websitebouwer';
  apply.addEventListener('click',async()=>{
   try{
    const current=(await window.allbizAuth?.getSession())?.data?.session;
    if(current?.user?.id!==ownerId){apply.textContent='Log in met het account dat dit concept maakte';return;}
    if(!confirm('De vier tekstvelden van je lokale websiteontwerp vervangen door dit concept?'))return;
    for(const [id,key] of fields)document.getElementById(id).value=draft[key];
    document.getElementById('brand').dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('nav.nav button[data-tab="site"]')?.click();
    try{sessionStorage.removeItem(draftKey)}catch{}
    apply.disabled=true;apply.textContent='Concept toegepast';
   }catch{apply.textContent='Toepassen mislukt. Probeer opnieuw.';}
  });
  container.append(apply);
 }
 const websiteCard=document.querySelector('#site .card');
 if(websiteCard){
  try{
   const pending=JSON.parse(sessionStorage.getItem(draftKey)||'null');
   if(pending)offerDraft(websiteCard,pending.draft,pending.ownerId);
  }catch{}
 }

 const check=async()=>{
   retry.disabled=true;submit.disabled=true;draftButton.disabled=true;
   const controller=new AbortController();
   const timeout=setTimeout(()=>controller.abort(),8000);
   badge.textContent='AI-koppeling wordt gecontroleerd…';
   try{
     const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','apikey':publicKey},body:JSON.stringify({action:'status'}),signal:controller.signal});
     if(!res.ok)throw Error('Status niet bereikbaar');
     const data=await res.json(),available=data.available===true;
     badge.textContent=available?'✅ AI-server ingesteld. Log in met een actief Starter-, Pro- of Business-abonnement om vragen te stellen.':'🔒 Er is nog geen AI-API-sleutel op de server ingesteld. Gebruik de gratis hulp.';
     submit.disabled=!available;draftButton.disabled=!available;
   }catch{
     badge.textContent='⚠️ AI-status niet bereikbaar. Gebruik gratis hulp en probeer later opnieuw.';
   }finally{clearTimeout(timeout);retry.disabled=false;}
 };
 retry.addEventListener('click',check);
 window.addEventListener('allbiz-user-changed',()=>{history.length=0;check();});
 check();
  form.addEventListener('submit',async e=>{
  e.preventDefault();if(busy||submit.disabled)return;
  const websiteDraft=e.submitter===draftButton;
  const message=input.value.trim();if(!message)return;
  let session;
  try{
   let auth=window.allbizAuth;
   if(!auth&&panel.id==='allbizStandaloneHelp'){
    const {createClient}=await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
    auth=createClient(new URL(endpoint).origin,publicKey).auth;
    window.allbizAuth=auth;
   }
   session=(await auth?.getSession())?.data?.session;
  }catch{}
  if(!session?.access_token){badge.textContent='Log eerst in bij Mijn account om AI te gebruiken.';return}
  input.value='';add(message,true);busy=true;submit.disabled=true;draftButton.disabled=true;badge.textContent=websiteDraft?'AI maakt je websiteconcept…':'AI verwerkt je vraag...';
  try{
   const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),25000);
   const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','apikey':publicKey,'Authorization':'Bearer '+session.access_token},body:JSON.stringify(websiteDraft?{message,action:'website_draft'}:{message,history:history.slice(-6)}),signal:controller.signal});
   clearTimeout(timeout);
   const data=await res.json();
   if(!res.ok)throw Error(data.error||'AI niet beschikbaar.');
   if(websiteDraft){
    const draft=data.draft;
    if(!draft)throw Error('Geen websiteconcept ontvangen.');
    add([draft.brand,draft.description,draft.about,draft.services].join('\n\n'),false);
    badge.textContent='Websiteconcept klaar.';
    const ownerId=session.user?.id;
    if(document.getElementById('site')){
     offerDraft(messages,draft,ownerId);
    }else{
     const open=document.createElement('button');
     open.type='button';open.textContent='Open concept in websitebouwer';
     open.addEventListener('click',()=>{
      try{
       sessionStorage.setItem(draftKey,JSON.stringify({ownerId,draft}));
       location.assign('./index.html#site');
      }catch{badge.textContent='Openen mislukt. Je kunt de concepttekst hierboven kopiëren.';}
     });
     messages.append(open);
    }
    return;
   }
   if(!data.answer)throw Error('AI niet beschikbaar.');
   add(data.answer,false);history.push({role:'user',content:message},{role:'assistant',content:data.answer});badge.textContent='Antwoord ontvangen.';
  }catch(err){add(err.message||'AI tijdelijk niet beschikbaar.',false);badge.textContent='Je kunt de gratis hulp blijven gebruiken.'}
  finally{busy=false;submit.disabled=false;draftButton.disabled=false}
 });
})();