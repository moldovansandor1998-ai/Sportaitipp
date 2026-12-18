import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { isInternalOwner } from "@/lib/security/internalAccess";
import Studio from "./studio";
export const dynamic = "force-dynamic";
export const metadata = {title:"Kiadói Stúdió",robots:{index:false,follow:false}};
export default async function Page() {
  const jar = await cookies();
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,{
    cookies:{getAll:()=>jar.getAll(),setAll:()=>{}}
  });
  const {data:{user}} = await sb.auth.getUser();
  if (!isInternalOwner(user?.email)) notFound();
  return <Studio/>;
}
