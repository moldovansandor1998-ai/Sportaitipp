export type AssetKind = "reference" | "audio" | "clip" | "master" | "vertical";
export type Asset = { id:string; path:string; kind:AssetKind; mime:string; status:"pending"|"ready"; name:string };
export type Artist = { id:string; name:string; notes:string; voiceModel:string; references:string[] };
export type Scene = { id:string; name:string; prompt:string; seconds:number; reference:string; approved:boolean; output?:string; job?:string };
export type Project = { id:string; artist:string; name:string; lyrics:string; voiceModel:string; audio:string; audioApproved?:boolean; cents:number; scenes:Scene[]; master?:string; vertical?:string; rendering?:string };
export type StudioJob = { id:string; state:"submitting"|"queued"|"failed"|"uncertain"|"done"; cost:number; providerId?:string; started:number; projectId:string };
export type LipSyncJob = Pick<StudioJob,"id"|"state"|"providerId"|"started"> & { video:string; audio:string; output?:string };
export type Studio = { artists:Artist[]; projects:Project[]; assets:Asset[]; jobs:StudioJob[]; lipSync?:LipSyncJob; splitLipSync?:Partial<Record<1|2,LipSyncJob>> };
export const APPROVED_SYNC_ESTIMATE_USD = "7.875";
export const APPROVED_SYNC_LIMIT_USD = 8;
export const APPROVED_SYNC_PARTS = [
  {part:1,seconds:30,estimateUsd:3.150},
  {part:2,seconds:45,estimateUsd:4.725},
] as const;
export type ApprovedSyncPart = typeof APPROVED_SYNC_PARTS[number]["part"];
export function splitSyncAvailable(s:Studio,part:ApprovedSyncPart) {
  return s.lipSync?.state==="failed" && !s.lipSync.providerId && !s.lipSync.output
    && (part===1 || (s.splitLipSync?.[1]?.state==="done" && !!s.splitLipSync[1]?.providerId && !!s.splitLipSync[1]?.output));
}
export const EMPTY_STUDIO:Studio = {artists:[],projects:[],assets:[],jobs:[]};
export const CLIP_SECONDS = 5;
// Reserve conservatively. This is an estimated cap, not a provider invoice.
export const CLIP_COST_CENTS = 60;
export const maxMoneyCents = 50000;
export const maxUploadBytes = 45 * 1024 * 1024;
export const safeMime:Record<string,string> = {
  "image/jpeg":"jpg","image/png":"png","image/webp":"webp",
  "audio/wav":"wav","audio/x-wav":"wav","audio/mpeg":"mp3","video/mp4":"mp4"
};
export function isInBudget(project: Project, jobs: StudioJob[], amount: number) {
  return jobs.filter(j => j.projectId === project.id).reduce((n,j) => n+j.cost,0) + amount <= project.cents;
}
