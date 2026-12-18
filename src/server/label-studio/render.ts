import "server-only";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import ffmpeg from "ffmpeg-static";
const run=promisify(execFile);
export async function renderLabelVideo(clips:Buffer[], seconds:number[], audio:Buffer, vertical:boolean) {
  if (!ffmpeg || !clips.length || clips.length!==seconds.length || clips.length>12) throw new Error("Érvénytelen renderelési bemenet.");
  const dir=await mkdtemp(join(tmpdir(),"label-studio-"));
  const w=vertical?720:1280, h=vertical?1280:720;
  try {
    await writeFile(join(dir,"audio"),audio);
    for(let i=0;i<clips.length;i++){
      await writeFile(join(dir,`raw-${i}`),clips[i]);
      await run(ffmpeg,[
        "-nostdin","-hide_banner","-loglevel","error","-threads","2","-filter_threads","2",
        "-i",`raw-${i}`,"-t",String(seconds[i]),"-map","0:v:0","-an",
        "-vf",`scale=${w}:${h}:force_original_aspect_ratio=${vertical?"increase":"decrease"},${vertical?`crop=${w}:${h}`:`pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`},fps=24,setsar=1,format=yuv420p`,
        "-c:v","libx264","-preset","ultrafast","-crf","22","-threads","2",`c${i}.mp4`
      ],{cwd:dir,timeout:30000});
    }
    await writeFile(join(dir,"concat.txt"),clips.map((_,i)=>`file 'c${i}.mp4'`).join("\n"));
    await run(ffmpeg,["-nostdin","-hide_banner","-loglevel","error","-f","concat","-safe","1","-i","concat.txt","-i","audio","-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-af","apad","-shortest","-movflags","+faststart","output.mp4"],{cwd:dir,timeout:30000});
    return await readFile(join(dir,"output.mp4"));
  } finally {await rm(dir,{force:true,recursive:true});}
}
