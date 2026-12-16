'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { studio, type ExportReview } from '@/lib/studioClient'
import { scheduleStories } from '@/lib/storySchedule'
import { storyTitle, dropboxPath, type StudioProject } from '@/lib/renderStories'
import { getBoardConfig } from '@/lib/boardsRegistry'
import { storyPreviewCache } from '@/lib/storyPreviewCache'
import { StoryPreview } from './StoryPreview'
import css from './renderStories.module.css'

export function useSuggestions(enabled:boolean){
  const [items,setItems]=useState<ExportReview[]>([])
  const [selected,select]=useState('')
  const [open,setOpen]=useState(false)
  const [saving,setSaving]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [retry,setRetry]=useState(0)
  const generation=useRef(0)
  const busy=useRef(false)
  useEffect(()=>{
    if(!enabled){setItems([]);setOpen(false);setError('');setNotice('');return}
    const ac=new AbortController()
    const stop=scheduleStories(async()=>{
      if(busy.current)return
      const request=++generation.current
      try{
        const {pending}=await studio('review',{includeShared:true},ac.signal)
        if(!ac.signal.aborted && request===generation.current){
          setItems(pending);setError('')
        }
      }catch{
        if(!ac.signal.aborted && request===generation.current)setError('Suggesties niet opgehaald.')
      }
    })
    return ()=>{ac.abort();stop()}
  },[enabled,retry])
  const index=Math.max(0,items.findIndex(item=>item.key===selected))
  const item=items[index]
  function move(delta:number){
    if(!busy.current && items.length)select(items[(index+delta+items.length)%items.length].key)
  }
  async function decide(show:boolean,project?:string){
    if(!item || busy.current)return
    busy.current=true
    generation.current++
    setSaving(true);setError('');setNotice('')
    try{
      const {pending}=await studio('decide',{key:item.key,show,project,includeShared:true,removeShared:!show && !!item.shared})
      setItems(pending)
      select(pending[index]?.key ?? '')
      if(show || item.shared)window.dispatchEvent(new Event('studio-export-approved'))
      if(!pending.length)setOpen(false)
    }catch(e){
      const reason=e instanceof Error?e.message:''
      if(reason==='stale_review'){
        setNotice(item.name+' is gewijzigd of al verwerkt. Je keuze is niet toegepast.')
        setItems(previous=>previous.filter(row=>row.key!==item.key))
        setRetry(n=>n+1)
        window.dispatchEvent(new Event('studio-export-approved'))
      }else if(reason==='missing_project')setError('Dit agenda-item is niet beschikbaar. Kies een ander project of herlaad Home.')
      else setError('Opslaan niet bevestigd. Controleer je verbinding en probeer opnieuw.')
    }
    finally{busy.current=false;setSaving(false)}
  }
  const next=items.length>1 ? items[(index+1)%items.length] : undefined
  const toggle=useCallback((value:boolean)=>{
    setOpen(value)
    if(value && !busy.current){setNotice('');setRetry(n=>n+1)}
  },[])
  return {item,next,index,count:items.length,open:enabled && open,setOpen:toggle,move,decide,saving,error,notice,retry,refresh:()=>setRetry(n=>n+1)}
}

const noop=()=>{}
function ProjectChoice({item,projects,saving,decide}:{item:ExportReview;projects:StudioProject[];saving:boolean;decide:ReturnType<typeof useSuggestions>['decide']}){
  const [query,search]=useState('')
  const [selected,choose]=useState('')
  const terms=query.toLowerCase().trim().split(/\s+/)
  const options=projects.map(p=>({id:JSON.stringify([p.board,p.itemId]),label:p.project+' · '+(getBoardConfig(p.board)?.name || p.board)+(p.start?' · '+p.start:'')}))
    .filter(p=>terms.every(t=>p.label.toLowerCase().includes(t))).sort((a,b)=>a.label.localeCompare(b.label,'nl'))
  const target=options.find(p=>p.id===selected)
  return <div className={css.choice}>
    <strong>Bij welk project hoort deze render?</strong>
    <span>{item.shared?'Staat al in '+storyTitle+', zonder agenda-item.':'Nog niet gedeeld. Alleen Menno en Vincent zien dit voorstel.'}</span>
    <input type="search" aria-label="Zoek project of agenda" placeholder="Zoek project of agenda…" value={query} onChange={e=>{search(e.target.value);choose('')}}/>
    <select aria-label="Agenda-item" value={target?.id ?? ''} onChange={e=>choose(e.target.value)}>
      <option value="">{options.length?'Kies een project…':'Geen projecten gevonden'}</option>
      {options.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}
    </select>
    <div className={css.reviewActions}>
      <button disabled={saving || !target} onClick={()=>decide(true,target?.id)}>{item.shared?'Koppelen':'Koppelen en delen'}</button>
    </div>
    <button className={css.loose} disabled={saving} onClick={()=>decide(true)}>{item.shared?'Zonder project laten staan':'Delen zonder project'}</button>
  </div>
}
export function StorySuggestions({queue,warm,projects,admin}:{queue:ReturnType<typeof useSuggestions>;warm:boolean;projects:StudioProject[];admin:boolean}){
  const {item,next,index,count,move,decide,saving,error,refresh}=queue
  const [prepared,setPrepared]=useState('')
  const clips=warm && next && /\.(mp4|m4v|webm)$/i.test(next.name) ? [item,next] : [item]
  const touch=useRef<{x:number;y:number}|null>(null)
  const cache=useMemo(()=>storyPreviewCache((key,signal)=>studio('reviewPreview',{key},signal)),[])
  useEffect(()=>()=>cache.clear(),[cache])
  return <section aria-label="Privésuggesties" className={css.suggestions}>
    {queue.notice && <p role="status">{queue.notice}</p>}
    {error && <p role="alert">{error} <button onClick={refresh}>Opnieuw</button></p>}
    {item ? <>
      <div className={css.suggestionHead}>
        <div><small>{item.shared?'Al gedeeld':'Privévoorstel'} · {new Date(item.modified).toLocaleDateString('nl-NL',{day:'numeric',month:'short'})}</small>
          <strong>{item.suggestion || 'Losse export'}</strong></div>
        <div className={css.browse}>
          <button disabled={saving || count<2} aria-label="Vorige suggestie" onClick={()=>move(-1)}>‹</button>
          <span aria-live="polite">{index+1} / {count}</span>
          <button disabled={saving || count<2} aria-label="Volgende suggestie" onClick={()=>move(1)}>›</button>
          {(!item.shared || admin) && <button disabled={saving} aria-label="Suggestie verwijderen"
            title={item.shared?'Verwijder uit suggesties en '+storyTitle:'Suggestie negeren'} onClick={()=>{
              const where=item.shared?'uit de suggesties én voor iedereen uit '+storyTitle:'uit de suggesties'
              if(window.confirm('“'+item.name+'” '+where+' verwijderen? Het bestand blijft in Dropbox.'))void decide(false)
            }}>×</button>}
        </div>
      </div>
      <div className={css.stage} style={{touchAction:'pan-y pinch-zoom'}}
        onTouchStart={e=>{
          const p=e.touches[0]
          touch.current=e.touches.length===1 && !(e.target as Element).closest('input') ? {x:p.clientX,y:p.clientY}:null
        }}
        onTouchEnd={e=>{
          const start=touch.current,p=e.changedTouches[0]
          touch.current=null
          if(!start)return
          const dx=p.clientX-start.x
          if(Math.abs(dx)>45 && Math.abs(dx)>Math.abs(p.clientY-start.y)*1.5)move(dx<0?1:-1)
        }}>
        <div className={css.slide}>
          {clips.map((clip,k)=><StoryPreview key={clip.key+':'+queue.retry} active={k===0} standby={k>0} buffer={prepared===item.key}
            cache={cache} onReady={setPrepared} onEnd={noop}
            story={{key:clip.key,fileId:clip.key,board:'review',itemId:clip.key,project:clip.suggestion || '',title:clip.name,
              owners:[],done:false,attached:Date.parse(clip.modified),kind:/\.(mp4|m4v|webm)$/i.test(clip.name)?'video':'image',
              link:dropboxPath(clip.path),preview:''}}/>)}
        </div>
      </div>
      <a className={css.reviewLink} href={dropboxPath(item.path)} target="_blank" rel="noreferrer" title={item.path}>{item.name} ↗</a>
      <ProjectChoice key={item.key} item={item} projects={projects} saving={saving} decide={decide}/>
    </> : !error && <p>Alle suggesties bekeken.</p>}
  </section>
}
