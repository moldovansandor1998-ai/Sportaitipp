import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import {NextRequest} from "next/server";
const {auth,db,spend}=vi.hoisted(()=>({auth:vi.fn(),db:vi.fn(),spend:vi.fn()}));
vi.mock("node:crypto",async(importOriginal)=>{
  const original=await importOriginal<typeof import("node:crypto")>();
  return {...original,createHash:(name:string)=>{
    const h=original.createHash(name);
    return {update:(b:Buffer)=>{
      const known:Record<string,string>={
        "approved video":"4ecafd1b233e0471e93906afd573cbac8dcc1da875c794c8c1009ec3e79b4c7a",
        "approved audio":"96b222f7e5561ac902fe3eac7b28d6162bfb9845e9e5ecff28144379e78019e5",
        "approved video part 1":"dbfc7e309a1a54eeefbfb9c8c4a6f799ca13a225cc401dd735faf8cc3e9da938",
        "approved audio part 1":"b3bbc1e319fd7e77c30d7bea6e6a14eece090c5dc5ece00a2be362a44af32b9d",
        "approved video part 2":"d0d403c34bce9ddb461a03a1a87b59d7c05b7b68310b1305cd86a4e585f79fc8",
        "approved audio part 2":"323883a969ca0a8661688e5225c280363b68ba80b7ccd331aa5d4521f490222a",
      };
      return {digest:()=>known[b.toString()]??h.update(b).digest("hex")};
    }};
  }};
});
vi.mock("server-only",()=>({}));
vi.mock("@/lib/apiAuth",()=>({authed:auth}));
vi.mock("@/lib/supabase/server",()=>({serviceClient:db}));
vi.mock("@/server/label-studio/render",()=>({renderLabelVideo:vi.fn()}));
import {GET,POST} from "@/app/api/label-studio/route";
const url="https://startaicreator.com/api/label-studio";
const req=(origin="https://startaicreator.com")=>new NextRequest(url,{method:"POST",headers:{origin,"Content-Type":"application/json"},body:JSON.stringify({action:"artist",name:"Artist",notes:"",voiceModel:""})});
const owner={id:"owner",email:"moldovansandor1998@gmail.com",email_confirmed_at:"2026-01-01"};
describe("label studio server entry points",()=>{
  beforeEach(()=>{auth.mockReset();db.mockReset();spend.mockReset();vi.unstubAllGlobals();});
  afterEach(()=>{vi.unstubAllEnvs();});
  it.each([["test-only",true],["",false],["   ",false]])("reports shared provider availability without exposing its key (%j)",async(key,expected)=>{
    vi.stubEnv("WAVESPEED_API_KEY",key);
    auth.mockResolvedValue(owner);
    db.mockReturnValue({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:null,error:null})})})})});
    vi.stubGlobal("fetch",spend);
    const res=await GET(new NextRequest(url));
    expect(res.status).toBe(200);
    const body=await res.text();
    expect(JSON.parse(body)).toMatchObject({waveEnabled:expected});
    expect(body).not.toContain("test-only");
    expect(spend).not.toHaveBeenCalled();
  });
  it.each([null,{...owner,email:"another@example.test"},{...owner,email_confirmed_at:null}])("never opens storage for a disallowed account",async(user)=>{
    auth.mockResolvedValue(user);expect((await GET(new NextRequest(url))).status).toBe(404);
    expect((await POST(req())).status).toBe(404);expect(db).not.toHaveBeenCalled();
  });
  it("does not write on cross-origin requests even with owner identity",async()=>{
    auth.mockResolvedValue(owner);expect((await POST(req("https://other.example"))).status).toBe(403);expect(db).not.toHaveBeenCalled();
  });
  it("stores an artist in the private workspace only",async()=>{
    auth.mockResolvedValue(owner);
    const insert=vi.fn(()=>({select:()=>({maybeSingle:async()=>({data:{version:0},error:null})})}));
    const from=vi.fn(()=>({insert,select:()=>({eq:()=>({maybeSingle:async()=>({data:null,error:null})})})}));
    db.mockReturnValue({from});vi.stubGlobal("fetch",spend);
    expect((await POST(req())).status).toBe(200);
    expect(from.mock.calls.flat()).toEqual(["label_studio_workspaces","label_studio_workspaces"]);
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({owner_id:"owner",data:expect.objectContaining({artists:[expect.objectContaining({name:"Artist"})]})}));
    expect(spend).not.toHaveBeenCalled();
  });
});

describe("approved WaveSpeed batch via private Label Studio",()=>{
  const video="66b47581-4472-49e1-b4ee-4247290a417e";
  const audio="3d30f58b-c46e-4e15-ab8d-4c41920e8cf2";
  const submit=(extra:Record<string,unknown>={})=>new NextRequest(url,{method:"POST",headers:{origin:"https://startaicreator.com","Content-Type":"application/json"},body:JSON.stringify({action:"submitApprovedLipSync",video,audio,confirmed:true,...extra})});
  const partFiles=[
    {video:"b17a944b-f73c-4323-b5f1-d9623ef3dfd9",audio:"bf27fbd7-768c-413a-b88a-c2ec5639b08c"},
    {video:"512fbd06-ffe3-445a-bc64-df51a7b434b1",audio:"98f80308-7211-4fa9-9b93-648a32e560ba"},
  ];
  type InitialJob=import("@/lib/label-studio/model").LipSyncJob;
  const rejected:InitialJob={id:"failed-whole-job",state:"failed",audio,video,started:1};
  const split=(part:1|2)=>submit({part,...partFiles[part-1]});
  function setup(videoContent="approved video",lipSync?:InitialJob){
    // Emulate the DB compare-and-swap used by the real handler.
    let version=0;
    let state:import("@/lib/label-studio/model").Studio={artists:[],projects:[],jobs:[],lipSync,assets:[
      {id:video,path:"owner/clip/video.mp4",status:"ready",name:"video-75s.mp4",kind:"clip",mime:"video/mp4"},
      {id:audio,path:"owner/audio/audio.wav",status:"ready",name:"audio-75s.wav",kind:"audio",mime:"audio/wav"},
      ...partFiles.flatMap((f,i)=>[
        {id:f.video,path:`owner/clip/part-${i+1}.mp4`,status:"ready" as const,name:`part-${i+1}.mp4`,kind:"clip" as const,mime:"video/mp4"},
        {id:f.audio,path:`owner/audio/part-${i+1}.wav`,status:"ready" as const,name:`part-${i+1}.wav`,kind:"audio" as const,mime:"audio/wav"},
      ]),
    ]};
    auth.mockResolvedValue(owner);
    vi.stubEnv("WAVESPEED_API_KEY","test-batch-key");
    vi.stubGlobal("fetch",spend);
    const get=()=>({data:{version,data:structuredClone(state)},error:null});
    const from=()=>({
      select:()=>({eq:()=>({maybeSingle:async()=>get()})}),
      update:(row:{version:number;data:typeof state})=>({eq:()=>({eq:()=>({
        select:()=>({maybeSingle:async()=>{
          if(row.version!==version+1)return {data:null,error:null};
          version=row.version;state=structuredClone(row.data);return {data:{version},error:null};
        }}),
      })})}),
    });
    db.mockReturnValue({from,storage:{from:()=>({
      download:async(path:string)=>{
        const part=path.match(/part-([12])\.(mp4|wav)$/);
        const content=part?`approved ${part[2]==="mp4"?"video":"audio"} part ${part[1]}`:path.endsWith("mp4")?videoContent:"approved audio";
        return {data:new Blob([content]),error:null};
      },
      createSignedUrl:async(path:string)=>({data:{signedUrl:`https://assets.example/${path}?signature=secret`},error:null}),
      upload:async()=>({data:{},error:null}),
    })}});
    return ()=>state;
  }
  beforeEach(()=>{auth.mockReset();db.mockReset();spend.mockReset();vi.unstubAllGlobals();});
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
  it("uses the saved key, exact audio/video inputs and a single charge even on concurrent duplicate clicks",async()=>{
    const read=setup();
    spend.mockResolvedValue(Response.json({code:200,data:{id:"sync-job-id"}}));
    const r=await Promise.all([POST(submit()),POST(submit())]);
    expect(r.map(x=>x.status).sort()).toEqual([200,409]);
    expect(spend).toHaveBeenCalledOnce();
    expect(spend).toHaveBeenCalledWith("https://api.wavespeed.ai/api/v3/sync/lipsync-2-pro",expect.objectContaining({headers:expect.objectContaining({Authorization:"Bearer test-batch-key"}),body:JSON.stringify({
      video:"https://assets.example/owner/clip/video.mp4?signature=secret",audio:"https://assets.example/owner/audio/audio.wav?signature=secret",sync_mode:"cut_off",
    })}));
    expect(read().lipSync).toMatchObject({state:"queued",providerId:"sync-job-id"});
    expect(JSON.stringify(read())).not.toContain("test-batch-key");
    expect(JSON.stringify(read())).not.toContain("signature=secret");
  });
  it("checks completion and stores the private result without submitting again",async()=>{
    const read=setup();
    spend.mockResolvedValueOnce(Response.json({code:200,data:{id:"sync-job-id"}}));
    expect((await POST(submit())).status).toBe(200);
    spend.mockResolvedValueOnce(Response.json({data:{status:"completed",outputs:["https://cdn.cachegalaxy.com/result.mp4"]}}));
    spend.mockResolvedValueOnce(new Response(Buffer.from("abcdftypabcd")));
    expect((await POST(submit({action:"refreshApprovedLipSync"}))).status).toBe(200);
    expect(read().lipSync).toMatchObject({state:"done",output:read().lipSync?.id});
    expect(read().assets.at(-1)).toMatchObject({id:read().lipSync?.id,status:"ready",mime:"video/mp4"});
    expect(spend.mock.calls.filter(([,opt])=>opt?.method==="POST")).toHaveLength(1);
  });
  it("rejects changed media or missing confirmation before sending to WaveSpeed",async()=>{
    const read=setup("different video");
    expect((await POST(submit({confirmed:false}))).status).toBe(400);
    expect((await POST(submit())).status).toBe(400);
    expect(read().lipSync).toBeUndefined();
    expect(spend).not.toHaveBeenCalled();
  });
  it("does not automatically resubmit an unconfirmed charge",async()=>{
    const read=setup();
    spend.mockRejectedValue(new Error("network disconnected after submit"));
    expect((await POST(submit())).status).toBe(500);
    expect(read().lipSync).toMatchObject({state:"uncertain"});
    expect((await POST(submit())).status).toBe(409);
    expect(spend).toHaveBeenCalledOnce();
  });
  it.each([undefined,{...rejected,state:"uncertain" as const},{...rejected,providerId:"previous-billed-job"}])("locks both parts unless the original was rejected without acceptance",async legacy=>{
    setup("approved video",legacy);
    expect((await POST(split(1))).status).toBe(409);
    expect((await POST(split(2))).status).toBe(409);
    expect(spend).not.toHaveBeenCalled();
  });
  it("only starts part 2 after part 1 completes and the checked balance covers it",async()=>{
    const read=setup("approved video",rejected);
    expect((await POST(split(2))).status).toBe(409);
    expect((await POST(submit({part:2,...partFiles[0]}))).status).toBe(409);
    expect(spend).not.toHaveBeenCalled();
    spend.mockResolvedValueOnce(Response.json({data:{balance:5}}));
    spend.mockResolvedValueOnce(Response.json({data:{id:"part-1"}}));
    expect((await POST(split(1))).status).toBe(200);
    expect((await POST(split(1))).status).toBe(409);
    expect((await POST(split(2))).status).toBe(409);
    spend.mockResolvedValueOnce(Response.json({data:{status:"completed",outputs:["https://cdn.cachegalaxy.com/part-1.mp4"]}}));
    spend.mockResolvedValueOnce(new Response(Buffer.from("abcdftypabcd")));
    expect((await POST(submit({action:"refreshApprovedLipSync",part:1}))).status).toBe(200);
    expect(read().splitLipSync?.[1]).toMatchObject({state:"done"});
    expect((await POST(submit({part:2,...partFiles[0]}))).status).toBe(400);
    spend.mockResolvedValueOnce(Response.json({data:{balance:4.724}}));
    expect((await POST(split(2))).status).toBe(422);
    expect(read().splitLipSync?.[2]).toBeUndefined();
    spend.mockResolvedValueOnce(Response.json({data:{balance:4.725}}));
    spend.mockResolvedValueOnce(Response.json({data:{id:"part-2"}}));
    expect((await POST(split(2))).status).toBe(200);
    expect((await POST(split(2))).status).toBe(409);
    expect(read().splitLipSync?.[2]).toMatchObject({state:"queued",providerId:"part-2"});
    expect(spend.mock.calls.filter(([,opt])=>opt?.method==="POST")).toHaveLength(2);
  });
  it("does not reserve a paid slot if the WaveSpeed balance check itself cannot be verified",async()=>{
    const read=setup("approved video",rejected);
    spend.mockResolvedValueOnce(Response.json({data:{balance:"unknown"}}));
    expect((await POST(split(1))).status).toBe(503);
    expect(read().splitLipSync?.[1]).toBeUndefined();
    expect(spend.mock.calls.filter(([,opt])=>opt?.method==="POST")).toHaveLength(0);
  });

});
