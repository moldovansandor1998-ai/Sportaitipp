import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "ffmpeg-static";
import { expect,it,vi } from "vitest";
vi.mock("server-only",()=>({}));
import {renderLabelVideo} from "@/server/label-studio/render";
it("renders real horizontal and vertical MP4 previews with a soundtrack",async()=>{
  if(!ffmpeg)throw new Error("FFmpeg missing");
  const d=mkdtempSync(join(tmpdir(),"label-fixture-"));
  try{
    const p=(f:string)=>join(d,f);
    execFileSync(ffmpeg,["-v","error","-f","lavfi","-i","color=c=blue:s=160x90:d=1","-pix_fmt","yuv420p",p("source.mp4")]);
    execFileSync(ffmpeg,["-v","error","-f","lavfi","-i","sine=f=440:d=1",p("source.wav")]);
    const source=readFileSync(p("source.mp4")), sound=readFileSync(p("source.wav"));
    for(const vertical of [false,true]){
      const b=await renderLabelVideo([source,source],[1,1],sound,vertical);
      expect(b.toString("ascii",4,8)).toBe("ftyp");
      writeFileSync(p("out.mp4"),b);
      const info=execFileSync(ffmpeg,["-hide_banner","-i",p("out.mp4"),"-f","null","-"],{stdio:["ignore","pipe","pipe"]});
      expect(info).toBeDefined();
    }
  }finally{rmSync(d,{recursive:true,force:true});}
},30000);
