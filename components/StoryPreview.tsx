'use client'
import { useEffect, useRef, useState } from 'react'
import { storyTitle, type RenderStory } from '@/lib/renderStories'
import type { storyPreviewCache } from '@/lib/storyPreviewCache'
import css from './renderStories.module.css'

export function StorySpinner(){
  return <span className={css.loading} role="status" aria-label={storyTitle+' laden'}/>
}

export function StoryPreview({story,active,peek,standby,buffer,cache,onReady,onEnd}:{
  buffer?:boolean;
  peek?:boolean;
  standby?:boolean;
  story: RenderStory; active:boolean; cache:ReturnType<typeof storyPreviewCache>|null;
  onReady:(key:string)=>void; onEnd:()=>void
}) {
  const [url,setUrl] = useState('')
  const fallback=useRef<string | undefined>(undefined)
  function playbackError(){
    if(!fallback.current){fail(true);return}
    setReady(false)
    setUrl(fallback.current)
    fallback.current=undefined
  }
  const [failed,fail] = useState(false)
  const [ready,setReady]=useState(false)
  const [paused,setPaused]=useState(true)
  const [muted,setMuted]=useState(true)
  const [progress,setProgress]=useState(0)
  const video = useRef<HTMLVideoElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const file = story.fileId
  useEffect(()=>{
    if (!file || !cache) return
    let live=true
    cache.get(file,story.attached).then(src=>{if(live){fallback.current=src.original;setUrl(src.link)}},()=>{if(live)fail(true)})
    return ()=>{live=false}
  },[cache,file,story.attached])
  const src = file ? url : story.preview
  useEffect(()=>{
    const el=video.current
    if (!active) {
      if(el){
        el.pause()
        if(el.readyState)el.currentTime=peek ? .001 : 0
      }
      return
    }
    if (failed || (image.current?.complete && image.current.naturalWidth) || (el && el.readyState>=2)) onReady(story.key)
    if (el && src && !failed) void el.play().catch(()=>setPaused(true))
  },[active,peek,src,story.key,onReady,failed])
  if (failed) return active ? <a href={story.link} rel="noreferrer" target="_blank">Bekijk de export in Dropbox ↗</a> : null
  const spinner=active && !ready && <StorySpinner />
  if (!src) return spinner
  function loaded(){setReady(true);if(active)onReady(story.key)}
  if (story.kind==='image') return <>{spinner}<img ref={image} src={src} alt={story.title} decoding="async" onLoad={loaded} onError={()=>fail(true)} /></>
  function toggle(){
    const el=video.current
    if(!el || !active)return
    if(el.paused)void el.play().catch(()=>setPaused(true))
    else el.pause()
  }
  return <>
    <video key={src} ref={video} data-active={active} hidden={standby} style={standby?{display:'none'}:undefined}
      src={src} muted={muted} playsInline autoPlay={active} preload={active || buffer?'auto':'metadata'}
      onPlay={()=>setPaused(false)} onPause={()=>setPaused(true)}
      onTimeUpdate={({currentTarget:v})=>setProgress(v.duration?v.currentTime/v.duration:0)}
      onLoadedMetadata={e=>{
        if (!e.currentTarget.videoWidth) playbackError()
        else if(peek)e.currentTarget.currentTime=.001
      }}
      onLoadedData={loaded} onPlaying={loaded} onEnded={()=>{if(active)onEnd()}} onError={playbackError} />
    {spinner}
    {active && <>
      <button className={css.play} aria-label={paused?'Afspelen':'Pauzeren'} onClick={toggle}>
        {paused && ready && <span>▶</span>}
      </button>
      <div className={css.tools}>
        <button aria-label={muted?'Geluid aan':'Geluid uit'} onClick={()=>setMuted(!muted)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M3 9h4l5-4v14l-5-4H3Z"/><path d={muted?'M16 9l6 6m0-6-6 6':'M16 8q4 4 0 8m3-11q7 7 0 14'}/>
          </svg>
        </button>
        <button aria-label="Volledig scherm" onClick={()=>{
          const el=video.current as (HTMLVideoElement & {webkitEnterFullscreen?:()=>void})|null
          if(el?.webkitEnterFullscreen)el.webkitEnterFullscreen()
          else void el?.parentElement?.requestFullscreen?.().catch(()=>{})
        }}>⛶</button>
      </div>
      <input className={css.seek} type="range" min="0" max="1" step="0.001" value={progress} aria-label="Afspeelpositie"
        style={{backgroundSize:(progress*100)+'% 2px,100% 2px'}}
        onChange={e=>{const el=video.current;if(el && Number.isFinite(el.duration))el.currentTime=el.duration*Number(e.target.value)}}/>
    </>}
  </>
}
