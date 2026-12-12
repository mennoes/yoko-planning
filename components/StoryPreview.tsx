'use client'
import { useEffect, useRef, useState } from 'react'
import type { RenderStory } from '@/lib/renderStories'
import type { storyPreviewCache } from '@/lib/storyPreviewCache'

export function StoryPreview({story,active,cache,onReady,onEnd}:{
  story: RenderStory; active:boolean; cache:ReturnType<typeof storyPreviewCache>|null;
  onReady:(key:string)=>void; onEnd:()=>void
}) {
  const [url,setUrl] = useState('')
  const [failed,fail] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const file = story.fileId
  useEffect(()=>{
    if (!file || !cache) return
    let live=true
    cache.get(file,story.attached).then(src=>{if(live)setUrl(src)},()=>{if(live)fail(true)})
    return ()=>{live=false}
  },[cache,file,story.attached])
  const src = file ? url : story.preview
  useEffect(()=>{
    const el=video.current
    if (!active) { if(el) {el.pause(); if(el.readyState && el.currentTime) el.currentTime=0}; return }
    if (failed || (image.current?.complete && image.current.naturalWidth) || (el && el.readyState>=2)) onReady(story.key)
    if (el && src && !failed) void el.play().catch(()=>{}) // native controls remain available
  },[active,src,story.key,onReady,failed])
  if (failed) return active ? <a href={story.link} rel="noreferrer" target="_blank">Bekijk de export in Dropbox ↗</a> : null
  if (!src) return active ? <span>Preview laden…</span> : null
  if (story.kind==='image') return <img ref={image} hidden={!active} src={src} alt={story.title} decoding="async" onLoad={()=>{if(active)onReady(story.key)}} onError={()=>fail(true)} />
  return <video ref={video} hidden={!active} src={src} controls={active} muted playsInline autoPlay={active} preload={active?'auto':'metadata'}
    onLoadedMetadata={e=>{if (!e.currentTarget.videoWidth) fail(true)}}
    onLoadedData={()=>{if(active)onReady(story.key)}} onEnded={()=>{if(active)onEnd()}} onError={()=>fail(true)} />
}
