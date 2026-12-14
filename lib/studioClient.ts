import { supabase } from './supabase'
import type { ExportFile } from './renderStories'
type Result = {automatic:{ok:true};discover:{files:(ExportFile & {proof:string})[]};status:{allDropbox:boolean;automatic:boolean;roots?:string[];admin:boolean;connected:boolean;folders?:string[]};prepare:{folders:string[];ticket:string};activate:{ok:true};disconnect:{ok:true};feed:{files:(ExportFile & {proof:string})[]};versions:{files:ExportFile[]};stream:{link:string;original?:string}}
export type ExportReview={key:string;name:string;path:string;modified:string;suggestion?:string;shared?:boolean}
type StudioResult=Result & Record<'review'|'decide',{pending:ExportReview[]}> &
  {hideVideo:{until:number};status:{reviewer:boolean;hidden:Record<string,number>};reviewPreview:Result['stream']}
export async function studio<K extends keyof StudioResult>(action:K, args:Record<string,unknown>={},signal?:AbortSignal):Promise<StudioResult[K]> {
  const token=(await supabase?.auth.getSession())?.data.session?.access_token
  if(!token)throw Error('login')
  const response=await fetch('/api/studio-stories',{method:'POST',signal,cache:'no-store',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({...args,action})})
  if(!response.ok){
    if(action==='decide' && response.status===422)throw Error('missing_project')
    if(action==='decide' && response.status===409 && (await response.json()).error==='stale_review')throw Error('stale_review')
    throw Error(response.status===409?'unlinked':action==='stream' && response.status===404?'missing':'unavailable')
  }
  return response.json()
}
