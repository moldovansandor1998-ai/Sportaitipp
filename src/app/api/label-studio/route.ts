import { createHash, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authed } from "@/lib/apiAuth";
import { isInternalOwner } from "@/lib/security/internalAccess";
import { serviceClient } from "@/lib/supabase/server";
import { renderLabelVideo } from "@/server/label-studio/render";
import { APPROVED_SYNC_PARTS, splitSyncAvailable, CLIP_COST_CENTS, CLIP_SECONDS, EMPTY_STUDIO, isInBudget, maxMoneyCents, maxUploadBytes, safeMime, type Asset, type Studio } from "@/lib/label-studio/model";
export const runtime="nodejs";
export const maxDuration=300;
export const dynamic="force-dynamic";
const bucket="label-studio-private";
const wave="https://api.wavespeed.ai/api/v3";
// This is limited to the exact media for the one already approved, 75-second job.
const approvedVideoSha256="4ecafd1b233e0471e93906afd573cbac8dcc1da875c794c8c1009ec3e79b4c7a";
const approvedAudioSha256="96b222f7e5561ac902fe3eac7b28d6162bfb9845e9e5ecff28144379e78019e5";
const splitSyncHashes={
  1:{video:"dbfc7e309a1a54eeefbfb9c8c4a6f799ca13a225cc401dd735faf8cc3e9da938",audio:"b3bbc1e319fd7e77c30d7bea6e6a14eece090c5dc5ece00a2be362a44af32b9d"},
  2:{video:"d0d403c34bce9ddb461a03a1a87b59d7c05b7b68310b1305cd86a4e585f79fc8",audio:"323883a969ca0a8661688e5225c280363b68ba80b7ccd331aa5d4521f490222a"},
} as const;
const sha256=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const waveKey=()=>process.env.WAVESPEED_API_KEY?.trim();
const uuid=z.string().uuid();
const partSchema=z.union([z.literal(1),z.literal(2)]);
const title=z.string().trim().min(1).max(120);
const requestSchema=z.discriminatedUnion("action",[
  z.object({action:z.literal("artist"),name:title,notes:z.string().max(4000),voiceModel:z.string().trim().max(100)}),
  z.object({action:z.literal("setVoice"),artist:uuid,voiceModel:z.string().trim().min(1).max(100)}),
  z.object({action:z.literal("project"),artist:uuid,name:title,lyrics:z.string().max(20000),cents:z.number().int().min(0).max(maxMoneyCents)}),
  z.object({action:z.literal("editProject"),project:uuid,name:title,lyrics:z.string().max(20000),cents:z.number().int().min(0).max(maxMoneyCents)}),
  z.object({action:z.literal("signUpload"),kind:z.enum(["reference","audio","clip"]),mime:z.string().max(40),size:z.number().int().min(1).max(maxUploadBytes),name:title}),
  z.object({action:z.literal("finishUpload"),asset:uuid}),
  z.object({action:z.literal("open"),asset:uuid}),
  z.object({action:z.literal("attachRef"),artist:uuid,asset:uuid}),
  z.object({action:z.literal("approveAudio"),project:uuid,approved:z.boolean()}),
  z.object({action:z.literal("attachAudio"),project:uuid,asset:uuid}),
  z.object({action:z.literal("scene"),project:uuid,name:title,prompt:z.string().trim().min(1).max(2000),reference:uuid}),
  z.object({action:z.literal("sceneClip"),project:uuid,scene:uuid,asset:uuid}),
  z.object({action:z.literal("trim"),project:uuid,scene:uuid,seconds:z.number().min(1).max(CLIP_SECONDS)}),
  z.object({action:z.literal("approve"),project:uuid,scene:uuid,approved:z.boolean()}),
  z.object({action:z.literal("order"),project:uuid,scene:uuid,delta:z.union([z.literal(1),z.literal(-1)])}),
  z.object({action:z.literal("generate"),project:uuid,scene:uuid,confirmed:z.literal(true)}),
  z.object({action:z.literal("refresh"),project:uuid,scene:uuid}),
  z.object({action:z.literal("submitApprovedLipSync"),video:uuid,audio:uuid,confirmed:z.literal(true),part:partSchema.optional()}),
  z.object({action:z.literal("refreshApprovedLipSync"),part:partSchema.optional()}),
  z.object({action:z.literal("checkApprovedLipSyncBalance")}),
  z.object({action:z.literal("render"),project:uuid,vertical:z.boolean()}),
]);
class StudioError extends Error { constructor(message:string, readonly status=400){super(message);} }
const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const fail = (s:string,n=400):never => {throw new StudioError(s,n);};
function checkStorage<T>(data:T|null,error:unknown):T {
  if(error || data===null) throw new StudioError("A privát fájlművelet nem sikerült.",502);
  return data;
}
async function owner(req:NextRequest) {
  const u=await authed(req);
  if(!u || !isInternalOwner(u.email) || !u.email_confirmed_at) throw new StudioError("A stúdió nem érhető el.",404);
  return u;
}
async function read(ownerId:string) {
  const sb=serviceClient();
  const {data,error}=await sb.from("label_studio_workspaces").select("version,data").eq("owner_id",ownerId).maybeSingle();
  if(error) throw new StudioError("A privát stúdió tárolója még nem érhető el.",503);
  return {studio: (data?.data ?? structuredClone(EMPTY_STUDIO)) as Studio, version:(data?.version ?? -1) as number};
}
async function change<T>(ownerId:string,fn:(s:Studio)=>T):Promise<T> {
  const {studio,version}=await read(ownerId);
  const result=fn(studio);
  const table=serviceClient().from("label_studio_workspaces");
  const row={owner_id:ownerId,version:version+1,data:studio,updated_at:new Date().toISOString()};
  const write=version<0?table.insert(row):table.update(row).eq("owner_id",ownerId).eq("version",version);
  const {data,error}=await write.select("version").maybeSingle();
  if(error?.code==="23505" || (!data&&!error)) fail("Közben változott a projekt. Frissíts és próbáld újra.",409);
  if(error) throw new StudioError("A privát stúdió mentése nem sikerült.",503);
  return result;
}
// CAS retry only for local bookkeeping. Never retry a paid submit automatically.
async function saveRemote<T>(id:string,fn:(s:Studio)=>T) {
  for(let i=0;i<3;i++) try{return await change(id,fn);}catch(e){if(!(e instanceof StudioError)||e.status!==409||i===2)throw e;}
  throw new Error("unreachable");
}
function getById<T extends {id:string}>(rows:T[],id:string|undefined):T {
  const row=rows.find(r=>r.id===id);
  if(!row) throw new StudioError("A kért elem nem található.",404);
  return row;
}
function asset(s:Studio,id:string,kind?:Asset["kind"]) {
  const a=getById(s.assets,id);
  if(a.status!=="ready" || (kind && kind!==a.kind)) fail("Ez a fájl nem használható itt.");
  return a;
}
function storeFor(){return serviceClient().storage.from(bucket);}
async function audioOrVideo(path:string){
  const {data,error}=await storeFor().download(path);
  const file=checkStorage(data,error);
  if(file.size>maxUploadBytes) fail("Túl nagy fájl.");
  return Buffer.from(await file.arrayBuffer());
}
function newAsset(userId:string,kind:Asset["kind"],mime:string,name:string,id:string=randomUUID()):Asset{
  return {id,path:`${userId}/${kind}/${id}.${safeMime[mime]}`,kind,mime,name,status:"pending"};
}
async function saveVideo(a:Asset,body:Buffer,upsert=false) {
  if(body.length<12 || body.length>maxUploadBytes || body.toString("ascii",4,8)!=="ftyp") fail("A generált MP4 nem használható.",502);
  const {data,error}=await storeFor().upload(a.path,body,{contentType:a.mime,upsert});
  checkStorage(data,error); a.status="ready";
}
async function waveBalance(){
  const r=await fetch(`${wave}/balance`,{headers:{Authorization:`Bearer ${waveKey()}`},signal:AbortSignal.timeout(10000),cache:"no-store"});
  if(!r.ok)return {status:r.status};
  const raw=await r.json().catch(()=>null);
  const amount=raw?.data?.balance;
  return {status:r.status,amount:typeof amount==="number"&&Number.isFinite(amount)?amount:undefined};
}
async function waveRequest(path:string,body?:Record<string,unknown>){
  const key=waveKey();
  if(!key) fail("A StartAI WaveSpeed-kulcsa nincs beállítva.",503);
  const r=await fetch(`${wave}/${path}`,{method:body?"POST":"GET",headers:{Authorization:`Bearer ${key}`,...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(18000),cache:"no-store"});
  if(!r.ok) throw new StudioError("A WaveSpeed nem igazolta vissza a műveletet.",r.status>=400&&r.status<500?422:502);
  const raw=await r.json();
  if(raw.code>=400) throw new StudioError("A WaveSpeed nem fogadta el a kérést.",raw.code<500?422:502);
  return raw.data??raw;
}
function providerOutput(value:unknown){
  if(typeof value!=="string") fail("A szolgáltató nem adott videót.",502);
  let u:URL;
  try{u=new URL(value as string);}catch{throw new StudioError("Érvénytelen videóhivatkozás.",502);}
  if(u.protocol!=="https:"||u.port||u.username||u.password||!(
    u.hostname==="cdn.cachegalaxy.com"||u.hostname==="d2h7xmz5gqybh9.cloudfront.net"||u.hostname==="wavespeed.ai"||u.hostname.endsWith(".wavespeed.ai")||u.hostname==="wavespeedcdn.com"||u.hostname.endsWith(".wavespeedcdn.com")
  )) fail(`A videó nem engedélyezett tárhelyről érkezett (${u.hostname.slice(0,120)}).`,502);
  return u;
}
async function fetchOutput(url:unknown) {
  const r=await fetch(providerOutput(url),{signal:AbortSignal.timeout(45000),redirect:"error",cache:"no-store"});
  const len=Number(r.headers.get("content-length")??0);
  if(!r.ok || !r.body || len>maxUploadBytes) throw new StudioError("A kész szolgáltatói klip nem tölthető le.",502);
  const reader=r.body.getReader(); const parts:Buffer[]=[]; let size=0;
  try{while(true){const n=await reader.read(); if(n.done)break; size+=n.value.byteLength;if(size>maxUploadBytes)fail("Túl nagy szolgáltatói klip.",502);parts.push(Buffer.from(n.value));}}
  finally{await reader.cancel().catch(()=>{});}
  return Buffer.concat(parts);
}
const report=(e:unknown)=>e instanceof StudioError?json({error:e.message},e.status):json({error:"A művelet nem fejeződött be. Frissítsd az állapotot."},500);
export async function GET(req:NextRequest){
  try{
    const u=await owner(req);
    const {studio}=await read(u.id);
    return json({studio,waveEnabled:!!waveKey()});
  }catch(e){return report(e);}
}
export async function POST(req:NextRequest){
  try{
    const u=await owner(req);
    if(req.headers.get("origin")!==req.nextUrl.origin) fail("Érvénytelen kérés.",403);
    const parsed=requestSchema.safeParse(await req.json().catch(()=>null));
    if(!parsed.success) return json({error:"Érvénytelen stúdióművelet."},400);
    const x=parsed.data;
    if(x.action==="signUpload"){
      if(!Object.hasOwn(safeMime,x.mime)||!(x.kind==="reference"?x.mime.startsWith("image/"):x.kind==="audio"?x.mime.startsWith("audio/"):x.mime==="video/mp4")) fail("Nem támogatott fájlformátum.");
      const a=newAsset(u.id,x.kind,x.mime,x.name);
      await change(u.id,s=>{if(s.assets.length>=600)fail("Megtelt a stúdió fájllistája.");s.assets.push(a);});
      const {data,error}=await storeFor().createSignedUploadUrl(a.path);
      return json({assetId:a.id,path:a.path,token:checkStorage(data,error).token});
    }
    if(x.action==="open"||x.action==="finishUpload"){
      const {studio}=await read(u.id);
      const a=getById(studio.assets,x.asset);
      if(x.action==="open"){
        asset(studio,a.id);
        const {data,error}=await storeFor().createSignedUrl(a.path,300);
        return json({url:checkStorage(data,error).signedUrl});
      }
      const {data,error}=await storeFor().info(a.path);
      const actual=checkStorage(data,error);
      if(!actual.size||actual.size>maxUploadBytes||actual.contentType!==a.mime)fail("A feltöltött fájl formátuma vagy mérete nem egyezik.");
      await change(u.id,s=>{getById(s.assets,a.id).status="ready";});
      return json({ok:true});
    }
    if(x.action==="submitApprovedLipSync"){
      if(!waveKey()) fail("A StartAI WaveSpeed-kulcsa nincs beállítva.",503);
      const {studio}=await read(u.id);
      const part=x.part;
      const validateSlot=(s:Studio)=>{
        if(part!==undefined && !splitSyncAvailable(s,part))fail("A feldolgozás előfeltételei még nem teljesülnek.",409);
        if(part!==undefined?s.splitLipSync?.[part]:s.lipSync)fail("A jóváhagyott szájszinkronhoz már tartozik egy beküldés.",409);
      };
      validateSlot(studio);
      const video=asset(studio,x.video,"clip"),audio=asset(studio,x.audio,"audio");
      if(video.mime!=="video/mp4" || !["audio/wav","audio/x-wav"].includes(audio.mime))fail("A szájszinkronhoz MP4 és WAV fájl kell.");
      const [v,a]=await Promise.all([audioOrVideo(video.path),audioOrVideo(audio.path)]);
      const hashes=part!==undefined?splitSyncHashes[part]:{video:approvedVideoSha256,audio:approvedAudioSha256};
      if(sha256(v)!==hashes.video || sha256(a)!==hashes.audio)fail("A fájl nem egyezik a jóváhagyott csomaggal.");
      if(part!==undefined){
        const {amount}=await waveBalance();
        const estimate=APPROVED_SYNC_PARTS[part-1].estimateUsd;
        if(amount===undefined)throw new StudioError("A WaveSpeed-egyenleget nem sikerült ellenőrizni; a generálás nem indult el.",503);
        if(amount<estimate)fail("Az ellenőrzött WaveSpeed-egyenleg még nem fedezi ezt a részt; a generálás nem indult el.",422);
      }
      const signedMedia=async(path:string)=>{
        const {data,error}=await storeFor().createSignedUrl(path,3600);
        return checkStorage(data,error).signedUrl;
      };
      const [videoUrl,audioUrl]=await Promise.all([signedMedia(video.path),signedMedia(audio.path)]);
      const id=randomUUID();
      await change(u.id,s=>{
        validateSlot(s);
        const job={id,video:video.id,audio:audio.id,state:"submitting" as const,started:Date.now()};
        if(part!==undefined)(s.splitLipSync??={})[part]=job;else s.lipSync=job;
      });
      const slot=(s:Studio)=>part!==undefined?s.splitLipSync?.[part]:s.lipSync;
      try{
        const result=await waveRequest("sync/lipsync-2-pro",{video:videoUrl,audio:audioUrl,sync_mode:"cut_off"});
        if(typeof result.id!=="string"||!/^[\w-]{1,100}$/.test(result.id))fail("A szolgáltató nem adott feladatazonosítót.",502);
        await saveRemote(u.id,s=>{const j=slot(s);if(j?.id===id)Object.assign(j,{state:"queued",providerId:result.id});});
      }catch(e){
        await saveRemote(u.id,s=>{const j=slot(s);if(j?.id===id&&j.state==="submitting")j.state=e instanceof StudioError&&e.status===422?"failed":"uncertain";});
        throw e;
      }
      return json({ok:true});
    }
    if(x.action==="checkApprovedLipSyncBalance"){
      if(!waveKey()) fail("A StartAI WaveSpeed-kulcsa nincs beállítva.",503);
      const {amount,status}=await waveBalance();
      if(amount===undefined)return json({ok:false,providerHttpStatus:status});
      return json({ok:true,sufficient:amount>=7.875,belowAutoRefillThreshold:amount<5});
    }
    if(x.action==="refreshApprovedLipSync"){
      const {studio}=await read(u.id);
      const part=x.part,slot=(s:Studio)=>part!==undefined?s.splitLipSync?.[part]:s.lipSync;
      const job=slot(studio);
      if(job?.state!=="queued"||!job.providerId)return json({ok:true});
      const result=await waveRequest(`predictions/${encodeURIComponent(job.providerId)}/result`);
      if(result.status==="failed"||result.status==="cancelled"){
        await saveRemote(u.id,s=>{const current=slot(s);if(current?.id===job.id&&current.state==="queued")current.state="failed";});
      }else if(result.status==="completed"){
        const existing=studio.assets.find(a=>a.id===job.id);
        const a=existing??newAsset(u.id,"clip","video/mp4",`WaveSpeed-szajszinkron-${part===undefined?75:APPROVED_SYNC_PARTS[part-1].seconds}s.mp4`,job.id);
        if(!existing)await saveVideo(a,await fetchOutput(result.outputs?.[0]),true);
        await saveRemote(u.id,s=>{
          const current=slot(s);
          if(current?.id!==job.id||current.state!=="queued")return;
          if(!s.assets.some(y=>y.id===a.id))s.assets.push(a);
          Object.assign(current,{state:"done",output:a.id});
        });
      }
      return json({ok:true});
    }
    if(x.action==="generate"){
      if(!waveKey()) fail("A StartAI WaveSpeed-kulcsa nincs beállítva.",503);
      const jobId=randomUUID();
      const reservation=await change(u.id,s=>{
        const p=getById(s.projects,x.project), sc=getById(p.scenes,x.scene);
        if(p.rendering||sc.approved||sc.output||sc.job) fail("Ehhez a jelenethez már van feladat vagy klip. Új próbához adj hozzá új jelenetet.",409);
        if(!isInBudget(p,s.jobs,CLIP_COST_CENTS)) fail("A projekt költségkerete nem elég.");
        const ref=asset(s,sc.reference,"reference");
        const artist=getById(s.artists,p.artist);
        s.jobs.push({projectId:p.id,id:jobId,cost:CLIP_COST_CENTS,state:"submitting",started:Date.now()});
        sc.job=jobId; return {ref,prompt:`Preserve the exact character identity, age and appearance in the supplied reference. One realistic continuous cinematic shot. ${artist.notes.slice(0,850)} ${sc.prompt}`};
      });
      let started=false;
      try{
        const {data,error}=await storeFor().createSignedUrl(reservation.ref.path,3600);
        const image=checkStorage(data,error).signedUrl;
        started=true;
        const provider=await waveRequest("kwaivgi/kling-v3.0-pro/image-to-video",{image,prompt:reservation.prompt,duration:CLIP_SECONDS,sound:false,shot_type:"customize"});
        if(typeof provider.id!=="string"||!/^[\w-]{1,100}$/.test(provider.id)) fail("A szolgáltató nem adott feladatazonosítót.",502);
        await saveRemote(u.id,s=>Object.assign(getById(s.jobs,jobId),{state:"queued",providerId:provider.id}));
      }catch(e){
        await saveRemote(u.id,s=>{const j=getById(s.jobs,jobId);j.state=!started||(e instanceof StudioError&&e.status===422)?"failed":"uncertain";});
        throw e;
      }
      return json({ok:true});
    }
    if(x.action==="refresh"){
      const {studio:s}=await read(u.id);
      const p=getById(s.projects,x.project), sc=getById(p.scenes,x.scene), job=getById(s.jobs,sc.job);
      if(job.state!=="queued"||!job.providerId)return json({ok:true});
      const result=await waveRequest(`predictions/${encodeURIComponent(job.providerId)}/result`);
      if(result.status==="failed"||result.status==="cancelled"){
        await saveRemote(u.id,state=>{getById(state.jobs,job.id).state="failed";});
      }else if(result.status==="completed"){
        const existing=s.assets.find(a=>a.id===job.id);
        const a=existing??newAsset(u.id,"clip","video/mp4",sc.name,job.id);
        if(!existing)await saveVideo(a,await fetchOutput(result.outputs?.[0]),true);
        await saveRemote(u.id,state=>{
          const current=getById(getById(state.projects,p.id).scenes,sc.id);
          if(!state.assets.some(y=>y.id===a.id)) state.assets.push(a);
          if(!current.output)current.output=a.id;
          getById(state.jobs,job.id).state="done";
        });
      }
      return json({ok:true});
    }
    if(x.action==="render"){
      const token=randomUUID();
      const frozen=await change(u.id,s=>{
        const p=getById(s.projects,x.project);
        // An interrupted process may be reclaimed only after its runtime expires.
        const last=p.rendering?.split(":")[1];
        if(last&&Date.now()-Number(last)<360000) fail("Már folyamatban van egy renderelés.",409);
        if(!p.audioApproved)fail("Előbb hagyd jóvá a vokált az előadóhoz.");
        const audio=asset(s,p.audio,"audio");
        const scenes=p.scenes.filter(y=>y.approved&&y.output);
        if(!scenes.length)fail("A renderhez hagyj jóvá legalább egy klipet.");
        p.rendering=`${token}:${Date.now()}`;
        return {audio:audio.path,clips:scenes.map(y=>asset(s,y.output!,"clip").path),seconds:scenes.map(y=>y.seconds)};
      });
      try{
        const clips:Buffer[]=[]; let bytes=0;
        for(const path of frozen.clips){const b=await audioOrVideo(path);bytes+=b.length;if(bytes>130*1024*1024)fail("A klipforrások összmérete túl nagy.");clips.push(b);}
        const a=newAsset(u.id,x.vertical?"vertical":"master","video/mp4",x.vertical?"Shorts előnézet":"YouTube előnézet");
        await saveVideo(a,await renderLabelVideo(clips,frozen.seconds,await audioOrVideo(frozen.audio),x.vertical));
        await saveRemote(u.id,s=>{const p=getById(s.projects,x.project);if(!p.rendering?.startsWith(token+":"))fail("Újabb render indult.",409); s.assets.push(a);if(x.vertical)p.vertical=a.id;else p.master=a.id;delete p.rendering;});
        return json({ok:true});
      }catch(e){await saveRemote(u.id,s=>{const p=getById(s.projects,x.project); if(p.rendering?.startsWith(token+":"))delete p.rendering;});throw e;}
    }
    await change(u.id,s=>{
      if(x.action==="artist"){if(s.artists.length>=25)fail("Elérted az előadók számának korlátját.");s.artists.push({id:randomUUID(),name:x.name,notes:x.notes,voiceModel:x.voiceModel,references:[]});return;}
      if(x.action==="setVoice"){const ar=getById(s.artists,x.artist); if(ar.voiceModel && ar.voiceModel!==x.voiceModel) fail("Ez az előadó már rögzített hanggal rendelkezik."); ar.voiceModel=x.voiceModel;for(const p of s.projects)if(p.artist===ar.id&&!p.voiceModel&&!p.audioApproved)p.voiceModel=x.voiceModel;return;}
      if(x.action==="attachRef"){const ar=getById(s.artists,x.artist);asset(s,x.asset,"reference");if(!ar.references.includes(x.asset)){if(ar.references.length>=30)fail("Az előadó referencialistája megtelt.");ar.references.push(x.asset);} return;}
      if(x.action==="project"){const artist=getById(s.artists,x.artist);if(s.projects.length>=100)fail("Elérted a projektek számának korlátját.");s.projects.push({id:randomUUID(),artist:x.artist,name:x.name,lyrics:x.lyrics,cents:x.cents,voiceModel:artist.voiceModel,audio:"",scenes:[]});return;}
      const p=getById(s.projects,x.project);
      if(p.rendering&&Date.now()-Number(p.rendering.split(":")[1])<360000)fail("Várd meg a futó renderelést.",409);
      if(x.action==="editProject"){Object.assign(p,{name:x.name,lyrics:x.lyrics,cents:x.cents}); return;}
      if(x.action==="attachAudio"){p.audio=asset(s,x.asset,"audio").id;p.audioApproved=false;delete p.master;delete p.vertical;return;}
      if(x.action==="approveAudio"){asset(s,p.audio,"audio");p.audioApproved=x.approved;delete p.master;delete p.vertical;return;}
      if(x.action==="scene"){asset(s,x.reference,"reference");if(!getById(s.artists,p.artist).references.includes(x.reference))fail("Csak az előadóhoz rögzített arcreferencia használható.");if(p.scenes.length>=12)fail("Egy előnézet legfeljebb 12 jelenetes.");p.scenes.push({...{id:randomUUID(),seconds:CLIP_SECONDS,approved:false},name:x.name,prompt:x.prompt,reference:x.reference});return;}
      const sc=getById(p.scenes,x.scene);
      if(x.action==="sceneClip"){sc.output=asset(s,x.asset,"clip").id;sc.approved=false;}
      if(x.action==="trim")sc.seconds=x.seconds;
      if(x.action==="approve"){if(x.approved)asset(s,sc.output??"","clip");sc.approved=x.approved;}
      if(x.action==="order"){const i=p.scenes.indexOf(sc); const j=i+x.delta;if(j>=0&&j<p.scenes.length)[p.scenes[i],p.scenes[j]]=[p.scenes[j],p.scenes[i]];}
      delete p.master;delete p.vertical;
    });
    return json({ok:true});
  }catch(e){return report(e);}
}
