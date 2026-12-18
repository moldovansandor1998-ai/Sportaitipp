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
  function setup(videoContent="approved video"){
    // Emulate the DB compare-and-swap used by the real handler.
    let version=0;
    let state:import("@/lib/label-studio/model").Studio={artists:[],projects:[],jobs:[],assets:[
      {id:video,path:"owner/clip/video.mp4",status:"ready",name:"video-75s.mp4",kind:"clip",mime:"video/mp4"},
      {id:audio,path:"owner/audio/audio.wav",status:"ready",name:"audio-75s.wav",kind:"audio",mime:"audio/wav"},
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
      download:async(path:string)=>({data:new Blob([path.endsWith("mp4")?videoContent:"approved audio"]),error:null}),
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
});
