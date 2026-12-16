'use client'
import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useTeam } from './TeamContext'
import { UserAvatar } from './UserAvatar'
import { folderVersions, recentExports, renderToken, streamUrl } from '@/lib/dropboxStoriesClient'
import { studio } from '@/lib/studioClient'
import { scheduleStories } from '@/lib/storySchedule'
import { supabase } from '@/lib/supabase'
import { storyTitle, exportStories, storyCarousel, videoKey, shortRenderLabel, type ExportFile, type RenderStory, type StudioProject } from '@/lib/renderStories'
import { storyPreviewCache } from '@/lib/storyPreviewCache'
import { StoryPreview, StorySpinner } from './StoryPreview'
import { StorySuggestions, useSuggestions } from './StorySuggestions'
import { addRenderComment, applaudPost, loadAllComments, onCommentsUpdate, type CommentReply } from '@/lib/commentsStore'
import { extractMentions, notifyRenderReply } from '@/lib/notificationsStore'
import { MentionTextarea } from './MentionTextarea'
import { useRouter } from 'next/navigation'
import css from './renderStories.module.css'
import { getBoardConfig } from '@/lib/boardsRegistry'
import { latestExports, renderFamily } from '@/lib/renderStories'

function renderContext(post:string, story:RenderStory) {
  return 'studio-render:' + JSON.stringify([post,story.key,story.attached])
}

function useStoryReplies(){
  const [replies,setReplies]=useState(new Map<string,CommentReply[]>())
  useEffect(()=>{
    function refresh(){
      const byContext=new Map<string,CommentReply[]>()
      for(const row of loadAllComments()){
        if(!row.contextId?.startsWith('studio-'))continue
        const list=byContext.get(row.contextId) ?? []
        list.push(...row.thread)
        byContext.set(row.contextId,list)
      }
      for(const list of byContext.values())list.sort((a,b)=>a.createdAt.localeCompare(b.createdAt))
      setReplies(byContext)
    }
    refresh()
    return onCommentsUpdate(refresh)
  },[])
  return replies
}

// Keep resizing local to the controls: changing the grid needn't render every video again.
function StoryScale({storageKey,hidden}:{storageKey:string;hidden:boolean}) {
  const [scale,setScale]=useState(80)
  const controls=useRef<HTMLDivElement>(null)
  const drag=useRef<{id:number;x:number;width:number;initial:number}|null>(null)
  useLayoutEffect(()=>{
    try {
      const saved=Number(localStorage.getItem(storageKey))
      if(saved>=60 && saved<=100)setScale(saved)
    } catch {}
    const hero=controls.current?.closest<HTMLElement>('.'+css.hero)
    return ()=>{hero?.style.removeProperty('--scale')}
  },[storageKey])
  useLayoutEffect(()=>{
    controls.current?.closest<HTMLElement>('.'+css.hero)?.style.setProperty('--scale',String(scale/100))
  },[scale])
  useEffect(()=>{
    const timer=setTimeout(()=>{
      try { localStorage.setItem(storageKey,String(scale)) } catch {}
    },150)
    return ()=>clearTimeout(timer)
  },[storageKey,scale])
  const clamp=(value:number)=>Math.max(60,Math.min(100,Math.round(value*100)/100))
  return <div ref={controls} className={css.grip} hidden={hidden}
      role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label="Breedte van de stories" aria-valuemin={60} aria-valuemax={100}
      aria-valuenow={scale} aria-valuetext={Math.round(scale)+'%'}
      title="Sleep naar links of rechts om de breedte aan te passen"
      onKeyDown={event=>{
        if(event.key!=='ArrowLeft' && event.key!=='ArrowRight')return
        event.preventDefault()
        setScale(clamp(scale+(event.key==='ArrowLeft'?1:-1)))
      }}
      onPointerDown={event=>{
        const card=event.currentTarget.closest('.'+css.card)
        if(!card || event.button!==0 || !event.isPrimary)return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        const {width}=card.getBoundingClientRect()
        drag.current={id:event.pointerId,x:event.clientX,width,initial:scale}
      }}
      onPointerMove={event=>{
        const start=drag.current
        if(!start || start.id!==event.pointerId)return
        const dx=(start.x-event.clientX)/start.width
        setScale(clamp(start.initial*(1+dx)))
      }}
      onLostPointerCapture={()=>{drag.current=null}} />
}

export function RenderStories({ linked, projects, viewer, open }: { linked: RenderStory[]; projects: StudioProject[]; viewer: string
  open: (s: {board: string; itemId: string; subId?: string}) => void }) {
  const { allMembers } = useTeam()
  const preference='yoko-stories-view:'+viewer
  const [collapsed,setCollapsed]=useState(false)
  const [large,setLarge]=useState(false)
  useEffect(()=>{
    try {
      const saved=localStorage.getItem(preference)
      setCollapsed(saved?.startsWith('closed:') ?? false)
      setLarge(saved?.endsWith(':large') ?? false)
    } catch { /* private browsing */ }
  },[preference])
  function resize(closed:boolean,tall:boolean){
    setCollapsed(closed)
    setLarge(tall)
    try { localStorage.setItem(preference,(closed?'closed':'open')+':'+(tall?'large':'compact')) } catch {}
  }
  const [hidden,setHidden]=useState<Record<string,number>>({})
  const [manual, setFiles] = useState<ExportFile[] | null>(null)
  const [checked,setChecked]=useState(false)
  const [automatic,setAutomatic]=useState(false)
  const [extra,setExtra]=useState<(ExportFile & {proof:string})[] | null>(null)
  const proofs=useRef(new Map<string,string>())
  const files=useMemo(()=>automatic?[...(manual??[]),...(extra??[])]:manual??[],[manual,extra,automatic])
  const [older,setOlder]=useState<ExportFile[]>([])
  const [token, setToken] = useState<string | null>(null)
  const [statusError,setStatusError]=useState(false)
  const [feedError,setFeedError]=useState(false)
  const [scanError,setScanError]=useState(false)
  const notice=statusError?storyTitle+' kon niet worden geladen.':feedError?'Dropbox is nu niet bereikbaar.':
    automatic && scanError?'Nieuwe projectmappen niet gecontroleerd.':''
  const [selected, select] = useState<string | null>(null)
  const [reload, retry] = useState(0)
  const [preparedFor, setPreparedFor] = useState('')
  const [allowWarm,setAllowWarm] = useState(false)
  useEffect(()=>{
    const connection=(navigator as Navigator & {connection?:EventTarget & {saveData?:boolean;effectiveType?:string}}).connection
    const check=()=>setAllowWarm(!document.hidden && !connection?.saveData && !['2g','slow-2g'].includes(connection?.effectiveType || ''))
    check(); document.addEventListener('visibilitychange',check); connection?.addEventListener('change',check)
    return ()=>{document.removeEventListener('visibilitychange',check);connection?.removeEventListener('change',check)}
  },[])
  const [admin,setAdmin]=useState(false)
  const [reviewer,setReviewer]=useState(false)
  const queue=useSuggestions(!!supabase && reviewer && automatic)
  const reviewing=queue.open && !collapsed
  const replies=useStoryReplies()
  const [jump,setJump]=useState<{id:string}|null>(null)
  const closeQueue=queue.setOpen
  useEffect(()=>{
    function follow(hash:string){
      if(!hash.startsWith('#story-reply-'))return
      setCollapsed(false)
      closeQueue(false)
      setJump({id:hash.slice('#story-reply-'.length)})
    }
    const openReply=(e:Event)=>follow((e as CustomEvent<string>).detail)
    follow(location.hash)
    window.addEventListener('yoko-story-reply',openReply)
    return ()=>window.removeEventListener('yoko-story-reply',openReply)
  },[closeQueue])
  const manualProofs=useRef(new Map<string,string>())
  const cache=useMemo(()=>token ? storyPreviewCache(async(key,signal)=>{
    if(!supabase)return {link:await streamUrl(token,key,signal)}
    const automatic=proofs.current.has(key)
    const proof=proofs.current.get(key)??manualProofs.current.get(key)
    try{return await studio('stream',{id:key,proof},signal)}
    catch(error){
      if(!(error instanceof Error) || error.message!=='missing' || !proof || signal.aborted)throw error
      // Playback proofs last one hour. Re-authorize from the shared snapshot.
      const {files}=await studio(automatic?'discover':'feed',{},signal)
      const fresh=files.find(f=>f.id===key)
      if(!fresh)throw error
      return studio('stream',{id:key,proof:fresh.proof},signal)
    }
  }) : null,[token,reload])
  useEffect(()=>()=>cache?.clear(),[cache])
  useEffect(() => {
    if(!supabase){setToken(renderToken(viewer));setChecked(true);return}
    const ac=new AbortController()
    async function check(){
      if(document.hidden)return
      try{
        const status=await studio('status',{},ac.signal)
        if(ac.signal.aborted)return
        setAdmin(status.admin)
        setReviewer(status.reviewer)
        setHidden(prev=>{
          const next={...prev}
          for(const [id,time] of Object.entries(status.hidden))next[id]=Math.max(time,next[id]??0)
          return next
        })
        setAutomatic(status.automatic)
        if(!status.automatic){setExtra(null);proofs.current.clear()}
        setChecked(true)
        setToken(status.connected?'studio':null)
        if(!status.connected){setFiles([]);setOlder([])}
        setStatusError(false)
      }catch{if(!ac.signal.aborted)setStatusError(true)}
    }
    const stop=scheduleStories(check)
    return ()=>{ac.abort();stop()}
  }, [viewer,reload])
  const feedSession=supabase ? viewer : token
  useEffect(() => {
    // Fetch approved media alongside the status check, not one round trip later.
    if (!feedSession) return
    const ac = new AbortController()
    let running = false
    async function update() {
      if (running || document.hidden) return
      running = true
      try {
        const feed=supabase ? await studio('feed',{},ac.signal) : null
        if(ac.signal.aborted)return
        if(feed)manualProofs.current=new Map(feed.files.map(f=>[f.id,f.proof]))
        const found = feed ? feed.files : await recentExports(feedSession!, ac.signal, first=>{
          if (!ac.signal.aborted && first.length) setFiles(previous=>previous?.length?previous:first)
        })
        if (!ac.signal.aborted) { setFiles(found); setFeedError(false) }
      } catch (e) {
        if (ac.signal.aborted) return
        if (e instanceof Error && e.message === 'unlinked') { setFiles([]); setOlder([]); setToken(null) }
        else setFeedError(true)
      } finally { running = false }
    }
    const stop=scheduleStories(update)
    return () => { ac.abort(); stop() }
  }, [feedSession, reload])
  useEffect(()=>{
    // The endpoint checks opt-in itself. Start alongside status and feed;
    // never wait for the status round trip to begin loading newer projects.
    if(!supabase || !viewer)return
    const ac=new AbortController()
    let running=false
    async function update(){
      if(document.hidden || running)return
      running=true
      try{
        const result=await studio('discover',{},ac.signal)
        if(ac.signal.aborted)return
        proofs.current=new Map(result.files.map(f=>[f.id,f.proof]))
        setExtra(result.files)
        setScanError(false)
      }catch{if(!ac.signal.aborted)setScanError(true)}
      finally{running=false}
    }
    const stop=scheduleStories(update)
    window.addEventListener('studio-export-approved',update)
    return ()=>{ac.abort();stop();window.removeEventListener('studio-export-approved',update)}
  },[viewer,reload])
  const {posts,versions} = useMemo(() => {
    const current=latestExports(token ? [...older,...files] : files)
    return storyCarousel(supabase && !checked ? [] : [...exportStories(current, projects), ...linked],hidden)
  }, [files, older, token, projects, linked,hidden,checked])
  const i = Math.max(0, posts.findIndex(s => s.key === selected))
  const today = new Date().toLocaleDateString('sv-SE')
  const from = new Date(Date.now() - 7 * 86400000).toLocaleDateString('sv-SE')
  const working = useMemo(() => projects.filter(p => p.done ? p.end && p.end >= from && p.end <= today
    : p.start && p.start <= today && p.end && p.end >= today)
    .sort((a,b) => Number(a.done) - Number(b.done) || (b.start ?? '').localeCompare(a.start ?? '')).slice(0,8), [projects, today, from])
  const loading=!posts.length && !notice && (!checked || (token && (manual===null || (automatic && extra===null))))
  const feed=useRef<HTMLDivElement>(null)
  const [visible,setVisible]=useState<Set<number>>(()=>new Set())
  const dragStart=useRef<{y:number;top:number}|null>(null)
  const dragged=useRef(false)
  // Playback follows the viewport. Never reposition the feed to select a project.
  useEffect(()=>{
    const row=feed.current
    if(!row || collapsed || reviewing)return
    let frame=0
    const stages=Array.from(row.querySelectorAll<HTMLElement>('.'+css.stage))
    const measure=()=>{
      frame=0
      const center=row.getBoundingClientRect().top+Math.min(row.clientHeight/2,(stages[0]?.clientHeight ?? 0)/2+122)
      let nearest=0, distance=Infinity
      stages.forEach((stage,index)=>{
        const rect=stage.getBoundingClientRect()
        const delta=Math.abs(rect.top+rect.height/2-center)
        if(delta<distance){nearest=index;distance=delta}
      })
      select(posts[nearest]?.key ?? null)
    }
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(measure)}
    const observer=new ResizeObserver(schedule)
    const inView=new IntersectionObserver(entries=>{
      setVisible(previous=>{
        const next=new Set(previous)
        for(const entry of entries){
          const index=stages.indexOf(entry.target as HTMLElement)
          if(entry.isIntersecting)next.add(index)
          else next.delete(index)
        }
        return next.size===previous.size && [...next].every(index=>previous.has(index)) ? previous : next
      })
    },{root:row})
    stages.forEach(stage=>inView.observe(stage))
    observer.observe(row)
    for(const article of row.children)observer.observe(article)
    row.addEventListener('scroll',schedule,{passive:true})
    schedule()
    return ()=>{observer.disconnect();inView.disconnect();row.removeEventListener('scroll',schedule);cancelAnimationFrame(frame)}
  },[posts,collapsed,reviewing])
  // Resolve nearby links immediately, but prioritize playback before buffering ahead.
  const warm=allowWarm
  const currentPost=posts[i]?.key
  const markReady=useMemo(()=>()=>setPreparedFor(currentPost ?? ''),[currentPost])
  const shared={viewer,admin,token,open,files,older,setOlder,setHidden,proofs,manualProofs,cache,warm,onReady:markReady,reload,versions,replies,jump}
  return <section className={css.card} aria-label={storyTitle} data-large={large} data-expanded={!collapsed}>
    <StoryScale storageKey={preference+':scale'} hidden={collapsed} />
    <div className={css.viewBar}>
      <button aria-expanded={!collapsed} onClick={()=>{if(reviewing)queue.setOpen(false);else resize(!collapsed,large)}}>
        <span aria-hidden>{collapsed?'▸':'▾'}</span> {storyTitle}
      </button>
      {(queue.count>0 || queue.error || reviewing) && <button className={css.suggestionTab} aria-pressed={reviewing}
        onClick={()=>{if(collapsed)resize(false,large);queue.setOpen(!reviewing)}}>
        Project koppelen <span>{queue.count || (queue.error?'!':0)}</span>
      </button>}
      {!collapsed && !reviewing && <button className={css.sizeButton} onClick={()=>resize(false,!large)}>
        <span aria-hidden>↕</span> {large?'Compacter':'Hoger'}
      </button>}
    </div>
    {reviewing && <StorySuggestions queue={queue} warm={warm} projects={projects} admin={admin}/>}
    <div className={css.storyBody} hidden={collapsed || reviewing}>
    {loading ? <div className={css.pending} aria-busy="true"><StorySpinner /></div> :
    posts.length ? <div ref={feed} className={css.feed} tabIndex={0}
          onPointerDown={e=>{
            dragged.current=false
            const target=e.target as Element
            if(e.pointerType!=='mouse' || e.button!==0 || !target.closest('.'+css.stage) || target.closest('input,a,button:not(.'+css.play+')'))return
            dragStart.current={y:e.clientY,top:e.currentTarget.scrollTop}
          }}
          onDragStart={e=>{if(dragStart.current!==null)e.preventDefault()}}
          onPointerMove={e=>{
            const start=dragStart.current
            if(!start || e.pointerType!=='mouse' || Math.abs(start.y-e.clientY)<4 && !dragged.current)return
            if(!dragged.current)e.currentTarget.setPointerCapture(e.pointerId)
            dragged.current=true
            e.currentTarget.scrollTop=start.top+start.y-e.clientY
          }}
          onPointerCancel={()=>{dragStart.current=null}}
          onPointerUp={()=>{dragStart.current=null}}
          onClickCapture={e=>{if(dragged.current && e.detail){e.stopPropagation();dragged.current=false}}}>
      {posts.map((post,index)=><StoryPost key={post.key} {...shared} post={post}
        active={!collapsed && !reviewing && index===i} activate={()=>select(post.key)}
        nearby={!collapsed && !reviewing && index!==i && (visible.has(index) || (warm && Math.abs(index-i)===1))}
        buffer={warm && preparedFor===currentPost && (index===i || index===i+1)} />)}
    </div> : !notice && working.length ? <div className={css.feed}>
      {working.map(fallback=><div key={JSON.stringify([fallback.board,fallback.itemId])} className={css.projectStory}>
      <small>{fallback.done ? 'Recent afgerond' : 'Nu in productie'} · {fallback.board}</small>
      <button className={css.project} onClick={() => open(fallback)}>{fallback.project} ↗</button>
      <div className={css.people}>{fallback.owners.slice(0,3).map(id => <UserAvatar key={id} memberId={id} size={32} />)}
        <span>{fallback.owners.map(id => allMembers.find(m => m.id === id)?.name || id).join(' · ') || 'Nog niet toegewezen'}</span></div>
      <small>Uit de planning · geen renderpreview</small>
      </div>)}
    </div> : <div className={css.empty}><strong>Laatste exports</strong><p>{token ? 'Nog geen recente exports gevonden die eenduidig bij een planningitem horen.' : 'Hier verschijnen de nieuwste renders uit de projectmappen, met het team dat eraan werkt.'}</p></div>}
    {(notice || (admin && !token)) && <footer>
      {notice && <button onClick={() => {setStatusError(false);setFeedError(false);setScanError(false);setPreparedFor('');retry(n => n + 1)}}>Opnieuw</button>}
      {admin && !token && <a href="/dropbox/stories">Dropbox koppelen voor de studio</a>}
    </footer>}{notice && <small role="status">{notice}</small>}
    </div>
  </section>
}

type Carousel=ReturnType<typeof storyCarousel>
function StoryPost({post,versions,viewer,admin,token,open,files,older,setOlder,setHidden,proofs,manualProofs,cache,warm,onReady,reload,active,nearby,buffer,activate,replies,jump}:{
  replies:Map<string,CommentReply[]>; jump:{id:string}|null
  post:Carousel['posts'][number]; versions:Carousel['versions']
  viewer:string; admin:boolean; token:string|null; open:React.ComponentProps<typeof RenderStories>['open']
  files:ExportFile[]; older:ExportFile[]; setOlder:React.Dispatch<React.SetStateAction<ExportFile[]>>
  setHidden:React.Dispatch<React.SetStateAction<Record<string,number>>>
  proofs:React.RefObject<Map<string,string>>; manualProofs:React.RefObject<Map<string,string>>
  cache:ReturnType<typeof storyPreviewCache>|null; warm:boolean; onReady:(key:string)=>void
  reload:number; active:boolean; nearby:boolean; buffer:boolean; activate:()=>void
}){
  const { allMembers,members } = useTeam()
  const router = useRouter()
  const [clipKey, selectClip] = useState('')
  const [version,setVersion]=useState('')
  const [hiding,setHiding]=useState(false)
  const [notifyFailed,setNotifyFailed]=useState('')
  const [sending, setSending] = useState(false)
  const [actionError, setActionError] = useState('')
  const [menu,setMenu]=useState('')
  const [lookup,setLookup]=useState('')
  const picker=useRef<HTMLDivElement>(null)
  const n = Math.max(0, post.renders.findIndex(r => r.key === clipKey))
  const latest = post.renders[n]
  const options=versions.get(videoKey(latest))??[]
  const story=options.find(r=>r.key===version)??latest
  // Keep the visible clip when later search pages (or a refresh) arrive.
  const postKey = post?.key
  const storyKey = story?.key
  const menuOpen = !!storyKey && menu===storyKey
  const family = story ? renderFamily(story.title) : null
  const numbered=family?.startsWith('asset:')
  const label=(r:RenderStory)=>numbered ? (options.length>1?'v'+(options.length-options.indexOf(r)):'Render') : shortRenderLabel(r.title)
  const source = files.find(f=>f.id===story?.fileId) ?? older.find(f=>f.id===story?.fileId)
  useEffect(()=>{
    if (!menuOpen) return
    const close=(e:PointerEvent)=>{if(!picker.current?.contains(e.target as Node)) setMenu('')}
    document.addEventListener('pointerdown',close)
    return ()=>document.removeEventListener('pointerdown',close)
  },[menuOpen])
  useEffect(()=>{
    if (!menuOpen || !token || !source || family===null) return
    if(proofs.current.has(source.id)||manualProofs.current.has(source.id)){setLookup('');return}
    const ac=new AbortController()
    setLookup('Versies zoeken…')
    const versions=supabase ? studio('versions',{id:source.id},ac.signal).then(r=>r.files) : folderVersions(token,source,ac.signal)
    versions.then(results=>{
      if (ac.signal.aborted) return
      const matches=results.filter(f=>renderFamily(f.name)===family && f.id!==source.id)
      setOlder(previous=>Array.from(new Map([...previous,...matches].map(f=>[f.id,f])).values()))
      setLookup('')
    }).catch(()=>{if(!ac.signal.aborted)setLookup('Oudere versies niet opgehaald.')})
    return ()=>ac.abort()
  },[menuOpen,token,source,family,proofs,manualProofs,setOlder])
  const feedbackKey = renderContext(postKey,story)
  const feedback = replies.get(feedbackKey) ?? []
  const context = 'studio-applause:'+feedbackKey
  // Old project acknowledgements appeared on the first slide only.
  const legacy = n===0 && story===latest ? replies.get('studio-story:'+postKey) ?? [] : []
  const applause = new Map([...legacy,...(replies.get(context) ?? [])].map(r=>[r.authorId || r.author,r.author]))
  const applauded = applause.has(viewer)
  const applauseNames = [...applause.values()].join(', ')
  const discussion=useRef<HTMLDivElement>(null)
  const handled=useRef<typeof jump>(null)
  useEffect(()=>{
    if(!jump || handled.current===jump)return
    for(const clip of post.renders){
      const match=versions.get(videoKey(clip))?.find(v=>replies.get(renderContext(post.key,v))?.some(r=>r.id===jump.id))
      if(!match)continue
      if(story.key!==match.key){
        selectClip(clip.key)
        setVersion(match.key)
        return
      }
      const reply=document.getElementById('story-reply-'+jump.id)
      if(reply){
        handled.current=jump
        reply.scrollIntoView({block:'center'})
        reply.focus({preventScroll:true})
      }
      return
    }
  },[jump,post,versions,replies,story.key])
  const [drafts,setDrafts] = useState<Record<string,string>>({})
  const draft = drafts[feedbackKey] ?? ''
  const [posting,setPosting] = useState(false)
  const [failedPost,setFailedPost] = useState('')
  const authorName=allMembers.find(m=>m.id===viewer)?.name || viewer
  async function submit(){
    if (!draft.trim() || posting) return
    setPosting(true); setFailedPost(''); setNotifyFailed('')
    try {
      const id=await addRenderComment(feedbackKey,{memberId:viewer,name:authorName},draft)
      setDrafts(prev=>({...prev,[feedbackKey]:''}))
      const preview=story.project+' · '+story.title+': '+draft.trim().slice(0,120)
      await notifyRenderReply(viewer,story.owners,extractMentions(draft,members),id,preview)
        .catch(()=>setNotifyFailed(feedbackKey))
    } catch { setFailedPost(feedbackKey) }
    finally { setPosting(false) }
  }
  const dateLabel = !story.fileId ? 'Gekoppeld' : story.usedDropboxDate ? 'Gewijzigd in Dropbox' : 'Export'
  const storyDate = story.attached > 0
    ? dateLabel + ' ' + new Date(story.attached).toLocaleDateString('nl-NL',{day:'numeric',month:'short'})
    : ''
  const nextClip=post?.renders[n+1]
  const dots = useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const row = dots.current
    const current = row?.querySelector<HTMLButtonElement>('[aria-current="true"]')
    if (row && current) row.scrollLeft = current.offsetLeft + (current.offsetWidth-row.clientWidth)/2
  },[storyKey,post?.renders.length])
  function moveClip(delta: number) {
    setVersion('')
    selectClip(post.renders[(n + delta + post.renders.length) % post.renders.length].key)
    setActionError('')
  }
  async function removeVideo(){
    const versions=story.kind==='video'?' inclusief alle versies':''
    if(!latest || hiding || !window.confirm('“'+story.title+'”'+versions+' voor iedereen uit '+storyTitle+' halen?\n\nDe andere renders blijven zichtbaar. De bestanden blijven in Dropbox.'))return
    const key=videoKey(latest)
    setHiding(true);setActionError('')
    try{
      const {until}=await studio('hideVideo',{key})
      setHidden(prev=>({...prev,[key]:until}))
      setMenu('');setVersion('');selectClip('')
    }catch{setActionError('Render niet verborgen. Probeer opnieuw.')}
    finally{setHiding(false)}
  }
  function makeSocial() {
    if (!story) return
    try {
      const projectLink = new URL('/projects/' + encodeURIComponent(story.matchedGroup?.board ?? story.board), location.origin)
      projectLink.searchParams.set('focus',story.matchedGroup?'group:'+story.matchedGroup.id:story.itemId)
      // Private home links retain each viewer's Dropbox permissions. Never
      // persist a temporary playback URL or copy a shared-link access token.
      const fileLink = story.fileId && story.link.startsWith('https://www.dropbox.com/home/') ? '\n' + story.link : ''
      sessionStorage.setItem('yoko-social-draft',JSON.stringify({title:'Social: ' + story.project,
        body:story.title + fileLink + (story.standalone && !story.matchedGroup?'':'\nProject: ' + projectLink.href)}))
      router.push('/ideas#maak-social')
    } catch { setActionError('Het concept kon niet worden geopend. Probeer het opnieuw.') }
  }
  const names = story?.owners.map(id => allMembers.find(m => m.id === id)?.name || id).join(' · ')
  const clips=active && warm && nextClip?.kind==='video' ? [story,nextClip] : [story]
  return <article aria-label={story.project} onClickCapture={e=>{
    if(!active && (e.target as Element).closest('.'+css.clipButtons+',.'+css.dots+',.'+css.versions))activate()
  }}>
    <header>
      <div className={css.heading} aria-live="polite">
        <div className={css.titleRow}>
          {story.matchedGroup ? <button className={css.project}
            title={(getBoardConfig(story.matchedGroup.board)?.name || story.matchedGroup.board)+' → '+story.matchedGroup.name}
            onClick={()=>router.push('/projects/'+encodeURIComponent(story.matchedGroup!.board)+'?focus='+encodeURIComponent('group:'+story.matchedGroup!.id))}>{story.project} ↗</button> :
            story.standalone ? <strong className={css.project} style={{cursor:'default'}}>{story.project}</strong> :
            <button className={css.project} title={story.project} onClick={() => open(story)}>{story.project} ↗</button>}
          <div className={css.picker} ref={picker} onKeyDown={e=>{
            if(e.key==='Escape'){setMenu('');picker.current?.querySelector('button')?.focus()}
          }} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMenu('')}}>
            <button className={css.file} title={story.title} aria-label={'Versies: '+story.title} aria-expanded={menuOpen}
              onClick={()=>{setLookup('');setMenu(menuOpen?'':story.key)}}>{label(story)}</button>
            {menuOpen && <div className={css.versions} role="group" aria-label="Versies en renders">
              <small>{story.matchedGroup ? (getBoardConfig(story.matchedGroup.board)?.name || story.matchedGroup.board)+' → '+story.matchedGroup.name :
                story.standalone?'Losse export':getBoardConfig(story.board)?.name || story.board}
                {storyDate && ' · '+storyDate}</small>
              {options.map(r=><button key={r.key} title={r.title} aria-current={r===story} onClick={()=>{
                setMenu('');selectClip(latest.key);setVersion(r===latest?'':r.key);picker.current?.querySelector('button')?.focus()
              }}>{r===story?'✓ ':''}{numbered?label(r)+' · '+new Date(r.attached).toLocaleString('nl-NL',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):r.title}</button>)}
              {lookup && <small>{lookup}</small>}
              <a href={story.link} target="_blank" rel="noreferrer">Open in Dropbox ↗</a>
            </div>}
          </div>
        </div>
        {!story.standalone && <button className={css.status} data-status={story.status?.startsWith('Working on')?'Working on':story.status || (story.done?'Done':'')}
            title={(story.status || (story.done?'Done':'Geen status'))+' · Open item om de status te wijzigen'} onClick={()=>open(story)}>
            {story.status?.startsWith('Working on')?'Working on':story.status || (story.done?'Done':'Geen status')}
          </button>}
      </div>

    </header>
      <div className={css.stage}>
        {(active || nearby) && <div className={css.slide}>
          {clips.map((clip,k)=>
                <StoryPreview key={JSON.stringify([clip.key,clip.attached,reload])} story={clip} active={active && k===0}
                  standby={k>0} peek={nearby || k>0} buffer={buffer} cache={cache} onReady={onReady}
                  onEnd={()=>{if(!menuOpen && !draft && !posting && !discussion.current?.matches(':focus-within') && n+1<post.renders.length)moveClip(1)}}/>)}
        </div>}
        {!active && story.kind==='video' && <button className={css.play} aria-label={'Afspelen: '+story.project} onClick={activate}><span>▶</span></button>}
        {admin && token && <button className={css.hideVideo} type="button" disabled={hiding}
          aria-label={(story.kind==='video'?'Video':'Afbeelding')+' uit '+storyTitle+' halen: '+story.title}
          title={(story.kind==='video'?'Deze video en alle versies':'Deze afbeelding')+' uit '+storyTitle+' halen'} onClick={removeVideo}>×</button>}
        {post.renders.length > 1 && <div className={css.clipButtons}>
          {[-1,1].map(delta=><button key={delta} type="button"
            aria-label={delta<0?'Vorige video':'Volgende video'} onClick={()=>moveClip(delta)}>
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{transform:delta<0?'rotate(180deg)':undefined}}>
              <path d="M9 5l7 7-7 7"/>
            </svg>
          </button>)}
        </div>}
      </div>
      {post.renders.length > 1 && <div className={css.clipNav} role="group" aria-label="Renders">
        <div ref={dots} className={css.dots}>
          {post.renders.map((render,index)=><button key={render.key} type="button"
            aria-label={`Render ${index+1} van ${post.renders.length}`} aria-current={index===n}
            title={render.title} onClick={()=>moveClip(index-n)} />)}
        </div>
      </div>}
      <div className={css.caption} aria-live="polite">
        <div className={css.credits}>
          {names && <div className={css.people} title={names}>{story.owners.slice(0,3).map(id => <UserAvatar key={id} memberId={id} size={24} />)}<span>Team: {names}</span></div>}
          {storyDate && <time dateTime={new Date(story.attached).toISOString()}>{storyDate}</time>}
        </div>
        <div className={css.actions}>
          <button className={css.applause} aria-disabled={sending || applauded}
            aria-label={'Applaus voor '+story.title+': '+applause.size+(applauseNames?' · '+applauseNames:'')}
            onClick={async () => {
              if(sending || applauded)return
              setSending(true); setActionError('')
              try { await applaudPost(context,viewer,authorName) }
              catch { setActionError('Je applaus is niet opgeslagen. Probeer het opnieuw.') }
              finally { setSending(false) }
            }}>👏 {applause.size}
            <span aria-hidden="true">{applauseNames || 'Geef als eerste applaus'}</span>
          </button>
          <button aria-label="Maak social" title="Maak social" onClick={makeSocial}>Social ↗</button>
        </div>
        <div ref={discussion} className={css.feedback}>
          {feedback.length>0 && <ul>{feedback.map(reply=><li id={'story-reply-'+reply.id} tabIndex={-1} key={reply.id}>
            {reply.authorId && <UserAvatar memberId={reply.authorId} size={22} />}
            <div><strong>{reply.author}</strong> {reply.body}</div>
          </li>)}</ul>}
          <form onSubmit={e=>{e.preventDefault();void submit()}}>
            <MentionTextarea key={feedbackKey} rows={1} mentionsOnly placeholder="Reageer of tag iemand met @…"
              value={draft} disabled={posting} onSubmit={submit}
              onChange={value=>setDrafts(prev=>({...prev,[feedbackKey]:value}))} />
            <button type="submit" disabled={posting || !draft.trim()}>Plaats</button>
          </form>
          {failedPost===feedbackKey && <small role="alert">Niet geplaatst. Probeer het opnieuw.</small>}
          {notifyFailed===feedbackKey && <small role="alert">Reactie geplaatst, maar de melding is niet bevestigd.</small>}
        </div>
      </div>
    {actionError && <small role="status">{actionError}</small>}
  </article>
}
