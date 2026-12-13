'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { studio, type ExportReview } from '@/lib/studioClient'
import { scheduleStories } from '@/lib/storySchedule'
import { dropboxPath } from '@/lib/renderStories'
import { storyPreviewCache } from '@/lib/storyPreviewCache'
import { StoryPreview } from './StoryPreview'
import css from './renderStories.module.css'

export function useSuggestions(enabled:boolean){
  const [items,setItems]=useState<ExportReview[]>([])
  const [selected,select]=useState('')
  const [open,setOpen]=useState(false)
  const [saving,setSaving]=useState(false)
  const [error,setError]=useState('')
  const [retry,setRetry]=useState(0)
  const generation=useRef(0)
  const busy=useRef(false)
  useEffect(()=>{
    if(!enabled){setItems([]);setOpen(false);setError('');return}
    const ac=new AbortController()
    const stop=scheduleStories(async()=>{
      if(busy.current)return
      const request=++generation.current
      try{
        const {pending}=await studio('review',{},ac.signal)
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
  async function decide(show:boolean){
    if(!item || busy.current)return
    busy.current=true
    generation.current++
    setSaving(true);setError('')
    try{
      const {pending}=await studio('decide',{key:item.key,show})
      setItems(pending)
      select(pending[index]?.key ?? '')
      if(show)window.dispatchEvent(new Event('studio-export-approved'))
      if(!pending.length)setOpen(false)
    }catch{setError('Keuze niet bevestigd. Controleer de lijst opnieuw.')}
    finally{busy.current=false;setSaving(false)}
  }
  const next=items.length>1 ? items[(index+1)%items.length] : undefined
  return {item,next,index,count:items.length,open:enabled && open,setOpen,move,decide,saving,error,refresh:()=>setRetry(n=>n+1)}
}

const noop=()=>{}
export function StorySuggestions({queue,warm}:{queue:ReturnType<typeof useSuggestions>;warm:boolean}){
  const {item,next,index,count,move,decide,saving,error,refresh}=queue
  const [prepared,setPrepared]=useState('')
  const clips=warm && next && /\.(mp4|m4v|webm)$/i.test(next.name) ? [item,next] : [item]
  const touch=useRef<{x:number;y:number}|null>(null)
  const cache=useMemo(()=>storyPreviewCache((key,signal)=>studio('reviewPreview',{key},signal)),[])
  useEffect(()=>()=>cache.clear(),[cache])
  return <section aria-label="Privésuggesties" className={css.suggestions}>
    {error && <p role="alert">{error} <button onClick={refresh}>Opnieuw</button></p>}
    {item ? <>
      <div className={css.suggestionHead}>
        <div><small>Alleen jij · {new Date(item.modified).toLocaleDateString('nl-NL',{day:'numeric',month:'short'})}</small>
          <strong>{item.suggestion || 'Losse export'}</strong></div>
        <div className={css.browse}>
          <button disabled={saving || count<2} aria-label="Vorige suggestie" onClick={()=>move(-1)}>‹</button>
          <span aria-live="polite">{index+1} / {count}</span>
          <button disabled={saving || count<2} aria-label="Volgende suggestie" onClick={()=>move(1)}>›</button>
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
          {clips.map((clip,k)=><StoryPreview key={clip.key} active={k===0} standby={k>0} buffer={prepared===item.key}
            cache={cache} onReady={setPrepared} onEnd={noop}
            story={{key:clip.key,fileId:clip.key,board:'review',itemId:clip.key,project:clip.suggestion || '',title:clip.name,
              owners:[],done:false,attached:Date.parse(clip.modified),kind:/\.(mp4|m4v|webm)$/i.test(clip.name)?'video':'image',
              link:dropboxPath(clip.path),preview:''}}/>)}
        </div>
      </div>
      <a className={css.reviewLink} href={dropboxPath(item.path)} target="_blank" rel="noreferrer" title={item.path}>{item.name} ↗</a>
      <div className={css.reviewActions}>
        <button disabled={saving} onClick={()=>decide(false)}>Overslaan</button>
        <button disabled={saving} onClick={()=>decide(true)}>Deel met team</button>
      </div>
    </> : !error && <p>Alle suggesties bekeken.</p>}
  </section>
}
