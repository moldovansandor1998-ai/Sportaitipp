import { describe,expect,it } from "vitest";
import { isInternalOwner,isInternalPath } from "../src/lib/security/internalAccess";
import { isInBudget,type Project,type StudioJob } from "../src/lib/label-studio/model";
describe("private label workshop",()=>{
  it("protects page, API and subroutes without touching existing routes",()=>{
    for(const path of ["/label-studio","/label-studio/demo","/api/label-studio","/api/label-studio/other"])expect(isInternalPath(path)).toBe(true);
    for(const path of ["/label-studio-demo","/projects","/api/jobs"])expect(isInternalPath(path)).toBe(false);
    expect(isInternalOwner("MOLDOVANSANDOR1998@GMAIL.COM")).toBe(true);
    expect(isInternalOwner("moldovansandor1998+other@gmail.com")).toBe(false);
    expect(isInternalOwner(undefined)).toBe(false);
  });
  it("retains failed and uncertain reservations and excludes other projects",()=>{
    const p:Project={id:"one",artist:"a",name:"Test",lyrics:"",voiceModel:"fix",audio:"",cents:120,scenes:[]};
    const jobs:StudioJob[]=[
      {id:"1",projectId:"one",started:0,cost:60,state:"uncertain"},
      {id:"2",projectId:"two",started:0,cost:120,state:"done"},
    ];
    expect(isInBudget(p,jobs,60)).toBe(true);
    jobs.push({id:"3",projectId:"one",started:0,cost:60,state:"failed"});
    expect(isInBudget(p,jobs,60)).toBe(false);
  });
});
