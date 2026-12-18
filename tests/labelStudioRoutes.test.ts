import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import {NextRequest} from "next/server";
const {auth,db,spend}=vi.hoisted(()=>({auth:vi.fn(),db:vi.fn(),spend:vi.fn()}));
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
