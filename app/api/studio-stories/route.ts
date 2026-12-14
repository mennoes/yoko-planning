import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { accountAccessAdmin } from '@/lib/accountAccess'
import { reviewExports, reviewPreview, hiddenVideos, hideVideo, preparePlayback } from '@/lib/studioDropbox'
import { activate, playable, automatic, discover, roots, verified, catalog, folderOf, prepare, readConnection, saveConnection, temporaryLink } from '@/lib/studioDropbox'
import { renderFamily, storyLifetime } from '@/lib/renderStories'

export const runtime='nodejs'
export const maxDuration=60
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}})
export async function POST(req:Request){
  const auth=req.headers.get('authorization')
  if(!auth?.startsWith('Bearer ') || !supabaseAdmin)return json({error:'login'},401)
  const {data:{user},error}=await supabaseAdmin.auth.getUser(auth.slice(7))
  if(error || !user || user.is_anonymous)return json({error:'login'},401)
  const admin=accountAccessAdmin(user.app_metadata)
  const reviewer=!!user.email_confirmed_at && (user.email?.toLowerCase()==='vincent@studioyoko.nl' ||
    (admin && user.email?.toLowerCase()==='menno@studioyoko.nl'))
  const body=await req.json().catch(()=>null)
  if(!body || typeof body.action!=='string')return json({error:'request'},400)
  try {
    const setup=body.action==='prepare' || body.action==='activate' || body.action==='disconnect'
    const [profile,c]=await Promise.all([
      supabaseAdmin.from('profiles').select('user_id').eq('user_id',user.id).maybeSingle(),
      setup ? null : readConnection(),
    ])
    if(profile.error || !profile.data)return json({error:'profile'},403)
    if(setup){
      if(!admin)return json({error:'admin'},403)
      if(body.action==='prepare'){
        if(typeof body.code!=='string' || typeof body.verifier!=='string')return json({},400)
        return json(await prepare(user.id,body.code,body.verifier,req.signal))
      }
      if(body.action==='activate'){
        const config=activate(user.id,body.ticket,body.folders)
        await saveConnection(config)
      }else{
        const result=await supabaseAdmin.storage.from('studio-stories-private').remove(['connection.bin','recent-exports.bin'])
        if(result.error)throw result.error
      }
      return json({ok:true})
    }
    if(body.action==='status')return json({admin,reviewer,hidden:c?await hiddenVideos():{},connected:!!c,allDropbox:!!c?.allDropbox,automatic:!!c?.automaticSince,roots:admin&&c?roots(c):undefined,folders:admin?c?.folders:undefined})
    if(!c)return json({error:'unlinked'},409)
    if(body.action==='feed')preparePlayback(c)
    if(body.action==='hideVideo'){
      if(!admin)return json({},403)
      if(typeof body.key!=='string'|| !/^[a-f0-9]{16}$/.test(body.key))return json({},400)
      return json({until:await hideVideo(body.key)})
    }
    if(body.action==='review' || body.action==='decide' || body.action==='reviewPreview'){
      if(!reviewer)return json({},403)
      if(body.action==='reviewPreview'){
        if(typeof body.key!=='string')return json({},400)
        const preview=await reviewPreview(c,body.key,req.signal)
        return preview?json(preview):json({},404)
      }
      const decide=body.action==='decide'
      if(decide && (typeof body.key!=='string' || typeof body.show!=='boolean'))return json({},400)
      if(decide && body.removeShared && !admin)return json({},403)
      const pending=await reviewExports(c,decide?{key:body.key,show:body.show,project:body.project,
        removeShared:admin && body.removeShared===true}:undefined,body.includeShared===true)
      if(pending==='missing_project')return json({error:pending},422)
      return pending?json({pending}):json({error:'stale_review'},409)
    }
    if(body.action==='automatic'){
      if(!admin)return json({},403)
      if(typeof body.enabled!=='boolean')return json({},400)
      await saveConnection(automatic(c,body.enabled,body.allDropbox===true))
      return json({ok:true})
    }
    if(body.action==='discover')return json({files:await discover(c)})
    if(body.action==='stream' && body.proof){
      const file=verified(c,body.id,body.proof)
      if(!file)return json({},404)
      return json(await temporaryLink(c,file,req.signal))
    }
    const cutoff=Date.now()-storyLifetime
    const files=(await catalog(c)).filter(f=>Date.parse(f.server_modified)>=cutoff)
    if(body.action==='feed')return json({files:files.map(f=>playable(c,f))})
    const file=files.find(f=>f.id===body.id)
    if(!file)return json({error:'missing'},404)
    if(body.action==='stream')return json(await temporaryLink(c,file,req.signal))
    if(body.action==='versions'){
      const family=renderFamily(file.name)
      return json({files:family===null?[]:files.filter(f=>folderOf(f.path_display)===folderOf(file.path_display) && renderFamily(f.name)===family)})
    }
    return json({},400)
  } catch {return json({error:'unavailable'},503)}
}
