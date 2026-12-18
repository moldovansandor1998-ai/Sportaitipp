"use client";
import Image from "next/image";
import {useCallback,useEffect,useState,type FormEvent,type ReactNode} from "react";
import {browserClient} from "@/lib/supabase/client";
import {APPROVED_SYNC_ESTIMATE_USD,APPROVED_SYNC_LIMIT_USD,APPROVED_SYNC_PARTS,splitSyncAvailable,CLIP_COST_CENTS,EMPTY_STUDIO,type AssetKind,type Studio as StudioState} from "@/lib/label-studio/model";
import styles from "./studio.module.css";

const jobStates={submitting:"Beküldés alatt",queued:"Generálás folyamatban",failed:"Nem sikerült",uncertain:"Bizonytalan szolgáltatói állapot",done:"Elkészült"};
export default function Studio(){
  const [studio,setStudio]=useState<StudioState>(EMPTY_STUDIO);
  const [wave,setWave]=useState(false),[busy,setBusy]=useState(""),[error,setError]=useState(""),[loaded,setLoaded]=useState(false);
  const [syncVideo,setSyncVideo]=useState(""),[syncAudio,setSyncAudio]=useState("");
  const [splitInputs,setSplitInputs]=useState<Record<string,string>>({});
  const [selected,setSelected]=useState(""),[artistId,setArtistId]=useState("");
  const [preview,setPreview]=useState<{url:string;name:string;kind:AssetKind}|null>(null);
  const project=studio.projects.find(x=>x.id===selected)??studio.projects[0];
  const artist=studio.artists.find(x=>x.id===artistId)??studio.artists[0];
  const projectArtist=studio.artists.find(x=>x.id===project?.artist);
  const hasQueued=studio.jobs.some(j=>j.state==="queued")||studio.lipSync?.state==="queued"||APPROVED_SYNC_PARTS.some(({part})=>studio.splitLipSync?.[part]?.state==="queued");
  const refs=studio.assets.filter(x=>x.kind==="reference"&&x.status==="ready");
  const api=useCallback(async(body?:Record<string,unknown>)=>{
    const {data}=await browserClient().auth.getSession();
    const token=data.session?.access_token;
    if(!token)throw new Error("Jelentkezz be, majd nyisd meg újra a stúdiót.");
    const res=await fetch("/api/label-studio",{method:body?"POST":"GET",headers:{Authorization:`Bearer ${token}`,...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,cache:"no-store"});
    const answer=await res.json().catch(()=>({}));
    if(!res.ok)throw new Error(answer.error??"A művelet nem sikerült.");
    return answer;
  },[]);
  const load=useCallback(async()=>{
    const r=await api();setStudio(r.studio);setWave(r.waveEnabled);setLoaded(true);
  },[api]);
  useEffect(()=>{void load().catch(e=>setError(e.message));},[load]);
  useEffect(()=>{
    if(!hasQueued||busy)return;
    const timer=window.setTimeout(async()=>{
      const running=studio.projects.flatMap(p=>p.scenes.filter(sc=>studio.jobs.some(j=>j.id===sc.job&&j.state==="queued")).map(sc=>({project:p.id,scene:sc.id})));
      for(const job of running) await api({action:"refresh",...job}).catch(()=>{});
      if(studio.lipSync?.state==="queued")await api({action:"refreshApprovedLipSync"}).catch(()=>{});
      for(const {part} of APPROVED_SYNC_PARTS)if(studio.splitLipSync?.[part]?.state==="queued")await api({action:"refreshApprovedLipSync",part}).catch(()=>{});
      await load().catch(()=>{});
    },16000);
    return ()=>window.clearTimeout(timer);
  },[hasQueued,busy,studio,load,api]);
  const action=async(label:string,fn:()=>Promise<unknown>)=>{
    if(busy)return;setError("");setBusy(label);
    try{await fn();await load();}
    catch(e){setError(e instanceof Error?e.message:"A művelet nem sikerült.");await load().catch(()=>{});}
    finally{setBusy("");}
  };
  const [syncBalance,setSyncBalance]=useState("");
  const send=(body:Record<string,unknown>)=>action("Mentés…",()=>api(body));
  const form=(e:FormEvent<HTMLFormElement>,fn:(f:FormData)=>void)=>{e.preventDefault();fn(new FormData(e.currentTarget));};
  const upload=(kind:AssetKind,file:File,then:(id:string)=>Promise<unknown>)=>action("Feltöltés…",async()=>{
    const mime=file.type||(/\.wav$/i.test(file.name)?"audio/wav":/\.mp3$/i.test(file.name)?"audio/mpeg":/\.mp4$/i.test(file.name)?"video/mp4":"");
    const info=await api({action:"signUpload",kind,mime,size:file.size,name:file.name.slice(0,120)});
    const {error}=await browserClient().storage.from("label-studio-private").uploadToSignedUrl(info.path,info.token,file,{contentType:mime});
    if(error)throw new Error("A privát feltöltés nem sikerült.");
    await api({action:"finishUpload",asset:info.assetId});await then(info.assetId);
  });
  const open=(id:string)=>action("Előnézet megnyitása…",async()=>{
    const item=studio.assets.find(x=>x.id===id);if(!item)return;
    const r=await api({action:"open",asset:id});
    setPreview({url:r.url,name:item.name,kind:item.kind});
  });
  const fileInput=(label:string,accept:string,onFile:(file:File)=>void)=> <label className={styles.file}>{label}<input type="file" accept={accept} disabled={!!busy} onChange={e=>{const file=e.target.files?.[0];if(file)onFile(file);e.target.value="";}}/></label>;
  const button=(label:ReactNode,fn:()=>void,disabled=false)=><button type="button" disabled={!!busy||disabled} onClick={fn}>{label}</button>;
  return <main className={styles.wrap}>
    <header className={styles.hero}><span>PRIVÁT · KIADÓI MUNKATÉR</span><h1>Kiadói Stúdió</h1><p>Egy előadó, felismerhető hang és arc. Itt készül a dalból a jóváhagyott klip.</p></header>
    {error&&<p className={styles.error} role="alert">{error}</p>}
    {busy&&<p className={styles.notice} role="status">{busy}</p>}
    {!loaded&&<p>{error?button("Újrapróbálkozás",()=>void action("Ellenőrzés…",load)):"A privát munkatér betöltése…"}</p>}
    {loaded&&<div className={styles.grid}>
      <section className={styles.panel}>
        <h2>1. Előadó és referenciák</h2>
        <form onSubmit={e=>form(e,f=>void send({action:"artist",name:f.get("name"),notes:f.get("notes"),voiceModel:f.get("voice")}))}>
          <label>Előadói név<input name="name" placeholder="Új előadó neve" maxLength={120} required/></label>
          <label>Fix hangmodell / Suno Persona azonosító<input name="voice" maxLength={100} placeholder="A már jóváhagyott hang hivatkozása"/></label>
          <label>Karakterjegyek<textarea name="notes" maxLength={4000} rows={3} placeholder="Arc, haj, öltözék, hang és képi világ"/></label>
          <button disabled={!!busy}>Előadó létrehozása</button>
        </form>
        {artist&&<><label>Aktív előadó<select value={artist.id} onChange={e=>setArtistId(e.target.value)}>{studio.artists.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <p className={styles.muted}>Hang: {artist.voiceModel||"nincs rögzítve"}</p>
          {!artist.voiceModel&&<form onSubmit={e=>form(e,f=>void send({action:"setVoice",artist:artist.id,voiceModel:f.get("voice")}))}><label>Jóváhagyott hang azonosítója<input name="voice" required maxLength={100}/></label><button disabled={!!busy}>Hang végleges rögzítése</button></form>}
          {fileInput("Arcreferencia feltöltése","image/jpeg,image/png,image/webp",f=>void upload("reference",f,id=>api({action:"attachRef",artist:artist.id,asset:id})))}
          <div className={styles.row}>{artist.references.map(id=><span key={id}>{button(refs.find(a=>a.id===id)?.name??"Referencia",()=>void open(id))}</span>)}</div></>}
      </section>
      <section className={styles.panel}>
        <h2>2. Dalprojekt</h2>
        <form onSubmit={e=>form(e,f=>artist&&void send({action:"project",artist:artist.id,name:f.get("name"),lyrics:f.get("lyrics"),cents:Math.round(Number(f.get("budget"))*100)}))}>
          <label>Dal címe<input name="name" required maxLength={120}/></label>
          <label>Dalszöveg<textarea name="lyrics" rows={4} maxLength={20000}/></label>
          <label>Generálási keret (USD)<input name="budget" type="number" min="0" max="500" step="0.01" defaultValue="0" required/></label>
          <button disabled={!artist||!!busy}>Projekt létrehozása az aktív előadóhoz</button>
        </form>
        {project&&<><label>Aktív projekt<select value={project.id} onChange={e=>setSelected(e.target.value)}>{studio.projects.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <p className={styles.muted}>{projectArtist?.name} · rögzített hang: {project.voiceModel||"nincs megadva"}</p>
          <details><summary>Szerkesztés és költségkeret</summary><form key={project.id} onSubmit={e=>form(e,f=>void send({action:"editProject",project:project.id,name:f.get("name"),lyrics:f.get("lyrics"),cents:Math.round(Number(f.get("budget"))*100)}))}><label>Cím<input name="name" defaultValue={project.name} required maxLength={120}/></label><label>Dalszöveg<textarea name="lyrics" defaultValue={project.lyrics} rows={4} maxLength={20000}/></label><label>USD-keret<input name="budget" type="number" min="0" max="500" step="0.01" defaultValue={project.cents/100} required/></label><button disabled={!!busy}>Változások mentése</button></form></details>
          {fileInput("Suno / WAV / MP3 import","audio/wav,audio/x-wav,audio/mpeg,.wav,.mp3",f=>void upload("audio",f,id=>api({action:"attachAudio",project:project.id,asset:id})))}
          {project.audio&&<div className={styles.row}>{button("Dal meghallgatása",()=>void open(project.audio))}
            {button(project.audioApproved?"Vokál jóváhagyásának visszavonása":"A vokál megfelel az előadónak",()=>void send({action:"approveAudio",project:project.id,approved:!project.audioApproved}))}</div>}
        </>}
      </section>
      {project&&<section className={`${styles.panel} ${styles.wide}`}>
        <h2>3. Jelenetek és generálás</h2>
        <p className={styles.muted}>Foglalás: ${(studio.jobs.filter(j=>j.projectId===project.id).reduce((a,b)=>a+b.cost,0)/100).toFixed(2)} / ${(project.cents/100).toFixed(2)} USD becsült keret. {!wave&&"A StartAI WaveSpeed-kulcsa nincs beállítva; saját klip feltölthető."}</p>
        <form onSubmit={e=>form(e,f=>void send({action:"scene",project:project.id,name:f.get("name"),prompt:f.get("prompt"),reference:f.get("reference")}))}>
          <label>Jelenet neve<input name="name" required maxLength={120}/></label>
          <label>Arcreferencia<select name="reference" required><option value="">Válassz az előadó képei közül</option>{projectArtist?.references.map(id=><option key={id} value={id}>{refs.find(a=>a.id===id)?.name??id}</option>)}</select></label>
          <label>Jelenet leírása<textarea name="prompt" rows={3} required maxLength={2000} placeholder="Helyszín, fény és egy konkrét kameramozgás"/></label>
          <button disabled={!!busy||!projectArtist?.references.length}>Jelenet hozzáadása</button>
        </form>
        {project.scenes.map((sc,i)=>{
          const j=studio.jobs.find(x=>x.id===sc.job);
          const scope={project:project.id,scene:sc.id};
          return <article key={sc.id} className={styles.scene}><div className={styles.row}><strong>{i+1}. {sc.name}</strong><span className={styles.tag}>{sc.approved?"Jóváhagyva":j?jobStates[j.state]:sc.output?"Klip feltöltve":"Tervezet"}</span></div>
            <p>{sc.prompt}</p><div className={styles.row}>
            {button("↑",()=>void send({action:"order",...scope,delta:-1}),i===0)}
            {button("↓",()=>void send({action:"order",...scope,delta:1}),i===project.scenes.length-1)}
            {!j&&!sc.output&&button(`Kling indítása (kb. ${(CLIP_COST_CENTS/100).toFixed(2)} USD)`,()=>{if(window.confirm("Elindítod ezt a fizetős, 5 másodperces generálást?"))void send({action:"generate",...scope,confirmed:true});},!wave)}
            {j?.state==="queued"&&button("Állapot frissítése",()=>void send({action:"refresh",...scope}))}
            {(j?.state==="submitting"||j?.state==="uncertain")&&<small>Nem indítjuk újra automatikusan, hogy ne terheljen kétszer.</small>}
            {sc.output&&button("Klip megtekintése",()=>void open(sc.output!))}
            {sc.output&&button(sc.approved?"Visszavonás":"Klip jóváhagyása",()=>void send({action:"approve",...scope,approved:!sc.approved}))}
            </div>
            {fileInput("Saját MP4 használata","video/mp4",f=>void upload("clip",f,id=>api({action:"sceneClip",...scope,asset:id})))}
            <form className={styles.inline} key={`${sc.id}-${sc.seconds}`} onSubmit={e=>form(e,f=>void send({action:"trim",...scope,seconds:Number(f.get("seconds"))}))}><label>Hossz (mp)<input type="number" name="seconds" min="1" max="5" step="0.1" defaultValue={sc.seconds}/></label><button disabled={!!busy}>Hossz mentése</button></form>
          </article>;
        })}
      </section>}
      {project&&<section className={`${styles.panel} ${styles.wide}`}><h2>4. Vágás és export</h2><p>Az elfogadott jeleneteket a fenti sorrendben fűzi össze a jóváhagyott dallal. Nem publikál automatikusan.</p><div className={styles.row}>
        {button("16:9 előnézet renderelése",()=>void action("Videó összeállítása…",()=>api({action:"render",project:project.id,vertical:false})),!project.audioApproved||!project.scenes.some(s=>s.approved))}
        {button("9:16 előnézet renderelése",()=>void action("Álló videó összeállítása…",()=>api({action:"render",project:project.id,vertical:true})),!project.audioApproved||!project.scenes.some(s=>s.approved))}
        {project.master&&button("YouTube-előnézet megnyitása",()=>void open(project.master!))}
        {project.vertical&&button("Shorts-előnézet megnyitása",()=>void open(project.vertical!))}
      </div></section>}
      <section className={`${styles.panel} ${styles.wide}`} aria-label="WaveSpeed szájszinkron">
        <h2>5. WaveSpeed szájszinkron</h2>
        <p>A három klip jóváhagyott, 75 másodperces csomagja. Becsült díj: ${APPROVED_SYNC_ESTIMATE_USD} USD; jóváhagyott keret: ${APPROVED_SYNC_LIMIT_USD} USD. A már beállított StartAI-kulcsot használja.</p>
        {!studio.lipSync&&<>
          {fileInput("75 mp-es MP4 feltöltése","video/mp4,.mp4",f=>void upload("clip",f,async id=>setSyncVideo(id)))}
          {fileInput("75 mp-es WAV feltöltése","audio/wav,audio/x-wav,.wav",f=>void upload("audio",f,async id=>setSyncAudio(id)))}
          <label>Szájszinkron videó<select value={syncVideo} onChange={e=>setSyncVideo(e.target.value)}><option value="">MP4 kiválasztása</option>{studio.assets.filter(a=>a.kind==="clip"&&a.status==="ready"&&a.name.endsWith("-75s.mp4")).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label>Szájszinkron hang<select value={syncAudio} onChange={e=>setSyncAudio(e.target.value)}><option value="">WAV kiválasztása</option>{studio.assets.filter(a=>a.kind==="audio"&&a.status==="ready"&&a.name.endsWith("-75s.wav")).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          {button("Jóváhagyott szájszinkron indítása",()=>void send({action:"submitApprovedLipSync",video:syncVideo,audio:syncAudio,confirmed:true}),!wave||!syncVideo||!syncAudio)}
        </>}
        {studio.lipSync&&<p role="status">{jobStates[studio.lipSync.state]}. Egy beküldés engedélyezett; nincs automatikus újrapróbálkozás.</p>}
        {studio.lipSync?.state==="queued"&&button("Szájszinkron állapotának frissítése",()=>void send({action:"refreshApprovedLipSync"}))}
        {studio.lipSync?.state==="failed"&&button("WaveSpeed-egyenleg ellenőrzése",()=>void action("Egyenleg ellenőrzése…",async()=>{
          const r=await api({action:"checkApprovedLipSyncBalance"});
          setSyncBalance(r.ok?(r.sufficient?"Az ellenőrzött kulcshoz tartozó egyenleg fedezi a feladat díját.":r.belowAutoRefillThreshold?"Az egyenleg 5 USD alatt van.":"Az egyenleg legalább 5 USD, de nem fedezi a feladat díját."):`A WaveSpeed egyenleglekérdezése nem sikerült (HTTP ${r.providerHttpStatus}).`);
        }),!wave)}
        {syncBalance&&<p role="status">{syncBalance}</p>}
        {studio.lipSync?.output&&button("Szinkronizált MP4 megnyitása",()=>void open(studio.lipSync!.output!))}
        {splitSyncAvailable(studio,1)&&<div>
          <p>Az eredeti kérést a WaveSpeed nem indította el. A jóváhagyott 75 mp két részben dolgozható fel. A második rész csak az első elkészülte és sikeres egyenleg-ellenőrzés után indítható.</p>
          {APPROVED_SYNC_PARTS.map(({part,seconds,estimateUsd})=>{
            const job=studio.splitLipSync?.[part];
            const update=(kind:"video"|"audio",id:string)=>setSplitInputs(prev=>({...prev,[part+kind]:id}));
            const video=splitInputs[part+"video"]??"",audio=splitInputs[part+"audio"]??"";
            const eligible=studio.assets.filter(a=>a.status==="ready"&&a.name.startsWith(`Szajszinkron-resz-${part}.`));
            if(!job&&!splitSyncAvailable(studio,part))return null;
            return <article className={styles.scene} key={part} aria-label={`Szájszinkron ${part}. rész`}>
              <h3>{part}. rész · {seconds} mp · {estimateUsd.toFixed(3)} USD</h3>
              {!job&&<>
                {fileInput(`${part}. rész MP4 feltöltése`,"video/mp4,.mp4",f=>void upload("clip",f,async id=>update("video",id)))}
                {fileInput(`${part}. rész WAV feltöltése`,"audio/wav,audio/x-wav,.wav",f=>void upload("audio",f,async id=>update("audio",id)))}
                <label>{part}. rész videó<select value={video} onChange={e=>update("video",e.target.value)}><option value="">MP4 kiválasztása</option>{eligible.filter(a=>a.kind==="clip").map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
                <label>{part}. rész hang<select value={audio} onChange={e=>update("audio",e.target.value)}><option value="">WAV kiválasztása</option>{eligible.filter(a=>a.kind==="audio").map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
                {button(`${part}. rész indítása`,()=>void send({action:"submitApprovedLipSync",part,video,audio,confirmed:true}),!wave||!video||!audio)}
              </>}
              {job&&<p role="status">{jobStates[job.state]}.</p>}
              {job?.state==="queued"&&button(`${part}. rész frissítése`,()=>void send({action:"refreshApprovedLipSync",part}))}
              {job?.output&&button(`${part}. rész szinkronizált MP4 megnyitása`,()=>void open(job.output!))}
            </article>;
          })}
        </div>}
      </section>
    </div>}
    {preview&&<section className={`${styles.panel} ${styles.preview}`} aria-label="Privát média előnézet"><div className={styles.row}><strong>{preview.name}</strong><button onClick={()=>setPreview(null)}>Bezárás</button></div>
      {preview.kind==="audio"?<audio controls src={preview.url}/>:preview.kind==="reference"?<Image unoptimized width={640} height={500} alt={preview.name} src={preview.url}/>:<video controls playsInline src={preview.url}/>}
      <p><a href={preview.url} target="_blank" rel="noreferrer">Megnyitás / letöltés</a> · az ideiglenes link 5 percig él.</p>
    </section>}
  </main>;
}
