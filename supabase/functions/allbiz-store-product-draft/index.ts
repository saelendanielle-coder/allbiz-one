import {createClient} from "npm:@supabase/supabase-js@2.49.8";
const origin="https://saelendanielle-coder.github.io",headers={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"content-type,authorization,apikey","Access-Control-Allow-Methods":"POST,OPTIONS","Content-Type":"application/json","Cache-Control":"no-store"},reply=(x:unknown,s=200)=>new Response(JSON.stringify(x),{status:s,headers});
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return reply({error:"Method not allowed"},405);
 if(req.headers.get("origin")!==origin)return reply({error:"Invalid origin"},403);
 const bearer=req.headers.get("authorization")||"";if(!bearer.startsWith("Bearer "))return reply({error:"Log eerst in"},401);
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");if(!url||!key)return reply({error:"Service unavailable"},503);
 const db=createClient(url,key,{auth:{persistSession:false}});
 const {data:auth,error:ae}=await db.auth.getUser(bearer.slice(7));if(ae||!auth.user||auth.user.is_anonymous)return reply({error:"Sessie verlopen"},401);
 let body:any;try{body=await req.json()}catch{return reply({error:"Invalid JSON"},400)}
 const name=String(body?.name||"").trim(),description=String(body?.description||"").trim(),price=Number(body?.price),stock=Number(body?.stock);
 if(name.length<2||name.length>160||description.length>2000||!Number.isFinite(price)||price<=0||!Number.isSafeInteger(Math.round(price*100))||Math.abs(price*100-Math.round(price*100))>0.0001||price*100>10000000||!Number.isInteger(stock)||stock<0||stock>1000000)return reply({error:"Controleer naam, prijs en voorraad"},400);
 // A draft is always private. Preserve explicit zeroes and leave unknown costs unset.
 const pricing = body?.pricing ?? null;
 if(pricing!==null){
   const fields: Record<string,number>={buy:10000000,ship:10000000,extra:10000000,fee:9999,vat:10000,target:10000000};
   if(typeof pricing!=="object" || Array.isArray(pricing) ||
      Object.keys(pricing).some(k=>!Object.hasOwn(fields,k)||!Number.isSafeInteger(pricing[k])||
        pricing[k]<(k==="target"?1:0)||pricing[k]>fields[k]))return reply({error:"Controleer de kosten en het winstbedrag."},400);
 }
 const item={pricing,seller_id:auth.user.id,name,description,price_cents:Math.round(price*100),stock,kind:"physical",digital_file_path:"",is_listed:false};
 const {data,error}=await db.from("allbiz_catalog_products").insert(item).select("id,name,price_cents,is_listed").single();
 if(error?.code==="23514")return reply({error:"Controleer je verkoopprijs, kosten en winstdoel."},400);
 if(error)return reply({error:"Productconcept kon niet veilig worden bewaard"},503);
 return reply({saved:true,product:data,public:false,message:"Product als privéconcept opgeslagen. Nog niet te koop."},201);
});
