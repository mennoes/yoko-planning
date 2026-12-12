import { supabase } from './supabase'
import type { ExportFile } from './renderStories'
type Result = {automatic:{ok:true};discover:{files:(ExportFile & {proof:string})[]};status:{allDropbox:boolean;automatic:boolean;roots?:string[];admin:boolean;connected:boolean;folders?:string[]};prepare:{folders:string[];ticket:string};activate:{ok:true};disconnect:{ok:true};feed:{files:(ExportFile & {proof:string})[]};versions:{files:ExportFile[]};stream:{link:string}}
export async function studio<K extends keyof Result>(action:K, args:Record<string,unknown>={},signal?:AbortSignal):Promise<Result[K]> {
  const token=(await supabase?.auth.getSession())?.data.session?.access_token
  if(!token)throw Error('login')
  const response=await fetch('/api/studio-stories',{method:'POST',signal,cache:'no-store',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({...args,action})})
  if(!response.ok)throw Error(response.status===409?'unlinked':'unavailable')
  return response.json()
}
